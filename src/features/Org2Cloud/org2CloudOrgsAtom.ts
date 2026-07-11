/**
 * Cloud orgs the signed-in ORG2 Cloud user belongs to (`list_my_orgs`).
 *
 * ISOLATION (critical): this atom is the ONLY home for managed-cloud orgs.
 * They must NEVER be merged into `collabOrgsAtom` — that atom drives the
 * self-hosted CollabSyncEngine (repo-scope matching, member tokens,
 * event-segment sync against the user's OWN Supabase project). Cloud orgs
 * are a separate managed backend with its own client (`org2CloudClient`)
 * and its own panel surface (CLOUD_ORG).
 *
 * In-memory only, NOT persisted — refetched on each sign-in / app start via
 * `useOrg2CloudOrgs()` (mounted once in the router root next to
 * `useDeepLinkHandler`). Cleared to `[]` on sign-out. Offline / fetch
 * failure degrades to `[]` (no crash, no stale cache).
 */
import { atom, useAtom, useSetAtom } from "jotai";
import { useCallback, useEffect, useRef } from "react";

import { createLogger } from "@src/hooks/logger";
import { COLLAB_SESSION_ACCESS_MODE } from "@src/store/collaboration/types";
import type { CollabSessionAccessMode } from "@src/store/collaboration/types";

import { enrichOrg2CloudProfile } from "./completeSignIn";
import { org2CloudSharingFloorAtom } from "./org2CloudAccessSettings";
import { commitRefreshedAuth, org2CloudAuthAtom } from "./org2CloudAuthAtom";
import {
  ensureFreshSession,
  getEntitlementState,
  listMyOrgs,
} from "./org2CloudClient";

const log = createLogger("Org2CloudOrgs");

export interface Org2CloudOrg {
  orgId: string;
  name: string;
  role: string;
}

export const org2CloudOrgsAtom = atom<Org2CloudOrg[]>([]);
org2CloudOrgsAtom.debugLabel = "org2CloudOrgsAtom";

/**
 * True once `list_my_orgs` has completed its FIRST SUCCESSFUL load for the
 * current sign-in (even when it returned no orgs). Distinguishes "roster not
 * yet known" (still `[]` at app start, or degraded `[]` after a fetch
 * failure) from an authoritatively empty roster, for membership-gated callers
 * (see `isCloudOrgMembershipPending`). A failed / unreachable fetch leaves it
 * FALSE, so a cloud-aliased work item stays blocked from an unarbitrated
 * start until a real success lands. Reset to `false` on sign-out / endpoint
 * switch, same lifecycle as `org2CloudOrgsAtom`.
 */
export const org2CloudOrgsLoadedAtom = atom<boolean>(false);
org2CloudOrgsLoadedAtom.debugLabel = "org2CloudOrgsLoadedAtom";

/**
 * Per-org roster CHANGE COUNTER, bumped by the Realtime org-wide
 * `org_memberships` subscription (useOrg2CloudRealtime). Consumers that
 * display the member list (CloudOrgPanelView) put their org's counter in a
 * fetch-effect dependency so a teammate joining/leaving/changing role
 * refreshes the list live — without this the members section only updated
 * on panel re-open.
 */
export const org2CloudRosterVersionAtom = atom<Record<string, number>>({});
org2CloudRosterVersionAtom.debugLabel = "org2CloudRosterVersionAtom";

/** Cloud org id currently selected in the sidebar workspace scope selector (null = a local scope). */
export const sidebarActiveCloudOrgIdAtom = atom<string | null>(null);
sidebarActiveCloudOrgIdAtom.debugLabel = "sidebarActiveCloudOrgIdAtom";

/** Sidebar-selector value namespace so cloud org ids can never collide with
 * self-hosted org ids or the personal-org sentinel. */
export const CLOUD_ORG_SELECTOR_PREFIX = "cloud:";

export function buildCloudOrgSelectorValue(orgId: string): string {
  return `${CLOUD_ORG_SELECTOR_PREFIX}${orgId}`;
}

export function parseCloudOrgSelectorValue(value: string): string | null {
  return value.startsWith(CLOUD_ORG_SELECTOR_PREFIX)
    ? value.slice(CLOUD_ORG_SELECTOR_PREFIX.length)
    : null;
}

/**
 * Populate `org2CloudOrgsAtom` whenever a cloud user is signed in; clear it
 * on sign-out. Keyed on `userId` (not the whole auth object) so the
 * token-refresh write inside the effect does not retrigger the fetch.
 */
