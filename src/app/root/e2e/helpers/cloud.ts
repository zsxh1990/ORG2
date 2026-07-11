/**
 * ORG2 Cloud helpers for WebDriver specs (cloud-parity Phase D).
 *
 * Design contract (see cloud-org-ui.spec.mjs): rendered assertions stay on
 * the production DOM path; these helpers only SEED store state that has no
 * WebDriver-reachable entry and READ ground truth back for assertions.
 *
 * Why each seam exists:
 * - `cloudSeedAuthState`: `org2CloudAuthAtom` is persisted via
 *   `atomWithStorage`, so a raw localStorage write from the spec would NOT
 *   update the mounted atom — the JWT (minted by the driver through the
 *   harness's password-user trick, or pointed at a fake offline endpoint)
 *   must be written through the store.
 * - `cloudSeedOrgs`: `org2CloudOrgsAtom` is in-memory and normally filled by
 *   `list_my_orgs`; offline coverage needs a deterministic org row.
 * - `cloudSeedPendingInvite`: the pending-invite atom is set by the OS deep
 *   link handler (`orgii://cloud/join`), which WebDriver cannot fire; the
 *   helper still runs the PRODUCTION link parser so a malformed link fails
 *   exactly like it would in the app.
 * - `cloudOpenSyncLevelDialog`: the dialog's only production entry is a
 *   native Tauri context-menu item (not DOM); the helper sets the same atom
 *   that menu action sets.
 * - `cloudTagSessionToOrg`: mirrors MoveToOrgDialog's write (same atom, same
 *   `withTag` helper) so share/sync-level eligibility flows are exercised
 *   with production state shapes.
 */
import { cloudSyncLevelSessionAtom } from "@src/features/Org2Cloud/CloudSyncLevelDialog/useCloudSyncLevelDialog";
import { org2CloudAuthAtom } from "@src/features/Org2Cloud/org2CloudAuthAtom";
import type { Org2CloudAuthState } from "@src/features/Org2Cloud/org2CloudAuthAtom";
import { parseCloudInviteDeepLink } from "@src/features/Org2Cloud/org2CloudOrgManagement";
import {
  org2CloudOrgsAtom,
  org2CloudOrgsLoadedAtom,
} from "@src/features/Org2Cloud/org2CloudOrgsAtom";
import type { Org2CloudOrg } from "@src/features/Org2Cloud/org2CloudOrgsAtom";
import { org2CloudPendingInviteAtom } from "@src/features/Org2Cloud/org2CloudPendingInviteAtom";
import {
  cloudOrgToken,
  sessionOrgTagsAtom,
  withTag,
} from "@src/features/TeamCollaboration/sessionOrgTagsAtom";
import { sessionsAtom } from "@src/store/session/sessionAtom";

import { asError } from "../result";
import type { E2EStore, Err, Json, Result } from "../types";

interface CloudHelperDeps {
  store: E2EStore;
}

