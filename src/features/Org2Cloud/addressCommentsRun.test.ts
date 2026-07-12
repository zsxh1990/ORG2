import { describe, expect, it, vi } from "vitest";

import type { AddressableThread } from "./addressComments";
import type { ActiveAddressRun } from "./addressCommentsRun";
import {
  attachAnchorExcerpts,
  partitionAddressReplies,
  replyViaActiveAddressRun,
  seedActiveAddressRunForTest,
  selectFallbackReplies,
} from "./addressCommentsRun";
import type { CloudSessionComment } from "./org2CloudCommentsClient";

vi.mock("@src/engines/SessionCore/services/SessionService", () => ({
  SessionService: { sendMessage: vi.fn(), getStatus: vi.fn() },
}));
vi.mock("@src/engines/SessionCore/core/store/EventStoreProxy", () => ({
  eventStoreProxy: { getPersistedEvents: vi.fn(async () => []) },
}));

function thread(
  overrides: Partial<AddressableThread> & Pick<AddressableThread, "headId">
): AddressableThread {
  return {
    headAuthor: "Alice",
    headBody: `body of ${overrides.headId}`,
    replies: [],
    ...overrides,
  };
}

function comment(
  overrides: Partial<CloudSessionComment> & Pick<CloudSessionComment, "id">
): CloudSessionComment {
  return {
    authorUserId: "user-1",
    authorDisplayName: "Alice",
    body: `body of ${overrides.id}`,
    createdAt: "2026-07-11T09:00:00Z",
    ...overrides,
  };
}

describe("attachAnchorExcerpts", () => {
  it("copies the anchor event's display text onto anchored threads only", () => {
    const threads = [thread({ headId: "c-1" }), thread({ headId: "c-2" })];
    const comments = [
      comment({ id: "c-1", eventId: "evt-1" }),
      comment({ id: "c-2" }),
    ];
    const events = [
      { id: "evt-1", displayText: "The agent ran the migration here." },
      { id: "evt-2", displayText: "Unrelated turn." },
    ];

    const result = attachAnchorExcerpts(threads, comments, events);

    expect(result[0].anchorExcerpt).toBe("The agent ran the migration here.");
    expect(result[1].anchorExcerpt).toBeUndefined();
  });

  it("leaves threads untouched when the anchor event is missing or textless", () => {
    const threads = [thread({ headId: "c-1" }), thread({ headId: "c-2" })];
    const comments = [
      comment({ id: "c-1", eventId: "evt-gone" }),
      comment({ id: "c-2", eventId: "evt-blank" }),
    ];
    const events = [{ id: "evt-blank", displayText: "" }];

    const result = attachAnchorExcerpts(threads, comments, events);

    expect(result[0]).toEqual(threads[0]);
    expect(result[1]).toEqual(threads[1]);
  });

  it("never mutates its inputs", () => {
    const original = thread({ headId: "c-1" });
    const comments = [comment({ id: "c-1", eventId: "evt-1" })];
    const events = [{ id: "evt-1", displayText: "anchor text" }];

    const result = attachAnchorExcerpts([original], comments, events);

    expect(original.anchorExcerpt).toBeUndefined();
    expect(result[0]).not.toBe(original);
  });
});

describe("partitionAddressReplies", () => {
  const replies = [
    { commentId: "c-1", body: "reply one" },
    { commentId: "c-2", body: "reply two" },
  ];

  it("holds the task thread's reply and posts the rest", () => {
    const { toPost, heldReply } = partitionAddressReplies(replies, "c-1");
    expect(toPost).toEqual([{ commentId: "c-2", body: "reply two" }]);
    expect(heldReply).toBe("reply one");
  });

  it("posts everything when no hold is requested or nothing matches", () => {
    expect(partitionAddressReplies(replies, undefined)).toEqual({
      toPost: replies,
    });
    expect(partitionAddressReplies(replies, "c-none")).toEqual({
      toPost: replies,
    });
  });

  it("holds the fallback single reply when it targets the held thread", () => {
    const fallback = [{ commentId: "c-task", body: "whole-run summary" }];
    expect(partitionAddressReplies(fallback, "c-task")).toEqual({
      toPost: [],
      heldReply: "whole-run summary",
    });
  });
});

