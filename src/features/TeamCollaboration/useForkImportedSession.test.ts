import { describe, expect, it } from "vitest";

import type { Org2CloudOrg } from "@src/features/Org2Cloud/org2CloudOrgsAtom";
import { COLLAB_IDENTITY_KIND } from "@src/store/collaboration/types";
import type { RemoteTeammateSessionMetadata } from "@src/store/collaboration/types";

import {
  pickImportedRemoteSession,
  resolveImportedSessionForkBackend,
} from "./useForkImportedSession";

const IMPORTED_FROM = {
  orgId: "org-1",
  sourceSessionId: "remote-1",
  ownerMemberId: "m2",
};

function makeCloudOrg(overrides: Partial<Org2CloudOrg> = {}): Org2CloudOrg {
  return { orgId: "org-1", name: "Cloud Org", role: "member", ...overrides };
}

function makeRemote(
  overrides: Partial<RemoteTeammateSessionMetadata> = {}
): RemoteTeammateSessionMetadata {
  return {
    id: "org-1:m2:remote-1",
    orgId: "org-1",
    ownerMemberId: "m2",
    ownerUserId: "m2",
    ownerDisplayName: "Bob",
    ownerIdentityKind: COLLAB_IDENTITY_KIND.HUMAN,
    sourceSessionId: "remote-1",
    title: "Remote session",
    repoPath: "/repo/shared",
    eventsEpoch: 1,
    eventsFrozenSeq: 1,
    eventsCount: 4,
    eventsTailHash: "hash",
    ...overrides,
  };
}

describe("pickImportedRemoteSession", () => {
  it("matches on orgId + sourceSessionId", () => {
    const rows = [
      makeRemote({ orgId: "other-org", id: "other-org:m2:remote-1" }),
      makeRemote({ sourceSessionId: "remote-9", id: "org-1:m2:remote-9" }),
      makeRemote(),
    ];
    expect(pickImportedRemoteSession(rows, IMPORTED_FROM)).toBe(rows[2]);
  });

  it("skips tombstoned rows", () => {
    const rows = [makeRemote({ deletedAt: "2026-07-02T00:00:00.000Z" })];
    expect(pickImportedRemoteSession(rows, IMPORTED_FROM)).toBeUndefined();
  });
});

describe("resolveImportedSessionForkBackend", () => {
  it("resolves to cloud when the org id is a signed-in cloud org", () => {
    const resolution = resolveImportedSessionForkBackend(IMPORTED_FROM, [
      makeCloudOrg(),
    ]);
    expect(resolution).toEqual({ kind: "cloud", orgId: "org-1" });
  });

  it("is 'generic' when no signed-in cloud org matches (left org / signed out)", () => {
    expect(resolveImportedSessionForkBackend(IMPORTED_FROM, [])).toEqual({
      kind: "unavailable",
      errorKind: "generic",
    });
    expect(
      resolveImportedSessionForkBackend(IMPORTED_FROM, [
        makeCloudOrg({ orgId: "cloud-other" }),
      ])
    ).toEqual({ kind: "unavailable", errorKind: "generic" });
  });
});
