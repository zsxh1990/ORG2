/**
 * SessionCommentsContext — one comments state per mounted chat surface
 * (design session-comments-design-0707 §4).
 *
 * The provider lives in ChatView (which owns the Session object AND the
 * replay event stream) and resolves the cloud comment target once; the
 * per-turn chrome inside the virtualized transcript consumes the context
 * instead of re-running target resolution + atom subscriptions per group
 * header. NON-cloud sessions get a null context value — every consumer
 * renders nothing, so the ordinary chat surface is untouched.
 *
 * Context (not a global atom) on purpose: multiple ChatViews can be
 * mounted at once (split panes / editor tabs) and each needs its own
 * target. The one cross-tree bridge — the replay stream's event-id set,
 * needed by the HEADER notes dialog to bucket orphaned anchors — is a
 * session-id-keyed registry atom written here and read by
 * `SessionCommentsHeaderExtras` (the header renders outside ChatView).
 *
 * 0002 (agent-pickup design §4 UI item 4): the context also carries the
 * AGENT-TASK bridge — `taskForThread` off the same comments fetch,
 * fail-open `canRunTasks`, the create/reopen/reset RPC wrappers, and the
 * runner bridge (`runTask`/`cancelTask`/`activeTaskRuns`/`workspaceConfirms`)
 * built ONCE in the provider over `buildDefaultCommentTaskRunnerDeps`.
 * Coordination credentials never enter this file: the leaseToken lives and
 * dies inside `runCommentTask`'s call scope — cancel reaches it only as a
 * SIGNAL through `createCommentTaskCancelHandle`, and progress objects are
 * structurally token-free.
 */
import { atom, useAtomValue, useSetAtom } from "jotai";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { CANCEL_REASON } from "@src/api/tauri/agent/session";
import { SessionService } from "@src/engines/SessionCore/services/SessionService";
import { createLogger } from "@src/hooks/logger";
import { COLLAB_SESSION_ACCESS_MODE } from "@src/store/collaboration/types";
import type { RemoteTeammateSessionMetadata } from "@src/store/collaboration/types";
import type { Session } from "@src/store/session/sessionAtom/types";
import { TERMINAL_STATUSES } from "@src/types/session/session";

import {
  buildAddressCommentsBriefing,
  collectAddressableThreads,
  parseAddressReplies,
} from "../addressComments";
import {
  agentTaskRunnerSettingsAtom,
  resolveAgentRunnerSettings,
} from "../agentTaskRunnerSettingsAtom";
import {
  buildDefaultCommentTaskRunnerDeps,
  createCommentTaskCancelHandle,
  runCommentTask,
} from "../commentTaskRunner";
import type {
  CommentTaskRunOutcome,
  CommentTaskRunProgress,
  CommentTaskRunnerDeps,
  CommentTaskWorkspaceChoice,
} from "../commentTaskRunner";
import { readRunSummaryFromEventStore } from "../commentTaskRunner";
import { org2CloudAccessSettingsAtom } from "../org2CloudAccessSettings";
import { org2CloudAuthAtom } from "../org2CloudAuthAtom";
import {
  createCommentTask,
  reopenCommentTask,
  resetCommentTaskAttempts,
} from "../org2CloudCommentTasksClient";
import type { CloudCommentTask } from "../org2CloudCommentTasksClient";
import { broadcastCommentsChanged } from "../org2CloudCommentsBus";
import type { CloudSessionComment } from "../org2CloudCommentsClient";
import { org2CloudOrgsAtom } from "../org2CloudOrgsAtom";
import { org2CloudRemoteSessionsAtom } from "../org2CloudRemoteSessionsAtom";
import {
  type AddCommentInput,
  type CloudSessionCommentsFetchState,
  type CommentThread,
  type GroupedCommentThreads,
  groupCommentThreads,
  useCloudFreshAccessToken,
  useSessionComments,
} from "../org2CloudSessionCommentsAtom";
import {
  type SessionCommentTarget,
  useSessionCommentTarget,
} from "../sessionCommentTarget";
import { computeShareReplayDefault } from "./commentTaskCardModel";

const log = createLogger("SessionCommentsContext");

const CLOUD_ADMIN_ROLES = new Set(["owner", "admin"]);

