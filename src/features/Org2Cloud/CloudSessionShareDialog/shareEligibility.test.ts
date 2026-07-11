import { describe, expect, it } from "vitest";

import type { Org2CloudOrg } from "../org2CloudOrgsAtom";
import { getCloudShareOrgsForSession } from "./shareEligibility";

const ORGS: Org2CloudOrg[] = [
  { orgId: "org-a", name: "Alpha", role: "owner" },
  { orgId: "org-b", name: "Beta", role: "member" },
];

describe("getCloudShareOrgsForSession", () => {
  it("matches by resolved repo scope key", () => {
    const orgs = getCloudShareOrgsForSession(
      ORGS,
      { "org-a": ["github.com/acme/alpha"] },
      ["github.com/acme/alpha"]
    );
    expect(orgs.map((org) => org.orgId)).toEqual(["org-a"]);
  });

  it("matches when ANY of the checkout's remote keys hits a scope (fork + upstream)", () => {
    const orgs = getCloudShareOrgsForSession(
      ORGS,
      { "org-b": ["github.com/team/alpha"] },
      // origin = personal fork (primary), upstream = the team repo.
      ["github.com/me/alpha", "github.com/team/alpha"]
    );
    expect(orgs.map((org) => org.orgId)).toEqual(["org-b"]);
  });

  it("scope matching covers multiple orgs without duplicating", () => {
    const orgs = getCloudShareOrgsForSession(
      ORGS,
      {
        "org-a": ["github.com/acme/alpha"],
        "org-b": ["github.com/acme/alpha"],
      },
      ["github.com/acme/alpha"]
    );
    expect(orgs.map((org) => org.orgId)).toEqual(["org-a", "org-b"]);
  });

  it("unresolved (undefined) or absent scope keys match nothing", () => {
    expect(
      getCloudShareOrgsForSession(
        ORGS,
        { "org-a": ["github.com/acme/alpha"] },
        undefined
      )
    ).toEqual([]);
    expect(
      getCloudShareOrgsForSession(
        ORGS,
        { "org-a": ["github.com/acme/alpha"] },
        null
      )
    ).toEqual([]);
  });

  it("an org with no scopes is never shareable (scope is the hard boundary)", () => {
    const orgs = getCloudShareOrgsForSession(ORGS, {}, [
      "github.com/acme/alpha",
    ]);
    expect(orgs).toEqual([]);
  });
});
