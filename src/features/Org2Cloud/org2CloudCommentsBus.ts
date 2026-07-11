/** Realtime nudge bus for the session-comments plane: id-only broadcast frames that trigger RPC refetches. */
import { atom } from "jotai";

import { createLogger } from "@src/hooks/logger";

const log = createLogger("Org2CloudCommentsBus");

export const COMMENTS_CHANGED_EVENT = "comments-changed";

/** `orgId|sessionId` → monotonically increasing nudge counter. */
export const org2CloudCommentsSignalAtom = atom<Record<string, number>>({});

export function commentsSignalKey(orgId: string, sessionId: string): string {
  return `${orgId}|${sessionId}`;
}

type BroadcastSender = (
  event: string,
  payload: Record<string, unknown>
) => void;

const senders = new Map<string, BroadcastSender>();

/** Wired by useOrg2CloudRealtime while an org's channel is open. */
export function registerCommentsBroadcaster(
  orgId: string,
  sender: BroadcastSender
): () => void {
  senders.set(orgId, sender);
  return () => {
    if (senders.get(orgId) === sender) senders.delete(orgId);
  };
}

/** Fire-and-forget nudge to other org members that a session's comments/tasks changed. */
export function broadcastCommentsChanged(
  orgId: string,
  sessionId: string
): void {
  const sender = senders.get(orgId);
  if (!sender) {
    log.warn(`no broadcaster registered for org ${orgId} (channel not open)`);
    return;
  }
  sender(COMMENTS_CHANGED_EVENT, { sessionId });
}
