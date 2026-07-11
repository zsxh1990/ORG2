/**
 * One org section of the cloud session share dialog: directed member shares
 * + one-shot link shares with revocation, backed by the 0012 share RPCs.
 * Modeled on the self-hosted `useSessionShareOrgSectionModel`, minus the
 * override/visibility pills (the cloud access ladder lives in
 * CloudSyncLevelDialog).
 *
 * Shares are granted at 'replay' level — a deliberate share means "watch
 * this session", and the server's resolve path only honors replay link
 * shares anyway.
 */
import { useAtom } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Session } from "@src/store/session/sessionAtom/types";

import { commitRefreshedAuth, org2CloudAuthAtom } from "../org2CloudAuthAtom";
import {
  type CloudOrgMember,
  ensureFreshSession,
  listOrgMembers,
} from "../org2CloudClient";
import { buildCloudSessionShareLink } from "../org2CloudOrgManagement";
import type { Org2CloudOrg } from "../org2CloudOrgsAtom";
import {
  CLOUD_SHARE_LEVEL,
  type CloudSessionShareRecord,
  createCloudSessionShare,
  isCloudShareActive,
  listCloudSessionShares,
  revokeCloudSessionShare,
} from "../org2CloudSharesClient";

export function useCloudShareOrgSectionModel({
  session,
  org,
}: {
  session: Session;
  org: Org2CloudOrg;
}) {
  const [auth, setAuth] = useAtom(org2CloudAuthAtom);
  const [shares, setShares] = useState<CloudSessionShareRecord[]>([]);
  const [members, setMembers] = useState<CloudOrgMember[]>([]);
  const [sharesError, setSharesError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  /** Plaintext link of the share created in THIS dialog session — shown once. */
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [createdLinkCopied, setCreatedLinkCopied] = useState(false);

  // Latest auth via ref so token-refresh writes don't recreate callbacks
  // (useCloudSessionActions idiom).
  const authRef = useRef(auth);
  useEffect(() => {
    authRef.current = auth;
  }, [auth]);
  const selfUserId = auth?.userId ?? null;

  const freshAccessToken = useCallback(async (): Promise<string | null> => {
    const current = authRef.current;
    if (!current) return null;
    const fresh = await ensureFreshSession(current);
    if (!fresh) return null;
    commitRefreshedAuth(setAuth, current, fresh);
    return fresh.accessToken;
  }, [setAuth]);

  const refreshShares = useCallback(async () => {
    const accessToken = await freshAccessToken();
    if (!accessToken) return;
    try {
      const rows = await listCloudSessionShares(
        accessToken,
        org.orgId,
        session.session_id
      );
      setShares(rows.filter((row) => isCloudShareActive(row)));
      setSharesError(null);
    } catch (error) {
      // Most common cause: the session row does not exist server-side yet
      // (never pushed). The dialog stays usable — share actions surface the
      // same error on demand.
      setShares([]);
      setSharesError(error instanceof Error ? error.message : String(error));
    }
  }, [freshAccessToken, org.orgId, session.session_id]);

  useEffect(() => {
    void refreshShares();
  }, [refreshShares]);

  // Roster for the directed multi-select. `[]` on failure (listOrgMembers
  // swallows errors by design) — the picker just renders empty.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const accessToken = await freshAccessToken();
      if (!accessToken) return;
      const roster = await listOrgMembers(accessToken, org.orgId);
      if (!cancelled) setMembers(roster);
    })();
    return () => {
      cancelled = true;
    };
  }, [freshAccessToken, org.orgId]);

  const activeGranteeIds = useMemo(
    () =>
      new Set(
        shares
          .map((share) => share.granteeUserId)
          .filter((id): id is string => Boolean(id))
      ),
    [shares]
  );

  // Active members minus self and minus members already holding a grant.
  const grantableMembers = useMemo(
    () =>
      members.filter(
        (member) =>
          member.status === "active" &&
          member.userId !== selfUserId &&
          !activeGranteeIds.has(member.userId)
      ),
    [activeGranteeIds, members, selfUserId]
  );

  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of members) {
      map.set(member.userId, member.displayName ?? member.userId);
    }
    return map;
  }, [members]);

  const handleToggleMember = useCallback((userId: string) => {
    setSelectedMemberIds((current) =>
      current.includes(userId)
        ? current.filter((id) => id !== userId)
        : [...current, userId]
    );
  }, []);

  const grantableIds = useMemo(
    () => grantableMembers.map((member) => member.userId),
    [grantableMembers]
  );

  // "Everyone" is checked only when every currently-grantable member is
  // selected (empty roster ⇒ not checked). Toggling flips the whole roster:
  // select-all replaces the selection with the exact grantable set (so stale
  // ids from a roster change can't linger), deselect-all clears it.
  const allGrantableSelected =
    grantableIds.length > 0 &&
    grantableIds.every((id) => selectedMemberIds.includes(id));

  const handleToggleSelectAll = useCallback(() => {
    setSelectedMemberIds((current) => {
      const everySelected =
        grantableIds.length > 0 &&
        grantableIds.every((id) => current.includes(id));
      return everySelected ? [] : [...grantableIds];
    });
  }, [grantableIds]);

  const handleCreateDirectedShares = useCallback(async () => {
    if (selectedMemberIds.length === 0) return;
    setBusy(true);
    const accessToken = await freshAccessToken();
    if (!accessToken) {
      setSharesError("Not signed in");
      setBusy(false);
      return;
    }
    // One grant per member. A mid-batch failure must not lose the grants that
    // already succeeded, nor re-issue them on retry — keep only the members
    // that still failed selected and always reconcile against the server
    // (refreshShares drops already-granted members from grantableMembers, so a
    // retry can't create duplicate shares for the ones that went through).
    const failed: string[] = [];
    let firstError: string | null = null;
    for (const granteeUserId of selectedMemberIds) {
      try {
        await createCloudSessionShare(accessToken, {
          orgId: org.orgId,
          sessionId: session.session_id,
          level: CLOUD_SHARE_LEVEL.REPLAY,
          granteeUserId,
        });
      } catch (error) {
        failed.push(granteeUserId);
        if (!firstError) {
          firstError = error instanceof Error ? error.message : String(error);
        }
      }
    }
    setSelectedMemberIds(failed);
    setSharesError(firstError);
    await refreshShares();
    setBusy(false);
  }, [
    freshAccessToken,
    org.orgId,
    refreshShares,
    selectedMemberIds,
    session.session_id,
  ]);

  const handleCreateLinkShare = useCallback(async () => {
    setBusy(true);
    try {
      const accessToken = await freshAccessToken();
      if (!accessToken) throw new Error("Not signed in");
      const { shareToken } = await createCloudSessionShare(accessToken, {
        orgId: org.orgId,
        sessionId: session.session_id,
        level: CLOUD_SHARE_LEVEL.REPLAY,
      });
      if (!shareToken) throw new Error("Share token missing");
      const link = buildCloudSessionShareLink(shareToken);
      // The plaintext exists only here: copy immediately and keep it visible
      // until the dialog closes — it cannot be re-derived.
      setCreatedLink(link);
      try {
        await navigator.clipboard.writeText(link);
        setCreatedLinkCopied(true);
      } catch {
        setCreatedLinkCopied(false);
      }
      setSharesError(null);
      await refreshShares();
    } catch (error) {
      setSharesError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [freshAccessToken, org.orgId, refreshShares, session.session_id]);

  const handleRevokeShare = useCallback(
    async (shareId: string) => {
      setBusy(true);
      try {
        const accessToken = await freshAccessToken();
        if (!accessToken) throw new Error("Not signed in");
        await revokeCloudSessionShare(accessToken, org.orgId, shareId);
        setSharesError(null);
        await refreshShares();
      } catch (error) {
        setSharesError(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(false);
      }
    },
    [freshAccessToken, org.orgId, refreshShares]
  );

  return {
    shares,
    sharesError,
    busy,
    grantableMembers,
    memberNameById,
    selectedMemberIds,
    createdLink,
    createdLinkCopied,
    canShare: auth !== null,
    allGrantableSelected,
    handleToggleSelectAll,
    handleToggleMember,
    handleCreateDirectedShares,
    handleCreateLinkShare,
    handleRevokeShare,
  };
}
