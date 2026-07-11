/* global browser, describe, before, after, it, process, console */
/* eslint-disable no-console */
/**
 * cloud-org-ui.spec.mjs — rendered UI E2E for the MANAGED ORG2 Cloud org
 * surfaces (cloud-parity Phase D, run BEFORE the self-hosted track is
 * deleted in Phase E).
 *
 * Coverage model (one app instance, two backend modes):
 * - OFFLINE (default, no env): the cloud endpoint override points at an
 *   .invalid host (nothing can reach the official backend); every surface
 *   reachable WITHOUT a live backend is exercised through the production
 *   click path — CLOUD create/join form cards + signed-out gates, the
 *   join-invite dialog, cloud org scope + panel shell, the sidebar "Team
 *   sessions" section, the per-session sync-level dialog, and the cloud
 *   share dialog. Backend-dependent assertions SKIP with a visible reason.
 * - LIVE (E2E_CLOUD_* set in tests/e2e/.env): the SAME flows run against a
 *   real throwaway org2_cloud Supabase project — a real JWT is minted via
 *   the cloud harness's password-user trick and pre-seeded into the auth
 *   store, `list_my_orgs` / entitlement / member fetches are real, and the
 *   CLOUD create form performs a real `create_org` round-trip.
 *
 * HONESTY GATES (anti-false-prosperity, same regime as collab-org-ui):
 * - Missing E2E_CLOUD_* env, a schema_version mismatch, or a failed user
 *   provision SKIPS the live scenarios with an explicit reason — the
 *   offline scenarios still run and must PASS.
 * - `__e2e.cloud*` helpers only seed store state that has no
 *   WebDriver-reachable entry (persisted auth atom, in-memory orgs atom,
 *   deep-link pending invite, the native-context-menu-only sync-level
 *   dialog); every assertion is on the rendered production DOM.
 *
 * Requires for LIVE (tests/e2e/.env):
 *   E2E_CLOUD_SUPABASE_URL, E2E_CLOUD_ANON_KEY — throwaway Supabase project
 *   provisioned with the ORGII-cloud-infra migrations (schema_version must
 *   match the app's ORG2_CLOUD_EXPECTED_SCHEMA_VERSION — v2/0002 now, so
 *   the comment-task scenarios H/I always have the task RPCs when live).
 *   Plus ONE of:
 *   E2E_CLOUD_SERVICE_KEY                       — mint + clean up a user
 *   E2E_CLOUD_EMAIL + E2E_CLOUD_PASSWORD        — pre-provisioned user
 *
 * COMMENT AGENT TASKS (scenarios H/I, agent-pickup design §5 "E2E"):
 * assign → task chip → sidebar badge run LIVE-only (comments/tasks are
 * real RPCs against a session row seeded server-side — see
 * publishCloudSessionMetadata in the driver). The Run-here path is SMOKE
 * only, split by a second gate:
 *   - default: scenario H stops after the run dialog opens with the
 *     share-replay checkbox defaulted OFF (fresh org ⇒ access-ladder
 *     default is not full_replay — the privacy ratchet assertion);
 *   - E2E_CLOUD_RUN=1: additionally clicks "Start run" and asserts the
 *     claim→release roundtrip. This suite never publishes replay segments,
 *     so the runner DETERMINISTICALLY claims (attempt 0→1), finds no
 *     eventsEpoch, releases, and ends in the local no_replay outcome —
 *     the task returns to `open` with the attempt consumed. The full
 *     fork + agent-turn + report roundtrip needs a real model account and
 *     a published replay, and stays out of E2E scope (covered by the
 *     runner unit suite and the cloud integration harness).
 *
 * Invocation (NOT part of the vitest run; needs the webdriver app build,
 * i.e. src-tauri/target/debug binary consumed by wdio.conf.mjs):
 *   cd tests/e2e && npm test -- --spec specs/core/cloud-org-ui.spec.mjs
 */
