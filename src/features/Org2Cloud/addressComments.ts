/**
 * "Address comments" (处理评论) — batch agent follow-up over every
 * unresolved comment thread of the CURRENT session, run IN PLACE as one
 * normal agent round (design decision 2026-07-11):
 *
 *   collect unresolved threads (grouped under their anchored rounds)
 *     → one briefing turn via SessionService.sendMessage on the OPEN
 *       writable session (inherits its model/account — no fork, no
 *       checkout picker, runner's key never leaves the machine)
 *     → the agent addresses each and ENDS the turn with one
 *       `### REPLY <commentId>` section per thread
 *     → we parse those sections post-turn and fan them out as individual
 *       comment replies through the gated RPC + realtime broadcast.
 *
 * Structured-output-parsed-post-turn (not a callable tool) is deliberate:
 * per-turn tool injection would require a Rust Tool + registration +
 * ActionBridge round-trip (see exploration 2026-07-11); this path is pure,
 * testable, and mirrors how the per-comment task runner already harvests
 * its report. Replies do not auto-resolve — resolve stays human-only.
 */
import type { CloudSessionComment } from "./org2CloudCommentsClient";

/** Server-side comment body cap (0014). */
const REPLY_MAX_CHARS = 4000;
/** Per-thread body excerpt cap inside the briefing. */
const BRIEFING_ITEM_MAX_CHARS = 1200;
/** Upper bound on threads per batch (briefing size discipline). */
export const ADDRESS_MAX_THREADS = 30;

export interface AddressableThread {
  /** Thread head comment id — the REPLY section key. */
  headId: string;
  headAuthor: string;
  headBody: string;
  replies: Array<{ author: string; body: string }>;
  /**
   * Excerpt of the anchored user message ("round" context), when the head
   * is turn-anchored and the event is present locally.
   */
  anchorExcerpt?: string;
}

/** Top-level, unresolved, non-tombstoned threads with their live replies. */
export function collectAddressableThreads(
  comments: readonly CloudSessionComment[]
): AddressableThread[] {
  const heads = comments.filter(
    (comment) => !comment.parentId && !comment.resolvedAt && !comment.deletedAt
  );
  return heads.slice(0, ADDRESS_MAX_THREADS).map((head) => ({
    headId: head.id,
    headAuthor: head.authorDisplayName ?? "",
    headBody: head.body,
    replies: comments
      .filter((reply) => reply.parentId === head.id && !reply.deletedAt)
      .sort((left, right) =>
        left.createdAt === right.createdAt
          ? left.id.localeCompare(right.id)
          : left.createdAt.localeCompare(right.createdAt)
      )
      .map((reply) => ({
        author: reply.authorDisplayName ?? "",
        body: reply.body,
      })),
  }));
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

export interface AddressCommentsBriefing {
  content: string;
  displayText: string;
}

/**
 * One briefing turn covering every unresolved thread. The REPLY-section
 * contract at the end is what `parseAddressReplies` consumes.
 */
export function buildAddressCommentsBriefing(
  threads: readonly AddressableThread[]
): AddressCommentsBriefing {
  const sections = threads.map((thread, index) => {
    const lines = [
      `### Comment ${index + 1} — id: ${thread.headId}`,
      ...(thread.anchorExcerpt
        ? [`(on the round: "${clip(thread.anchorExcerpt, 160)}")`]
        : []),
      `${thread.headAuthor || "Reviewer"}: ${clip(thread.headBody, BRIEFING_ITEM_MAX_CHARS)}`,
      ...thread.replies.map(
        (reply) =>
          `  ↳ ${reply.author || "Reply"}: ${clip(reply.body, BRIEFING_ITEM_MAX_CHARS)}`
      ),
    ];
    return lines.join("\n");
  });

  const content = [
    "Teammates left review comments on this session. Address every comment below: make the requested changes in this workspace where applicable, or explain your reasoning where you disagree.",
    "",
    "## Review comments",
    sections.join("\n\n"),
    "",
    "## How to finish",
    "After addressing everything, END your turn with one reply section per comment, in exactly this format (these are parsed and posted as replies to each comment thread):",
    "",
    ...threads.map((thread) => `### REPLY ${thread.headId}\n<your reply>`),
    "",
    "Each reply must be self-contained: what you changed (files/commands) or why you pushed back. Do not add anything after the last reply section.",
  ].join("\n");

  const displayText = `Addressing ${threads.length} review comment${threads.length === 1 ? "" : "s"}`;
  return { content, displayText };
}

/**
 * Extract `### REPLY <id>` sections from the final assistant message.
 * Unknown ids are dropped; bodies are clipped to the server cap. Returns
 * [] when the agent ignored the contract (caller falls back to a single
 * summary reply on the first thread).
 */
export function parseAddressReplies(
  text: string,
  validHeadIds: ReadonlySet<string>
): Array<{ commentId: string; body: string }> {
  const out: Array<{ commentId: string; body: string }> = [];
  const pattern = /^###\s+REPLY\s+(\S+)\s*$/gm;
  const matches = [...text.matchAll(pattern)];
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const commentId = match[1];
    if (!validHeadIds.has(commentId)) continue;
    const start = (match.index ?? 0) + match[0].length;
    const end =
      index + 1 < matches.length
        ? (matches[index + 1].index ?? text.length)
        : text.length;
    const body = text.slice(start, end).trim();
    if (body.length === 0) continue;
    out.push({ commentId, body: clip(body, REPLY_MAX_CHARS) });
  }
  return out;
}
