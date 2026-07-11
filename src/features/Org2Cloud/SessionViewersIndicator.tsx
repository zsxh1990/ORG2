/**
 * Live-viewer avatars for the OPEN session, rendered in the ChatHistory
 * pagination toolbar (right of the round selector). Self-contained: reads
 * the presence atom + session store itself so the host toolbar stays
 * presentational. Renders nothing when the active session is not a cloud
 * session or nobody else is viewing it.
 */
import { useAtomValue } from "jotai";
import React, { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { org2CloudAuthAtom } from "@src/features/Org2Cloud/org2CloudAuthAtom";
import {
  org2CloudPresenceAtom,
  resolveCloudSessionRef,
  viewersForSession,
} from "@src/features/Org2Cloud/org2CloudPresenceAtom";
import { sessionsAtom } from "@src/store/session/sessionAtom/atoms";
import type { Session } from "@src/store/session/sessionAtom/types";
import { workstationActiveSessionIdAtom } from "@src/store/session/viewAtom";

const MAX_AVATARS = 3;

const SessionViewersIndicator: React.FC = () => {
  const { t } = useTranslation("navigation");
  const presenceMap = useAtomValue(org2CloudPresenceAtom);
  const selfUserId = useAtomValue(org2CloudAuthAtom)?.userId ?? null;
  const activeSessionId = useAtomValue(workstationActiveSessionIdAtom) ?? "";
  const sessions = useAtomValue(sessionsAtom) as Session[];

  const viewers = useMemo(() => {
    if (!activeSessionId) return [];
    const session = sessions.find(
      (candidate) => candidate.session_id === activeSessionId
    );
    if (!session) return [];
    const ref = resolveCloudSessionRef(session);
    if (!ref) return [];
    return viewersForSession(
      presenceMap,
      ref.orgId,
      ref.bareSessionId,
      selfUserId
    );
  }, [activeSessionId, presenceMap, selfUserId, sessions]);

  if (viewers.length === 0) return null;

  // Hover reveals the complete roster (the stack itself truncates at 3).
  const fullRoster = viewers
    .map((viewer) =>
      t("cloud.sidebar.viewerTooltip", { name: viewer.displayName })
    )
    .join("\n");
  const overflow = viewers.length - MAX_AVATARS;

  return (
    <span
      data-testid="session-viewers-indicator"
      className="ml-1 inline-flex flex-shrink-0 items-center -space-x-1"
      title={fullRoster}
    >
      {viewers.slice(0, MAX_AVATARS).map((viewer) => (
        <span
          key={viewer.userId}
          className="inline-flex h-[16px] w-[16px] items-center justify-center rounded-full bg-success-6 text-[9px] font-semibold leading-none text-white ring-1 ring-bg-1"
        >
          {(viewer.displayName || "?").slice(0, 1).toUpperCase()}
        </span>
      ))}
      {overflow > 0 && (
        <span className="inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-fill-3 px-0.5 text-[9px] font-semibold leading-none text-text-2 ring-1 ring-bg-1">
          +{overflow}
        </span>
      )}
    </span>
  );
};

export default SessionViewersIndicator;
