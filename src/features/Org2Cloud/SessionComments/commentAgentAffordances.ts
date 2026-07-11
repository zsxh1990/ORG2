/**
 * Pure predicates behind the thread-list / turn-chrome agent affordances
 * (agent-pickup design §4 UI items 2+3). Extracted for the same reason as
 * `commentTaskCardModel`: this repo's vitest is node-env `*.test.ts` only,
 * so every branch the JSX renders from lives here as data.
 */
import type {
  CloudCommentTask,
  CloudCommentTaskState,
} from "../org2CloudCommentTasksClient";
import type { CommentThread } from "../org2CloudSessionCommentsAtom";

/**
 * The composer sugar token (design §1): promotion is EXPLICIT — a literal
 * prefix over the same create RPC, never NL intent detection.
 */
export const AGENT_COMPOSER_PREFIX = "@agent ";

/**
 * Literal `@agent ` detection on the SUBMITTED body (composers trim before
 * submit): case-sensitive, anchored at index 0 (no leading-whitespace
 * tolerance — a trimmed body can't have any), and the trailing space is
 * part of the token, so "@agents please" and a bare "@agent" are ordinary
 * comments. The prefix must be followed by content: the comment posts
 * VERBATIM and an empty brief would promote a thread that says nothing.
 */
export function detectAgentPrefix(body: string): boolean {
  return (
    body.startsWith(AGENT_COMPOSER_PREFIX) &&
    body.slice(AGENT_COMPOSER_PREFIX.length).trim().length > 0
  );
}

/**
 * "Live" for the turn badge (design §4 item 3) = open/claimed/running.
 * Lease-expired claimed/running rows COUNT: their state is still live and
 * the task is one reclaim away from running — the badge advertises "an
 * agent is (to be) on this turn", not lease health.
 */
const LIVE_TASK_STATES: ReadonlySet<CloudCommentTaskState> = new Set([
  "open",
  "claimed",
  "running",
]);

export function isLiveTaskState(state: CloudCommentTaskState): boolean {
  return LIVE_TASK_STATES.has(state);
}

/**
 * TurnCommentChrome badge predicate: any of the turn's threads carries a
 * live task. Tasks key on the thread HEAD (UNIQUE `comment_id` — replies
 * are never promoted), so only `thread.top.id` is ever looked up.
 */
export function threadsHaveLiveAgentTask(
  threads: readonly CommentThread[],
  taskForThread: (commentId: string) => CloudCommentTask | undefined
): boolean {
  return threads.some((thread) => {
    const task = taskForThread(thread.top.id);
    return task !== undefined && isLiveTaskState(task.state);
  });
}

/**
 * Post-submit "Have an agent address this" gate (design §4 item 2). The
 * offer retires when a task exists for the comment (created here, via the
 * card's Assign, or discovered by a refetch) — AND when the comment itself
 * is no longer live: a tombstoned or fully-dropped head can't be promoted
 * (create would ORG2_NOT_FOUND), so a surviving offer would only invite
 * repeat failures. Returns the comment id to offer for, or null.
 */
export function resolvePendingAgentOffer(params: {
  offerCommentId: string | null;
  threads: readonly CommentThread[];
  canRunTasks: boolean;
  taskForThread: (commentId: string) => CloudCommentTask | undefined;
}): string | null {
  const { offerCommentId, threads, canRunTasks, taskForThread } = params;
  if (!offerCommentId || !canRunTasks) return null;
  const head = threads.find((thread) => thread.top.id === offerCommentId)?.top;
  if (!head || head.deletedAt) return null;
  if (taskForThread(offerCommentId) !== undefined) return null;
  return offerCommentId;
}