/**
 * Replay-stream event ids per LOCAL session id, registered by every mounted
 * provider — keyed session id → PROVIDER INSTANCE id → id set, because two
 * panes can show the SAME session (split panes / editor tabs) and a single
 * slot per session would let whichever pane unmounts first delete the
 * surviving pane's entry (silently emptying the header dialog's orphan
 * bucket). Readers merge the instances via `mergePresentEventIdEntries`;
 * a missing/empty session entry means "presence unknown" and
 * `groupCommentThreads` then never classifies orphans.
 */
export const sessionCommentPresentEventIdsAtom = atom<
  Record<string, Record<string, ReadonlySet<string>>>
>({});
sessionCommentPresentEventIdsAtom.debugLabel =
  "sessionCommentPresentEventIdsAtom";

/**
 * A pending workspace pre-flight (runner design step 3): the runner found
 * no local checkout and is awaiting a human decision. Owned by the task's
 * own card dialog (looked up by `taskId`); `choose` resolves the runner and
 * clears the request. Kept ONE PER TASK (`workspaceConfirms` record) —
 * a single shared slot would drop the previous runner's resolver when two
 * runs need a confirm (same session, or an in-place session switch on the
 * unkeyed ChatView), parking that run forever with its claim held.
 */
export interface SessionCommentsWorkspaceConfirm {
  taskId: string;
  remoteSession: RemoteTeammateSessionMetadata;
  choose: (choice: CommentTaskWorkspaceChoice) => void;
}

export interface SessionCommentsContextValue {
  target: SessionCommentTarget;
  state: CloudSessionCommentsFetchState;
  grouped: GroupedCommentThreads;
  /**
   * False when the rendered transcript is not this session's own stream
   * (group-chat merged view) — TurnCommentChrome renders nothing.
   */
  turnAnchorsVisible: boolean;
  /**
   * False when the cloud row says the session is NOT full_replay —
   * turn-anchored composers disable with a tooltip (the server enforces
   * regardless; UI mirrors it). Unknown rows default to true.
   */
  canAnchorTurns: boolean;
  viewerUserId: string | null;
  /** Org admin/owner — may delete any comment (moderation surface). */
  viewerIsAdmin: boolean;
  refresh: () => void;
  addComment: (input: AddCommentInput) => Promise<CloudSessionComment>;
  /**
   * Batch follow-up (design 2026-07-11): address every unresolved thread
   * IN PLACE as one agent round on the open writable session, then post
   * one parsed reply per thread. Null ⇒ not available here (read-only
   * replay or nothing unresolved).
   */
  addressAllComments: (() => Promise<void>) | null;
  addressRunActive: boolean;
  unresolvedThreadCount: number;
  editComment: (commentId: string, body: string) => Promise<void>;
  deleteComment: (commentId: string) => Promise<void>;
  resolveComment: (commentId: string, resolved: boolean) => Promise<void>;

  // ---- Agent tasks (0002, agent-pickup design §4 items 1+4) ------------
  /** The thread head's task (UNIQUE comment_id ⇒ at most one). */
  taskForThread: (commentId: string) => CloudCommentTask | undefined;
  /**
   * Fail-open like `canAnchorTurns`: the server is the real gate
   * (readable guard + `forkSharedSessionEnabled` at claim). False only on
   * the one locally-KNOWN blocker — no signed-in cloud user.
   */
  canRunTasks: boolean;
  /**
   * Run-dialog "share full replay" checkbox DEFAULT = the runner's
   * effective org access default (never hardcoded ON — privacy ratchet).
   */
  shareReplayDefault: boolean;
  /**
   * Live LOCAL runs by task id (chip + progress line). Structurally free
   * of coordination credentials — safe render state.
   */
  activeTaskRuns: Readonly<Record<string, CommentTaskRunProgress>>;
  /** Pending workspace pre-flights BY TASK ID (see the interface doc). */
  workspaceConfirms: Readonly<Record<string, SessionCommentsWorkspaceConfirm>>;
  /** Promote a top-level comment (idempotent server-side), then refresh. */
  createTask: (commentId: string, instruction?: string) => Promise<void>;
  /** done|failed → open (attempt preserved), then refresh. */
  reopenTask: (taskId: string) => Promise<void>;
  /** The privileged crash-loop hatch (server enforces the quad). */
  resetTaskAttempts: (taskId: string) => Promise<void>;
  /**
   * Claim + drive one attempt on THIS machine (the human click is the
   * token-spend consent). Resolves with the protocol outcome; rejects only
   * for infrastructure failures where nothing stayed held.
   */
  runTask: (
    task: CloudCommentTask,
    thread: CommentThread,
    options: { shareFullReplay: boolean }
  ) => Promise<CommentTaskRunOutcome>;
  /**
   * Lease-holder cancel (advisory semantics — design §4): interrupts the
   * LOCAL agent turn, then signals the runner to RELEASE the claim and
   * stop coordination writes; the forked session stays a normal local
   * session. A run still parked at the workspace pre-flight is cancelled
   * by DECLINING that confirm (same release, no fork exists yet). No-op
   * when this provider holds no live run for the task.
   */
  cancelTask: (taskId: string) => Promise<void>;
}

