/**
 * useForkImportedSession — "fork & continue" for an ALREADY-IMPORTED teammate
 * session, launched from inside the session view (header Fork button and the
 * composer's intercept-send dialog).
 *
 * Imported sessions (`imported-session-*`, `Session.importedFrom`) are
 * read-only replay copies with NO dispatch adapter — sending into them fails
 * at SessionService. The way forward is the same relay the cloud panel uses:
 * re-fetch the remote row for `importedFrom.sourceSessionId` and run
 * `forkTeammateSession` against the cloud backend. The org must appear in
 * `org2CloudOrgsAtom` (the signed-in user's cloud org list) — anything else
 * means the user left the org or signed out.
 */
import { useAtom, useAtomValue } from "jotai";
import { useCallback, useState } from "react";

import { createLogger } from "@src/hooks/logger";
import type { RemoteTeammateSessionMetadata } from "@src/store/collaboration/types";
import type {
  Session,
  SessionImportedFrom,
} from "@src/store/session/sessionAtom/types";

import { org2CloudAuthAtom } from "../Org2Cloud/org2CloudAuthAtom";
import {
  CLOUD_SESSION_FETCH_PROFILE,
  buildCloudSessionFetchClient,
} from "../Org2Cloud/org2CloudBackendAdapter";
import { ensureFreshSession } from "../Org2Cloud/org2CloudClient";
import type { Org2CloudOrg } from "../Org2Cloud/org2CloudOrgsAtom";
import { org2CloudOrgsAtom } from "../Org2Cloud/org2CloudOrgsAtom";
import {
  isOrg2SyncErrorCode,
  listOrgSessions,
} from "../Org2Cloud/org2CloudSyncClient";
import type { ForkSessionResult } from "./forkSession";
import { ForkCancelledError, forkTeammateSession } from "./forkSession";

const log = createLogger("useForkImportedSession");

export type ForkImportedErrorKind =
  | "retention"
  | "gone"
  | "generic"
  /** User dismissed the mandatory checkout picker — silent, no toast. */
  | "cancelled";
export type ForkImportedState = "idle" | "forking" | "error";

export type ForkImportedOutcome =
  | { ok: true; localSessionId: string; name: string; repoPath?: string }
  | { ok: false; errorKind: ForkImportedErrorKind };

type ImportedOrigin = Pick<
  SessionImportedFrom,
  "orgId" | "sourceSessionId" | "ownerMemberId"
>;

// ============================================================================
// Pure backend resolution (unit-tested; no IO)
// ============================================================================

export type ImportedForkBackendResolution =
  | { kind: "cloud"; orgId: string }
  | { kind: "unavailable"; errorKind: ForkImportedErrorKind };

/** The remote row this import came from, if it is still shared. */
export function pickImportedRemoteSession(
  remoteSessions: readonly RemoteTeammateSessionMetadata[],
  importedFrom: ImportedOrigin
): RemoteTeammateSessionMetadata | undefined {
  return remoteSessions.find(
    (session) =>
      session.orgId === importedFrom.orgId &&
      session.sourceSessionId === importedFrom.sourceSessionId &&
      !session.deletedAt
  );
}

/**
 * Resolve `importedFrom.orgId` against the signed-in user's cloud org list.
 * Not listed ⇒ the user left the org or signed out — the caller-visible
 * 'generic' unavailable state.
 */
export function resolveImportedSessionForkBackend(
  importedFrom: ImportedOrigin,
  cloudOrgs: readonly Org2CloudOrg[]
): ImportedForkBackendResolution {
  if (cloudOrgs.some((org) => org.orgId === importedFrom.orgId)) {
    return { kind: "cloud", orgId: importedFrom.orgId };
  }
  return { kind: "unavailable", errorKind: "generic" };
}

// ============================================================================
// The hook
// ============================================================================

export function useForkImportedSession(session: Session | null | undefined) {
  const cloudOrgs = useAtomValue(org2CloudOrgsAtom);
  const [auth, setAuth] = useAtom(org2CloudAuthAtom);
  const [state, setState] = useState<ForkImportedState>("idle");
  const [errorKind, setErrorKind] = useState<ForkImportedErrorKind | null>(
    null
  );

  const importedFrom = session?.importedFrom;

  const fork = useCallback(async (): Promise<ForkImportedOutcome> => {
    const fail = (kind: ForkImportedErrorKind): ForkImportedOutcome => {
      setErrorKind(kind);
      setState("error");
      return { ok: false, errorKind: kind };
    };
    if (!importedFrom) return fail("generic");
    setState("forking");
    setErrorKind(null);
    try {
      const resolution = resolveImportedSessionForkBackend(
        importedFrom,
        cloudOrgs
      );
      if (resolution.kind === "unavailable") {
        return fail(resolution.errorKind);
      }

      if (!auth) return fail("generic");
      const fresh = await ensureFreshSession(auth);
      if (!fresh) return fail("generic");
      if (fresh !== auth) setAuth(fresh);
      // Server-side retention filter: a row that aged out simply is not
      // listed anymore → 'gone'.
      const { sessions } = await listOrgSessions(
        fresh.accessToken,
        resolution.orgId
      );
      const remoteSession = pickImportedRemoteSession(sessions, importedFrom);
      if (!remoteSession) return fail("gone");
      const result: ForkSessionResult | null = await forkTeammateSession({
        client: buildCloudSessionFetchClient(fresh.accessToken),
        profile: CLOUD_SESSION_FETCH_PROFILE,
        orgId: resolution.orgId,
        remoteSession,
      });
      if (!result) {
        // Owner has published no segments — nothing to inherit.
        return fail("generic");
      }
      setState("idle");
      return {
        ok: true,
        localSessionId: result.localSessionId,
        name: result.name,
        // The RESOLVED local checkout (forkTeammateSession), or undefined
        // when this machine has no checkout — never the owner's dead path.
        repoPath: result.repoPath,
      };
    } catch (error) {
      if (error instanceof ForkCancelledError) {
        // Quiet cancel: user dismissed the mandatory checkout picker.
        setState("idle");
        return { ok: false, errorKind: "cancelled" };
      }
      log.error("failed to fork imported session", error);
      // A fork click can race past the cloud retention window even when the
      // listing still had the row — distinct message (upgrade prompt).
      return fail(
        isOrg2SyncErrorCode(error, "ORG2_RETENTION_EXPIRED")
          ? "retention"
          : "generic"
      );
    }
  }, [importedFrom, cloudOrgs, auth, setAuth]);

  return { fork, state, errorKind };
}
