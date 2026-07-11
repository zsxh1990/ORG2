/* global browser, process, fetch */
/**
 * cloudOrgUiDriver.mjs — rendered-DOM driver for the managed ORG2 Cloud org
 * UI plus the `__e2e.cloud*` bridge helpers.
 *
 * Design contract (see cloud-org-ui.spec.mjs):
 * - Every user-visible action goes through the production click path
 *   (sidebar org selector, SelectionGrid cards, real inputs, header menus).
 * - `__e2e.cloud*` helpers only SEED store state that has no
 *   WebDriver-reachable entry (persisted auth atom, in-memory orgs atom,
 *   deep-link pending invite, the native-menu-only sync-level dialog) and
 *   READ store ground truth back for assertions.
 * - Two modes, decided by tests/e2e/.env:
 *   - LIVE (E2E_CLOUD_* set): the app's cloud endpoint is pointed at a REAL
 *     throwaway org2_cloud Supabase project via the Phase C endpoint
 *     override, and a real JWT is minted through the cloud harness's
 *     password-user trick (GoTrue admin create + password grant — see
 *     ORGII-cloud-infra scripts/cloud/cloud-integration-test.mjs).
 *   - OFFLINE (unset): the endpoint override points at an .invalid host so
 *     no request can ever reach the official managed backend; every surface
 *     reachable without a live backend is still exercised, the rest SKIPs
 *     loudly.
 * - No fixed sleeps: every wait is a browser.waitUntil on rendered DOM or on
 *   bridge-read store state.
 *
 * NOTE: intentionally depends only on agentOrgUiDriver.mjs — the collab
 * driver (collabOrgUiDriver.mjs) is deleted in cloud-parity Phase E and must
 * not be imported here.
 */
import {
  E2E_REPO_PATH,
  RENDER_TIMEOUT_MS,
  RUN_ID,
  execJS,
  invokeE2E,
  js,
  unwrap,
  waitForApp,
} from "./agentOrgUiDriver.mjs";

export {
  E2E_REPO_PATH,
  RENDER_TIMEOUT_MS,
  RUN_ID,
  execJS,
  invokeE2E,
  js,
  unwrap,
  waitForApp,
};

/** Live Supabase round-trips (create_org + invite mint) before render. */
export const CLOUD_CREATE_ORG_TIMEOUT_MS = 60_000;

/** Panel/section fetches against the live backend (entitlement + members). */
export const CLOUD_FETCH_TIMEOUT_MS = Number.parseInt(
  process.env.E2E_CLOUD_FETCH_TIMEOUT_MS ?? "45000",
  10
);

/**
 * `org2_cloud.schema_version` this app build speaks — MUST mirror
 * `ORG2_CLOUD_EXPECTED_SCHEMA_VERSION` in src/features/Org2Cloud/config.ts
 * (the app gates custom-endpoint sync on an exact match, so a drifted test
 * project would silently exercise a gated app; the suite skips instead).
 * v2 = migration 0002 (comment agent tasks) — the H/I task scenarios need
 * the task RPCs, so a v1-only test project skips live mode entirely.
 */
export const CLOUD_EXPECTED_SCHEMA_VERSION = Number.parseInt(
  process.env.E2E_CLOUD_EXPECTED_SCHEMA_VERSION ?? "2",
  10
);

/** Same key `org2CloudEndpointOverrideAtom` persists through (config.ts). */
const CLOUD_ENDPOINT_OVERRIDE_STORAGE_KEY =
  "orgii:org2-cloud-v1:endpointOverride";

/**
 * OFFLINE endpoint: RFC 2606 reserved TLD, so DNS resolution fails fast and
 * deterministically — no cloud request from the offline suite can ever reach
 * the OFFICIAL managed backend (which is what the app would use with no
 * override).
 */
export const OFFLINE_CLOUD_ENDPOINT = {
  webOrigin: "https://orgii-e2e-cloud-offline.invalid",
  supabaseUrl: "https://orgii-e2e-cloud-offline.invalid",
  anonKey: "orgii-e2e-offline-anon-key",
};

// ============================================================================
// Environment gating (LIVE mode)
// ============================================================================

