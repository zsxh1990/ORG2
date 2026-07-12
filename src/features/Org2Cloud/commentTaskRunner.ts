/**
 * Headless comment-task runner (agent-pickup design §4 "The headless
 * runner"). Drives ONE attempt of a comment task end-to-end on THIS machine:
 *
 *   claim → resolve replay → workspace pre-flight → forkTeammateSession →
 *   share-choice → start → one briefing sendMessage turn → heartbeat loop
 *   (renew lease + bounded progress, getStatus on the same tick) →
 *   complete with a structured result + at most one report reply.
 *
 * React-free ON PURPOSE (v2 auto-claim reuses this module verbatim, design
 * §8): every side effect — RPCs, fork, agent drive, timers, settings writes,
 * UI callbacks — goes through the injected `CommentTaskRunnerDeps` seam, so
 * the protocol is provable fetch-free in unit tests and dev-invocable against
 * the real backend before any UI exists. `buildDefaultCommentTaskRunnerDeps`
 * wires the real implementations; the Phase-4 UI supplies only the
 * human-decision hooks (workspace confirm dialog, report insert, progress).
 *
 * Coordination discipline:
 * - The `leaseToken` fencing credential lives ONLY inside `runCommentTask`'s
 *   call scope (0002 invariant 1): never stored, never logged, never part of
 *   a progress event or outcome — nothing reachable by render code sees it.
 * - `ORG2_CONFLICT` is disambiguated BY CALL SITE: on claim it means
 *   "already being handled / attempt cap" (abort, nothing held); on
 *   start/heartbeat/complete it means "lease lost" — stop ALL coordination
 *   writes silently while the local fork continues as a normal session.
 * - A missing replay (`eventsEpoch === undefined`) RELEASES the claim and
 *   returns the local `no_replay` outcome: the condition is not attributable
 *   to this runner and heals when the owner publishes segments, so the task
 *   goes back to `open` server-side with no report posted and no attempt
 *   wasted for the org. Post-claim fork/dispatch failures are the opposite —
 *   this attempt's failure — and DO complete `ok:false` with a
 *   human-readable report naming the reason.
 * - CPU rule: the heartbeat interval is created only once the run is live
 *   and is cleared on EVERY exit path (double-guarded by a try/finally) — a
 *   leaked interval is a critical bug, not a leak.
 * - Cancel (design §4 "Cancel", lease holder only) is a cooperative handle
 *   (`createCommentTaskCancelHandle`) observed inside the heartbeat loop:
 *   the runner RELEASES (never completes — no report) and resolves the
 *   `cancelled` outcome, because only the run scope holds the leaseToken.
 */
import { SessionService } from "@src/engines/SessionCore/services/SessionService";
import { getSessionMetadata } from "@src/engines/SessionCore/storage/sqliteCache";
import {
  forkTeammateSession,
  resolveForkWorkspacePath,
} from "@src/features/TeamCollaboration/forkSession";
import type {
  ForkSessionResult,
  ForkTaskContext,
  ForkTeammateSessionOptions,
} from "@src/features/TeamCollaboration/forkSession";
import { createLogger } from "@src/hooks/logger";
import {
  COLLAB_SESSION_ACCESS_MODE,
  COLLAB_SESSION_VISIBILITY,
} from "@src/store/collaboration/types";
import type {
  CollabSessionVisibility,
  RemoteTeammateSessionMetadata,
} from "@src/store/collaboration/types";
import { sessionsAtom } from "@src/store/session/sessionAtom/atoms";
import { TERMINAL_STATUSES } from "@src/types/session/session";
import { getInstrumentedStore } from "@src/util/core/state/instrumentedStore";

import type {
  AddressRoundInput,
  AddressRoundResult,
} from "./addressCommentsRun";
import {
  getLastRoundReply,
  isAddressRunActive,
  readRunSummaryFromEventStore,
  registerAddressRunFinishedListener,
  runAddressCommentsRound,
} from "./addressCommentsRun";
import { buildCommentTaskBriefing } from "./commentTaskBriefing";
import {
  org2CloudAccessSettingsAtom,
  withCloudSessionMode,
  withCloudSessionVisibility,
} from "./org2CloudAccessSettings";
import { commitRefreshedAuth, org2CloudAuthAtom } from "./org2CloudAuthAtom";
import {
  CLOUD_SESSION_FETCH_PROFILE,
  buildCloudSessionFetchClient,
} from "./org2CloudBackendAdapter";
import type { CloudSessionFetchClient } from "./org2CloudBackendAdapter";
import { ensureFreshSession } from "./org2CloudClient";
import { org2CloudCommentTasksAtom } from "./org2CloudCommentTasksAtom";
import {
  CLOUD_TASK_HEARTBEAT_MS,
  claimCommentTask,
  completeCommentTask,
  heartbeatCommentTask,
  isOrg2TaskErrorCode,
  releaseCommentTask,
  startCommentTask,
} from "./org2CloudCommentTasksClient";
import type { CloudCommentTask } from "./org2CloudCommentTasksClient";
import { broadcastCommentsChanged } from "./org2CloudCommentsBus";
import type { CloudSessionComment } from "./org2CloudCommentsClient";
import { isOrg2SyncErrorCode, listOrgSessions } from "./org2CloudSyncClient";
import type { CloudOrgSessions } from "./org2CloudSyncClient";

const log = createLogger("commentTaskRunner");

// ---------------------------------------------------------------------------
// Bounds (module constants — the server enforces its own wire limits)
// ---------------------------------------------------------------------------

/**
 * Registry `taskContext.excerpt` bound — one line of header-chip chrome,
 * same visual budget as the briefing's displayText excerpt.
 */
const TASK_CONTEXT_EXCERPT_MAX_CHARS = 80;

/**
 * Report/summary bound. The server allows `p_report_body` 1..4000 and
 * `result` ≤ 8000 SERIALIZED chars; the same summary string appears in both,
 * and JSON escaping can double a newline-heavy transcript excerpt — 3000
 * keeps the serialized result comfortably under the cap in the worst case.
 */
const REPORT_SUMMARY_MAX_CHARS = 3000;

