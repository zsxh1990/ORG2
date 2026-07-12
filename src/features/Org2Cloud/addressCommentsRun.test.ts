import { describe, expect, it, vi } from "vitest";

import type { AddressableThread } from "./addressComments";
import {
  attachAnchorExcerpts,
  partitionAddressReplies,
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
