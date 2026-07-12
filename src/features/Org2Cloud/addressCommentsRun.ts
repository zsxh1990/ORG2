/** React-free "address comments" round: one in-place agent turn on the owning local session over every unresolved thread; the agent replies per thread via the reply_session_comment tool, with transcript parsing as fallback. */
import { atom } from "jotai";

import { eventStoreProxy } from "@src/engines/SessionCore/core/store/EventStoreProxy";
import { SessionService } from "@src/engines/SessionCore/services/SessionService";
import { createLogger } from "@src/hooks/logger";
import { TERMINAL_STATUSES } from "@src/types/session/session";
import { getInstrumentedStore } from "@src/util/core/state/instrumentedStore";

import {
  type AddressableThread,
  buildAddressCommentsBriefing,
  collectAddressableThreads,
  parseAddressReplies,
} from "./addressComments";
import { commitRefreshedAuth, org2CloudAuthAtom } from "./org2CloudAuthAtom";
import { ensureFreshSession } from "./org2CloudClient";
import { broadcastCommentsChanged } from "./org2CloudCommentsBus";
import {
  type CloudSessionComment,
  addSessionComment,
  listSessionComments,
} from "./org2CloudCommentsClient";

const log = createLogger("addressCommentsRun");

const STATUS_POLL_INTERVAL_MS = 4000;
const RUN_DEADLINE_MS = 15 * 60_000;
const FALLBACK_REPLY_MAX_CHARS = 4000;

export const addressRunActiveAtom = atom<Record<string, boolean>>({});
addressRunActiveAtom.debugLabel = "addressRunActiveAtom";

export interface ActiveAddressRun {
  orgId: string;
  cloudSessionId: string;
  localSessionId: string;
  validHeadIds: ReadonlySet<string>;
  holdReplyForCommentId?: string;
  heldBody?: string;
  replied: Map<string, string>;
}

const activeAddressRuns = new Map<string, ActiveAddressRun>();

export function getActiveAddressRun(
  localSessionId: string
): ActiveAddressRun | undefined {
  return activeAddressRuns.get(localSessionId);
}

function findActiveAddressRunForComment(
  commentId: string
): ActiveAddressRun | undefined {
  for (const run of activeAddressRuns.values()) {
    if (run.validHeadIds.has(commentId)) return run;
  }
  return undefined;
}

export interface AddressReplyToolResult {
  success: boolean;
  message: string;
}

/** `session.replyComment` action backend — validates against the active run registry. */
export async function replyViaActiveAddressRun(
  commentId: string,
  body: string
): Promise<AddressReplyToolResult> {
  const trimmedBody = body.trim();
  if (trimmedBody.length === 0) {
    return { success: false, message: "Reply body must not be empty." };
  }
  const run = findActiveAddressRunForComment(commentId);
  if (!run) {
    return {
      success: false,
      message: `Unknown commentId "${commentId}". Only reply to comment ids listed in the current instructions, during the run that provided them.`,
    };
  }
  if (run.replied.has(commentId)) {
    return {
      success: false,
      message: `A reply was already posted to comment ${commentId} in this run. Do not reply to the same comment twice.`,
    };
  }
  if (commentId === run.holdReplyForCommentId) {
    run.heldBody = trimmedBody;
    run.replied.set(commentId, trimmedBody);
    return {
      success: true,
      message: "Reply recorded; it will be delivered as this task's report.",
    };
  }
  const accessToken = await freshAccessToken();
  await addSessionComment(accessToken, {
    orgId: run.orgId,
    sessionId: run.cloudSessionId,
    body: trimmedBody,
    parentId: commentId,
    kind: "agent_report",
  });
  run.replied.set(commentId, trimmedBody);
  broadcastCommentsChanged(run.orgId, run.cloudSessionId);
  return { success: true, message: `Reply posted to comment ${commentId}.` };
}

const lastRoundReplies = new Map<string, Map<string, string>>();

export function getLastRoundReply(
  localSessionId: string,
  commentId: string
): string | undefined {
  return lastRoundReplies.get(localSessionId)?.get(commentId);
}

type AddressRunFinishedListener = () => void;
const addressRunFinishedListeners = new Set<AddressRunFinishedListener>();

export function registerAddressRunFinishedListener(
  listener: AddressRunFinishedListener
): () => void {
  addressRunFinishedListeners.add(listener);
  return () => {
    addressRunFinishedListeners.delete(listener);
  };
}

function notifyAddressRunFinished(): void {
  for (const listener of [...addressRunFinishedListeners]) {
    try {
      listener();
    } catch (error) {
      log.warn(`address-run finished listener threw: ${String(error)}`);
    }
  }
}