/**
 * Consecutive failed heartbeat ticks (status probe or renewal, transient
 * network class) tolerated before the attempt is reported as lost. 5 ticks
 * ≈ 5 minutes — far inside the 900s lease, so a blip never kills a run, but
 * the loop can never outlive a machine that lost coordination for good.
 */
const MAX_CONSECUTIVE_TICK_FAILURES = 5;

/** Test hook (forkSession `__FORK_RELAY_INTERNALS` idiom). */
export const __COMMENT_TASK_RUNNER_INTERNALS = {
  TASK_CONTEXT_EXCERPT_MAX_CHARS,
  REPORT_SUMMARY_MAX_CHARS,
  MAX_CONSECUTIVE_TICK_FAILURES,
};

// ---------------------------------------------------------------------------
// Deps seam (design §5 "runner with injected deps")
// ---------------------------------------------------------------------------

/**
 * Workspace pre-flight decision (design §4 step 3). Asked ONLY when
 * `resolveForkWorkspacePath` found no local checkout:
 * - `{proceed: false}` — abort; the claim is released, nothing ran.
 * - `{proceed: true, workspaceRepoPath}` — the user picked a folder; it is
 *   passed to the fork verbatim.
 * - `{proceed: true}` (no path) — run WITHOUT a workspace; the fork gets an
 *   EXPLICIT `workspaceRepoPath: undefined` key (key-presence semantics).
 */
export type CommentTaskWorkspaceChoice =
  | { proceed: false }
  | { proceed: true; workspaceRepoPath?: string };

/**
 * Cooperative mid-run cancel (design §4 "Cancel", lease holder only). The
 * UI's cancel callback (a) interrupts the local agent turn itself via
 * `SessionService.interrupt` — the forked session stays a normal local
 * session — and (b) flips this handle. The runner observes it on its next
 * heartbeat tick (triggered IMMEDIATELY through `subscribe`, not after a
 * full 60s interval), RELEASES the claim — never completes, so no report
 * is posted and the task returns to `open` — and resolves the advisory
 * `cancelled` outcome. The leaseToken never leaves the runner: cancel is a
 * signal INTO the run scope, which is why this lives here and not in UI
 * state. Cancellation is only observable while the heartbeat loop is live;
 * the pre-loop phases are sub-second RPC hops except the workspace
 * pre-flight, which has its own decline path.
 */
export interface CommentTaskCancelHandle {
  readonly cancelled: boolean;
  /** Idempotent request; safe to call from any UI callback. */
  cancel: () => void;
  /** Runner-internal: fires the instant cancel is requested. */
  subscribe: (listener: () => void) => () => void;
}