describe("attachAnchorExcerpts round numbers", () => {
  it("attaches the anchor round number and that round's user message", () => {
    const threads = [thread({ headId: "c-1" }), thread({ headId: "c-2" })];
    const comments = [
      comment({ id: "c-1", eventId: "evt-a2" }),
      comment({ id: "c-2", eventId: "evt-u2" }),
    ];
    const events = [
      { id: "evt-u1", displayText: "round one ask", source: "user" },
      { id: "evt-a1", displayText: "round one answer", source: "assistant" },
      { id: "evt-u2", displayText: "round two ask", source: "user" },
      { id: "evt-a2", displayText: "round two answer", source: "assistant" },
    ];

    const result = attachAnchorExcerpts(threads, comments, events);

    expect(result[0].anchorRoundNumber).toBe(2);
    expect(result[0].anchorExcerpt).toBe("round two ask");
    expect(result[1].anchorRoundNumber).toBe(2);
    expect(result[1].anchorExcerpt).toBe("round two ask");
  });

  it("keeps the plain excerpt when events carry no source", () => {
    const threads = [thread({ headId: "c-1" })];
    const comments = [comment({ id: "c-1", eventId: "evt-1" })];
    const events = [{ id: "evt-1", displayText: "anchor text" }];

    const result = attachAnchorExcerpts(threads, comments, events);

    expect(result[0].anchorExcerpt).toBe("anchor text");
    expect(result[0].anchorRoundNumber).toBeUndefined();
  });
});

describe("selectFallbackReplies", () => {
  const validIds = new Set(["c-1", "c-2"]);

  it("keeps parsed replies only for threads not already replied via tool", () => {
    const summary = [
      "### REPLY c-1",
      "parsed one",
      "### REPLY c-2",
      "parsed two",
    ].join("\n");
    const replied = new Map([["c-1", "tool reply"]]);
    expect(selectFallbackReplies(summary, validIds, replied, "c-1")).toEqual([
      { commentId: "c-2", body: "parsed two" },
    ]);
  });

  it("falls back to a single summary reply only when nothing was replied", () => {
    expect(
      selectFallbackReplies("plain summary", validIds, new Map(), "c-1")
    ).toEqual([{ commentId: "c-1", body: "plain summary" }]);
  });

  it("returns nothing when the tool already replied and no sections parse", () => {
    const replied = new Map([["c-1", "tool reply"]]);
    expect(
      selectFallbackReplies("plain summary", validIds, replied, "c-1")
    ).toEqual([]);
  });
});

describe("replyViaActiveAddressRun", () => {
  it("rejects empty bodies and unknown comment ids", async () => {
    expect((await replyViaActiveAddressRun("c-x", "   ")).success).toBe(false);
    const result = await replyViaActiveAddressRun("c-unknown", "hi");
    expect(result.success).toBe(false);
    expect(result.message).toContain("c-unknown");
  });

  it("records the held reply without posting and rejects duplicates", async () => {
    const run: ActiveAddressRun = {
      orgId: "org-1",
      cloudSessionId: "cs-1",
      localSessionId: "ls-1",
      validHeadIds: new Set(["c-hold"]),
      holdReplyForCommentId: "c-hold",
      replied: new Map<string, string>(),
    };
    const cleanup = seedActiveAddressRunForTest(run);
    try {
      const first = await replyViaActiveAddressRun("c-hold", " held body ");
      expect(first.success).toBe(true);
      expect(run.heldBody).toBe("held body");
      expect(run.replied.get("c-hold")).toBe("held body");

      const second = await replyViaActiveAddressRun("c-hold", "again");
      expect(second.success).toBe(false);
      expect(second.message).toContain("already");
    } finally {
      cleanup();
    }
  });
});
