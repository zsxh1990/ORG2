import { beforeEach, describe, expect, it } from "vitest";

import { createZodJsonStorage } from "@src/util/core/storage/zodStorage";

import {
  ORG2_CLOUD_AUTH_STORAGE_KEY,
  type Org2CloudAuthState,
  Org2CloudAuthStateSchema,
} from "./org2CloudAuthAtom";

const storage = createZodJsonStorage<Org2CloudAuthState | null>(
  Org2CloudAuthStateSchema.nullable()
);

const VALID_STATE: Org2CloudAuthState = {
  kind: "org2_cloud",
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "sb_publishable_x",
  userId: "user-1",
  accessToken: "at",
  refreshToken: "rt",
  expiresAt: 1751500000,
};

describe("org2CloudAuthAtom storage schema", () => {
  beforeEach(() => {
    localStorage.removeItem(ORG2_CLOUD_AUTH_STORAGE_KEY);
  });

  it("round-trips a valid auth state", () => {
    storage.setItem(ORG2_CLOUD_AUTH_STORAGE_KEY, VALID_STATE);
    expect(storage.getItem(ORG2_CLOUD_AUTH_STORAGE_KEY, null)).toEqual(
      VALID_STATE
    );
  });

  it("round-trips the signed-out null state", () => {
    storage.setItem(ORG2_CLOUD_AUTH_STORAGE_KEY, null);
    expect(storage.getItem(ORG2_CLOUD_AUTH_STORAGE_KEY, VALID_STATE)).toBe(
      null
    );
  });

  it("falls back to the initial value on unparseable JSON", () => {
    localStorage.setItem(ORG2_CLOUD_AUTH_STORAGE_KEY, "{not json");
    expect(storage.getItem(ORG2_CLOUD_AUTH_STORAGE_KEY, null)).toBeNull();
  });

  it("falls back to the initial value on schema-incompatible payloads", () => {
    localStorage.setItem(
      ORG2_CLOUD_AUTH_STORAGE_KEY,
      JSON.stringify({ ...VALID_STATE, expiresAt: "not-a-number" })
    );
    expect(storage.getItem(ORG2_CLOUD_AUTH_STORAGE_KEY, null)).toBeNull();

    localStorage.setItem(
      ORG2_CLOUD_AUTH_STORAGE_KEY,
      JSON.stringify({ ...VALID_STATE, kind: "something_else" })
    );
    expect(storage.getItem(ORG2_CLOUD_AUTH_STORAGE_KEY, null)).toBeNull();
  });

  it("accepts a state with an optional profile", () => {
    const withProfile: Org2CloudAuthState = {
      ...VALID_STATE,
      profile: { displayName: "Vince", primaryEmail: "v@example.com" },
    };
    storage.setItem(ORG2_CLOUD_AUTH_STORAGE_KEY, withProfile);
    expect(storage.getItem(ORG2_CLOUD_AUTH_STORAGE_KEY, null)).toEqual(
      withProfile
    );
  });
});