/**
 * Reads the cloud backend credentials from the WDIO Node process env
 * (dotenv loads tests/e2e/.env). Returns null when not provisioned — the
 * LIVE scenarios must SKIP, not fail: missing credentials are an infra gap.
 *
 * Auth needs ONE of:
 * - E2E_CLOUD_SERVICE_KEY — service_role key of the THROWAWAY test project;
 *   the driver mints a fresh confirmed user via the GoTrue admin API and
 *   signs it in with the password grant (the cloud harness's
 *   password-user trick), then soft-deletes it in cleanup.
 * - E2E_CLOUD_EMAIL + E2E_CLOUD_PASSWORD — a pre-provisioned password user.
 */
export function cloudEnv() {
  const supabaseUrl = (process.env.E2E_CLOUD_SUPABASE_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
  const anonKey = (process.env.E2E_CLOUD_ANON_KEY ?? "").trim();
  if (!supabaseUrl || !anonKey) return null;
  return {
    supabaseUrl,
    anonKey,
    webOrigin:
      (process.env.E2E_CLOUD_WEB_ORIGIN ?? "").trim() ||
      "https://org2-cloud-infra.vercel.app",
    serviceKey: (process.env.E2E_CLOUD_SERVICE_KEY ?? "").trim() || null,
    email: (process.env.E2E_CLOUD_EMAIL ?? "").trim() || null,
    password: (process.env.E2E_CLOUD_PASSWORD ?? "").trim() || null,
  };
}

async function jsonRequest(url, { method = "GET", headers = {}, body } = {}) {
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { ok: response.ok, status: response.status, json };
}

/**
 * Verifies the org2_cloud schema on the target project through the same
 * anon `schema_version` RPC the app's endpoint gate uses. A missing or
 * drifted schema is a provisioning gap → `{ ready:false, reason }` so the
 * suite can skip the live scenarios honestly instead of green-washing.
 */
export async function ensureCloudSchemaReady(env) {
  const result = await jsonRequest(
    `${env.supabaseUrl}/rest/v1/rpc/schema_version`,
    {
      method: "POST",
      headers: {
        apikey: env.anonKey,
        authorization: `Bearer ${env.anonKey}`,
        "content-type": "application/json",
        "content-profile": "org2_cloud",
        "accept-profile": "org2_cloud",
      },
      body: {},
    }
  );
  if (!result.ok || typeof result.json !== "number") {
    return {
      ready: false,
      schemaVersion: null,
      reason: `schema_version() failed against ${env.supabaseUrl} (status=${result.status}) — is org2_cloud exposed and migrated?`,
    };
  }
  if (result.json !== CLOUD_EXPECTED_SCHEMA_VERSION) {
    return {
      ready: false,
      schemaVersion: result.json,
      reason: `org2_cloud schema_version=${result.json}, app expects ${CLOUD_EXPECTED_SCHEMA_VERSION} — apply the missing ORGII-cloud-infra migrations to the E2E project`,
    };
  }
  return { ready: true, schemaVersion: result.json, reason: null };
}

/**
 * Mints a real cloud JWT (the harness's password-user trick): admin-create a
 * confirmed throwaway user when a service key is provided, then sign in with
 * the GoTrue password grant. Returns `{ ok:false, reason }` when the env
 * carries no auth capability — the caller skips live scenarios.
 */
export async function provisionCloudUser(env) {
  let email = env.email;
  let password = env.password;
  let createdByAdmin = false;
  if (env.serviceKey) {
    email = `orgii-e2e-cloud-${RUN_ID}@example.com`;
    password = `Pw!orgii-e2e-${RUN_ID}`;
    const created = await jsonRequest(`${env.supabaseUrl}/auth/v1/admin/users`, {
      method: "POST",
      headers: {
        apikey: env.serviceKey,
        authorization: `Bearer ${env.serviceKey}`,
        "content-type": "application/json",
      },
      body: { email, password, email_confirm: true },
    });
    const createdId = created.json?.id ?? created.json?.user?.id;
    if (!created.ok || !createdId) {
      return {
        ok: false,
        reason: `GoTrue admin user create failed: status=${created.status} body=${JSON.stringify(created.json)?.slice(0, 200)}`,
      };
    }
    createdByAdmin = true;
  } else if (!email || !password) {
    return {
      ok: false,
      reason:
        "no cloud auth capability: set E2E_CLOUD_SERVICE_KEY (throwaway project) or E2E_CLOUD_EMAIL + E2E_CLOUD_PASSWORD",
    };
  }
  const session = await jsonRequest(
    `${env.supabaseUrl}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: { apikey: env.anonKey, "content-type": "application/json" },
      body: { email, password },
    }
  );
  const accessToken = session.json?.access_token;
  const refreshToken = session.json?.refresh_token;
  const userId = session.json?.user?.id;
  if (!session.ok || !accessToken || !refreshToken || !userId) {
    return {
      ok: false,
      reason: `password sign-in failed for ${email} (is the Email provider enabled?): status=${session.status} body=${JSON.stringify(session.json)?.slice(0, 200)}`,
    };
  }
  const expiresAt =
    typeof session.json?.expires_at === "number"
      ? session.json.expires_at
      : Math.floor(Date.now() / 1000) + (session.json?.expires_in ?? 3600);
  return {
    ok: true,
    user: { userId, email, accessToken, refreshToken, expiresAt, createdByAdmin },
  };
}

/** Best-effort soft-delete of an admin-provisioned throwaway user. */
export async function cleanupCloudUser(env, user) {
  if (!env?.serviceKey || !user?.createdByAdmin) return;
  try {
    // Soft delete is REQUIRED: orgs.owner_user_id references auth.users
    // without cascade, so a hard delete of an org owner hits the FK.
    await jsonRequest(`${env.supabaseUrl}/auth/v1/admin/users/${user.userId}`, {
      method: "DELETE",
      headers: {
        apikey: env.serviceKey,
        authorization: `Bearer ${env.serviceKey}`,
        "content-type": "application/json",
      },
      body: { should_soft_delete: true },
    });
  } catch {
    // Cleanup is hygiene, never a test failure.
  }
}

// ============================================================================
// Endpoint override (Phase C seam — resolved per call, no reload needed)
// ============================================================================

/**
 * Points every cloud client at `endpoint` via the Phase C localStorage
 * override (`getCloudEndpoint()` re-reads it on every call, so this takes
 * effect immediately). A raw localStorage write is the PRODUCTION storage
 * shape — the settings card persists through the same key/schema.
 */
export async function applyCloudEndpointOverride(endpoint) {
  const value = JSON.stringify({
    webOrigin: endpoint.webOrigin,
    supabaseUrl: endpoint.supabaseUrl,
    anonKey: endpoint.anonKey,
  });
  await execJS(`
    window.localStorage.setItem(
      ${JSON.stringify(CLOUD_ENDPOINT_OVERRIDE_STORAGE_KEY)},
      ${JSON.stringify(value)}
    );
    return true;
  `);
}

export async function clearCloudEndpointOverride() {
  await execJS(`
    window.localStorage.removeItem(
      ${JSON.stringify(CLOUD_ENDPOINT_OVERRIDE_STORAGE_KEY)}
    );
    return true;
  `);
}

// ============================================================================
// Low-level rendered helpers
// ============================================================================

export async function waitForRendered(
  selector,
  label,
  timeout = RENDER_TIMEOUT_MS
) {
  await browser.waitUntil(async () => execJS(js.exists(selector)), {
    timeout,
    interval: 250,
    timeoutMsg: `${label} never rendered: ${selector}`,
  });
}

export async function waitForGone(
  selector,
  label,
  timeout = RENDER_TIMEOUT_MS
) {
  await browser.waitUntil(async () => !(await execJS(js.exists(selector))), {
    timeout,
    interval: 250,
    timeoutMsg: `${label} never left the DOM: ${selector}`,
  });
}

export async function clickRendered(
  selector,
  label,
  timeout = RENDER_TIMEOUT_MS
) {
  await waitForRendered(selector, label, timeout);
  const result = await execJS(js.click(selector));
  if (result !== "clicked") {
    throw new Error(`${label} click failed (${selector}): ${result}`);
  }
}

export async function typeRendered(selector, value, label) {
  await waitForRendered(selector, label);
  const result = await execJS(js.inputValue(selector, value));
  if (result !== "typed") {
    throw new Error(
      `${label} input did not accept value (${selector}): ${result}`
    );
  }
}

/** Escape closes ModalSystem dialogs (escToExit defaults true). */
export async function pressEscape() {
  await execJS(`
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    return true;
  `);
}

// ============================================================================
// Create-org form (rendered production path — shared with the collab flow)
// ============================================================================

/**
 * Opens the create-org form the way a user does: sidebar org selector
 * dropdown → "Add ORG" row (the row lives INSIDE the Select dropdown portal,
 * so it must be revealed by clicking the selector first).
 */
export async function openCreateOrgFormFromSidebar() {
  unwrap(
    await invokeE2E("navigateTo", "/orgii/workstation/code"),
    "navigateTo workstation before add-org"
  );
  await clickRendered(
    '[data-testid="sidebar-org-selector"]',
    "sidebar org selector"
  );
  await clickRendered(
    '[data-testid="sidebar-add-org"]',
    "sidebar add-org action"
  );
  await waitForRendered(
    '[data-testid="create-collab-org-body"]',
    "create org form"
  );
}

// ============================================================================
// Cloud auth + orgs seeding (bridge)
// ============================================================================

/** Deterministic FAKE identity for OFFLINE mode (tokens never leave the app). */
export function offlineCloudUser() {
  return {
    userId: `e2e-cloud-user-${RUN_ID}`,
    accessToken: `e2e-offline-access-${RUN_ID}`,
    refreshToken: `e2e-offline-refresh-${RUN_ID}`,
    // Far-future expiry: ensureFreshSession never attempts a (doomed)
    // network refresh during the offline suite.
    expiresAt: Math.floor(Date.now() / 1000) + 6 * 3600,
    displayName: `E2E Cloud User ${RUN_ID}`,
    createdByAdmin: false,
  };
}

/**
 * Seeds `org2CloudOrgsAtom` and waits until the bridge reads the org back.
 * Re-seeds inside the poll: the auth write triggers a real (offline: failing)
 * `list_my_orgs` fetch that degrades to `[]` and would clobber a single
 * fire-and-forget seed that raced it.
 */
export async function seedCloudOrgUntilListed(org) {
  await browser.waitUntil(
    async () => {
      unwrap(
        await invokeE2E("cloudSeedOrgs", { orgs: [org] }),
        "cloudSeedOrgs"
      );
      const listed = unwrap(await invokeE2E("cloudListOrgs"), "cloudListOrgs");
      return (listed.orgs ?? []).some((row) => row?.orgId === org.orgId);
    },
    {
      timeout: RENDER_TIMEOUT_MS,
      interval: 500,
      timeoutMsg: `seeded cloud org ${org.orgId} never stuck in org2CloudOrgsAtom`,
    }
  );
}

/**
 * LIVE mode: waits for the real `list_my_orgs` fetch (kicked by the auth
 * seed) to land at least one org — migration 0008 auto-provisions a personal
 * org on signup, so a fresh throwaway user always has one.
 */
export async function waitForRealCloudOrgs(timeout = CLOUD_FETCH_TIMEOUT_MS) {
  let orgs = [];
  await browser.waitUntil(
    async () => {
      const listed = unwrap(await invokeE2E("cloudListOrgs"), "cloudListOrgs");
      orgs = listed.orgs ?? [];
      return orgs.length > 0;
    },
    {
      timeout,
      interval: 1_000,
      timeoutMsg:
        "list_my_orgs never returned an org for the provisioned user (0008 personal-org trigger missing?)",
    }
  );
  return orgs;
}

// ============================================================================
// Sidebar scope + panel navigation
// ============================================================================

/**
 * Selects a cloud org as the sidebar scope (dropdown option carries the
 * stable `sidebar-cloud-org-option-<orgId>` testid) and opens its management
 * panel via the explicit manage button — same two-step UX as collab orgs
 * (selection only switches scope; the panel needs `sidebar-org-manage`).
 */
export async function openCloudOrgPanelFromSidebar(orgId) {
  unwrap(
    await invokeE2E("navigateTo", "/orgii/workstation/code"),
    "navigateTo workstation before cloud org open"
  );
  await clickRendered(
    '[data-testid="sidebar-org-selector"]',
    "sidebar org selector"
  );
  await clickRendered(
    `[data-testid="sidebar-cloud-org-option-${orgId}"]`,
    `sidebar cloud org option ${orgId}`
  );
  await clickRendered(
    '[data-testid="sidebar-org-manage"]',
    "sidebar org manage button"
  );
  await waitForRendered('[data-testid="cloud-org-panel"]', "cloud org panel");
}

/**
 * Scope-only selection (no panel): used to assert the sidebar "Team
 * sessions" section, which renders whenever a cloud org is the active scope.
 */
export async function selectCloudOrgScopeFromSidebar(orgId) {
  unwrap(
    await invokeE2E("navigateTo", "/orgii/workstation/code"),
    "navigateTo workstation before cloud scope select"
  );
  await clickRendered(
    '[data-testid="sidebar-org-selector"]',
    "sidebar org selector"
  );
  await clickRendered(
    `[data-testid="sidebar-cloud-org-option-${orgId}"]`,
    `sidebar cloud org option ${orgId}`
  );
}

// ============================================================================
// Comment agent tasks (migration 0002, agent-pickup design §4/§5)
// ============================================================================
//
// Same contract as everything above: assertions and clicks stay on the
// rendered production DOM (comment composer, Assign affordance, task card,
// run dialog, sidebar chips). The two direct-RPC helpers below are test
// FIXTURE, not the surface under test:
// - `publishCloudSessionMetadata` — the production push path is the sync
//   engine's 60s pass gated on org repo scopes + the access-ladder opt-in;
//   driving that from WebDriver would be minutes of setup for a plane the
//   cloud integration harness already covers. The comments/tasks RPCs
//   assert the session row exists and is readable, so the row is seeded
//   server-side with the same `toRemoteMetadata` wire shape the engine
//   pushes (accessMode full_replay: turn anchors are server-gated on it).
// - `listCloudCommentTasks` — ground-truth read for the claim→release
//   roundtrip (`state`/`attempt` prove the FSM moved even when the UI
//   settles back to the same chip).

/**
 * ModalSystem content root — present only while a modal is open (Modal
 * returns null when not visible), so it doubles as the open/closed signal.
 */
export const MODAL_CONTENT_SELECTOR = ".liquid-modal-content";

/** Run-dialog share-replay checkbox (Checkbox renders data-checkbox-input). */
const RUN_DIALOG_SHARE_CHECKBOX_SELECTOR = `${MODAL_CONTENT_SELECTOR} input[data-checkbox-input]`;

/** Member-tier org2_cloud RPC as the provisioned user (throws on failure). */
async function cloudMemberRpc(env, accessToken, functionName, body) {
  const result = await jsonRequest(
    `${env.supabaseUrl}/rest/v1/rpc/${functionName}`,
    {
      method: "POST",
      headers: {
        apikey: env.anonKey,
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        "content-profile": "org2_cloud",
        "accept-profile": "org2_cloud",
      },
      body,
    }
  );
  if (!result.ok) {
    throw new Error(
      `${functionName} failed: status=${result.status} body=${JSON.stringify(result.json)?.slice(0, 300)}`
    );
  }
  return result.json;
}

/**
 * Seeds the session's server row via `cloud_upsert_session_metadata` (see
 * the section comment for why this is a fixture RPC and not the engine
 * push). The payload mirrors `toRemoteMetadata` (collabSyncUtils.ts): the
 * listing parses rows with RemoteTeammateSessionMetadataSchema, so the
 * required keys (id, the owner fields, sourceSessionId, title) must all
 * be present.
 */
export async function publishCloudSessionMetadata(
  env,
  user,
  { orgId, sessionId, title }
) {
  return cloudMemberRpc(
    env,
    user.accessToken,
    "cloud_upsert_session_metadata",
    {
      p_org_id: orgId,
      p_session_id: sessionId,
      metadata: {
        id: `${orgId}:${user.userId}:${sessionId}`,
        orgId,
        ownerMemberId: user.userId,
        ownerUserId: user.userId,
        ownerDisplayName: user.email ?? `e2e-cloud-${RUN_ID}`,
        ownerIdentityKind: "human",
        sourceSessionId: sessionId,
        title,
        status: "completed",
        // full_replay: cloud_add_session_comment rejects turn anchors on
        // metadata_only rows (ORG2_REPLAY_NOT_AVAILABLE).
        accessMode: "full_replay",
        visibility: "org",
        replayLevel: "replay",
        lastActivityAt: new Date().toISOString(),
      },
    }
  );
}

/** Ground-truth task rows for the org (`cloud_list_comment_tasks`). */
export async function listCloudCommentTasks(env, user, orgId) {
  const payload = await cloudMemberRpc(
    env,
    user.accessToken,
    "cloud_list_comment_tasks",
    { p_org_id: orgId }
  );
  return payload?.tasks ?? [];
}

/** Turn-anchored comment toggle (TurnCommentChrome under the user turn). */
export function turnCommentToggleSelector(anchorEventId) {
  return `[data-testid="session-comment-toggle-${anchorEventId}"]`;
}

/** Task state chip carries the model chip kind in data-state. */
export function commentTaskStateSelector(state) {
  return `[data-testid="comment-task-state"][data-state="${state}"]`;
}

export async function waitForCommentTaskState(
  state,
  timeout = RENDER_TIMEOUT_MS
) {
  await waitForRendered(
    commentTaskStateSelector(state),
    `comment task state chip (${state})`,
    timeout
  );
}

/**
 * Opens the inline per-turn comment panel through the production toggle
 * (renders only once the session resolves to a cloud comment target —
 * tagged to a member org).
 */
export async function openTurnCommentPanel(anchorEventId) {
  await clickRendered(
    turnCommentToggleSelector(anchorEventId),
    `turn comment toggle ${anchorEventId}`
  );
  await waitForRendered(
    '[data-testid="session-comment-composer"] textarea',
    "turn comment composer"
  );
}

/**
 * Types into the open panel's top-level composer and submits. The send
 * button enables only after React processes the input event, so the click
 * is retried until it lands; the posted row is the success signal (the
 * composer clears ONLY on a successful add).
 */
export async function postTurnComment(body) {
  await typeRendered(
    '[data-testid="session-comment-composer"] textarea',
    body,
    "comment composer textarea"
  );
  await browser.waitUntil(
    async () =>
      (await execJS(
        js.click('[data-testid="session-comment-composer"] button')
      )) === "clicked",
    {
      timeout: RENDER_TIMEOUT_MS,
      interval: 250,
      timeoutMsg: "comment composer send button never became clickable",
    }
  );
  await waitForRendered(
    '[data-testid="session-comment-row"]',
    "posted comment row",
    CLOUD_FETCH_TIMEOUT_MS
  );
}

/**
 * Promotes the thread head through the card's Assign affordance and waits
 * for the created task's OPEN state chip (createTask forces a listing
 * refetch, so the chip is the create-RPC's rendered receipt).
 */
export async function assignThreadToAgent(timeout = CLOUD_FETCH_TIMEOUT_MS) {
  await clickRendered(
    '[data-testid="comment-task-assign"]',
    "assign-to-agent affordance"
  );
  await waitForCommentTaskState("open", timeout);
}

/**
 * Opens the Run-here dialog from the task card and reads the share-replay
 * checkbox state once rendered. Returns { shareFullReplayChecked }.
 */
export async function openCommentTaskRunDialog() {
  await clickRendered(
    '[data-testid="comment-task-run"]',
    "comment task Run-here button"
  );
  await waitForRendered(
    RUN_DIALOG_SHARE_CHECKBOX_SELECTOR,
    "run dialog share-replay checkbox"
  );
  const checked = await execJS(`
    const box = document.querySelector(${JSON.stringify(RUN_DIALOG_SHARE_CHECKBOX_SELECTOR)});
    return box ? box.checked : null;
  `);
  return { shareFullReplayChecked: checked };
}

/** Escape = the production Modal onCancel path. */
export async function closeCommentTaskRunDialog() {
  await pressEscape();
  await waitForGone(RUN_DIALOG_SHARE_CHECKBOX_SELECTOR, "run dialog");
}

/**
 * Clicks the run dialog's primary footer action ("Start run"). The
 * ModalSystem default footer renders [cancel, primary] last in the modal's
 * DOM and `js.click` picks the LAST visible match, so the bare in-modal
 * button selector resolves to the primary action.
 */
export async function startCommentTaskRunFromDialog() {
  await clickRendered(
    `${MODAL_CONTENT_SELECTOR} button`,
    "run dialog Start-run button"
  );
  await waitForGone(MODAL_CONTENT_SELECTOR, "run dialog (submitted)");
}

/** Sidebar Team-sessions row for a session that is MINE (bare local id). */
export function cloudSessionRowSelector(sessionId) {
  return `[data-testid="sidebar-cloud-session-item-${sessionId}"]`;
}

/**
 * Agent-task chip inside the row's trailing accessory slot; variant is
 * "attention" (open count) or "active" (live-lease pulse).
 */
export function sessionTasksBadgeSelector(sessionId, variant) {
  return `${cloudSessionRowSelector(sessionId)} [data-testid="session-tasks-badge"][data-variant="${variant}"]`;
}

/**
 * Clicks every sidebar section-header refresh action. The cloud
 * Team-sessions section's refresh is the production TTL-bypass for its
 * listing (the atom caches for 60s); the buttons are hover-revealed but
 * `.click()` fires on display:none elements, and refreshing any sibling
 * section that also carries a refresh action is a harmless re-read.
 * Returns how many refresh actions were clicked.
 */
export async function clickSidebarSectionRefreshActions() {
  return execJS(`
    const buttons = Array.from(
      document.querySelectorAll('.group\\\\/section-title button')
    ).filter((button) => button.querySelector('svg.lucide-refresh-cw'));
    buttons.forEach((button) => button.click());
    return buttons.length;
  `);
}

/**
 * Waits for the session row's agent-task chip under the ACTIVE cloud
 * scope, re-clicking the section refresh each poll (the listing was
 * typically fetched BEFORE the task existed, and its TTL would otherwise
 * serve the stale rows for up to 60s). Resolves with the chip's rendered
 * text (the open-count for the "attention" variant).
 */
export async function waitForSessionTasksBadge(
  sessionId,
  variant,
  timeout = CLOUD_FETCH_TIMEOUT_MS
) {
  const selector = sessionTasksBadgeSelector(sessionId, variant);
  await browser.waitUntil(
    async () => {
      if (await execJS(js.exists(selector))) return true;
      await clickSidebarSectionRefreshActions();
      return execJS(js.exists(selector));
    },
    {
      timeout,
      interval: 2_000,
      timeoutMsg: `session tasks badge (${variant}) never rendered for ${sessionId}: ${selector}`,
    }
  );
  return execJS(js.text(selector));
}

// ============================================================================
// Session seeding for the dialog scenarios
// ============================================================================

/**
 * Seeds a minimal completed session and opens it in the chat panel so the
 * header (and its more-menu) renders. The event shapes mirror the canonical
 * chat-rendering spec factories.
 */
export async function seedAndOpenCloudEligibleSession(sessionId, title) {
  unwrap(
    await invokeE2E("seedSidebarSession", {
      sessionId,
      name: title,
      repoPath: E2E_REPO_PATH,
    }),
    "seedSidebarSession"
  );
  const base = Date.now();
  const userEventId = `user-${sessionId}`;
  const assistantEventId = `assistant-${sessionId}`;
  unwrap(
    await invokeE2E(
      "seedChatEvents",
      sessionId,
      [
        {
          id: userEventId,
          chunk_id: userEventId,
          sessionId,
          createdAt: new Date(base).toISOString(),
          functionName: "user_message",
          uiCanonical: "user_message",
          actionType: "raw",
          args: {},
          result: { type: "user", message: title, is_delta: false },
          source: "user",
          displayText: title,
          displayStatus: "completed",
          displayVariant: "message",
          activityStatus: "processed",
          isDelta: false,
        },
        {
          id: assistantEventId,
          chunk_id: assistantEventId,
          sessionId,
          createdAt: new Date(base + 1_000).toISOString(),
          functionName: "assistant_message",
          uiCanonical: "agent_message",
          actionType: "assistant",
          args: {},
          result: {
            content: "CLOUD_E2E_OK",
            observation: "CLOUD_E2E_OK",
            is_delta: false,
            role: "assistant",
          },
          source: "assistant",
          displayText: "CLOUD_E2E_OK",
          displayStatus: "completed",
          displayVariant: "message",
          activityStatus: "agent",
          isDelta: false,
        },
      ],
      { chatPanelMaximized: true }
    ),
    "seedChatEvents"
  );
}
