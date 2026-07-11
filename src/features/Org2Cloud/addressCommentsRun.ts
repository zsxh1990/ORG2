/** React-free "address comments" round: one in-place agent turn on the owning local session over every unresolved thread, then one parsed reply per thread. */
import { atom } from "jotai";

import { eventStoreProxy } from "@src/engines/SessionCore/core/store/EventStoreProxy";
import { SessionService } from "@src/engines/SessionCore/services/SessionService";
import { createLogger } from "@src/hooks/logger";
import { TERMINAL_STATUSES } from "@src/types/session/session";
import { getInstrumentedStore } from "@src/util/core/state/instrumentedStore";

import {
  type AddressableThread,
  buildAddressCommentsBriefing,
  collectAddressableThreads,
  parseAddressReplies,
} from "./addressComments";
import { commitRefreshedAuth, org2CloudAuthAtom } from "./org2CloudAuthAtom";
import { ensureFreshSession } from "./org2CloudClient";
import { broadcastCommentsChanged } from "./org2CloudCommentsBus";
import {
  type CloudSessionComment,
  addSessionComment,
  listSessionComments,
} from "./org2CloudCommentsClient";

const log = createLogger("addressCommentsRun");

const STATUS_POLL_INTERVAL_MS = 4000;
const RUN_DEADLINE_MS = 15 * 60_000;
const FALLBACK_REPLY_MAX_CHARS = 4000;

export const addressRunActiveAtom = atom<Record<string, boolean>>({});
addressRunActiveAtom.debugLabel = "addressRunActiveAtom";

export function isAddressRunActive(localSessionId: string): boolean {
  return Boolean(
    getInstrumentedStore().get(addressRunActiveAtom)[localSessionId]
  );
}

function setAddressRunActive(localSessionId: string, active: boolean): void {
  getInstrumentedStore().set(addressRunActiveAtom, (current) => {
    if (active) return { ...current, [localSessionId]: true };
    if (!(localSessionId in current)) return current;
    const { [localSessionId]: _removed, ...rest } = current;
    return rest;
  });
}

async function freshAccessToken(): Promise<string> {
  const store = getInstrumentedStore();
  const current = store.get(org2CloudAuthAtom);
  if (!current) {
    throw new Error("org2 cloud sign-in required for an address-comments run");
  }
  const fresh = await ensureFreshSession(current);
  if (!fresh) {
    throw new Error("org2 cloud session refresh failed");
  }
  commitRefreshedAuth(
    (updater) => store.set(org2CloudAuthAtom, updater),
    current,
    fresh
  );
  return fresh.accessToken;
}

export interface AddressRoundEventLike {
  id: string;
  displayText?: string;
}

export function attachAnchorExcerpts(
  threads: readonly AddressableThread[],
  comments: readonly CloudSessionComment[],
  events: readonly AddressRoundEventLike[]
): AddressableThread[] {
  const eventTextById = new Map<string, string>();
  for (const event of events) {
    if (event.displayText) eventTextById.set(event.id, event.displayText);
  }
  const eventIdByCommentId = new Map<string, string>();
  for (const comment of comments) {
    if (comment.eventId) eventIdByCommentId.set(comment.id, comment.eventId);
  }
  return threads.map((thread) => {
    const eventId = eventIdByCommentId.get(thread.headId);
    const anchorExcerpt = eventId ? eventTextById.get(eventId) : undefined;
    return anchorExcerpt ? { ...thread, anchorExcerpt } : thread;
  });
}

export async function readRunSummaryFromEventStore(
  sessionId: string
): Promise<string | undefined> {
  const events = await eventStoreProxy.getPersistedEvents(sessionId);
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.source !== "assistant") continue;
    const actionType = event.actionType ?? "";
    if (
      actionType.includes("thinking") ||
      actionType.includes("reasoning") ||
      actionType.includes("tool")
    ) {
      continue;
    }
    const text = (event.displayText || "").trim();
    if (text.length > 0) return text;
  }
  return undefined;
}

export interface AddressRoundInput {
  orgId: string;
  cloudSessionId: string;
  localSessionId: string;
}

export type AddressRoundResult =
  | { status: "skipped_active" }
  | { status: "no_threads" }
  | { status: "ran"; threadCount: number; replyCount: number; summary: string };

export async function runAddressCommentsRound(
  input: AddressRoundInput
): Promise<AddressRoundResult> {
  const { orgId, cloudSessionId, localSessionId } = input;
  if (isAddressRunActive(localSessionId)) return { status: "skipped_active" };
  setAddressRunActive(localSessionId, true);
  try {
    const listToken = await freshAccessToken();
    const { comments } = await listSessionComments(
      listToken,
      orgId,
      cloudSessionId
    );
    let threads = collectAddressableThreads(comments);
    if (threads.length === 0) return { status: "no_threads" };
    const anchorEvents = await eventStoreProxy
      .getPersistedEvents(localSessionId)
      .catch(() => []);
    threads = attachAnchorExcerpts(threads, comments, anchorEvents);

    const briefing = buildAddressCommentsBriefing(threads);
    await SessionService.sendMessage({
      sessionId: localSessionId,
      content: briefing.content,
      displayText: briefing.displayText,
    });
    const deadline = Date.now() + RUN_DEADLINE_MS;
    for (;;) {
      await new Promise((resolve) =>
        setTimeout(resolve, STATUS_POLL_INTERVAL_MS)
      );
      const { status } = await SessionService.getStatus({
        sessionId: localSessionId,
      });
      if (TERMINAL_STATUSES.has(String(status))) break;
      if (Date.now() > deadline) {
        throw new Error("address-comments run timed out");
      }
    }

    const summary = (await readRunSummaryFromEventStore(localSessionId)) ?? "";
    const validIds = new Set(threads.map((thread) => thread.headId));
    let replies = parseAddressReplies(summary, validIds);
    if (replies.length === 0 && summary.length > 0) {
      replies = [
        {
          commentId: threads[0].headId,
          body: summary.slice(0, FALLBACK_REPLY_MAX_CHARS),
        },
      ];
    }
    for (const reply of replies) {
      const replyToken = await freshAccessToken();
      await addSessionComment(replyToken, {
        orgId,
        sessionId: cloudSessionId,
        body: reply.body,
        parentId: reply.commentId,
      });
    }
    broadcastCommentsChanged(orgId, cloudSessionId);
    log.info(
      `address round on ${localSessionId}: ${threads.length} thread(s), ${replies.length} repl(ies)`
    );
    return {
      status: "ran",
      threadCount: threads.length,
      replyCount: replies.length,
      summary,
    };
  } finally {
    setAddressRunActive(localSessionId, false);
  }
}
