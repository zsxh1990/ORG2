/**
 * ORG2 Cloud Realtime client (inbound-sync subscription transport).
 *
 * The rest of Org2Cloud talks to the backend over raw `fetch` to REST/RPC
 * (`org2CloudClient`, `org2CloudManagementClient`, `org2CloudBackendAdapter`).
 * This module is the ONLY place `@supabase/supabase-js` is used, and ONLY for
 * its Realtime (Postgres Changes) transport — it never replaces a data-fetch
 * path. Realtime events are treated as INVALIDATION signals: a change on a
 * subscribed table for an org tells the caller "re-pull with the existing RPC",
 * so all cursor / LWW / tombstone-absence logic stays in the sync engine.
 *
 * Endpoint + anon key come from `getCloudEndpoint()` (custom-backend aware).
 * Realtime authorization runs through the table's RLS SELECT policy, so the
 * connection must carry the signed-in user's access token; `setAuth` is called
 * on connect and again whenever the token is refreshed.
 */
import {
  type RealtimeChannel,
  type RealtimePostgresChangesPayload,
  type SupabaseClient,
  createClient,
} from "@supabase/supabase-js";

import { createLogger } from "@src/hooks/logger";

import { getCloudEndpoint } from "./config";

const log = createLogger("Org2CloudRealtime");

/** Postgres schema every ORG2 Cloud table lives in. */
export const ORG2_CLOUD_SCHEMA = "org2_cloud";

/** Realtime change events we care about (soft-delete is an UPDATE). */
export type Org2CloudChangeEvent = "INSERT" | "UPDATE" | "DELETE";

export interface Org2CloudSubscribeOptions {
  /** Table name inside `org2_cloud` (e.g. `org_memberships`). */
  readonly table: string;
  /**
   * Postgres-changes row filter, e.g. `user_id=eq.<uuid>` or
   * `org_id=eq.<uuid>`. Omit to receive every authorized row change (RLS still
   * scopes it to what the user may SELECT).
   */
  readonly filter?: string;
  /** Fired for each matching change with the raw payload. */
  readonly onChange: (
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>
  ) => void;
  /**
   * Fired when the channel's subscription status changes. `subscribed` is true
   * once the server confirms `SUBSCRIBED`; false on `CHANNEL_ERROR` /
   * `TIMED_OUT` / `CLOSED`. Callers use the true-edge to trigger a compensating
   * full re-pull (events missed while disconnected).
   */
  readonly onStatus?: (subscribed: boolean) => void;
}

/**
 * A live Realtime connection for one signed-in session/endpoint. Wraps a
 * single `SupabaseClient` (realtime-only) and the channels opened against it.
 * `dispose()` tears down every channel and the socket; create a fresh
 * connection on sign-in / endpoint switch.
 */
export interface Org2CloudPresenceOptions {
  /** Channel scope, e.g. `org:<orgId>` — becomes `presence:<scope>`. */
  readonly scope: string;
  /** Stable presence key for this client (the signed-in userId). */
  readonly key: string;
  /** Initial tracked payload (displayName, viewingSessionId, …). */
  readonly payload: Record<string, unknown>;
  /**
   * Fired with the FULL channel presence state on every roster change
   * (sync/join/leave collapse into one snapshot callback).
   */
  readonly onSync: (
    state: Record<string, Array<Record<string, unknown>>>
  ) => void;
  /**
   * Fired for every broadcast frame on this channel (any event name).
   * Broadcasts are ephemeral peer-to-peer nudges (e.g. "comments changed
   * on session X — refetch"); payloads carry ids only, never content.
   */
  readonly onBroadcast?: (
    event: string,
    payload: Record<string, unknown>
  ) => void;
}

export interface Org2CloudPresenceHandle {
  /** Re-track with a new payload (e.g. viewing-session change). */
  update(payload: Record<string, unknown>): void;
  /** Fire-and-forget broadcast to every other peer on this channel. */
  send(event: string, payload: Record<string, unknown>): void;
  /** Untrack + leave the channel. */
  leave(): void;
}

export interface Org2CloudRealtimeConnection {
  /** Open a channel subscribed to one table's changes. */
  subscribe(options: Org2CloudSubscribeOptions): () => void;
  /**
   * Join a Presence channel (ephemeral who-is-here state; never touches
   * Postgres). Payload updates are event-driven — no client-side timers,
   * heartbeats ride the existing socket.
   */
  joinPresence(options: Org2CloudPresenceOptions): Org2CloudPresenceHandle;
  /** Push a refreshed access token to the live socket (RLS re-auth). */
  setAuth(accessToken: string): void;
  /** Tear down all channels and the socket. */
  dispose(): void;
}