const SessionCommentsContext =
  createContext<SessionCommentsContextValue | null>(null);

export function useSessionCommentsContext(): SessionCommentsContextValue | null {
  return useContext(SessionCommentsContext);
}

/**
 * Viewer-side capability probes shared by the provider and the header
 * extras (which runs its own instance because it mounts outside ChatView).
 */
export function useSessionCommentViewer(target: SessionCommentTarget | null): {
  viewerUserId: string | null;
  viewerIsAdmin: boolean;
  canAnchorTurns: boolean;
} {
  const auth = useAtomValue(org2CloudAuthAtom);
  const cloudOrgs = useAtomValue(org2CloudOrgsAtom);
  const remoteEntries = useAtomValue(org2CloudRemoteSessionsAtom);

  return useMemo(() => {
    const role = target
      ? cloudOrgs.find((org) => org.orgId === target.orgId)?.role
      : undefined;
    const row = target
      ? remoteEntries[target.orgId]?.rows.find(
          (candidate) => candidate.sourceSessionId === target.sessionId
        )
      : undefined;
    return {
      viewerUserId: auth?.userId ?? null,
      viewerIsAdmin: Boolean(role && CLOUD_ADMIN_ROLES.has(role)),
      // Row unknown (listing not fetched yet) fails OPEN — the server is
      // the real gate (ORG2_REPLAY_NOT_AVAILABLE) and a stale disable
      // would block legitimate anchors.
      canAnchorTurns: row?.accessMode
        ? row.accessMode === COLLAB_SESSION_ACCESS_MODE.FULL_REPLAY
        : true,
    };
  }, [target, auth, cloudOrgs, remoteEntries]);
}

export interface SessionCommentsProviderProps {
  session: Session | null | undefined;
  /**
   * Events currently present in the replay stream (anchor presence for
   * orphan bucketing). `null` = presence UNKNOWN (snapshot not hydrated
   * yet) — threads must not be bucketed as orphans off an empty pre-load
   * set. Only the ids are read, and only for cloud targets — ordinary
   * sessions never pay the id-set build.
   */
  events: readonly { id: string }[] | null;
  /**
   * False when the rendered transcript is NOT this session's own stream
   * (agent-org group-chat view merges member-session events, whose ids can
   * never anchor into THIS session) — turn chrome hides; the header Notes
   * dialog stays available.
   */
  turnAnchorsVisible?: boolean;
  children: React.ReactNode;
}

export const SessionCommentsProvider: React.FC<
  SessionCommentsProviderProps
