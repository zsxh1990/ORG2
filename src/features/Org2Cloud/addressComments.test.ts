import { describe, expect, it } from "vitest";

import {
  buildAddressCommentsBriefing,
  collectAddressableThreads,
  parseAddressReplies,
} from "./addressComments";
import type { CloudSessionComment } from "./org2CloudCommentsClient";

function comment(
  overrides: Partial<CloudSessionComment> & { id: string }
): CloudSessionComment {
  return {
    sessionId: "s-1",
    authorUserId: "u-1",
    authorDisplayName: "Ada",
    body: "body",
    createdAt: "2026-07-11T00:00:00Z",
    ...overrides,
  } as CloudSessionComment;
}

describe("collectAddressableThreads", () => {
  it("keeps only unresolved live thread heads with ordered live replies", () => {
    const threads = collectAddressableThreads([
      comment({ id: "head-1", body: "fix the null check" }),
      comment({
        id: "head-resolved",
        resolvedAt: "2026-07-11T01:00:00Z",
      }),
      comment({ id: "head-deleted", deletedAt: "2026-07-11T01:00:00Z" }),
      comment({
        id: "r2",
        parentId: "head-1",
        createdAt: "2026-07-11T02:00:00Z",
        body: "second",
      }),
      comment({
        id: "r1",
        parentId: "head-1",
        createdAt: "2026-07-11T01:00:00Z",
        body: "first",
      }),
      comment({
        id: "r-gone",
        parentId: "head-1",
        deletedAt: "2026-07-11T03:00:00Z",
      }),
    ]);
    expect(threads).toHaveLength(1);
    expect(threads[0].headId).toBe("head-1");
    expect(threads[0].replies.map((reply) => reply.body)).toEqual([
      "first",
      "second",
    ]);
  });
});

describe("buildAddressCommentsBriefing", () => {
  it("embeds ids and the REPLY contract for every thread", () => {
    const briefing = buildAddressCommentsBriefing([
      { headId: "c-1", headAuthor: "Ada", headBody: "do X", replies: [] },
      {
        headId: "c-2",
        headAuthor: "Bea",
        headBody: "do Y",
        replies: [{ author: "Cy", body: "agree" }],
        anchorExcerpt: "the round text",
      },
    ]);
    expect(briefing.content).toContain("id: c-1");
    expect(briefing.content).toContain("### REPLY c-1");
    expect(briefing.content).toContain("### REPLY c-2");
    expect(briefing.content).toContain("the round text");
    expect(briefing.displayText).toBe("Addressing 2 review comments");
  });
});

describe("parseAddressReplies", () => {
  const valid = new Set(["c-1", "c-2"]);

  it("extracts one body per known section and drops unknown ids", () => {
    const text = [
      "I addressed everything.",
      "### REPLY c-1",
      "Fixed the null check in foo.ts.",
      "### REPLY c-9",
      "ghost section",
      "### REPLY c-2",
      "Pushed back: the cast is intentional,",
      "see the comment above it.",
    ].join("\n");
    expect(parseAddressReplies(text, valid)).toEqual([
      { commentId: "c-1", body: "Fixed the null check in foo.ts." },
      {
        commentId: "c-2",
        body: "Pushed back: the cast is intentional,\nsee the comment above it.",
      },
    ]);
  });

  it("returns empty when the contract was ignored", () => {
    expect(parseAddressReplies("no sections here", valid)).toEqual([]);
  });
});
