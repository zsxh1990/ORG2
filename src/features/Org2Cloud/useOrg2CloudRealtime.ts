/**
 * ORG2 Cloud inbound-sync Realtime manager (design: cloud-sync-supabase-realtime).
 *
 * Replaces 60s polling as the PRIMARY inbound trigger with Supabase Postgres
 * Changes. Mounted once in the router root beside `useOrg2CloudOrgs` /
 * `useOrg2CloudSyncEngine`. Owns exactly one Realtime connection per signed-in
 * session/endpoint and drives two inbound slices:
 *
 *  - Slice A (roster):   subscribe `org_memberships` filtered to the current
 *                        user; any change → `refetchOrgs()` (`list_my_orgs`),
 *                        the single source of truth. Catches admin/foreign
 *                        org-delete and remove-member without a re-login.
 *  - Slice B (signals):  per-org subscribe `org_change_signals` — a tiny
 *                        member-readable table that server-side triggers
 *                        touch on EVERY cloud_projects / cloud_work_items /
 *                        cloud_comment_tasks change (the data tables stay
 *                        RPC-only: cloud_comment_tasks carries lease_token
 *                        and must never be client-readable). Any signal →
 *                        `engine.invalidateOrgInbound(orgId)` (reuses the
 *                        existing collab-state pull + cursor/LWW/apply).
 *
 * Realtime is an INVALIDATION signal only: the data still arrives through the
 * existing RPC pull paths, so no cursor/tombstone logic is duplicated here. The
 * sync engine keeps a low-frequency fallback pass (see org2CloudSyncEngine) so
 * a dropped socket still reaches eventual consistency.
 *
 * On (re)subscribe the true-edge of `onStatus` forces a compensating full pull
 * (roster refetch for A; `invalidateOrgInbound` for B) to recover any events
 * missed while disconnected.
 */
import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createLogger } from "@src/hooks/logger";
import { sessionsAtom } from "@src/store/session/sessionAtom/atoms";
import type { Session } from "@src/store/session/sessionAtom/types";
import { workstationActiveSessionIdAtom } from "@src/store/session/viewAtom";

import { org2CloudAuthAtom } from "./org2CloudAuthAtom";
import {
  COMMENTS_CHANGED_EVENT,
  commentsSignalKey,
  org2CloudCommentsSignalAtom,
  registerCommentsBroadcaster,
} from "./org2CloudCommentsBus";
import {
  org2CloudOrgsAtom,
  org2CloudRosterVersionAtom,
  useRefetchOrg2CloudOrgs,
} from "./org2CloudOrgsAtom";
import {
  type Org2CloudPresenceEntry,
  org2CloudPresenceAtom,
  resolveCloudSessionRef,
} from "./org2CloudPresenceAtom";
import {
  type Org2CloudPresenceHandle,
  type Org2CloudRealtimeConnection,
  createOrg2CloudRealtimeConnection,
} from "./org2CloudRealtimeClient";
import { org2CloudRemoteSessionsVersionAtom } from "./org2CloudRemoteSessionsAtom";
import { org2CloudSyncEngine } from "./org2CloudSyncEngine";

const log = createLogger("Org2CloudRealtime");

/**
 * Per-org change-signal table (schema `org2_cloud`) for Slice B:
 * `org_change_signals`, defined in the consolidated baseline with
 * `REPLICA IDENTITY FULL`, membership in `supabase_realtime`, and an
 * `is_org_member(org_id)` SELECT policy — the row-level authorization
 * Realtime needs. Server triggers bump one row per org on every
 * projects / work-items / comment-tasks change.
 */
const CHANGE_SIGNALS_TABLE = "org_change_signals";

/**
 * Establish + maintain the inbound Realtime subscriptions for the signed-in
 * cloud user. No-op when signed out. Re-establishes on userId / endpoint
 * change; refreshes the socket auth token when it rotates.
 */