> = ({ session, events, turnAnchorsVisible = true, children }) => {
  const target = useSessionCommentTarget(session);
  const presentEventIds = useMemo<ReadonlySet<string> | null>(
    () => (target && events ? new Set(events.map((event) => event.id)) : null),
    [target, events]
  );
  const {
    comments,
    state,
    refresh,
    taskForThread,
    insertLocalComment,
    addComment,
    editComment,
    deleteComment,
    resolveComment,
  } = useSessionComments(target?.orgId ?? null, target?.sessionId ?? null);
  const viewer = useSessionCommentViewer(target);
  const setPresentRegistry = useSetAtom(sessionCommentPresentEventIdsAtom);
  const withFreshToken = useCloudFreshAccessToken();
  const accessByOrg = useAtomValue(org2CloudAccessSettingsAtom);
  const runnerSettingsByOrg = useAtomValue(agentTaskRunnerSettingsAtom);

  // Publish the replay stream's event ids for the header notes dialog —
  // only for cloud targets, so ordinary sessions cause zero registry churn.
  // Keyed by PROVIDER INSTANCE under the session id: two panes on the same
  // session each own their sub-entry, so the first pane to unmount can
  // never delete the surviving pane's ids (readers union the instances).
  const providerId = useId();
  const localSessionId = target ? (session?.session_id ?? null) : null;
  useEffect(() => {
    if (!localSessionId || !presentEventIds) return;
    setPresentRegistry((previous) => ({
      ...previous,
      [localSessionId]: {
        ...previous[localSessionId],
        [providerId]: presentEventIds,
      },
    }));
    return () => {
      setPresentRegistry((previous) => {
        const forSession = previous[localSessionId];
        if (!forSession || !(providerId in forSession)) return previous;
        const { [providerId]: _removed, ...restInstances } = forSession;
        if (Object.keys(restInstances).length === 0) {
          const { [localSessionId]: _session, ...restSessions } = previous;
          return restSessions;
        }
        return { ...previous, [localSessionId]: restInstances };
      });
    };
  }, [localSessionId, presentEventIds, providerId, setPresentRegistry]);

  const grouped = useMemo(
    () => groupCommentThreads(comments, presentEventIds),
    [comments, presentEventIds]
  );

  // ---- Agent-task bridge ---------------------------------------------------

  /**
   * Live local runs (render state) + their control handles (ref — cancel
   * closures and fork ids are NOT render inputs and must survive renders
   * without identity churn). The leaseToken is in NEITHER: it never leaves
   * `runCommentTask`'s call scope.
   */
  const [activeTaskRuns, setActiveTaskRuns] = useState<
    Record<string, CommentTaskRunProgress>
  >({});
  const runHandlesRef = useRef(
    new Map<string, { cancel: () => void; forkSessionId?: string }>()
  );
  const [workspaceConfirms, setWorkspaceConfirms] = useState<
    Record<string, SessionCommentsWorkspaceConfirm>
  >({});

  // Latest-value refs so the ONCE-built deps/callbacks never go stale.
  const runnerSettingsRef = useRef(runnerSettingsByOrg);
  useEffect(() => {
    runnerSettingsRef.current = runnerSettingsByOrg;
  }, [runnerSettingsByOrg]);
  const workspaceConfirmsRef = useRef(workspaceConfirms);
  useEffect(() => {
    workspaceConfirmsRef.current = workspaceConfirms;
  }, [workspaceConfirms]);
  useEffect(
    () => () => {
      // Provider unmounted with pre-flights pending: decline EVERY one so
      // each runner RELEASES its claim instead of holding it until lease
      // expiry (each `choose` is the sole holder of its run's resolver).
      for (const confirm of Object.values(workspaceConfirmsRef.current)) {
        confirm.choose({ proceed: false });
      }
    },
    []
  );

  /**
   * Runner bridge, built ONCE (capability-flag precedent): the base deps
   * carry every real side effect; each run only layers its task-scoped
   * progress listener + workspace-confirm resolver + report insert on top
   * (cheap object spread — the composition itself is never rebuilt).
   */
  const baseRunnerDeps = useMemo(
    () =>
      buildDefaultCommentTaskRunnerDeps({
        // Never reached — runTask overrides per run. Fail SAFE (decline):
        // a path that somehow missed the override must not run without a
        // human workspace decision.
        confirmWorkspace: async () => ({ proceed: false }),
        // Never reached either — runTask overrides with the CLICK-TIME
        // insert (bound to the run's own target). A latest-value ref here
        // would write a finished run's report into whatever session the
        // still-mounted provider shows NOW (ChatView is not keyed by
        // session id, so in-place switches retarget the provider).
        onReportComment: () => {},
      }),
    []
  );

  const runTask = useCallback(
    async (
      task: CloudCommentTask,
      thread: CommentThread,
      options: { shareFullReplay: boolean }
    ): Promise<CommentTaskRunOutcome> => {
      if (!target) throw new Error("no cloud comment target");
      if (runHandlesRef.current.has(task.id)) {
        // One local run per task: surface the protocol's own "someone is
        // already on it" end state instead of racing a second claim.
        return { kind: "already_claimed" };
      }
      const cancelHandle = createCommentTaskCancelHandle();
      runHandlesRef.current.set(task.id, { cancel: cancelHandle.cancel });
      const runDeps: CommentTaskRunnerDeps = {
        ...baseRunnerDeps,
        onStateChange: (progress) => {
          const handle = runHandlesRef.current.get(task.id);
          if (handle && progress.forkSessionId) {
            handle.forkSessionId = progress.forkSessionId;
          }
          setActiveTaskRuns((previous) => ({
            ...previous,
            [task.id]: progress,
          }));
        },
        // CLICK-TIME closure (the `refresh` idiom below): the insert stays
        // keyed to the run's own target even if the still-mounted provider
        // is retargeted by an in-place session switch mid-run.
        onReportComment: insertLocalComment,
        confirmWorkspace: (remoteSession) =>
          new Promise<CommentTaskWorkspaceChoice>((resolve) => {
            const request: SessionCommentsWorkspaceConfirm = {
              taskId: task.id,
              remoteSession,
              choose: (choice) => {
                setWorkspaceConfirms((current) => {
                  if (current[task.id] !== request) return current;
                  const { [task.id]: _resolved, ...rest } = current;
                  return rest;
                });
                resolve(choice);
              },
            };
            // Keyed by task id — a second run's pre-flight never replaces
            // (and thereby strands) another pending resolver.
            setWorkspaceConfirms((current) => ({
              ...current,
              [task.id]: request,
            }));
          }),
      };
      try {
        return await runCommentTask(
          {
            orgId: target.orgId,
            task,
            thread: { head: thread.top, replies: thread.replies },
            shareFullReplay: options.shareFullReplay,
            agentOptions: resolveAgentRunnerSettings(
              runnerSettingsRef.current,
              target.orgId
            ),
            cancel: cancelHandle,
          },
          runDeps
        );
      } finally {
        runHandlesRef.current.delete(task.id);
        setActiveTaskRuns((previous) => {
          const { [task.id]: _finished, ...rest } = previous;
          return rest;
        });
        setWorkspaceConfirms((current) => {
          if (!(task.id in current)) return current;
          const { [task.id]: _finished, ...rest } = current;
          return rest;
        });
        // Every terminal outcome changed (or may have changed) the row
        // server-side — v1: one TTL-bypassing refetch beats reconstructing
        // the row locally (tasks are wholesale-replaced per fetch).
        refresh();
        // Peers with this thread open stream the terminal state + report.
        if (target) broadcastCommentsChanged(target.orgId, target.sessionId);
      }
    },
    [target, baseRunnerDeps, insertLocalComment, refresh]
  );

  const cancelTask = useCallback(async (taskId: string): Promise<void> => {
    const handle = runHandlesRef.current.get(taskId);
    if (!handle) return;
    const pendingConfirm = workspaceConfirmsRef.current[taskId];
    if (pendingConfirm) {
      // Parked at the workspace pre-flight (no fork exists yet): declining
      // IS the cancel — the runner releases the claim and resolves
      // 'cancelled' without waiting out the ~900s lease.
      pendingConfirm.choose({ proceed: false });
      return;
    }
    if (handle.forkSessionId) {
      try {
        // Stop the LOCAL agent turn first (the session survives locally)…
        await SessionService.interrupt({
          sessionId: handle.forkSessionId,
          reason: CANCEL_REASON.USER_STOP,
        });
      } catch (error) {
        // …but a failed interrupt never blocks the release: the runner
        // stops coordination writes either way and the turn ends on its own.
        log.warn("comment task cancel: interrupt failed:", error);
      }
    }
    // …then signal the runner: it releases the claim (no report) on the
    // subscription-triggered tick.
    handle.cancel();
  }, []);

  const createTask = useCallback(
    async (commentId: string, instruction?: string): Promise<void> => {
      if (!target) throw new Error("no cloud comment target");
      const accessToken = await withFreshToken();
      await createCommentTask(accessToken, {
        orgId: target.orgId,
        commentId,
        ...(instruction !== undefined ? { instruction } : {}),
      });
      // Tasks are wholesale-replaced per fetch (no optimistic task adds —
      // design §4): surface the new row through one forced refetch.
      refresh();
      broadcastCommentsChanged(target.orgId, target.sessionId);
    },
    [target, withFreshToken, refresh]
  );

  const reopenTask = useCallback(
    async (taskId: string): Promise<void> => {
      if (!target) throw new Error("no cloud comment target");
      const accessToken = await withFreshToken();
      await reopenCommentTask(accessToken, target.orgId, taskId);
      refresh();
      broadcastCommentsChanged(target.orgId, target.sessionId);
    },
    [target, withFreshToken, refresh]
  );

  const resetTaskAttempts = useCallback(
    async (taskId: string): Promise<void> => {
      if (!target) throw new Error("no cloud comment target");
      const accessToken = await withFreshToken();
      await resetCommentTaskAttempts(accessToken, target.orgId, taskId);
      refresh();
      broadcastCommentsChanged(target.orgId, target.sessionId);
    },
    [target, withFreshToken, refresh]
  );

  // --- Address comments (batch in-place follow-up) -----------------------
  const [addressRunActive, setAddressRunActive] = useState(false);
  const addressableThreads = useMemo(
    () => collectAddressableThreads(comments),
    [comments]
  );
  const unresolvedThreadCount = addressableThreads.length;
  // In-place runs need a WRITABLE local session: imported replays are
  // read-only (the future "Fork & address" variant covers those).
  const canAddressInPlace = Boolean(
    session && !session.importedFrom && target && unresolvedThreadCount > 0
  );
  const eventsRef = useRef(events);
  useEffect(() => {
    eventsRef.current = events;
  }, [events]);

  const addressAllCommentsImpl = useCallback(async (): Promise<void> => {
    if (!target || !session || addressRunActive) return;
    const localSessionId = session.session_id;
    const threads = collectAddressableThreads(comments).map((thread) => {
      // Round context: the anchored user message's text, when present.
      const head = comments.find((candidate) => candidate.id === thread.headId);
      const anchorEvent = head?.eventId
        ? eventsRef.current?.find((event) => event.id === head.eventId)
        : undefined;
      const anchorText = (anchorEvent as { displayText?: string } | undefined)
        ?.displayText;
      return anchorText ? { ...thread, anchorExcerpt: anchorText } : thread;
    });
    if (threads.length === 0) return;
    setAddressRunActive(true);
    try {
      const briefing = buildAddressCommentsBriefing(threads);
      await SessionService.sendMessage({
        sessionId: localSessionId,
        content: briefing.content,
        displayText: briefing.displayText,
      });
      // Wait for the round to end (same terminal semantics as the task
      // runner; bounded so an abandoned run can't spin forever).
      const deadline = Date.now() + 15 * 60_000;
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        const { status } = await SessionService.getStatus({
          sessionId: localSessionId,
        });
        if (TERMINAL_STATUSES.has(String(status))) break;
        if (Date.now() > deadline) {
          throw new Error("address-comments run timed out");
        }
      }
      const summary =
        (await readRunSummaryFromEventStore(localSessionId)) ?? "";
      const validIds = new Set(threads.map((thread) => thread.headId));
      let replies = parseAddressReplies(summary, validIds);
      if (replies.length === 0 && summary.length > 0) {
        // Contract ignored: degrade to one summary reply on the first
        // thread rather than dropping the work on the floor.
        replies = [
          { commentId: threads[0].headId, body: summary.slice(0, 4000) },
        ];
      }
      for (const reply of replies) {
        await addComment({ body: reply.body, parentId: reply.commentId });
      }
      refresh();
      broadcastCommentsChanged(target.orgId, target.sessionId);
    } finally {
      setAddressRunActive(false);
    }
  }, [target, session, comments, addressRunActive, addComment, refresh]);

  const value = useMemo<SessionCommentsContextValue | null>(() => {
    if (!target) return null;
    return {
      target,
      state,
      grouped,
      turnAnchorsVisible,
      canAnchorTurns: viewer.canAnchorTurns,
      viewerUserId: viewer.viewerUserId,
      viewerIsAdmin: viewer.viewerIsAdmin,
      refresh,
      addComment,
      editComment,
      deleteComment,
      resolveComment,
      taskForThread,
      // Fail-open (the server gates membership/entitlement/readable); the
      // one locally-KNOWN blocker is a missing cloud sign-in.
      canRunTasks: viewer.viewerUserId !== null,
      shareReplayDefault: computeShareReplayDefault(accessByOrg, target.orgId),
      activeTaskRuns,
      workspaceConfirms,
      createTask,
      reopenTask,
      resetTaskAttempts,
      runTask,
      cancelTask,
      addressAllComments: canAddressInPlace ? addressAllCommentsImpl : null,
      addressRunActive,
      unresolvedThreadCount,
    };
  }, [
    target,
    state,
    grouped,
    turnAnchorsVisible,
    viewer,
    refresh,
    addComment,
    editComment,
    deleteComment,
    resolveComment,
    taskForThread,
    accessByOrg,
    activeTaskRuns,
    workspaceConfirms,
    createTask,
    reopenTask,
    resetTaskAttempts,
    runTask,
    cancelTask,
    canAddressInPlace,
    addressAllCommentsImpl,
    addressRunActive,
    unresolvedThreadCount,
  ]);

  return (
    <SessionCommentsContext.Provider value={value}>
      {children}
    </SessionCommentsContext.Provider>
  );
};