import {
  CLOUD_CREATE_ORG_TIMEOUT_MS,
  CLOUD_FETCH_TIMEOUT_MS,
  E2E_REPO_PATH,
  OFFLINE_CLOUD_ENDPOINT,
  RENDER_TIMEOUT_MS,
  RUN_ID,
  applyCloudEndpointOverride,
  assignThreadToAgent,
  cleanupCloudUser,
  clearCloudEndpointOverride,
  clickRendered,
  closeCommentTaskRunDialog,
  cloudEnv,
  ensureCloudSchemaReady,
  execJS,
  invokeE2E,
  listCloudCommentTasks,
  offlineCloudUser,
  openCloudOrgPanelFromSidebar,
  openCommentTaskRunDialog,
  openCreateOrgFormFromSidebar,
  openTurnCommentPanel,
  postTurnComment,
  pressEscape,
  provisionCloudUser,
  publishCloudSessionMetadata,
  seedAndOpenCloudEligibleSession,
  seedCloudOrgUntilListed,
  selectCloudOrgScopeFromSidebar,
  startCommentTaskRunFromDialog,
  typeRendered,
  unwrap,
  waitForApp,
  waitForCommentTaskState,
  waitForGone,
  waitForRealCloudOrgs,
  waitForRendered,
  waitForSessionTasksBadge,
} from "../../support/core/cloudOrgUiDriver.mjs";

const OFFLINE_ORG_ID = `e2e-cloud-org-${RUN_ID}`;
const OFFLINE_ORG_NAME = `E2E Cloud Org ${RUN_ID}`;
const LIVE_CREATED_ORG_NAME = `E2E Cloud Created ${RUN_ID}`;
const SYNC_LEVEL_SESSION_ID = `e2e-cloud-sync-${RUN_ID}`;
const SHARE_SESSION_ID = `e2e-cloud-share-${RUN_ID}`;
const TASK_SESSION_ID = `e2e-cloud-task-${RUN_ID}`;
const TASK_SESSION_TITLE = `E2E cloud task ${RUN_ID}`;
const TASK_COMMENT_BODY = `E2E agent task ${RUN_ID}: tighten the error handling in this turn`;
/** Second gate for the Run-here smoke roundtrip (see the header). */
const RUN_LEG_ENABLED = (process.env.E2E_CLOUD_RUN ?? "").trim() === "1";