export function useOrg2CloudRealtime(): void {
  const auth = useAtomValue(org2CloudAuthAtom);
  const cloudOrgs = useAtomValue(org2CloudOrgsAtom);
  const refetchOrgs = useRefetchOrg2CloudOrgs();
  const setRosterVersion = useSetAtom(org2CloudRosterVersionAtom);
  const bumpRosterVersion = useCallback(
    (orgId: string) => {
      setRosterVersion((current) => ({
        ...current,
        [orgId]: (current[orgId] ?? 0) + 1,
      }));
    },
    [setRosterVersion]
  );
  const setRemoteSessionsVersion = useSetAtom(
    org2CloudRemoteSessionsVersionAtom
  );
  const bumpRemoteSessionsVersion = useCallback(
    (orgId: string) => {
      setRemoteSessionsVersion((current) => ({
        ...current,
        [orgId]: (current[orgId] ?? 0) + 1,
      }));
    },
    [setRemoteSessionsVersion]
  );

  const userId = auth?.userId ?? null;
  const endpointUrl = auth?.supabaseUrl ?? null;

  // Stable refs so the per-org effect and status callbacks read current values
  // without forcing the connection to rebuild.
  const refetchRef = useRef(refetchOrgs);
  useEffect(() => {
    refetchRef.current = refetchOrgs;
  }, [refetchOrgs]);

  // Auth via ref: the connection must rebuild ONLY on user/endpoint change.
  // Depending on the `auth` object itself would tear the socket down on every
  // token rotation / profile enrichment (each replaces the atom value), and
  // the Slice B/C subscriptions — whose effect does NOT re-run then — would
  // stay bound to the disposed connection and silently go dead.
  const authRef = useRef(auth);
  useEffect(() => {
    authRef.current = auth;
  }, [auth]);

  const connectionRef = useRef<Org2CloudRealtimeConnection | null>(null);
  // Bumped whenever Slice A (re)creates the connection so the channel
  // effects below re-run AFTER the socket exists — without this, an orgs
  // list that hydrates before the connection leaves every channel unjoined
  // (the effects would read a null ref once and never re-fire).
  const [connectionEpoch, setConnectionEpoch] = useState(0);

  // --- Connection + Slice A (roster). Rebuilds on user / endpoint change. ---
  useEffect(() => {
    const current = authRef.current;
    if (!userId || !current) {
      return undefined;
    }
    const connection = createOrg2CloudRealtimeConnection(current.accessToken);
    connectionRef.current = connection;
    setConnectionEpoch((epoch) => epoch + 1);

    // Slice A: the signed-in user's OWN membership rows. Filtering by user_id
    // (not org_id) is what lets a REMOVED member still receive their own
    // removal row — the second RLS SELECT policy (user_id = auth.uid()) keeps
    // it visible after is_org_member() would already return false.
    const unsubRoster = connection.subscribe({
      table: "org_memberships",
      filter: `user_id=eq.${userId}`,
      onChange: () => {
        // Any membership change (removed / re-activated / role change / new
        // org) → re-pull the authoritative roster. Never optimistically mutate.
        void refetchRef.current();
      },
      onStatus: (subscribed) => {
        if (subscribed) {
          // Compensate for events missed before/while (re)subscribing.
          void refetchRef.current();
        }
      },
    });

    return () => {
      unsubRoster();
      connection.dispose();
      connectionRef.current = null;
    };
    // authRef (not auth) on purpose — see the ref comment above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, endpointUrl]);

  // --- Keep the socket's auth token fresh without rebuilding the connection.
  useEffect(() => {
    if (auth?.accessToken) {
      connectionRef.current?.setAuth(auth.accessToken);
    }
  }, [auth?.accessToken]);

  // --- Slice B: per-org change-signal + roster subscriptions. Re-runs when
  // the org set changes so channels track membership. Guarded on the same
  // connection identity as Slice A via connectionRef.
  const orgIdsKey = cloudOrgs.map((o) => o.orgId).join(",");
  useEffect(() => {
    const connection = connectionRef.current;
    if (!connection || !userId) return undefined;

    const unsubscribes: Array<() => void> = [];
    for (const org of cloudOrgs) {
      const orgId = org.orgId;
      unsubscribes.push(
        connection.subscribe({
          table: CHANGE_SIGNALS_TABLE,
          filter: `org_id=eq.${orgId}`,
          onChange: () => {
            // Signals include session-plane writes and sharing-floor policy
            // changes. Refresh org entitlement first so this member's effective
            // floor mirror is current before the queued sync republishes or
            // retracts local sessions.
            void refetchRef.current().finally(() => {
              org2CloudSyncEngine.invalidateOrgInbound(orgId);
              void org2CloudSyncEngine.runSyncPassAndWaitForDrain();
            });
            // The signal covers cloud_sessions too — refresh the sidebar's
            // TEAM SESSIONS rows (teammate shared/forked/retracted a session).
            bumpRemoteSessionsVersion(orgId);
          },
          onStatus: (subscribed) => {
            // On (re)subscribe force a complete listing for this org so
            // tombstones (revoked projects / deleted work items / removed
            // tasks) that landed while disconnected are observed.
            if (subscribed) {
              org2CloudSyncEngine.invalidateOrgInbound(orgId);
              bumpRemoteSessionsVersion(orgId);
            }
          },
        })
      );
      // Org-wide roster: a TEAMMATE joining/leaving/changing role (Slice A
      // only carries the signed-in user's OWN rows). Bumps the per-org
      // version counter; CloudOrgPanelView keys its fetch on it so the
      // members list updates live while the panel is open.
      unsubscribes.push(
        connection.subscribe({
          table: "org_memberships",
          filter: `org_id=eq.${orgId}`,
          onChange: () => {
            bumpRosterVersion(orgId);
          },
          onStatus: (subscribed) => {
            // Compensate for roster events missed while disconnected.
            if (subscribed) bumpRosterVersion(orgId);
          },
        })
      );
    }
    log.info(
      `realtime: subscribed inbound planes for ${cloudOrgs.length} org(s)`
    );

    return () => {
      for (const unsub of unsubscribes) unsub();
    };
    // orgIdsKey captures membership churn; connection identity is tracked by
    // the Slice A effect (userId/endpointUrl) which rebuilds connectionRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    orgIdsKey,
    userId,
    endpointUrl,
    connectionEpoch,
    bumpRosterVersion,
    bumpRemoteSessionsVersion,
  ]);

  // --- Slice C: org-level presence (Tier 1 — who is viewing what). One
  // Presence channel per org; the tracked payload updates only on
  // viewing-session / visibility change (event-driven, no timers — the
  // heartbeat rides the existing socket).
  const setPresence = useSetAtom(org2CloudPresenceAtom);
  const setCommentsSignal = useSetAtom(org2CloudCommentsSignalAtom);
  const activeSessionId = useAtomValue(workstationActiveSessionIdAtom) ?? "";
  const sessions = useAtomValue(sessionsAtom) as Session[];
  const displayName = auth?.profile?.displayName ?? "";

  // What cloud session (org + bare id) the active LOCAL session maps to:
  // replay imports view their source; own org-stamped sessions and forks
  // view themselves. Null ⇒ not looking at any org session.
  const viewing = useMemo(() => {
    if (!activeSessionId) return null;
    const session = sessions.find(
      (candidate) => candidate.session_id === activeSessionId
    );
    return session ? resolveCloudSessionRef(session) : null;
  }, [activeSessionId, sessions]);
  const viewingRef = useRef(viewing);
  useEffect(() => {
    viewingRef.current = viewing;
  }, [viewing]);

  const presenceHandlesRef = useRef(new Map<string, Org2CloudPresenceHandle>());
  const buildPayload = useCallback((orgId: string): Record<string, unknown> => {
    const current = viewingRef.current;
    const hidden =
      typeof document !== "undefined" && document.visibilityState === "hidden";
    return {
      displayName: authRef.current?.profile?.displayName ?? "",
      viewingSessionId:
        !hidden && current?.orgId === orgId ? current.bareSessionId : null,
    };
  }, []);

  useEffect(() => {
    const connection = connectionRef.current;
    if (!connection || !userId) return undefined;
    const handles = presenceHandlesRef.current;
    const unregisters: Array<() => void> = [];
    for (const org of cloudOrgs) {
      const orgId = org.orgId;
      const handle = connection.joinPresence({
        scope: `org:${orgId}`,
        key: userId,
        payload: buildPayload(orgId),
        // Comments-plane nudges (see org2CloudCommentsBus): bump the
        // per-session signal so mounted comment surfaces force-refetch,
        // and refresh the listing so unresolved/task badges track live.
        onBroadcast: (event, payload) => {
          if (event !== COMMENTS_CHANGED_EVENT) return;
          const sessionId = payload.sessionId;
          if (typeof sessionId !== "string" || !sessionId) return;
          setCommentsSignal((current) => {
            const key = commentsSignalKey(orgId, sessionId);
            return { ...current, [key]: (current[key] ?? 0) + 1 };
          });
          bumpRemoteSessionsVersion(orgId);
        },
        onSync: (state) => {
          const byUser: Record<string, Org2CloudPresenceEntry> = {};
          for (const [presenceKey, metas] of Object.entries(state)) {
            const meta = metas[0] ?? {};
            byUser[presenceKey] = {
              userId: presenceKey,
              displayName: String(meta.displayName ?? ""),
              viewingSessionId:
                typeof meta.viewingSessionId === "string"
                  ? meta.viewingSessionId
                  : null,
            };
          }
          setPresence((current) => ({ ...current, [orgId]: byUser }));
        },
      });
      handles.set(orgId, handle);
      const unregister = registerCommentsBroadcaster(orgId, (event, payload) =>
        handle.send(event, payload)
      );
      unregisters.push(unregister);
    }
    return () => {
      for (const unregister of unregisters.splice(0)) unregister();
      for (const [orgId, handle] of handles) {
        handle.leave();
        setPresence((current) => {
          const next = { ...current };
          delete next[orgId];
          return next;
        });
      }
      handles.clear();
    };
    // Same lifetime contract as Slice B (connection identity via Slice A).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    orgIdsKey,
    userId,
    endpointUrl,
    connectionEpoch,
    buildPayload,
    setPresence,
    setCommentsSignal,
    bumpRemoteSessionsVersion,
  ]);

  // Re-track on viewing-session and window-visibility changes only.
  useEffect(() => {
    for (const [orgId, handle] of presenceHandlesRef.current) {
      handle.update(buildPayload(orgId));
    }
    if (typeof document === "undefined") return undefined;
    const onVisibility = () => {
      for (const [orgId, handle] of presenceHandlesRef.current) {
        handle.update(buildPayload(orgId));
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [viewing, displayName, buildPayload]);
}
