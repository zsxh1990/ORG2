import { afterEach, describe, expect, it } from "vitest";

import {
  ORG2_CLOUD_ENDPOINT_OVERRIDE_STORAGE_KEY,
  ORG2_CLOUD_OFFICIAL_ANON_KEY,
  ORG2_CLOUD_OFFICIAL_SUPABASE_URL,
  ORG2_CLOUD_OFFICIAL_WEB_ORIGIN,
  Org2CloudEndpointOverrideSchema,
  buildCloudBillingHandoffUrl,
  buildCloudBillingUrl,
  buildOrg2CloudLoginUrl,
  getCloudEndpoint,
} from "./config";

const OVERRIDE = {
  webOrigin: "https://cloud.acme.dev",
  supabaseUrl: "https://supabase.acme.dev",
  anonKey: "sb_publishable_custom",
};

function storeOverride(value: unknown): void {
  localStorage.setItem(
    ORG2_CLOUD_ENDPOINT_OVERRIDE_STORAGE_KEY,
    JSON.stringify(value)
  );
}

afterEach(() => {
  localStorage.removeItem(ORG2_CLOUD_ENDPOINT_OVERRIDE_STORAGE_KEY);
});

describe("getCloudEndpoint", () => {
  it("defaults to the official endpoint when no override is stored", () => {
    expect(getCloudEndpoint()).toEqual({
      webOrigin: ORG2_CLOUD_OFFICIAL_WEB_ORIGIN,
      supabaseUrl: ORG2_CLOUD_OFFICIAL_SUPABASE_URL,
      anonKey: ORG2_CLOUD_OFFICIAL_ANON_KEY,
      isOfficial: true,
    });
  });

  it("resolves a stored override with isOfficial=false, without a reload", () => {
    storeOverride(OVERRIDE);
    expect(getCloudEndpoint()).toEqual({ ...OVERRIDE, isOfficial: false });
  });

  it("treats a stored null (reset-to-official) as official", () => {
    storeOverride(null);
    expect(getCloudEndpoint().isOfficial).toBe(true);
  });

  it("degrades corrupted JSON to the official endpoint", () => {
    localStorage.setItem(ORG2_CLOUD_ENDPOINT_OVERRIDE_STORAGE_KEY, "{not json");
    expect(getCloudEndpoint().isOfficial).toBe(true);
  });

  it("degrades a schema-invalid override (http URL) to the official endpoint", () => {
    storeOverride({ ...OVERRIDE, supabaseUrl: "http://supabase.acme.dev" });
    expect(getCloudEndpoint().isOfficial).toBe(true);
  });
});

describe("Org2CloudEndpointOverrideSchema", () => {
  it("accepts https URLs and a non-empty anon key", () => {
    expect(Org2CloudEndpointOverrideSchema.safeParse(OVERRIDE).success).toBe(
      true
    );
  });

  it("rejects http URLs on both URL fields (https-only)", () => {
    expect(
      Org2CloudEndpointOverrideSchema.safeParse({
        ...OVERRIDE,
        webOrigin: "http://cloud.acme.dev",
      }).success
    ).toBe(false);
    expect(
      Org2CloudEndpointOverrideSchema.safeParse({
        ...OVERRIDE,
        supabaseUrl: "http://supabase.acme.dev",
      }).success
    ).toBe(false);
  });

  it("rejects strings that are not URLs at all", () => {
    expect(
      Org2CloudEndpointOverrideSchema.safeParse({
        ...OVERRIDE,
        supabaseUrl: "supabase.acme.dev",
      }).success
    ).toBe(false);
  });

  it("rejects an empty anon key", () => {
    expect(
      Org2CloudEndpointOverrideSchema.safeParse({
        ...OVERRIDE,
        anonKey: "   ",
      }).success
    ).toBe(false);
  });
});

describe("buildCloudBillingUrl", () => {
  it("points at /billing on the cloud web origin", () => {
    expect(buildCloudBillingUrl()).toBe(
      `${ORG2_CLOUD_OFFICIAL_WEB_ORIGIN}/billing`
    );
  });

  it("is a valid absolute https URL", () => {
    const url = new URL(buildCloudBillingUrl());
    expect(url.protocol).toBe("https:");
    expect(url.pathname).toBe("/billing");
    expect(url.search).toBe("");
  });

  it("follows a custom endpoint's web origin", () => {
    storeOverride(OVERRIDE);
    expect(buildCloudBillingUrl()).toBe(`${OVERRIDE.webOrigin}/billing`);
  });
});

describe("buildCloudBillingHandoffUrl", () => {
  const TOKENS = {
    accessToken: "acc.jwt.tok",
    refreshToken: "ref-tok",
    expiresAt: 1893456000,
  };

  it("routes through /auth/callback with a /billing web return target", () => {
    const url = new URL(buildCloudBillingHandoffUrl(TOKENS));
    expect(url.origin).toBe(ORG2_CLOUD_OFFICIAL_WEB_ORIGIN);
    expect(url.pathname).toBe("/auth/callback");
    // Relative path so the web app's isSafeWebReturnTo guard accepts it.
    expect(url.searchParams.get("return_to")).toBe("/billing");
  });

  it("carries the session tokens in the FRAGMENT, never the query", () => {
    const url = new URL(buildCloudBillingHandoffUrl(TOKENS));
    const frag = new URLSearchParams(url.hash.replace(/^#/, ""));
    expect(frag.get("access_token")).toBe(TOKENS.accessToken);
    expect(frag.get("refresh_token")).toBe(TOKENS.refreshToken);
    expect(frag.get("expires_at")).toBe(String(TOKENS.expiresAt));
    // Tokens must never leak into the query string (server/proxy logs).
    expect(url.search).not.toContain("access_token");
    expect(url.search).not.toContain("refresh_token");
  });

  it("follows a custom endpoint's web origin", () => {
    storeOverride(OVERRIDE);
    const url = new URL(buildCloudBillingHandoffUrl(TOKENS));
    expect(url.origin).toBe(OVERRIDE.webOrigin);
    expect(url.pathname).toBe("/auth/callback");
  });
});

describe("buildOrg2CloudLoginUrl", () => {
  it("keeps the login URL on the same origin with the deep-link return", () => {
    const url = new URL(buildOrg2CloudLoginUrl());
    expect(url.origin).toBe(ORG2_CLOUD_OFFICIAL_WEB_ORIGIN);
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("return_to")).toBe("orgii://auth/callback");
  });

  it("follows a custom endpoint's web origin", () => {
    storeOverride(OVERRIDE);
    const url = new URL(buildOrg2CloudLoginUrl());
    expect(url.origin).toBe(OVERRIDE.webOrigin);
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("return_to")).toBe("orgii://auth/callback");
  });
});