export function createCloudHelpers({ store }: CloudHelperDeps) {
  const cloudSeedAuthState = async (opts: {
    supabaseUrl: string;
    anonKey: string;
    userId: string;
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    displayName?: string;
  }): Promise<Result<{ userId: string }>> => {
    try {
      const state: Org2CloudAuthState = {
        kind: "org2_cloud",
        supabaseUrl: opts.supabaseUrl,
        supabaseAnonKey: opts.anonKey,
        userId: opts.userId,
        accessToken: opts.accessToken,
        refreshToken: opts.refreshToken,
        expiresAt: opts.expiresAt,
        profile: opts.displayName
          ? { displayName: opts.displayName }
          : undefined,
      };
      store.set(org2CloudAuthAtom, state);
      return { ok: true, userId: opts.userId };
    } catch (err) {
      return asError(err);
    }
  };

  /** Sign-out reset (also clears `org2CloudOrgsAtom` via its auth effect). */
  const cloudClearAuthState = async (): Promise<{ ok: true } | Err> => {
    try {
      store.set(org2CloudAuthAtom, null);
      return { ok: true };
    } catch (err) {
      return asError(err);
    }
  };

  const cloudReadAuthState = async (): Promise<
    Result<{ signedIn: boolean; userId: string | null }>
  > => {
    try {
      const auth = store.get(org2CloudAuthAtom);
      return {
        ok: true,
        signedIn: auth !== null,
        userId: auth?.userId ?? null,
      };
    } catch (err) {
      return asError(err);
    }
  };

  /**
   * Overwrite `org2CloudOrgsAtom`. Callers must seed auth FIRST and let the
   * (failing, offline) `list_my_orgs` fetch settle — that fetch degrades to
   * `[]` and would clobber an earlier seed. Idempotent, so specs re-seed
   * inside a waitUntil until the sidebar picks the org up.
   */
  const cloudSeedOrgs = async (opts: {
    orgs: Array<{ orgId: string; name: string; role: string }>;
  }): Promise<Result<{ count: number }>> => {
    try {
      const orgs: Org2CloudOrg[] = opts.orgs.map((org) => ({
        orgId: org.orgId,
        name: org.name,
        role: org.role,
      }));
      store.set(org2CloudOrgsAtom, orgs);
      // Seeding orgs simulates a completed `list_my_orgs`, so mark the roster
      // loaded too — otherwise a cloud-aliased work item reads as
      // membership-pending and blocks its start.
      store.set(org2CloudOrgsLoadedAtom, true);
      return { ok: true, count: orgs.length };
    } catch (err) {
      return asError(err);
    }
  };

  const cloudListOrgs = async (): Promise<Result<{ orgs: Json[] }>> => {
    try {
      return {
        ok: true,
        orgs: store.get(org2CloudOrgsAtom).map((org) => ({
          orgId: org.orgId,
          name: org.name,
          role: org.role,
        })),
      };
    } catch (err) {
      return asError(err);
    }
  };

  const cloudSeedPendingInvite = async (opts: {
    link: string;
  }): Promise<Result<{ inviteCode: string }>> => {
    try {
      // Production parser: a link the deep-link handler would reject must
      // fail here too, not silently open the dialog.
      const parsed = parseCloudInviteDeepLink(opts.link);
      if (!parsed) {
        return {
          ok: false,
          error: `cloudSeedPendingInvite: not a valid orgii://cloud/join link: ${opts.link}`,
        };
      }
      store.set(org2CloudPendingInviteAtom, parsed);
      return { ok: true, inviteCode: parsed.inviteCode };
    } catch (err) {
      return asError(err);
    }
  };

  const cloudTagSessionToOrg = async (opts: {
    sessionId: string;
    orgId: string;
  }): Promise<{ ok: true } | Err> => {
    try {
      store.set(
        sessionOrgTagsAtom,
        withTag(
          store.get(sessionOrgTagsAtom),
          opts.sessionId,
          cloudOrgToken(opts.orgId)
        )
      );
      return { ok: true };
    } catch (err) {
      return asError(err);
    }
  };

  const cloudOpenSyncLevelDialog = async (opts: {
    sessionId: string;
  }): Promise<Result<{ sessionId: string }>> => {
    try {
      const session = store
        .get(sessionsAtom)
        .find((row) => row.session_id === opts.sessionId);
      if (!session) {
        return {
          ok: false,
          error: `cloudOpenSyncLevelDialog: session ${opts.sessionId} not in sessionsAtom — seed it first`,
        };
      }
      store.set(cloudSyncLevelSessionAtom, session);
      return { ok: true, sessionId: opts.sessionId };
    } catch (err) {
      return asError(err);
    }
  };

  const cloudCloseSyncLevelDialog = async (): Promise<{ ok: true } | Err> => {
    try {
      store.set(cloudSyncLevelSessionAtom, null);
      return { ok: true };
    } catch (err) {
      return asError(err);
    }
  };

  return {
    cloudSeedAuthState,
    cloudClearAuthState,
    cloudReadAuthState,
    cloudSeedOrgs,
    cloudListOrgs,
    cloudSeedPendingInvite,
    cloudTagSessionToOrg,
    cloudOpenSyncLevelDialog,
    cloudCloseSyncLevelDialog,
  };
}
