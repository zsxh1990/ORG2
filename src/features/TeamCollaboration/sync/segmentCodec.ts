/**
 * Segment wire codec — shared by the self-hosted `supabaseSyncClient` and
 * the managed `org2CloudSyncClient` (Phase 6).
 *
 * Extracted verbatim from `supabaseSyncClient.ts` so both backends build
 * byte-identical `SegmentWirePayload` bodies from the same gzip + hashing
 * pipeline (`collabGzip`). Zero behavior change to the self-hosted path.
 */
import { z } from "zod/v4";

import type { SessionEvent } from "@src/engines/SessionCore/core/types";

import type { SessionEventsSegmentInput } from "./CollabSyncBackend";
import {
  computeSegmentHash,
  gunzipBase64ToJson,
  gzipJsonToBase64,
} from "./collabGzip";

/** Wire shape of one segment inside the append/rewrite RPC body. */
export interface SegmentWirePayload {
  seq?: number;
  payloadGz: string;
  eventCount: number;
  segmentHash: string;
}

export async function toFrozenSegmentWire(
  segment: SessionEventsSegmentInput
): Promise<SegmentWirePayload> {
  return {
    seq: segment.seq,
    payloadGz: await gzipJsonToBase64(segment.events),
    eventCount: segment.events.length,
    segmentHash: await computeSegmentHash(segment.events),
  };
}

export async function toTailWire(
  tail: SessionEvent[] | null
): Promise<Omit<SegmentWirePayload, "seq"> | null> {
  if (!tail || tail.length === 0) return null;
  return {
    payloadGz: await gzipJsonToBase64(tail),
    eventCount: tail.length,
    segmentHash: await computeSegmentHash(tail),
  };
}

export async function decodeSegmentEvents(
  payloadGz: string
): Promise<SessionEvent[]> {
  return z
    .array(z.custom<SessionEvent>())
    .parse(await gunzipBase64ToJson(payloadGz));
}