describe("Cloud org rendered UI (managed ORG2 Cloud)", function () {
  /** Non-null only when the LIVE gates all passed. */
  let env = null;
  let liveUser = null;
  let live = false;
  /** Org the scope/panel/dialog scenarios run under (live: personal org). */
  let orgId = null;
  /** Set by scenario H once the agent task exists (scenario I's gate). */
  let taskAssigned = false;

  before(async function () {
    this.timeout(120_000);
    await waitForApp();
    // Baseline reset: webview localStorage persists across runs, so a
    // previous run's (or the user's own) cloud sign-in and endpoint override
    // must never leak into this suite's signed-out assertions.
    unwrap(await invokeE2E("cloudClearAuthState"), "cloudClearAuthState");

    env = cloudEnv();
    if (!env) {
      console.warn(
        "[cloud-e2e] OFFLINE mode: E2E_CLOUD_SUPABASE_URL / E2E_CLOUD_ANON_KEY not set in tests/e2e/.env — backend-dependent scenarios will SKIP (provisioning gap, not a product failure)."
      );
    } else {
      const readiness = await ensureCloudSchemaReady(env);
      if (!readiness.ready) {
        console.warn(
          `[cloud-e2e] OFFLINE mode (live gates failed): ${readiness.reason}. Skipping live scenarios instead of green-washing — NOT a pass for the live path.`
        );
        env = null;
      } else {
        const provisioned = await provisionCloudUser(env);
        if (!provisioned.ok) {
          console.warn(
            `[cloud-e2e] OFFLINE mode (live gates failed): ${provisioned.reason}.`
          );
          env = null;
        } else {
          liveUser = provisioned.user;
          console.log(
            `[cloud-e2e] LIVE mode: schemaVersion=${readiness.schemaVersion}, user=${liveUser.email}.`
          );
        }
      }
    }
    live = Boolean(env && liveUser);

    // Point EVERY cloud client at the suite's backend through the Phase C
    // endpoint override (resolved per call — no reload needed). Offline uses
    // an .invalid host so no request can reach the official managed project.
    await applyCloudEndpointOverride(
      live
        ? {
            webOrigin: env.webOrigin,
            supabaseUrl: env.supabaseUrl,
            anonKey: env.anonKey,
          }
        : OFFLINE_CLOUD_ENDPOINT
    );
  });

  after(async function () {
    this.timeout(60_000);
    // Hygiene only — never a test failure.
    try {
      await invokeE2E("cloudCloseSyncLevelDialog");
      await pressEscape();
      await invokeE2E("cloudClearAuthState");
      await clearCloudEndpointOverride();
    } catch {
      // App window may already be gone at teardown.
    }
    if (live) await cleanupCloudUser(env, liveUser);
  });

  it("A. renders the CLOUD source card with its signed-out gates", async function () {
    this.timeout(120_000);
    await openCreateOrgFormFromSidebar();
    await clickRendered(
      '[data-testid="create-collab-org-source-cloud"]',
      "cloud source card"
    );
    // Signed out (baseline reset in before): the sign-in hint must render —
    // the classic silent-disabled-button trap this hint exists to prevent.
    await waitForRendered(
      '[data-testid="create-cloud-org-sign-in-hint"]',
      "cloud sign-in hint"
    );
    await clickRendered(
      '[data-testid="create-collab-org-mode-create"]',
      "create mode card"
    );
    await typeRendered(
      '[data-testid="create-collab-org-name"]',
      OFFLINE_ORG_NAME,
      "org name"
    );
    // With the name filled, the ONLY remaining create gate is the missing
    // cloud account — submit must stay disabled (canSubmit's auth gate).
    const submitState = await execJS(`
      const button = document.querySelector('[data-testid="create-collab-org-submit"]');
      return button ? { disabled: button.disabled } : null;
    `);
    if (!submitState || submitState.disabled !== true) {
      throw new Error(
        `signed-out cloud create submit should be disabled: ${JSON.stringify(submitState)}`
      );
    }
    // Cloud identity comes from the account — the Supabase coordinate and
    // join-as fields of the self-hosted flavor must NOT render.
    const strayFields = await execJS(`
      return {
        supabaseUrl: !!document.querySelector('[data-testid="create-collab-org-supabase-url"]'),
        anonKey: !!document.querySelector('[data-testid="create-collab-org-anon-key"]'),
        displayName: !!document.querySelector('[data-testid="create-collab-org-display-name"]'),
      };
    `);
    if (strayFields.supabaseUrl || strayFields.anonKey || strayFields.displayName) {
      throw new Error(
        `cloud source rendered self-hosted-only fields: ${JSON.stringify(strayFields)}`
      );
    }
    // Join flavor: the invite input replaces the org name.
    await clickRendered(
      '[data-testid="create-collab-org-mode-join"]',
      "join mode card"
    );
    await waitForRendered(
      '[data-testid="create-collab-org-invite"]',
      "cloud join invite input"
    );
  });

  it("B. opens the join dialog from a parsed cloud invite deep link (signed-out CTA)", async function () {
    this.timeout(60_000);
    unwrap(
      await invokeE2E("navigateTo", "/orgii/workstation/code"),
      "navigateTo workstation before join dialog"
    );
    // The helper runs the PRODUCTION orgii://cloud/join parser — a malformed
    // link fails here exactly like the deep-link handler would reject it.
    unwrap(
      await invokeE2E("cloudSeedPendingInvite", {
        link: `orgii://cloud/join?invite=e2e-cloud-invite-${RUN_ID}`,
      }),
      "cloudSeedPendingInvite"
    );
    await waitForRendered(
      '[data-testid="cloud-join-org-dialog"]',
      "cloud join dialog"
    );
    // Signed out: sign-in CTA instead of the confirm button.
    const buttons = await execJS(`
      return {
        signIn: !!document.querySelector('[data-testid="cloud-join-org-sign-in"]'),
        confirm: !!document.querySelector('[data-testid="cloud-join-org-confirm"]'),
      };
    `);
    if (!buttons.signIn || buttons.confirm) {
      throw new Error(
        `signed-out join dialog should offer sign-in only: ${JSON.stringify(buttons)}`
      );
    }
    await pressEscape();
    await waitForGone(
      '[data-testid="cloud-join-org-dialog"]',
      "cloud join dialog (one-shot consume)"
    );
  });

  it("C. signs in via pre-seeded JWT and renders the cloud org scope + management panel", async function () {
    this.timeout(180_000);
    if (live) {
      await invokeE2E("cloudSeedAuthState", {
        supabaseUrl: env.supabaseUrl,
        anonKey: env.anonKey,
        userId: liveUser.userId,
        accessToken: liveUser.accessToken,
        refreshToken: liveUser.refreshToken,
        expiresAt: liveUser.expiresAt,
      });
      // Real `list_my_orgs`: the 0008 signup trigger auto-provisions a
      // personal org, so the fresh throwaway user always lands one.
      const orgs = await waitForRealCloudOrgs();
      orgId = orgs[0].orgId;
    } else {
      const user = offlineCloudUser();
      await invokeE2E("cloudSeedAuthState", {
        supabaseUrl: OFFLINE_CLOUD_ENDPOINT.supabaseUrl,
        anonKey: OFFLINE_CLOUD_ENDPOINT.anonKey,
        userId: user.userId,
        accessToken: user.accessToken,
        refreshToken: user.refreshToken,
        expiresAt: user.expiresAt,
        displayName: user.displayName,
      });
      orgId = OFFLINE_ORG_ID;
      await seedCloudOrgUntilListed({
        orgId,
        name: OFFLINE_ORG_NAME,
        role: "owner",
      });
    }

    await openCloudOrgPanelFromSidebar(orgId);

    if (!live) {
      console.warn(
        "[cloud-e2e] SKIP panel ready-state sections (plan badge, invites, members, repo scopes): no live backend — the panel shell + error state is the offline-reachable surface."
      );
      return;
    }
    // Ready state against the REAL backend: entitlement + members landed.
    await waitForRendered(
      '[data-testid="cloud-org-plan-badge"]',
      "plan badge",
      CLOUD_FETCH_TIMEOUT_MS
    );
    await waitForRendered(
      '[data-testid="cloud-org-default-access"]',
      "default sync level section"
    );
    await waitForRendered(
      '[data-testid="cloud-org-repo-scope"]',
      "repo scopes section"
    );
    await waitForRendered(
      '[data-testid="cloud-org-member-row"]',
      "members section (self row)"
    );
    // Owner of the personal org ⇒ admin surfaces render.
    await waitForRendered(
      '[data-testid="cloud-org-invites"]',
      "invites card (admin)"
    );
    await waitForRendered(
      '[data-testid="cloud-org-settings"]',
      "org settings section (admin)"
    );
  });

  it("D. renders the sidebar Team sessions section under the cloud scope", async function () {
    this.timeout(60_000);
    if (!orgId) throw new Error("scenario C did not establish a cloud org");
    await selectCloudOrgScopeFromSidebar(orgId);
    // Empty/loading/error states all funnel into this stable row — offline
    // renders the load-error label, live renders the empty label; both prove
    // the section mounted for the cloud scope.
    await waitForRendered(
      '[data-testid="cloud-team-sessions-empty"]',
      "cloud team-sessions section state row"
    );
  });

  it("E. opens the per-session cloud sync-level dialog", async function () {
    this.timeout(60_000);
    if (!orgId) throw new Error("scenario C did not establish a cloud org");
    unwrap(
      await invokeE2E("seedSidebarSession", {
        sessionId: SYNC_LEVEL_SESSION_ID,
        name: `E2E cloud sync level ${RUN_ID}`,
        repoPath: E2E_REPO_PATH,
      }),
      "seedSidebarSession(sync level)"
    );
    // The dialog's only production entry is a NATIVE Tauri context-menu item
    // (not WebDriver-reachable) — the bridge sets the same open-state atom
    // that menu action sets; everything asserted below is the real rendered
    // dialog.
    unwrap(
      await invokeE2E("cloudOpenSyncLevelDialog", {
        sessionId: SYNC_LEVEL_SESSION_ID,
      }),
      "cloudOpenSyncLevelDialog"
    );
    await waitForRendered(
      `[data-testid="session-sync-level-org-${orgId}"]`,
      "sync level org row"
    );
    const selects = await execJS(`
      return {
        mode: !!document.querySelector('[data-testid="session-sync-level-mode-${orgId}"]'),
        visibility: !!document.querySelector('[data-testid="session-sync-level-visibility-${orgId}"]'),
      };
    `);
    if (!selects.mode || !selects.visibility) {
      throw new Error(
        `sync level dialog missing ladder selects: ${JSON.stringify(selects)}`
      );
    }
    // Escape exercises the production close path (Modal onCancel → atom null).
    await pressEscape();
    await waitForGone(
      `[data-testid="session-sync-level-org-${orgId}"]`,
      "sync level dialog"
    );
  });

  it("F. opens the cloud share dialog from the chat panel header menu", async function () {
    this.timeout(120_000);
    if (!orgId) throw new Error("scenario C did not establish a cloud org");
    await seedAndOpenCloudEligibleSession(
      SHARE_SESSION_ID,
      `E2E cloud share ${RUN_ID}`
    );
    // Explicit tag = production MoveToOrgDialog write; makes the session
    // share-eligible for the org regardless of repo-scope resolution.
    unwrap(
      await invokeE2E("cloudTagSessionToOrg", {
        sessionId: SHARE_SESSION_ID,
        orgId,
      }),
      "cloudTagSessionToOrg"
    );
    await clickRendered(
      '[data-testid="chat-panel-header-more-button"]',
      "chat panel header more menu"
    );
    // Eligibility-gated menu entry (signed in + own pushable session +
    // tagged cloud org) — its presence IS the eligibility assertion.
    await clickRendered(
      '[data-testid="cloud-session-share-settings-button"]',
      "cloud share menu entry"
    );
    await waitForRendered(
      `[data-testid="cloud-session-share-org-section-${orgId}"]`,
      "cloud share org section"
    );
    await waitForRendered(
      '[data-testid="cloud-session-share-create-link"]',
      "cloud share create-link button"
    );
    if (!live) {
      console.warn(
        "[cloud-e2e] SKIP live share round-trip (create/list/revoke a real share): no live backend — those RPCs are covered by the cloud integration harness."
      );
    }
    await pressEscape();
    await waitForGone(
      `[data-testid="cloud-session-share-org-section-${orgId}"]`,
      "cloud share dialog"
    );
  });

  it("G. creates a cloud org through the rendered CLOUD form (gated: real backend)", async function () {
    this.timeout(180_000);
    if (!live) {
      console.warn(
        "[cloud-e2e] SKIP scenario G: set E2E_CLOUD_* in tests/e2e/.env for the real create_org round-trip."
      );
      this.skip();
    }
    await openCreateOrgFormFromSidebar();
    await clickRendered(
      '[data-testid="create-collab-org-source-cloud"]',
      "cloud source card"
    );
    await clickRendered(
      '[data-testid="create-collab-org-mode-create"]',
      "create mode card"
    );
    await typeRendered(
      '[data-testid="create-collab-org-name"]',
      LIVE_CREATED_ORG_NAME,
      "org name"
    );
    // Signed in (scenario C) + name committed → canSubmit flips.
    await browser.waitUntil(
      async () =>
        execJS(`
          const button = document.querySelector('[data-testid="create-collab-org-submit"]');
          return !!button && !button.disabled;
        `),
      {
        timeout: RENDER_TIMEOUT_MS,
        timeoutMsg:
          "cloud create submit never became enabled while signed in (canSubmit gate)",
      }
    );
    // A successful create navigates STRAIGHT to the org management panel
    // (no interstitial success screen) — the panel only renders after a
    // REAL create_org round-trip; there is no mocked success path.
    await clickRendered(
      '[data-testid="create-collab-org-submit"]',
      "cloud create submit"
    );
    await waitForRendered(
      '[data-testid="cloud-org-plan-badge"]',
      "org panel after create",
      CLOUD_CREATE_ORG_TIMEOUT_MS
    );

    // Store ground truth: refetchCloudOrgs ran inside the submit handler,
    // so the created org is in org2CloudOrgsAtom — recover its id by name.
    let createdOrgId = null;
    await browser.waitUntil(
      async () => {
        const listed = unwrap(
          await invokeE2E("cloudListOrgs"),
          "cloudListOrgs(created)"
        );
        createdOrgId =
          (listed.orgs ?? []).find((row) => row?.name === LIVE_CREATED_ORG_NAME)
            ?.orgId ?? null;
        return Boolean(createdOrgId);
      },
      {
        timeout: CLOUD_FETCH_TIMEOUT_MS,
        interval: 1_000,
        timeoutMsg: `created cloud org ${LIVE_CREATED_ORG_NAME} never appeared in org2CloudOrgsAtom`,
      }
    );

    // Rendered corroboration: the new org is selectable in the sidebar and
    // its panel reaches the ready state (creator = owner ⇒ admin sections).
    await openCloudOrgPanelFromSidebar(createdOrgId);
    await waitForRendered(
      '[data-testid="cloud-org-plan-badge"]',
      "created org plan badge",
      CLOUD_FETCH_TIMEOUT_MS
    );
    await waitForRendered(
      '[data-testid="cloud-org-invites"]',
      "created org invites card (owner)"
    );
  });

  it("H. assigns a thread to an agent and opens the Run-here dialog (gated: real backend)", async function () {
    this.timeout(240_000);
    if (!live) {
      console.warn(
        "[cloud-e2e] SKIP scenario H: set E2E_CLOUD_* in tests/e2e/.env — the comment/task RPCs need a real org2_cloud backend (schema v2)."
      );
      this.skip();
    }
    if (!orgId) throw new Error("scenario C did not establish a cloud org");

    // Local chat surface + SERVER session row first (the comments/tasks
    // RPCs assert the session exists and is readable), THEN the org tag —
    // the tag is what resolves the comment target and kicks the first
    // comments fetch, which must land on an existing row.
    await seedAndOpenCloudEligibleSession(TASK_SESSION_ID, TASK_SESSION_TITLE);
    await publishCloudSessionMetadata(env, liveUser, {
      orgId,
      sessionId: TASK_SESSION_ID,
      title: TASK_SESSION_TITLE,
    });
    unwrap(
      await invokeE2E("cloudTagSessionToOrg", {
        sessionId: TASK_SESSION_ID,
        orgId,
      }),
      "cloudTagSessionToOrg(task session)"
    );

    // Turn-anchored thread through the production composer (anchor = the
    // seeded turn's leading user-message event id).
    await openTurnCommentPanel(`user-${TASK_SESSION_ID}`);
    await postTurnComment(TASK_COMMENT_BODY);

    // Never-promoted head: the card slot renders ONLY the Assign
    // affordance; clicking it is the create-RPC and the OPEN state chip is
    // its rendered receipt (assignThreadToAgent waits for it).
    await waitForRendered(
      '[data-testid="comment-task-card"]',
      "comment task card (assign state)"
    );
    await assignThreadToAgent();
    taskAssigned = true;

    // Run dialog: share-replay checkbox must default OFF for a fresh org
    // (the effective access-ladder default is not full_replay — privacy
    // ratchet; a hardcoded-ON regression fails here).
    const dialog = await openCommentTaskRunDialog();
    if (dialog.shareFullReplayChecked !== false) {
      throw new Error(
        `run dialog share-replay checkbox should default OFF for a fresh org: ${JSON.stringify(dialog)}`
      );
    }

    if (!RUN_LEG_ENABLED) {
      console.warn(
        "[cloud-e2e] SKIP Run-here roundtrip (set E2E_CLOUD_RUN=1): stopping at the opened run dialog with share-replay defaulted OFF."
      );
      await closeCommentTaskRunDialog();
      return;
    }

    // E2E_CLOUD_RUN=1: drive the claim→release roundtrip. This suite never
    // publishes replay segments, so the outcome is DETERMINISTIC (header
    // note): claim consumes attempt 0→1, resolve finds no eventsEpoch,
    // release returns the task to open — no report, nothing held.
    await startCommentTaskRunFromDialog();
    let taskRow = null;
    try {
      await browser.waitUntil(
        async () => {
          const tasks = await listCloudCommentTasks(env, liveUser, orgId);
          taskRow =
            tasks.find((task) => task?.sessionId === TASK_SESSION_ID) ?? null;
          return Boolean(
            taskRow && taskRow.state === "open" && taskRow.attempt >= 1
          );
        },
        {
          timeout: CLOUD_FETCH_TIMEOUT_MS,
          interval: 1_000,
          timeoutMsg:
            "claim→release roundtrip never settled server-side (want state=open, attempt>=1)",
        }
      );
    } catch (error) {
      // The wire row carries no lease credential (0002 invariant), so the
      // last observed snapshot is safe—and the useful—diagnostic here.
      throw new Error(
        `${error.message}; last task row: ${JSON.stringify(taskRow)}`
      );
    }
    // Rendered corroboration: the card settles back to a claimable open
    // chip with Run-here available again (attempt < cap).
    await waitForCommentTaskState("open", CLOUD_FETCH_TIMEOUT_MS);
    await waitForRendered(
      '[data-testid="comment-task-run"]',
      "Run-here button after the release"
    );
  });

  it("I. shows the open-tasks chip on the sidebar Team-sessions row (gated: real backend)", async function () {
    this.timeout(120_000);
    if (!live) {
      console.warn(
        "[cloud-e2e] SKIP scenario I: set E2E_CLOUD_* in tests/e2e/.env (needs the scenario H task on a real backend)."
      );
      this.skip();
    }
    if (!taskAssigned) throw new Error("scenario H did not assign a task");

    // The session is MINE (bare local id row) and now carries one OPEN
    // task server-side; the badge helper re-clicks the section's refresh
    // action per poll because the listing was fetched before the task
    // existed (60s TTL would otherwise serve the stale rows).
    await selectCloudOrgScopeFromSidebar(orgId);
    const badgeText = await waitForSessionTasksBadge(
      TASK_SESSION_ID,
      "attention"
    );
    if ((badgeText ?? "").trim() !== "1") {
      throw new Error(
        `open-tasks chip should count exactly the one open task: "${badgeText}"`
      );
    }
  });
});