export function useOrg2CloudOrgs(): void {
  const [auth, setAuth] = useAtom(org2CloudAuthAtom);
  const setOrgs = useSetAtom(org2CloudOrgsAtom);
  const setLoaded = useSetAtom(org2CloudOrgsLoadedAtom);
  const setFloorByOrg = useSetAtom(org2CloudSharingFloorAtom);
  const authRef = useRef(auth);
  useEffect(() => {
    authRef.current = auth;
  }, [auth]);
  const userId = auth?.userId ?? null;

  useEffect(() => {
    if (!userId) {
      setOrgs([]);
      setLoaded(false);
      return;
    }
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    // Bounded auto-retry with backoff. A TRANSIENT token-refresh /
    // list_my_orgs failure otherwise degrades the roster to `[]` with the
    // loaded flag stuck FALSE — cloud orgs SILENTLY vanish from the org
    // selector AND the sidebar "Team sessions" section (they fall back to
    // plain local-alias entries, no cloud badge), and stay gone until the
    // NEXT sign-in / app start. Retrying lets a blip self-heal on its own.
    // A persistent failure (e.g. an expired refresh token) still ends
    // degraded after the last attempt — re-sign-in is the real remedy there.
    const RETRY_DELAYS_MS = [2000, 5000, 10000, 20000];
    const runAttempt = async (attempt: number): Promise<void> => {
      const current = authRef.current;
      if (!current || cancelled) return;
      const retry = (): void => {
        if (cancelled || attempt >= RETRY_DELAYS_MS.length) return;
        retryTimer = setTimeout(() => {
          void runAttempt(attempt + 1);
        }, RETRY_DELAYS_MS[attempt]);
      };
      const fresh = await ensureFreshSession(current);
      if (cancelled) return;
      if (!fresh) {
        log.warn("cloud org fetch skipped: token refresh failed");
        retry();
        return;
      }
      commitRefreshedAuth(setAuth, current, fresh);
      // Self-heal a missing display profile: sign-in enrichment is a one-shot
      // fire-and-forget (completeSignIn), so if it failed — RPC blip, or the
      // profiles row didn't exist yet (e.g. right after a backend reset) —
      // the Settings surface shows the raw user id until the NEXT sign-in.
      // Retrying on each app start bounds that to one launch.
      if (!current.profile) {
        void enrichOrg2CloudProfile(fresh, setAuth);
      }
      const orgs = await listMyOrgs(fresh.accessToken);
      if (cancelled) return;
      if (orgs === null) {
        // Unreachable roster (offline / flaky): keep the degraded-but-safe
        // `[]` with loaded FALSE (a cloud-aliased work item stays
        // membership-pending — blocked from an unarbitrated start), and
        // retry so it recovers without waiting for the next sign-in.
        setOrgs([]);
        retry();
        return;
      }
      setOrgs(orgs);
      setLoaded(true);
      // Best-effort: hydrate the admin sharing-FLOOR mirror (0002) for each
      // org so the per-session sync dialog — opened straight from the session
      // context menu, without ever visiting the org panel — can gate its
      // options against the floor. Non-blocking; per-org failures (null) just
      // leave that org's persisted mirror untouched (server still enforces).
      void (async () => {
        const entries = await Promise.all(
          orgs.map(async (o) => {
            const ent = await getEntitlementState(fresh.accessToken, o.orgId);
            return ent
              ? ([
                  o.orgId,
                  ent.orgSharingFloor ?? COLLAB_SESSION_ACCESS_MODE.OFF,
                ] as const)
              : null;
          })
        );
        if (cancelled) return;
        const known = entries.filter(
          (e): e is readonly [string, CollabSessionAccessMode] => e !== null
        );
        if (known.length === 0) return;
        setFloorByOrg((prev) => {
          const next = { ...prev };
          for (const [orgId, floor] of known) next[orgId] = floor;
          return next;
        });
      })();
    };
    void runAttempt(0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [userId, setAuth, setOrgs, setLoaded, setFloorByOrg]);
}

/**
 * Imperative refetch of `list_my_orgs` for org-management flows (create /
 * join / rename / transfer / leave / delete must be reflected in the
 * selector immediately, not on the next sign-in). Returns the fresh list
 * (also written to the atom) so callers can look up the org they just
 * joined; `[]` when signed out or the refresh fails — same degradation as
 * `useOrg2CloudOrgs`.
 */
export function useRefetchOrg2CloudOrgs(): () => Promise<Org2CloudOrg[]> {
  const [auth, setAuth] = useAtom(org2CloudAuthAtom);
  const setOrgs = useSetAtom(org2CloudOrgsAtom);
  const setLoaded = useSetAtom(org2CloudOrgsLoadedAtom);
  const setFloorByOrg = useSetAtom(org2CloudSharingFloorAtom);
  const authRef = useRef(auth);
  useEffect(() => {
    authRef.current = auth;
  }, [auth]);

  return useCallback(async () => {
    const current = authRef.current;
    if (!current) {
      setOrgs([]);
      setLoaded(false);
      return [];
    }
    const fresh = await ensureFreshSession(current);
    if (!fresh) {
      log.warn("cloud org refetch skipped: token refresh failed");
      return [];
    }
    commitRefreshedAuth(setAuth, current, fresh);
    const orgs = await listMyOrgs(fresh.accessToken);
    if (orgs === null) return [];
    setOrgs(orgs);
    setLoaded(true);
    const floorEntries = await Promise.all(
      orgs.map(async (org) => {
        const entitlement = await getEntitlementState(
          fresh.accessToken,
          org.orgId
        );
        return entitlement
          ? ([
              org.orgId,
              entitlement.orgSharingFloor ?? COLLAB_SESSION_ACCESS_MODE.OFF,
            ] as const)
          : null;
      })
    );
    setFloorByOrg((previous) => {
      const next = { ...previous };
      for (const entry of floorEntries) {
        if (entry) next[entry[0]] = entry[1];
      }
      return next;
    });
    return orgs;
  }, [setAuth, setOrgs, setLoaded, setFloorByOrg]);
}
