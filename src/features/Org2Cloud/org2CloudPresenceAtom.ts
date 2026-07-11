/** ORG2 Cloud org-level presence state (who is online / viewing which session), fed by useOrg2CloudRealtime. */
import { atom } from "jotai";

import { getSessionForkedFrom } from "@src/features/TeamCollaboration/forkSession";
import type { Session } from "@src/store/session/sessionAtom/types";

import { parseCloudOrgSelectorValue } from "./org2CloudOrgsAtom";

export interface Org2CloudPresenceEntry {
  userId: string;
  displayName: string;
  /** Bare (owner-side) session id being viewed in this org, or null. */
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

/** Map a local session to the cloud session identity it views (replay imports view their source); null ⇒ not an org session. */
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
