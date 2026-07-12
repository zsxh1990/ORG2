/** "Address comments": briefing + reply-parsing helpers for the batch in-place agent round over unresolved threads. */
import type { CloudSessionComment } from "./org2CloudCommentsClient";

/** Server-side comment body cap. */
const REPLY_MAX_CHARS = 4000;
const BRIEFING_ITEM_MAX_CHARS = 1200;
export const ADDRESS_MAX_THREADS = 30;

export interface AddressableThread {
  headId: string;
  headAuthor: string;
  headBody: string;
  replies: Array<{ author: string; body: string }>;
  anchorExcerpt?: string;
  anchorRoundNumber?: number;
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

/** One briefing turn covering every unresolved thread; replies go through the reply_session_comment tool. */
export function buildAddressCommentsBriefing(
  threads: readonly AddressableThread[],
  instruction?: string
): string {
  const sections = threads.map((thread, index) => {
    const lines = [
      `### Comment ${index + 1} — id: ${thread.headId}`,
      ...(thread.anchorExcerpt
        ? [
            thread.anchorRoundNumber !== undefined
              ? `(anchored to round ${thread.anchorRoundNumber} of this session — user message: "${clip(thread.anchorExcerpt, 160)}". Inspect round ${thread.anchorRoundNumber}'s work earlier in this session's history for background.)`
              : `(on the round: "${clip(thread.anchorExcerpt, 160)}")`,
          ]
        : []),
      `${thread.headAuthor || "Reviewer"}: ${clip(thread.headBody, BRIEFING_ITEM_MAX_CHARS)}`,
      ...thread.replies.map(
        (reply) =>
          `  ↳ ${reply.author || "Reply"}: ${clip(reply.body, BRIEFING_ITEM_MAX_CHARS)}`
      ),
    ];
    return lines.join("\n");
  });

  const trimmedInstruction = instruction?.trim();
  return [
    "Teammates left review comments on this session. Address every comment below: make the requested changes in this workspace where applicable, or explain your reasoning where you disagree.",
    ...(trimmedInstruction
      ? [
          "",
          `Additional instructions from the requester: ${trimmedInstruction}`,
        ]
      : []),
    "",
    "## Review comments",
    sections.join("\n\n"),
    "",
    "## How to finish",
    "Reply to each comment by calling reply_session_comment(commentId, body) with the comment's id exactly as listed above. Each reply must be self-contained: what you changed (files/commands) or why you pushed back. After replying to all of them, end your turn with a brief summary.",
  ].join("\n");
}

/** Extract `### REPLY <id>` sections from the final assistant message. */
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
