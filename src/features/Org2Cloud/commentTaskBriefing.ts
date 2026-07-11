/**
 * Pure briefing builder for the comment-task runner (agent-pickup design §4
 * step 6). Turns a comment thread into the ONE `SessionService.sendMessage`
 * turn that drives the fix: `content` is what the agent reads (thread digest
 * + anchored-turn callout + "report back" framing), `displayText` is the
 * short human line the transcript shows — the same content/displayText
 * separation the fork handoff uses. SessionService wraps `content` with the
 * one-shot inherited-events digest automatically on the fork's first send,
 * so this module carries only the THREAD side of the context.
 *
 * Pure functions ONLY — no IO, no jotai, no fetch. The runner owns every
 * piece of coordination state (lease token included); nothing here may ever
 * receive or log one.
 */
import type { CloudSessionComment } from "./org2CloudCommentsClient";

// Bounds mirror the fork-handoff digest discipline (forkSession.ts
// MAX_HANDOFF_ITEMS = 80 / MAX_ITEM_TEXT_LENGTH = 1200): deterministic caps,
// newest items win, truncation marked in-band. Threads are far shorter than
// transcripts (flat threading, 500-comment cap per session), so the item cap
// is half the handoff's; the per-item bound matches it exactly (a comment
// body caps at 4000 server-side — 1200 keeps the briefing one digestible
// turn even at the item cap).
export const BRIEFING_MAX_ITEMS = 40;
export const BRIEFING_MAX_ITEM_CHARS = 1200;

/** displayText excerpt bound — one line of transcript chrome, not a digest. */
const DISPLAY_EXCERPT_MAX_CHARS = 80;

/** Tombstone check: soft-deleted comments never reach the agent. */
function isLive(comment: CloudSessionComment): boolean {
  return comment.deletedAt === undefined;
}

/** profiles LEFT JOIN — a missing profile yields no display name. */
function authorLabel(comment: CloudSessionComment): string {
  return comment.authorDisplayName ?? "unknown member";
}

/** Same explicit truncation mark as the handoff's `truncateText`. */
function truncateItem(text: string): string {
  return text.length > BRIEFING_MAX_ITEM_CHARS
    ? `${text.slice(0, BRIEFING_MAX_ITEM_CHARS)}…`
    : text;
}

/**
 * Deterministic thread order: `(createdAt, id)` ascending — the id tiebreak
 * keeps same-timestamp replies stable regardless of listing order.
 */
function byCreatedAtThenId(
  left: CloudSessionComment,
  right: CloudSessionComment
): number {
  const byTime = left.createdAt.localeCompare(right.createdAt);
  return byTime !== 0 ? byTime : left.id.localeCompare(right.id);
}

function threadItem(comment: CloudSessionComment, role: string): string {
  return [
    `${authorLabel(comment)} (${role}, ${comment.createdAt}):`,
    truncateItem(comment.body),
  ].join("\n");
}

export interface CommentTaskBriefingInput {
  thread: {
    head: CloudSessionComment;
    /** Full reply list; tombstones and overflow are filtered here. */
    replies: CloudSessionComment[];
  };
  /**
   * `head.eventId` — event ids are fork-stable (agent-pickup design §2,
   * `rewriteEventsForImportedSnapshot`), so the callout can point the agent
   * at the SAME turn inside its fork.
   */
  anchorEventId?: string;
  /** `task.instruction` — the creator's optional extra brief. */
  instruction?: string;
  /** Original session owner, for the takeover framing line. */
  sourceOwnerDisplayName?: string;
}

export interface CommentTaskBriefing {
  /** Wire content for the LLM (the fork-handoff digest wraps it). */
  content: string;
  /** Transcript label — the human-visible one-liner. */
  displayText: string;
}

/**
 * Assembles the single briefing turn from a comment thread: head + live
 * replies in `(createdAt, id)` order with author attribution, the
 * anchored-turn callout when the thread is pinned to an event, the creator's
 * optional instruction, and the closing framing that makes the agent END
 * with a self-contained summary (the runner posts that summary back to the
 * thread as the attempt's report).
 */
export function buildCommentTaskBriefing(
  input: CommentTaskBriefingInput
): CommentTaskBriefing {
  const { thread, anchorEventId, instruction, sourceOwnerDisplayName } = input;
  const { head } = thread;

  // Tombstones are skipped BEFORE the cap so a deleted reply never costs a
  // live one its slot; newest replies win the cap (the sharpest steer in a
  // reopen loop is the latest reply — same recency rule as the handoff).
  const liveReplies = thread.replies.filter(isLive).sort(byCreatedAtThenId);
  const keptReplies = liveReplies.slice(-BRIEFING_MAX_ITEMS);
  const omittedCount = liveReplies.length - keptReplies.length;

  const headItem = isLive(head)
    ? threadItem(head, "thread head")
    : `${authorLabel(head)} (thread head, ${head.createdAt}):\n[comment deleted]`;

  const lines: string[] = [
    `You are addressing a review comment thread that a teammate left on ${
      sourceOwnerDisplayName
        ? `${sourceOwnerDisplayName}'s`
        : "the original owner's"
    } ORGII session. This session is your fork of it, created so you can do the requested work here.`,
  ];
  if (anchorEventId !== undefined) {
    lines.push(
      `The thread is pinned to turn/event ${anchorEventId} of the ORIGINAL session — the same event ids exist in this fork, so you can locate the exact turn under discussion.`
    );
  }

  lines.push("", "## Comment thread", headItem);
  if (omittedCount > 0) {
    lines.push(
      "",
      `[${omittedCount} earlier ${omittedCount === 1 ? "reply" : "replies"} omitted]`
    );
  }
  for (const reply of keptReplies) {
    lines.push("", threadItem(reply, "reply"));
  }

  if (instruction !== undefined && instruction.trim().length > 0) {
    lines.push(
      "",
      "## Additional instruction from the task creator",
      truncateItem(instruction.trim())
    );
  }

  lines.push(
    "",
    "## What to do",
    "Address the thread above: investigate, make the changes in this fork's workspace, and run whatever verification applies.",
    "END your turn with a concise final summary of what you did and what you found. That closing summary is posted back to the comment thread as your report, so make it self-contained and readable without this transcript."
  );

  const excerptSource =
    isLive(head) && head.body.trim().length > 0
      ? head.body
      : "(deleted comment)";
  const collapsed = excerptSource.replace(/\s+/g, " ").trim();
  const excerpt =
    collapsed.length > DISPLAY_EXCERPT_MAX_CHARS
      ? `${collapsed.slice(0, DISPLAY_EXCERPT_MAX_CHARS)}…`
      : collapsed;

  return {
    content: lines.join("\n"),
    displayText: `Addressing review comment: "${excerpt}"`,
  };
}
