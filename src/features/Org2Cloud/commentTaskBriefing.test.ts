import { describe, expect, it } from "vitest";

import {
  BRIEFING_MAX_ITEMS,
  BRIEFING_MAX_ITEM_CHARS,
  buildCommentTaskBriefing,
} from "./commentTaskBriefing";
import type { CloudSessionComment } from "./org2CloudCommentsClient";

function comment(
  overrides: Partial<CloudSessionComment> & Pick<CloudSessionComment, "id">
): CloudSessionComment {
  return {
    authorUserId: "user-1",
    authorDisplayName: "Alice",
    body: `body of ${overrides.id}`,
    createdAt: "2026-07-07T10:00:00Z",
    ...overrides,
  };
}

const HEAD = comment({
  id: "c-head",
  body: "The agent used the wrong migration file here.",
});

describe("buildCommentTaskBriefing", () => {
  it("caps replies at BRIEFING_MAX_ITEMS keeping the newest, with an explicit omission marker", () => {
    const replies = Array.from({ length: BRIEFING_MAX_ITEMS + 5 }, (_, i) =>
      comment({
        id: `c-${String(i).padStart(3, "0")}`,
        body: `reply-${i}-body`,
        createdAt: `2026-07-07T10:${String(i % 60).padStart(2, "0")}:${String(
          Math.floor(i / 60)
        ).padStart(2, "0")}Z`,
      })
    );
    const { content } = buildCommentTaskBriefing({
      thread: { head: HEAD, replies },
    });

    expect(content).toContain("[5 earlier replies omitted]");
    // The 5 oldest replies fell off; the newest survived.
    expect(content).not.toContain("reply-0-body");
    expect(content).not.toContain("reply-4-body");
    expect(content).toContain("reply-5-body");
    expect(content).toContain(`reply-${BRIEFING_MAX_ITEMS + 4}-body`);
    expect(content.match(/\(reply, /g)).toHaveLength(BRIEFING_MAX_ITEMS);
  });

  it("truncates oversized bodies at BRIEFING_MAX_ITEM_CHARS with a visible mark", () => {
    const longBody = "x".repeat(BRIEFING_MAX_ITEM_CHARS + 50);
    const { content } = buildCommentTaskBriefing({
      thread: {
        head: comment({ id: "c-head", body: longBody }),
        replies: [comment({ id: "c-r1", body: longBody })],
      },
    });

    expect(content).not.toContain(longBody);
    expect(content).toContain(`${"x".repeat(BRIEFING_MAX_ITEM_CHARS)}…`);
    // Instruction rides the same per-item bound.
    const { content: withInstruction } = buildCommentTaskBriefing({
      thread: { head: HEAD, replies: [] },
      instruction: "y".repeat(BRIEFING_MAX_ITEM_CHARS + 1),
    });
    expect(withInstruction).toContain(
      `${"y".repeat(BRIEFING_MAX_ITEM_CHARS)}…`
    );
  });

  it("skips tombstoned replies entirely (they cost no cap slot)", () => {
    const replies = [
      comment({ id: "c-r1", body: "live one" }),
      comment({
        id: "c-r2",
        body: "",
        deletedAt: "2026-07-07T11:00:00Z",
      }),
      comment({ id: "c-r3", body: "live two" }),
    ];
    const { content } = buildCommentTaskBriefing({
      thread: { head: HEAD, replies },
    });

    expect(content).toContain("live one");
    expect(content).toContain("live two");
    expect(content.match(/\(reply, /g)).toHaveLength(2);
    expect(content).not.toContain("omitted");
  });

  it("renders a tombstoned head as deleted, never its masked body", () => {
    const { content, displayText } = buildCommentTaskBriefing({
      thread: {
        head: comment({
          id: "c-head",
          body: "",
          deletedAt: "2026-07-07T11:00:00Z",
        }),
        replies: [comment({ id: "c-r1", body: "still relevant" })],
      },
    });

    expect(content).toContain("[comment deleted]");
    expect(displayText).toBe('Addressing review comment: "(deleted comment)"');
  });

  it("includes the anchored-turn callout only when anchorEventId is present", () => {
    const anchored = buildCommentTaskBriefing({
      thread: { head: HEAD, replies: [] },
      anchorEventId: "evt-42",
    });
    expect(anchored.content).toContain(
      "pinned to turn/event evt-42 of the ORIGINAL session"
    );
    expect(anchored.content).toContain("same event ids exist in this fork");

    const unanchored = buildCommentTaskBriefing({
      thread: { head: HEAD, replies: [] },
    });
    expect(unanchored.content).not.toContain("pinned to turn/event");
  });

  it("orders replies deterministically by (createdAt, id) regardless of input order", () => {
    const replies = [
      comment({ id: "c-b", body: "second", createdAt: "2026-07-07T10:02:00Z" }),
      // Same timestamp as c-b: the id tiebreak puts c-a first.
      comment({ id: "c-a", body: "first", createdAt: "2026-07-07T10:02:00Z" }),
      comment({ id: "c-z", body: "zeroth", createdAt: "2026-07-07T10:01:00Z" }),
    ];
    const { content } = buildCommentTaskBriefing({
      thread: { head: HEAD, replies },
    });

    const positions = ["zeroth", "first", "second"].map((body) =>
      content.indexOf(body)
    );
    expect(positions.every((index) => index >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    // Input mutation guard: the caller's array order is untouched.
    expect(replies.map((reply) => reply.id)).toEqual(["c-b", "c-a", "c-z"]);
  });

  it("handles an empty thread: head, framing, and report instruction only", () => {
    const { content, displayText } = buildCommentTaskBriefing({
      thread: { head: HEAD, replies: [] },
      sourceOwnerDisplayName: "Bob",
    });

    expect(content).toContain("Bob's ORGII session");
    expect(content).toContain(HEAD.body);
    expect(content).not.toContain("(reply, ");
    expect(content).not.toContain("omitted");
    // Closing framing: the final summary becomes the thread report.
    expect(content).toContain("END your turn with a concise final summary");
    expect(content).toContain("posted back to the comment thread");
    expect(displayText).toBe(
      'Addressing review comment: "The agent used the wrong migration file here."'
    );
  });

  it("collapses and bounds the displayText excerpt to one short line", () => {
    const { displayText } = buildCommentTaskBriefing({
      thread: {
        head: comment({
          id: "c-head",
          body: `line one\nline two   ${"z".repeat(200)}`,
        }),
        replies: [],
      },
    });

    expect(displayText.startsWith('Addressing review comment: "')).toBe(true);
    expect(displayText).toContain("line one line two z");
    expect(displayText).not.toContain("\n");
    expect(displayText.endsWith('…"')).toBe(true);
    expect(displayText.length).toBeLessThan(120);
  });

  it("includes the instruction section only when a non-blank instruction exists", () => {
    const withInstruction = buildCommentTaskBriefing({
      thread: { head: HEAD, replies: [] },
      instruction: "Focus on the SQL file only.",
    });
    expect(withInstruction.content).toContain(
      "## Additional instruction from the task creator"
    );
    expect(withInstruction.content).toContain("Focus on the SQL file only.");

    for (const instruction of [undefined, "   "]) {
      const { content } = buildCommentTaskBriefing({
        thread: { head: HEAD, replies: [] },
        instruction,
      });
      expect(content).not.toContain("Additional instruction");
    }
  });
});