export function createCommentTaskCancelHandle(): CommentTaskCancelHandle {
  let cancelled = false;
  const listeners = new Set<() => void>();
  return {
    get cancelled() {
      return cancelled;
    },
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          // A cancel listener must never break the cancel itself.
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** UI-facing progress. Never carries coordination credentials. */
export interface CommentTaskRunProgress {
  phase:
    | "claiming"
    | "resolving_replay"
    | "confirming_workspace"
    | "forking"
    | "starting"
    | "dispatching"
    | "running"
    | "reporting";
  /** Present once the local fork exists. */
  forkSessionId?: string;
  /** Present on running ticks when the local event store is readable. */
  eventCount?: number;
}

/**
 * Every side effect of a run, injectable for fetch-free tests. The five RPC
 * members reuse the client wrappers' exact signatures (first param is a
 * fresh JWT from `withFreshToken` — the wrappers never refresh).
 */
export interface CommentTaskRunnerDeps {
  /**
   * The `ensureFreshSession` + `commitRefreshedAuth` composition: returns a
   * fresh access token for ONE coordination write batch, throwing when no
   * usable cloud session exists. Called before every write — runs outlive
   * a single JWT.
   */
  withFreshToken: () => Promise<string>;
  claimCommentTask: typeof claimCommentTask;
  startCommentTask: typeof startCommentTask;
  heartbeatCommentTask: typeof heartbeatCommentTask;
  completeCommentTask: typeof completeCommentTask;
  releaseCommentTask: typeof releaseCommentTask;
  /** Remote-session resolution (replay availability + fork input). */
  listOrgSessions: (
    accessToken: string,
    orgId: string
  ) => Promise<CloudOrgSessions>;
  /** Advisory local-checkout probe; null triggers `confirmWorkspace`. */
  resolveForkWorkspacePath: (
    remoteSession: RemoteTeammateSessionMetadata
  ) => Promise<string | null>;
  /** Phase-4 dialog hook — see `CommentTaskWorkspaceChoice`. */
  confirmWorkspace: (
    remoteSession: RemoteTeammateSessionMetadata
  ) => Promise<CommentTaskWorkspaceChoice>;
  /** Segments-fetch client bound to one JWT (cloud backend adapter). */
  buildSessionFetchClient: (accessToken: string) => CloudSessionFetchClient;
  forkTeammateSession: (
    options: ForkTeammateSessionOptions
  ) => Promise<ForkSessionResult | null>;
  /**
   * Applies the run dialog's "share full replay" checkbox to the fork via
   * `withCloudSessionMode` (explicit per-session override — the privacy
   * ratchet is never widened silently). Called only when the run input
   * carries an explicit choice.
   */
  applyReplayShareChoice: (
    orgId: string,
    forkSessionId: string,
    shareFullReplay: boolean
  ) => void | Promise<void>;
  /**
   * Mirrors the SOURCE session's visibility axis onto the fork's
   * per-session settings (`withCloudSessionVisibility`). Called only when
   * the source row is 'restricted': the fork is auto-tagged to the cloud
   * org and pushes within a pass, and the access-MODE axis alone cannot
   * stop a restricted-derived title/lineage/backlink from surfacing
   * org-wide (visibility is its own ladder axis). A failure aborts the
   * attempt — visibility must fail CLOSED, never open.
   */
  mirrorSourceVisibility: (
    orgId: string,
    forkSessionId: string,
    visibility: CollabSessionVisibility
  ) => void | Promise<void>;
  /** THE one agent-drive turn (`SessionService.sendMessage`). */
  sendMessage: (params: {
    sessionId: string;
    content: string;
    displayText: string;
    model?: string;
    accountId?: string;
    mode?: string;
  }) => Promise<void>;
  /** Turn-terminal watcher (`SessionService.getStatus`). */
  getStatus: (sessionId: string) => Promise<{ status: string }>;
  /** Local event count for progress/result; undefined = unavailable. */
  countSessionEvents: (sessionId: string) => Promise<number | undefined>;
  /**
   * The agent's closing summary from the fork's transcript (the briefing
   * instructs the agent to end with one); undefined = fall back to a
   * generated line.
   */
  readRunSummary: (sessionId: string) => Promise<string | undefined>;
  resolveLocalWritableSessionId?: (sessionId: string) => string | null;
  runAddressRound?: (input: AddressRoundInput) => Promise<AddressRoundResult>;
  /** Insert the returned `agent_report` reply (Phase-4 atom wiring). */
  onReportComment: (comment: CloudSessionComment) => void;
  /** Optional UI progress listener; a throw here never affects the run. */
  onStateChange?: (progress: CommentTaskRunProgress) => void;
  /** Injectable timers (fake-timer tests + the CPU no-leak guarantee). */
  setInterval: (handler: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  now: () => number;
}

// ---------------------------------------------------------------------------
// Run input / outcome
// ---------------------------------------------------------------------------

export interface RunCommentTaskInput {
  orgId: string;
  task: CloudCommentTask;
  /** The thread being addressed (head = the task's anchor comment). */
  thread: { head: CloudSessionComment; replies: CloudSessionComment[] };
  /**
   * Run-dialog "share full replay of the agent run" choice. Omitted ⇒ the
   * runner leaves the access-ladder settings untouched (the tagged fork
   * then pushes at the metadata_only floor unless settings already allow
   * more).
   */
  shareFullReplay?: boolean;
  /** Runner-settings passthrough for the drive turn (CloudAgentRunnerCard). */
  agentOptions?: { model?: string; accountId?: string; mode?: string };
  /**
   * Optional cooperative cancel (the card's "Cancel" action, Phase 4).
   * Flipped during the heartbeat loop: the runner releases the claim (task
   * back to `open`, no report — coordination writes stop) and resolves
   * `{kind: 'cancelled'}` while the local fork lives on.
   */
  cancel?: CommentTaskCancelHandle;
}

/** Structured `result` written by complete (mirrored into `task.result`). */
export interface CommentTaskAttemptResult {
  ok: boolean;
  summary: string;
  forkSessionId?: string;
  eventCount?: number;
  durationMs: number;
  /** Failure class on `ok:false`; the server mirrors it into `errorCode`. */
  errorKind?: string;
}

/**
 * Every end state a run can reach, one card rendering each (design §4 UI).
 * `leaseToken` is structurally absent — outcomes are safe to hand to render
 * code.
 */
export type CommentTaskRunOutcome =
  /** Claim ORG2_CONFLICT: live holder or attempt cap. Nothing was held. */
  | { kind: "already_claimed" }
  /**
   * ORG2_RETENTION_EXPIRED (claim, or fork racing past the window):
   * retention-locked — Phase 4 renders the billing upgrade deep-link.
   */
  | { kind: "retention" }
  /**
   * Owner has published no replay segments. The claim was RELEASED (task
   * back to `open` server-side, claimable by anyone once segments land);
   * no report was posted — a LOCAL terminal outcome, not a task failure.
   */
  | { kind: "no_replay" }
  /**
   * The user declined the workspace pre-flight, or cancelled mid-run via
   * the cancel handle (interrupt + release). Claim released either way —
   * no report posted; `forkSessionId` present only for the mid-run case.
   */
  | { kind: "cancelled"; forkSessionId?: string }
  /**
   * Fenced out (start/heartbeat/complete ORG2_CONFLICT): another runner
   * holds the task now. Coordination writes stopped silently; the local
   * fork (when it exists) stays a normal session.
   */
  | { kind: "lease_lost"; forkSessionId?: string }
  /** Protocol-complete: the turn ran and the result was reported. */
  | {
      kind: "completed";
      /** The agent turn's verdict (false = terminal non-completed status). */
      ok: boolean;
      forkSessionId: string;
      summary: string;
      /** Present when the server inserted the agent report reply. */
      reportComment?: CloudSessionComment;
      /** 'quota' etc. — report skipped but the task still completed. */
      reportSkipped?: string;
    }
  /** This attempt broke (fork/dispatch/reporting). */
  | {
      kind: "failed";
      errorKind: string;
      message: string;
      forkSessionId?: string;
      /** true = complete(ok:false) + report reached the thread. */
      reported: boolean;
    };

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRetentionExpiredError(error: unknown): boolean {
  return (
    isOrg2TaskErrorCode(error, "ORG2_RETENTION_EXPIRED") ||
    isOrg2SyncErrorCode(error, "ORG2_RETENTION_EXPIRED")
  );
}

/** Collapsed one-line excerpt for the registry chip (display only). */
function taskContextExcerpt(body: string): string {
  const collapsed = body.replace(/\s+/g, " ").trim();
  return collapsed.length > TASK_CONTEXT_EXCERPT_MAX_CHARS
    ? `${collapsed.slice(0, TASK_CONTEXT_EXCERPT_MAX_CHARS)}…`
    : collapsed;
}

/** Same explicit truncation mark as the briefing/handoff bounds. */
function boundSummary(text: string): string {
  return text.length > REPORT_SUMMARY_MAX_CHARS
    ? `${text.slice(0, REPORT_SUMMARY_MAX_CHARS)}…`
    : text;
}

/**
 * Waiting-class statuses are PROGRESS, never terminal (design §4 step 7):
 * an agent asking a question keeps the lease alive; the human backstop is
 * resolve/reopen, not a premature failure report.
 */
function isWaitingStatus(status: string): boolean {
  return (
    status === "waiting_for_user" ||
    status === "waiting_for_input" ||
    status === "waiting_for_funds"
  );
}

// ---------------------------------------------------------------------------
// Coordination-write helpers (all failures classified, never thrown upward)
// ---------------------------------------------------------------------------

/**
 * Best-effort voluntary release. A failure is logged and swallowed: the
 * lease lazily expires server-side, so the task always returns to
 * claimable — release is an optimization, never a correctness hinge.
 */
async function safeRelease(
  deps: CommentTaskRunnerDeps,
  orgId: string,
  taskId: string,
  leaseToken: string
): Promise<void> {
  try {
    const token = await deps.withFreshToken();
    await deps.releaseCommentTask(token, orgId, taskId, leaseToken);
  } catch (error) {
    log.warn(
      `comment task ${taskId}: release failed (lease will lazily expire): ${errorMessage(error)}`
    );
  }
}

type CompletionAttempt =
  | {
      status: "reported";
      reportComment?: CloudSessionComment;
      reportSkipped?: string;
    }
  | { status: "lease_lost" }
  | { status: "failed"; message: string };

/** Terminal write, with ORG2_CONFLICT read as lease-lost (call-site rule). */
async function tryComplete(
  deps: CommentTaskRunnerDeps,
  params: {
    orgId: string;
    taskId: string;
    leaseToken: string;
    ok: boolean;
    result: CommentTaskAttemptResult;
    reportBody?: string;
  }
): Promise<CompletionAttempt> {
  try {
    const token = await deps.withFreshToken();
    const completion = await deps.completeCommentTask(token, {
      orgId: params.orgId,
      taskId: params.taskId,
      leaseToken: params.leaseToken,
      ok: params.ok,
      result: params.result,
      reportBody: params.reportBody,
    });
    return {
      status: "reported",
      reportComment: completion.reportComment,
      reportSkipped: completion.reportSkipped,
    };
  } catch (error) {
    if (isOrg2TaskErrorCode(error, "ORG2_CONFLICT")) {
      return { status: "lease_lost" };
    }
    return { status: "failed", message: errorMessage(error) };
  }
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/**
 * Execute one attempt of a comment task on this machine (design §4 steps
 * 1-8 + failure paths). Resolves to a `CommentTaskRunOutcome` for every
 * PROTOCOL end state; it only rejects for infrastructure failures where
 * nothing is left held (claim never landed, or the claim was best-effort
 * released first) — callers surface those as a generic retryable error.
 */
export async function runCommentTask(
  input: RunCommentTaskInput,
  deps: CommentTaskRunnerDeps
): Promise<CommentTaskRunOutcome> {
  const { orgId, task, thread } = input;
  const localWritableSessionId =
    deps.resolveLocalWritableSessionId?.(task.sessionId) ?? null;
  if (localWritableSessionId !== null) {
    return runInPlaceCommentTask(
      { orgId, task, localSessionId: localWritableSessionId },
      deps
    );
  }
  const emit = (progress: CommentTaskRunProgress): void => {
    try {
      deps.onStateChange?.(progress);
    } catch (listenerError) {
      // A UI progress listener must never affect the protocol run.
      log.warn(
        `comment task ${task.id}: progress listener threw: ${errorMessage(listenerError)}`
      );
    }
  };

  // -- 1. Claim (design step 1) ---------------------------------------------
  emit({ phase: "claiming" });
  let leaseToken: string;
  try {
    const claimToken = await deps.withFreshToken();
    const claim = await deps.claimCommentTask(claimToken, orgId, task.id);
    // The fencing credential stays in THIS call scope (0002 invariant 1):
    // never stored, never logged, never surfaced through progress/outcomes.
    leaseToken = claim.leaseToken;
    broadcastCommentsChanged(orgId, task.sessionId);
  } catch (error) {
    if (isOrg2TaskErrorCode(error, "ORG2_CONFLICT")) {
      // Live holder or attempt cap — already being handled; nothing held.
      return { kind: "already_claimed" };
    }
    if (isRetentionExpiredError(error)) {
      // Retention-locked (free window aged out); Phase 4 deep-links billing.
      return { kind: "retention" };
    }
    throw error;
  }

  // -- 2. Resolve the remote session / replay availability (step 2) ---------
  emit({ phase: "resolving_replay" });
  let remoteSession: RemoteTeammateSessionMetadata | undefined;
  try {
    const listToken = await deps.withFreshToken();
    const listing = await deps.listOrgSessions(listToken, orgId);
    remoteSession = listing.sessions.find(
      (session) => session.sourceSessionId === task.sessionId
    );
  } catch (error) {
    await safeRelease(deps, orgId, task.id, leaseToken);
    throw error;
  }
  if (remoteSession === undefined || remoteSession.eventsEpoch === undefined) {
    // No published replay segments (or the row is not visible to us at
    // all): NOT attributable to this runner and it heals when the owner
    // pushes segments — release so ANY runner can claim later, post no
    // report, and end with the LOCAL `no_replay` outcome (the task FSM
    // stays `open`; only fork/dispatch failures AFTER this point are this
    // attempt's failure to report).
    await safeRelease(deps, orgId, task.id, leaseToken);
    return { kind: "no_replay" };
  }

  // -- 3. Workspace pre-flight (step 3; only when the resolver has nothing) --
  let workspaceOverride: { present: boolean; path?: string } = {
    present: false,
  };
  try {
    const advisoryPath = await deps.resolveForkWorkspacePath(remoteSession);
    if (advisoryPath === null) {
      emit({ phase: "confirming_workspace" });
      const choice = await deps.confirmWorkspace(remoteSession);
      if (!choice.proceed) {
        await safeRelease(deps, orgId, task.id, leaseToken);
        return { kind: "cancelled" };
      }
      // proceed with a picked folder (string) or explicitly without a
      // workspace (undefined) — both are a PRESENT key on the fork options.
      workspaceOverride = { present: true, path: choice.workspaceRepoPath };
    }
  } catch (error) {
    await safeRelease(deps, orgId, task.id, leaseToken);
    throw error;
  }

  // From here on the attempt is spent: failures complete(ok:false) with a
  // human-readable report instead of releasing.
  const startedAtMs = deps.now();

  const completeAsFailure = async (failure: {
    errorKind: string;
    error: unknown;
    humanIntro: string;
    forkSessionId?: string;
  }): Promise<CommentTaskRunOutcome> => {
    const message = errorMessage(failure.error);
    // Human-readable report naming the reason — not just the errorKind stamp.
    const reportBody = boundSummary(`${failure.humanIntro}: ${message}`);
    const result: CommentTaskAttemptResult = {
      ok: false,
      summary: reportBody,
      ...(failure.forkSessionId !== undefined
        ? { forkSessionId: failure.forkSessionId }
        : {}),
      durationMs: deps.now() - startedAtMs,
      errorKind: failure.errorKind,
    };
    const completion = await tryComplete(deps, {
      orgId,
      taskId: task.id,
      leaseToken,
      ok: false,
      result,
      reportBody,
    });
    if (completion.status === "lease_lost") {
      return { kind: "lease_lost", forkSessionId: failure.forkSessionId };
    }
    if (failure.errorKind === "retention") {
      // Keep the distinct retention end state (upgrade deep-link) even when
      // the window aged out between claim and fork.
      return { kind: "retention" };
    }
    return {
      kind: "failed",
      errorKind: failure.errorKind,
      message,
      ...(failure.forkSessionId !== undefined
        ? { forkSessionId: failure.forkSessionId }
        : {}),
      reported: completion.status === "reported",
    };
  };

  // -- 4. Fork + registry taskContext (step 4) --------------------------------
  emit({ phase: "forking" });
  let forkSessionId: string;
  try {
    const forkToken = await deps.withFreshToken();
    const taskContext: ForkTaskContext = {
      orgId,
      sourceSessionId: task.sessionId,
      commentId: task.commentId,
      taskId: task.id,
      excerpt: taskContextExcerpt(thread.head.body),
    };
    const forkResult = await deps.forkTeammateSession({
      client: deps.buildSessionFetchClient(forkToken),
      profile: CLOUD_SESSION_FETCH_PROFILE,
      orgId,
      remoteSession,
      taskContext,
      // KEY-PRESENCE passthrough: no dialog ⇒ no key (fork resolves the
      // local checkout itself); dialog ⇒ present key, whose undefined value
      // is the explicit "run without workspace" choice.
      ...(workspaceOverride.present
        ? { workspaceRepoPath: workspaceOverride.path }
        : {}),
    });
    if (forkResult === null) {
      // eventsEpoch promised segments but the fetch found none — an
      // unpublish race. The claim is spent; report like any fork failure.
      throw new Error("no published replay segments at fork time");
    }
    forkSessionId = forkResult.localSessionId;
  } catch (error) {
    return completeAsFailure({
      errorKind: isRetentionExpiredError(error) ? "retention" : "fork_failed",
      error,
      humanIntro:
        "Agent run failed before it could start — forking the commented session failed",
    });
  }

  // -- 4b/5. Visibility mirror + share choice, then start (claimed → running)
  emit({ phase: "starting", forkSessionId });
  try {
    if (remoteSession.visibility === COLLAB_SESSION_VISIBILITY.RESTRICTED) {
      // The fork derives from a RESTRICTED session: mirror that visibility
      // onto the fork BEFORE the engine's next pass can push it (the fork
      // is org-auto-tagged and would otherwise upload at the 'org' default,
      // republishing restricted-derived metadata to every member). Applied
      // ahead of the share choice; a failure aborts the attempt below.
      await deps.mirrorSourceVisibility(
        orgId,
        forkSessionId,
        remoteSession.visibility
      );
    }
    if (input.shareFullReplay !== undefined) {
      // Explicit per-session override via withCloudSessionMode. Applied
      // BEFORE the first push can happen; a failure aborts the attempt —
      // silently ignoring an explicit opt-OUT would widen sharing beyond
      // what the user chose (privacy ratchet).
      await deps.applyReplayShareChoice(
        orgId,
        forkSessionId,
        input.shareFullReplay
      );
    }
    const startToken = await deps.withFreshToken();
    await deps.startCommentTask(
      startToken,
      orgId,
      task.id,
      leaseToken,
      forkSessionId
    );
    broadcastCommentsChanged(orgId, task.sessionId);
  } catch (error) {
    if (isOrg2TaskErrorCode(error, "ORG2_CONFLICT")) {
      // Lease lost between claim and start (expiry + steal): stop silently;
      // the fork stays a perfectly good local session.
      return { kind: "lease_lost", forkSessionId };
    }
    return completeAsFailure({
      errorKind: "dispatch_failed",
      error,
      humanIntro: "Agent run failed before the agent turn started",
      forkSessionId,
    });
  }

  // -- 6. ONE briefing turn (step 6; content/displayText separation) ---------
  emit({ phase: "dispatching", forkSessionId });
  try {
    const briefing = buildCommentTaskBriefing({
      thread,
      anchorEventId: thread.head.eventId,
      instruction: task.instruction,
      sourceOwnerDisplayName: remoteSession.ownerDisplayName,
    });
    // The one-shot fork-handoff digest wraps `content` inside SessionService
    // automatically (first send on a fork) — this module sends only the
    // thread side of the context.
    await deps.sendMessage({
      sessionId: forkSessionId,
      content: briefing.content,
      displayText: briefing.displayText,
      ...(input.agentOptions ?? {}),
    });
  } catch (error) {
    return completeAsFailure({
      errorKind: "dispatch_failed",
      error,
      humanIntro: "Agent run failed to dispatch the briefing turn",
      forkSessionId,
    });
  }

  // -- 7/8. Heartbeat loop until turn-terminal (steps 7-8) --------------------
  let intervalHandle: unknown = null;
  const clearHeartbeat = (): void => {
    if (intervalHandle !== null) {
      deps.clearInterval(intervalHandle);
      intervalHandle = null;
    }
  };

  try {
    return await new Promise<CommentTaskRunOutcome>((resolve) => {
      let finished = false;
      let tickInFlight = false;
      let consecutiveTickFailures = 0;
      let unsubscribeCancel: () => void = () => {};

      const finish = (outcome: CommentTaskRunOutcome): void => {
        if (finished) return;
        finished = true;
        unsubscribeCancel();
        clearHeartbeat();
        resolve(outcome);
      };

      /** Transient tick failure; the cap turns it into a reported loss. */
      const failTick = async (error: unknown): Promise<void> => {
        consecutiveTickFailures += 1;
        log.warn(
          `comment task ${task.id}: heartbeat tick failed (${consecutiveTickFailures}/${MAX_CONSECUTIVE_TICK_FAILURES}): ${errorMessage(error)}`
        );
        if (consecutiveTickFailures < MAX_CONSECUTIVE_TICK_FAILURES) return;
        clearHeartbeat();
        finish(
          await completeAsFailure({
            errorKind: "coordination_lost",
            error,
            humanIntro:
              "Agent run lost coordination with the cloud while executing",
            forkSessionId,
          })
        );
      };

      const tick = async (): Promise<void> => {
        if (finished || tickInFlight) return;
        tickInFlight = true;
        try {
          if (input.cancel?.cancelled) {
            // Advisory-cancel semantics (design §4): stop coordination
            // writes and RELEASE — never complete — so the task returns to
            // `open` with no report while the local fork keeps living as a
            // normal session (the UI interrupts the local turn itself).
            clearHeartbeat();
            await safeRelease(deps, orgId, task.id, leaseToken);
            finish({ kind: "cancelled", forkSessionId });
            return;
          }
          let status: string;
          try {
            status = (await deps.getStatus(forkSessionId)).status;
          } catch (error) {
            await failTick(error);
            return;
          }
          const eventCount = await deps
            .countSessionEvents(forkSessionId)
            .catch(() => undefined);

          if (!TERMINAL_STATUSES.has(status)) {
            // Includes the waiting statuses: an agent question is PROGRESS,
            // never terminal (design step 7).
            emit({ phase: "running", forkSessionId, eventCount });
            try {
              const heartbeatToken = await deps.withFreshToken();
              await deps.heartbeatCommentTask(heartbeatToken, {
                orgId,
                taskId: task.id,
                leaseToken,
                // Bounded task-row progress — never a comment write.
                progress: {
                  phase: isWaitingStatus(status)
                    ? "waiting_for_input"
                    : "running",
                  ...(eventCount !== undefined ? { eventCount } : {}),
                },
              });
              consecutiveTickFailures = 0;
            } catch (error) {
              if (isOrg2TaskErrorCode(error, "ORG2_CONFLICT")) {
                // Fenced out: another runner stole the expired lease. Stop
                // ALL coordination writes; the local run continues as a
                // normal session.
                finish({ kind: "lease_lost", forkSessionId });
                return;
              }
              await failTick(error);
            }
            return;
          }

          // ---- turn-terminal → complete + one report (step 8) --------------
          clearHeartbeat();
          emit({ phase: "reporting", forkSessionId, eventCount });
          const ok = status === "completed";
          const summarySource = await deps
            .readRunSummary(forkSessionId)
            .catch(() => undefined);
          const trimmedSummary = summarySource?.trim();
          const summary = boundSummary(
            trimmedSummary !== undefined && trimmedSummary.length > 0
              ? trimmedSummary
              : `Agent run ${ok ? "finished" : `ended with status '${status}'`} on the forked session${
                  eventCount !== undefined ? ` (${eventCount} events)` : ""
                }; no closing summary was found in the transcript.`
          );
          const result: CommentTaskAttemptResult = {
            ok,
            summary,
            forkSessionId,
            ...(eventCount !== undefined ? { eventCount } : {}),
            durationMs: deps.now() - startedAtMs,
            ...(ok ? {} : { errorKind: status }),
          };
          const completion = await tryComplete(deps, {
            orgId,
            taskId: task.id,
            leaseToken,
            ok,
            result,
            reportBody: summary,
          });
          if (completion.status === "lease_lost") {
            finish({ kind: "lease_lost", forkSessionId });
            return;
          }
          if (completion.status === "failed") {
            finish({
              kind: "failed",
              errorKind: "report_failed",
              message: completion.message,
              forkSessionId,
              reported: false,
            });
            return;
          }
          if (completion.reportComment !== undefined) {
            try {
              deps.onReportComment(completion.reportComment);
            } catch (insertError) {
              // The report reached the server; a local insert failure only
              // delays visibility until the next 30s comments refetch.
              log.warn(
                `comment task ${task.id}: local report insert failed: ${errorMessage(insertError)}`
              );
            }
          }
          finish({
            kind: "completed",
            ok,
            forkSessionId,
            summary,
            ...(completion.reportComment !== undefined
              ? { reportComment: completion.reportComment }
              : {}),
            ...(completion.reportSkipped !== undefined
              ? { reportSkipped: completion.reportSkipped }
              : {}),
          });
        } finally {
          tickInFlight = false;
        }
      };

      emit({ phase: "running", forkSessionId });
      // A cancel request must not wait out a full heartbeat interval: the
      // subscription fires an immediate tick, whose first check releases.
      unsubscribeCancel =
        input.cancel?.subscribe(() => {
          void tick();
        }) ?? unsubscribeCancel;
      intervalHandle = deps.setInterval(() => {
        void tick();
      }, CLOUD_TASK_HEARTBEAT_MS);
      if (input.cancel?.cancelled) {
        // Cancelled before the loop went live — observe it immediately.
        void tick();
      }
    });
  } finally {
    // CPU rule: no interval survives the run, even on an unexpected throw.
    clearHeartbeat();
  }
}

// ---------------------------------------------------------------------------
// In-place run (owned writable session — no fork)
// ---------------------------------------------------------------------------

export interface RunInPlaceCommentTaskInput {
  orgId: string;
  task: CloudCommentTask;
  localSessionId: string;
  /**
   * The task's thread was already answered by the just-finished batch
   * round (the reply is live in the thread). Complete without running a
   * new round, reusing that reply as the report body.
   */
  priorRoundReply?: string;
}

export async function runInPlaceCommentTask(
  input: RunInPlaceCommentTaskInput,
  deps: CommentTaskRunnerDeps
): Promise<CommentTaskRunOutcome> {
  const { orgId, task, localSessionId } = input;
  const runRound = deps.runAddressRound;
  if (!runRound) {
    throw new Error("in-place comment task run requires runAddressRound");
  }
  const emit = (progress: CommentTaskRunProgress): void => {
    try {
      deps.onStateChange?.(progress);
    } catch (listenerError) {
      log.warn(
        `comment task ${task.id}: progress listener threw: ${errorMessage(listenerError)}`
      );
    }
  };

  emit({ phase: "claiming" });
  let leaseToken: string;
  try {
    const claimToken = await deps.withFreshToken();
    const claim = await deps.claimCommentTask(claimToken, orgId, task.id);
    leaseToken = claim.leaseToken;
    broadcastCommentsChanged(orgId, task.sessionId);
  } catch (error) {
    if (isOrg2TaskErrorCode(error, "ORG2_CONFLICT")) {
      return { kind: "already_claimed" };
    }
    if (isRetentionExpiredError(error)) {
      return { kind: "retention" };
    }
    throw error;
  }

  const startedAtMs = deps.now();

  const completeAsFailure = async (failure: {
    errorKind: string;
    error: unknown;
    humanIntro: string;
  }): Promise<CommentTaskRunOutcome> => {
    const message = errorMessage(failure.error);
    const reportBody = boundSummary(`${failure.humanIntro}: ${message}`);
    const completion = await tryComplete(deps, {
      orgId,
      taskId: task.id,
      leaseToken,
      ok: false,
      result: {
        ok: false,
        summary: reportBody,
        forkSessionId: localSessionId,
        durationMs: deps.now() - startedAtMs,
        errorKind: failure.errorKind,
      },
      reportBody,
    });
    if (completion.status === "lease_lost") {
      return { kind: "lease_lost", forkSessionId: localSessionId };
    }
    return {
      kind: "failed",
      errorKind: failure.errorKind,
      message,
      forkSessionId: localSessionId,
      reported: completion.status === "reported",
    };
  };

  emit({ phase: "starting", forkSessionId: localSessionId });
  try {
    const startToken = await deps.withFreshToken();
    await deps.startCommentTask(
      startToken,
      orgId,
      task.id,
      leaseToken,
      localSessionId
    );
    broadcastCommentsChanged(orgId, task.sessionId);
  } catch (error) {
    if (isOrg2TaskErrorCode(error, "ORG2_CONFLICT")) {
      return { kind: "lease_lost", forkSessionId: localSessionId };
    }
    return completeAsFailure({
      errorKind: "dispatch_failed",
      error,
      humanIntro: "In-place agent round failed before the agent turn started",
    });
  }

  let round: AddressRoundResult;
  let leaseLost = false;
  if (input.priorRoundReply !== undefined) {
    round = {
      status: "ran",
      threadCount: 1,
      replyCount: 1,
      summary: "",
      heldReply: input.priorRoundReply,
    };
  } else {
    emit({ phase: "running", forkSessionId: localSessionId });
    const heartbeatHandle = deps.setInterval(() => {
      void (async () => {
        if (leaseLost) return;
        const eventCount = await deps
          .countSessionEvents(localSessionId)
          .catch(() => undefined);
        try {
          const heartbeatToken = await deps.withFreshToken();
          await deps.heartbeatCommentTask(heartbeatToken, {
            orgId,
            taskId: task.id,
            leaseToken,
            progress: {
              phase: "running",
              ...(eventCount !== undefined ? { eventCount } : {}),
            },
          });
          emit({ phase: "running", forkSessionId: localSessionId, eventCount });
        } catch (error) {
          if (isOrg2TaskErrorCode(error, "ORG2_CONFLICT")) {
            leaseLost = true;
            return;
          }
          log.warn(
            `comment task ${task.id}: in-place heartbeat failed: ${errorMessage(error)}`
          );
        }
      })();
    }, CLOUD_TASK_HEARTBEAT_MS);

    try {
      round = await runRound({
        orgId,
        cloudSessionId: task.sessionId,
        localSessionId,
        // Dedupe: the task thread's parsed reply is HELD by the round and
        // delivered once, as the completion report reply below.
        holdReplyForCommentId: task.commentId,
      });
    } catch (error) {
      deps.clearInterval(heartbeatHandle);
      if (leaseLost) {
        return { kind: "lease_lost", forkSessionId: localSessionId };
      }
      return completeAsFailure({
        errorKind: "run_failed",
        error,
        humanIntro: "In-place agent round failed while executing",
      });
    }
    deps.clearInterval(heartbeatHandle);
  }
  if (leaseLost) {
    return { kind: "lease_lost", forkSessionId: localSessionId };
  }
  if (round.status === "skipped_active") {
    await safeRelease(deps, orgId, task.id, leaseToken);
    return { kind: "cancelled", forkSessionId: localSessionId };
  }

  emit({ phase: "reporting", forkSessionId: localSessionId });
  const eventCount = await deps
    .countSessionEvents(localSessionId)
    .catch(() => undefined);
  const summary = boundSummary(
    round.status === "ran"
      ? (round.heldReply ??
          (round.replyCount > 0
            ? `Addressed ${round.threadCount} comment thread(s) in place; posted ${round.replyCount} repl${round.replyCount === 1 ? "y" : "ies"} below.`
            : round.summary.trim().length > 0
              ? round.summary.trim()
              : `Addressed ${round.threadCount} comment thread(s) in place on the owning session; no closing summary was found in the transcript.`))
      : "No unresolved comment threads remained when the agent run started."
  );
  const completion = await tryComplete(deps, {
    orgId,
    taskId: task.id,
    leaseToken,
    ok: true,
    result: {
      ok: true,
      summary,
      forkSessionId: localSessionId,
      ...(eventCount !== undefined ? { eventCount } : {}),
      durationMs: deps.now() - startedAtMs,
    },
    ...(input.priorRoundReply !== undefined ? {} : { reportBody: summary }),
  });
  if (completion.status === "lease_lost") {
    return { kind: "lease_lost", forkSessionId: localSessionId };
  }
  if (completion.status === "failed") {
    return {
      kind: "failed",
      errorKind: "report_failed",
      message: completion.message,
      forkSessionId: localSessionId,
      reported: false,
    };
  }
  if (completion.reportComment !== undefined) {
    try {
      deps.onReportComment(completion.reportComment);
    } catch (insertError) {
      log.warn(
        `comment task ${task.id}: local report insert failed: ${errorMessage(insertError)}`
      );
    }
  }
  broadcastCommentsChanged(orgId, task.sessionId);
  return {
    kind: "completed",
    ok: true,
    forkSessionId: localSessionId,
    summary,
    ...(completion.reportComment !== undefined
      ? { reportComment: completion.reportComment }
      : {}),
    ...(completion.reportSkipped !== undefined
      ? { reportSkipped: completion.reportSkipped }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Owner-side auto-claim (@agent → task → in-place round on this machine)
// ---------------------------------------------------------------------------

const autoRunTaskIds = new Set<string>();

let addressRunRekickRegistered = false;

function ensureAddressRunRekick(): void {
  if (addressRunRekickRegistered) return;
  addressRunRekickRegistered = true;
  registerAddressRunFinishedListener(() => {
    kickCommentTaskRunner();
  });
}

export function kickCommentTaskRunner(): void {
  ensureAddressRunRekick();
  let store: ReturnType<typeof getInstrumentedStore>;
  try {
    store = getInstrumentedStore();
  } catch {
    return;
  }
  if (!store.get(org2CloudAuthAtom)) return;
  const tasksByOrg = store.get(org2CloudCommentTasksAtom);
  for (const [orgId, taskMap] of Object.entries(tasksByOrg)) {
    for (const task of Object.values(taskMap)) {
      if (task.state !== "open") continue;
      if (autoRunTaskIds.has(task.id)) continue;
      const deps = buildDefaultCommentTaskRunnerDeps({
        confirmWorkspace: async () => ({ proceed: false }),
        onReportComment: () => {},
      });
      const localSessionId =
        deps.resolveLocalWritableSessionId?.(task.sessionId) ?? null;
      if (localSessionId === null) continue;
      if (isAddressRunActive(localSessionId)) continue;
      autoRunTaskIds.add(task.id);
      const priorRoundReply = getLastRoundReply(localSessionId, task.commentId);
      void runInPlaceCommentTask(
        {
          orgId,
          task,
          localSessionId,
          ...(priorRoundReply !== undefined ? { priorRoundReply } : {}),
        },
        deps
      )
        .then((outcome) => {
          log.info(`auto in-place comment task ${task.id}: ${outcome.kind}`);
        })
        .catch((error) => {
          log.warn(
            `auto in-place comment task ${task.id} failed: ${errorMessage(error)}`
          );
        })
        .finally(() => {
          autoRunTaskIds.delete(task.id);
        });
    }
  }
}

// ---------------------------------------------------------------------------
// Default (real) deps
// ---------------------------------------------------------------------------

/** The human-decision hooks only the Phase-4 UI can supply. */
export interface CommentTaskRunnerUiHooks {
  confirmWorkspace: CommentTaskRunnerDeps["confirmWorkspace"];
  onReportComment: CommentTaskRunnerDeps["onReportComment"];
  onStateChange?: CommentTaskRunnerDeps["onStateChange"];
}

export { readRunSummaryFromEventStore } from "./addressCommentsRun";

/**
 * Wire the real side effects behind the deps seam. React-free — callable
 * from any dev harness; the UI adds only its dialog/insert/progress hooks.
 */
export function buildDefaultCommentTaskRunnerDeps(
  ui: CommentTaskRunnerUiHooks
): CommentTaskRunnerDeps {
  return {
    withFreshToken: async () => {
      const store = getInstrumentedStore();
      const current = store.get(org2CloudAuthAtom);
      if (!current) {
        throw new Error("org2 cloud sign-in required to run a comment task");
      }
      const fresh = await ensureFreshSession(current);
      if (!fresh) {
        throw new Error("org2 cloud session refresh failed");
      }
      // Compare-and-set — never resurrect a signed-out auth atom.
      commitRefreshedAuth(
        (updater) => store.set(org2CloudAuthAtom, updater),
        current,
        fresh
      );
      return fresh.accessToken;
    },
    claimCommentTask,
    startCommentTask,
    heartbeatCommentTask,
    completeCommentTask,
    releaseCommentTask,
    listOrgSessions,
    resolveForkWorkspacePath,
    confirmWorkspace: ui.confirmWorkspace,
    buildSessionFetchClient: buildCloudSessionFetchClient,
    forkTeammateSession,
    applyReplayShareChoice: (orgId, forkSessionId, shareFullReplay) => {
      const store = getInstrumentedStore();
      store.set(org2CloudAccessSettingsAtom, (previous) =>
        withCloudSessionMode(
          previous,
          orgId,
          forkSessionId,
          shareFullReplay
            ? COLLAB_SESSION_ACCESS_MODE.FULL_REPLAY
            : COLLAB_SESSION_ACCESS_MODE.METADATA_ONLY
        )
      );
    },
    mirrorSourceVisibility: (orgId, forkSessionId, visibility) => {
      const store = getInstrumentedStore();
      store.set(org2CloudAccessSettingsAtom, (previous) =>
        withCloudSessionVisibility(previous, orgId, forkSessionId, visibility)
      );
    },
    sendMessage: (params) => SessionService.sendMessage(params),
    getStatus: (sessionId) => SessionService.getStatus({ sessionId }),
    // Cheap SQLite metadata-row read: the heartbeat's eventCount is cosmetic
    // progress, so it must never pull the FULL growing transcript across the
    // IPC bridge once a minute (the terminal readRunSummary pays that read
    // exactly once). Lags ingestion by at most one write batch — fine.
    countSessionEvents: async (sessionId) =>
      (await getSessionMetadata(sessionId))?.eventCount,
    readRunSummary: readRunSummaryFromEventStore,
    resolveLocalWritableSessionId: (sessionId) => {
      const store = getInstrumentedStore();
      const local = store
        .get(sessionsAtom)
        .find((session) => session.session_id === sessionId);
      return local && !local.importedFrom ? sessionId : null;
    },
    runAddressRound: runAddressCommentsRound,
    onReportComment: ui.onReportComment,
    onStateChange: ui.onStateChange,
    setInterval: (handler, ms) => globalThis.setInterval(handler, ms),
    clearInterval: (handle) =>
      globalThis.clearInterval(
        handle as ReturnType<typeof globalThis.setInterval>
      ),
    now: () => Date.now(),
  };
}