export function isAddressRunActive(localSessionId: string): boolean {
  return Boolean(
    getInstrumentedStore().get(addressRunActiveAtom)[localSessionId]
  );
}

function setAddressRunActive(localSessionId: string, active: boolean): void {
  getInstrumentedStore().set(addressRunActiveAtom, (current) => {
    if (active) return { ...current, [localSessionId]: true };
    if (!(localSessionId in current)) return current;
    const { [localSessionId]: _removed, ...rest } = current;
    return rest;
  });
}

async function freshAccessToken(): Promise<string> {
  const store = getInstrumentedStore();
  const current = store.get(org2CloudAuthAtom);
  if (!current) {
    throw new Error("org2 cloud sign-in required for an address-comments run");
  }
  const fresh = await ensureFreshSession(current);
  if (!fresh) {
    throw new Error("org2 cloud session refresh failed");
  }
  commitRefreshedAuth(
    (updater) => store.set(org2CloudAuthAtom, updater),
    current,
    fresh
  );
  return fresh.accessToken;
}

export interface AddressRoundEventLike {
  id: string;
  displayText?: string;
  source?: string;
}

export function attachAnchorExcerpts(
  threads: readonly AddressableThread[],
  comments: readonly CloudSessionComment[],
  events: readonly AddressRoundEventLike[]
): AddressableThread[] {
  const eventTextById = new Map<string, string>();
  const roundNumberByEventId = new Map<string, number>();
  const roundUserTextByNumber = new Map<number, string>();
  let roundNumber = 0;
  for (const event of events) {
    if (event.source === "user") {
      roundNumber += 1;
      if (event.displayText) {
        roundUserTextByNumber.set(roundNumber, event.displayText);
      }
    }
    if (roundNumber > 0) roundNumberByEventId.set(event.id, roundNumber);
    if (event.displayText) eventTextById.set(event.id, event.displayText);
  }
  const eventIdByCommentId = new Map<string, string>();
  for (const comment of comments) {
    if (comment.eventId) eventIdByCommentId.set(comment.id, comment.eventId);
  }
  return threads.map((thread) => {
    const eventId = eventIdByCommentId.get(thread.headId);
    if (!eventId) return thread;
    const anchorRoundNumber = roundNumberByEventId.get(eventId);
    const anchorExcerpt =
      (anchorRoundNumber !== undefined
        ? roundUserTextByNumber.get(anchorRoundNumber)
        : undefined) ?? eventTextById.get(eventId);
    if (anchorExcerpt === undefined) return thread;
    return {
      ...thread,
      anchorExcerpt,
      ...(anchorRoundNumber !== undefined ? { anchorRoundNumber } : {}),
    };
  });
}

export async function readRunSummaryFromEventStore(
  sessionId: string
): Promise<string | undefined> {
  const events = await eventStoreProxy.getPersistedEvents(sessionId);
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.source !== "assistant") continue;
    const actionType = event.actionType ?? "";
    if (
      actionType.includes("thinking") ||
      actionType.includes("reasoning") ||
      actionType.includes("tool")
    ) {
      continue;
    }
    const text = (event.displayText || "").trim();
    if (text.length > 0) return text;
  }
  return undefined;
}

export function partitionAddressReplies(
  replies: readonly { commentId: string; body: string }[],
  holdReplyForCommentId: string | undefined
): { toPost: { commentId: string; body: string }[]; heldReply?: string } {
  const toPost = replies.filter(
    (reply) => reply.commentId !== holdReplyForCommentId
  );
  const held = replies.find(
    (reply) => reply.commentId === holdReplyForCommentId
  );
  return {
    toPost,
    ...(held !== undefined ? { heldReply: held.body } : {}),
  };
}

export function selectFallbackReplies(
  summary: string,
  validIds: ReadonlySet<string>,
  replied: ReadonlyMap<string, string>,
  firstHeadId: string
): Array<{ commentId: string; body: string }> {
  const parsed = parseAddressReplies(summary, validIds).filter(
    (reply) => !replied.has(reply.commentId)
  );
  if (parsed.length === 0 && replied.size === 0 && summary.length > 0) {
    return [
      {
        commentId: firstHeadId,
        body: summary.slice(0, FALLBACK_REPLY_MAX_CHARS),
      },
    ];
  }
  return parsed;
}

export function seedActiveAddressRunForTest(run: ActiveAddressRun): () => void {
  activeAddressRuns.set(run.localSessionId, run);
  return () => {
    activeAddressRuns.delete(run.localSessionId);
  };
}

