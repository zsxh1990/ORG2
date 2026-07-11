/**
 * Realtime nudge bus for the session-comments plane (comments + agent
 * tasks). Rides the per-org presence channel's Broadcast lane — ephemeral
 * id-only frames, never content:
 *
 *   sender: any client whose comment/task RPC succeeded
 *     → broadcast "comments-changed" {sessionId}
 *   receiver: useOrg2CloudRealtime bumps `org2CloudCommentsSignalAtom`
 *     → any mounted comments surface for that (orgId, sessionId) force-
 *       refetches through the gated RPC (authoritative read).
 *
 * This removes every cross-client staleness gap in the plane WITHOUT
 * exposing the tables to Realtime (cloud_comment_tasks carries the lease
 * token; comments respect the access ladder only through the RPCs) and
 * WITHOUT any polling. The org_change_signals → engine pull path remains
 * as the server-side fallback for changes no client broadcast (GDPR
 * erasure, lease expiry).
 */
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

/**
 * Nudge every other org member that a session's comments/tasks changed.
 * Fire-and-forget: local UI already updated optimistically; peers without
 * the channel (offline) converge via the engine's fallback pull.
 */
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