/**
 * Build a Realtime connection for the CURRENT endpoint, authenticated as the
 * given user. The client is realtime-only: auth auto-refresh and session
 * persistence are disabled (the app owns tokens via `org2CloudAuthAtom`), so
 * this never competes with the existing auth machinery.
 */
export function createOrg2CloudRealtimeConnection(
  accessToken: string
): Org2CloudRealtimeConnection {
  const endpoint = getCloudEndpoint();
  const client: SupabaseClient = createClient(
    endpoint.supabaseUrl,
    endpoint.anonKey,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      realtime: { params: { eventsPerSecond: 5 } },
    }
  );
  client.realtime.setAuth(accessToken);

  const channels = new Set<RealtimeChannel>();
  let disposed = false;

  const subscribe = (options: Org2CloudSubscribeOptions): (() => void) => {
    if (disposed) return () => undefined;
    const { table, filter, onChange, onStatus } = options;
    // A stable, filter-derived channel name keeps re-subscribes idempotent per
    // logical subscription while staying unique across tables/filters.
    const channelName = `org2:${table}:${filter ?? "*"}`;
    const channel = client.channel(channelName);
    channel.on(
      // supabase-js overload: the literal 'postgres_changes' string.
      "postgres_changes" as never,
      {
        event: "*",
        schema: ORG2_CLOUD_SCHEMA,
        table,
        ...(filter ? { filter } : {}),
      },
      (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
        try {
          onChange(payload);
        } catch (error) {
          log.warn(`realtime onChange handler threw for ${table}:`, error);
        }
      }
    );
    channel.subscribe((status) => {
      const subscribed = status === "SUBSCRIBED";
      if (!subscribed && status !== "CLOSED") {
        log.warn(`realtime channel ${channelName} status: ${status}`);
      }
      onStatus?.(subscribed);
    });
    channels.add(channel);
    return () => {
      channels.delete(channel);
      void client.removeChannel(channel);
    };
  };

  const joinPresence = (
    options: Org2CloudPresenceOptions
  ): Org2CloudPresenceHandle => {
    if (disposed) {
      return {
        update: () => undefined,
        send: () => undefined,
        leave: () => undefined,
      };
    }
    const { scope, key, payload, onSync, onBroadcast } = options;
    const channel = client.channel(`presence:${scope}`, {
      config: { presence: { key } },
    });
    let latestPayload = payload;
    let tracked = false;
    const emit = () => {
      try {
        onSync(
          channel.presenceState() as Record<
            string,
            Array<Record<string, unknown>>
          >
        );
      } catch (error) {
        log.warn(`presence onSync handler threw for ${scope}:`, error);
      }
    };
    channel.on("presence", { event: "sync" }, emit);
    if (onBroadcast) {
      channel.on("broadcast", { event: "*" }, (frame) => {
        try {
          onBroadcast(
            String((frame as { event?: unknown }).event ?? ""),
            ((frame as { payload?: unknown }).payload ?? {}) as Record<
              string,
              unknown
            >
          );
        } catch (error) {
          log.warn(`broadcast handler threw for ${scope}:`, error);
        }
      });
    }
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") {
        tracked = true;
        void channel.track(latestPayload);
      } else if (status !== "CLOSED") {
        log.warn(`presence channel ${scope} status: ${status}`);
      }
    });
    channels.add(channel);
    return {
      update: (nextPayload) => {
        latestPayload = nextPayload;
        if (tracked) void channel.track(nextPayload);
      },
      send: (event, sendPayload) => {
        void channel.send({ type: "broadcast", event, payload: sendPayload });
      },
      leave: () => {
        channels.delete(channel);
        void channel.untrack().finally(() => {
          void client.removeChannel(channel);
        });
      },
    };
  };

  const setAuth = (token: string): void => {
    if (disposed) return;
    client.realtime.setAuth(token);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const channel of channels) void client.removeChannel(channel);
    channels.clear();
    void client.removeAllChannels();
    void client.realtime.disconnect();
  };

  return { subscribe, joinPresence, setAuth, dispose };
}