export interface AddressRoundInput {
  orgId: string;
  cloudSessionId: string;
  localSessionId: string;
  /**
   * Thread head whose parsed reply is HELD instead of posted — the caller
   * (in-place task runner) delivers it as the task's completion report
   * reply, so the thread never receives the same content twice.
   */
  holdReplyForCommentId?: string;
  /** Restrict the round to these thread heads; omitted = all unresolved. */
  selectedHeadIds?: readonly string[];
  /** Extra requester instruction appended to the briefing. */
  instruction?: string;
}

export type AddressRoundResult =
  | { status: "skipped_active" }
  | { status: "no_threads" }
  | {
      status: "ran";
      threadCount: number;
      /** Replies actually POSTED (a held reply is not counted). */
      replyCount: number;
      summary: string;
      /** The held thread's parsed reply body, when one was produced. */
      heldReply?: string;
    };

export async function runAddressCommentsRound(
  input: AddressRoundInput
): Promise<AddressRoundResult> {
  const {
    orgId,
    cloudSessionId,
    localSessionId,
    holdReplyForCommentId,
    selectedHeadIds,
    instruction,
  } = input;
  if (isAddressRunActive(localSessionId)) return { status: "skipped_active" };
  setAddressRunActive(localSessionId, true);
  lastRoundReplies.delete(localSessionId);
  try {
    const listToken = await freshAccessToken();
    const { comments } = await listSessionComments(
      listToken,
      orgId,
      cloudSessionId
    );
    let threads = collectAddressableThreads(comments);
    if (selectedHeadIds !== undefined) {
      const selected = new Set(selectedHeadIds);
      threads = threads.filter((thread) => selected.has(thread.headId));
    }
    if (threads.length === 0) return { status: "no_threads" };
    const anchorEvents = await eventStoreProxy
      .getPersistedEvents(localSessionId)
      .catch(() => []);
    threads = attachAnchorExcerpts(threads, comments, anchorEvents);

    const validIds = new Set(threads.map((thread) => thread.headId));
    const run: ActiveAddressRun = {
      orgId,
      cloudSessionId,
      localSessionId,
      validHeadIds: validIds,
      ...(holdReplyForCommentId !== undefined ? { holdReplyForCommentId } : {}),
      replied: new Map(),
    };
    activeAddressRuns.set(localSessionId, run);

    const briefing = buildAddressCommentsBriefing(threads, instruction);
    await SessionService.sendMessage({
      sessionId: localSessionId,
      content: briefing,
    });
    const deadline = Date.now() + RUN_DEADLINE_MS;
    for (;;) {
      await new Promise((resolve) =>
        setTimeout(resolve, STATUS_POLL_INTERVAL_MS)
      );
      const { status } = await SessionService.getStatus({
        sessionId: localSessionId,
      });
      if (TERMINAL_STATUSES.has(String(status))) break;
      if (Date.now() > deadline) {
        throw new Error("address-comments run timed out");
      }
    }

    const summary = (await readRunSummaryFromEventStore(localSessionId)) ?? "";
    const parsedReplies = selectFallbackReplies(
      summary,
      validIds,
      run.replied,
      threads[0].headId
    );
    const { toPost, heldReply } = partitionAddressReplies(
      parsedReplies,
      holdReplyForCommentId
    );
    const toolPostedCount =
      run.replied.size - (run.heldBody !== undefined ? 1 : 0);
    for (const reply of toPost) {
      const replyToken = await freshAccessToken();
      await addSessionComment(replyToken, {
        orgId,
        sessionId: cloudSessionId,
        body: reply.body,
        parentId: reply.commentId,
        kind: "agent_report",
      });
      run.replied.set(reply.commentId, reply.body);
    }
    broadcastCommentsChanged(orgId, cloudSessionId);
    const effectiveHeldReply = run.heldBody ?? heldReply;
    const postedCount = toolPostedCount + toPost.length;
    const roundReplies = new Map(run.replied);
    if (
      holdReplyForCommentId !== undefined &&
      effectiveHeldReply !== undefined
    ) {
      roundReplies.set(holdReplyForCommentId, effectiveHeldReply);
    }
    lastRoundReplies.set(localSessionId, roundReplies);
    log.info(
      `address round on ${localSessionId}: ${threads.length} thread(s), ${postedCount} posted repl(ies)${effectiveHeldReply !== undefined ? ", 1 held" : ""}`
    );
    return {
      status: "ran",
      threadCount: threads.length,
      replyCount: postedCount,
      summary,
      ...(effectiveHeldReply !== undefined
        ? { heldReply: effectiveHeldReply }
        : {}),
    };
  } finally {
    activeAddressRuns.delete(localSessionId);
    setAddressRunActive(localSessionId, false);
    notifyAddressRunFinished();
  }
}
