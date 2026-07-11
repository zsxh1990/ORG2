import { describe, expect, it } from "vitest";

import { viewersForSession } from "./org2CloudPresenceAtom";

const PRESENCE = {
  "org-1": {
    "user-a": {
      userId: "user-a",
      displayName: "Ada",
      viewingSessionId: "s-1",
    },
    "user-b": {
      userId: "user-b",
      displayName: "Bea",
      viewingSessionId: "s-1",
    },
    "user-c": {
      userId: "user-c",
      displayName: "Cy",
      viewingSessionId: null,
    },
  },
};

describe("viewersForSession", () => {
  it("returns other users viewing the session, excluding self", () => {
    const viewers = viewersForSession(PRESENCE, "org-1", "s-1", "user-a");
    expect(viewers.map((viewer) => viewer.userId)).toEqual(["user-b"]);
  });

  it("returns empty for unknown orgs and non-viewed sessions", () => {
    expect(viewersForSession(PRESENCE, "org-2", "s-1", null)).toEqual([]);
    expect(viewersForSession(PRESENCE, "org-1", "s-9", null)).toEqual([]);
  });

  it("keeps everyone when self is not in the org (null self)", () => {
    const viewers = viewersForSession(PRESENCE, "org-1", "s-1", null);
    expect(viewers).toHaveLength(2);
  });
});
