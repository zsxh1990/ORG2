/**
 * Pure eligibility rule for the cloud share dialog (migration 0012): which
 * cloud orgs can one of the owner's sessions be shared under?
 *
 * Mirrors the push engine's per-org membership rule
 * (`Org2CloudSyncEngine.syncAllOrgs`): a session belongs to a cloud org when
 * ANY of its checkout's resolved remote keys (multi-remote: origin fork +
 * team upstream) matches one of the org's repo scopes. Scope is the hard
 * boundary — an explicit tag only shares WITHIN it, so a tagged-but-
 * out-of-scope org is NOT shareable (the engine is about to invalidate that
 * tag anyway). A session outside every org has no server row, so there is
 * nothing to share.
 *
 * React/Jotai-free by design — unit-testable in isolation.
 */
import { pickMatchingOrgScope } from "@src/features/TeamCollaboration/collabSyncUtils";

import type { Org2CloudOrg } from "../org2CloudOrgsAtom";

export function getCloudShareOrgsForSession(
  cloudOrgs: Org2CloudOrg[],
  repoScopesByOrg: Record<string, string[]>,
  /** Resolved remote scope keys; null = no remote, undefined = resolving. */
  scopeKeys: string[] | null | undefined
): Org2CloudOrg[] {
  return cloudOrgs.filter(
    (org) =>
      pickMatchingOrgScope(scopeKeys, repoScopesByOrg[org.orgId]) !== null
  );
}
