/**
 * ORG2 Cloud org-level presence (Tier 1: "who is online / what session are
 * they viewing"). Fed exclusively by useOrg2CloudRealtime's presence channels
 * (`presence:org:<orgId>` — Supabase Realtime Presence, ephemeral, never
 * touches Postgres). Consumers render viewer avatars on Team-session rows.
 *
 * NOT persisted: presence is live-socket state; a reload rebuilds it from the
 * channel's sync snapshot.
 */
import { atom } from "jotai";

import { getSessionForkedFrom } from "@src/features/TeamCollaboration/forkSession";
import type { Session } from "@src/store/session/sessionAtom/types";

import { parseCloudOrgSelectorValue } from "./org2CloudOrgsAtom";

export interface Org2CloudPresenceEntry {
  userId: string;
  displayName: string;
  /**
   * Bare (owner-side) session id the user is currently viewing in THIS org,
   * or null when they are online but not looking at an org session.
   */
  viewingSessionId: string | null;
}

/** orgId → userId → presence entry (last-write-wins per user key). */
export const org2CloudPresenceAtom = atom<
  Record<string, Record<string, Org2CloudPresenceEntry>>
>({});

/** Other users currently viewing `bareSessionId` in `orgId`. */
export function viewersForSession(
  presence: Record<string, Record<string, Org2CloudPresenceEntry>>,
  orgId: string,
  bareSessionId: string,
  selfUserId: string | null
): Org2CloudPresenceEntry[] {
  const byUser = presence[orgId];
  if (!byUser) return [];
  return Object.values(byUser).filter(
    (entry) =>
      entry.viewingSessionId === bareSessionId && entry.userId !== selfUserId
  );
}

/**
 * Map a LOCAL session to the cloud session identity it represents (for
 * presence "viewing" semantics): replay imports view their source; forks and
 * org-stamped sessions view themselves. Null ⇒ not an org session.
 */
export function resolveCloudSessionRef(
  session: Session
): { orgId: string; bareSessionId: string } | null {
  if (session.importedFrom?.orgId) {
    return {
      orgId: session.importedFrom.orgId,
      bareSessionId: session.importedFrom.sourceSessionId,
    };
  }
  const forkedFrom = getSessionForkedFrom(session);
  if (forkedFrom?.orgId) {
    return { orgId: forkedFrom.orgId, bareSessionId: session.session_id };
  }
  const stampedOrgId = session.orgId
    ? parseCloudOrgSelectorValue(session.orgId)
    : null;
  if (stampedOrgId) {
    return { orgId: stampedOrgId, bareSessionId: session.session_id };
  }
  return null;
}
