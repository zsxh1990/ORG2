/**
 * Shared "open the billing page" affordance for every desktop paywall
 * touchpoint (plan section, scope-cap hint, retention-expired toasts).
 *
 * Opens the ORG2 Cloud billing page in the SAME app-managed webview window as
 * sign-in (`org2_cloud_open_billing`), pre-authenticated with the desktop's
 * current session so it lands already signed-in — no second login and no
 * system browser (`window.open` is a no-op inside the packaged webview). A
 * signed-out desktop (or a session that can no longer be refreshed) falls back
 * to the login window; the shared Rust navigation handler still completes that
 * sign-in.
 */
import { invoke } from "@tauri-apps/api/core";
import { useAtom } from "jotai";
import { useCallback, useEffect, useRef } from "react";

import Message from "@src/components/Message";
import { createLogger } from "@src/hooks/logger";
import i18n from "@src/i18n";

import {
  buildCloudBillingHandoffUrl,
  buildOrg2CloudLoginUrl,
  getCloudEndpoint,
} from "./config";
import {
  type Org2CloudAuthState,
  commitRefreshedAuth,
  org2CloudAuthAtom,
} from "./org2CloudAuthAtom";
import { ensureFreshSession } from "./org2CloudClient";

const log = createLogger("Org2CloudBilling");

type SetAuth = (
  updater: (prev: Org2CloudAuthState | null) => Org2CloudAuthState | null
) => void;

async function openCloudBillingWindow(
  auth: Org2CloudAuthState | null,
  setAuth: SetAuth
): Promise<void> {
  const allowedOrigin = getCloudEndpoint().webOrigin;
  const openLoginFallback = (): Promise<unknown> =>
    invoke("org2_cloud_open_login", {
      loginUrl: buildOrg2CloudLoginUrl(),
      allowedOrigin,
    });

  // Signed out: there is no session to hand off, so send the user through
  // login first (the billing button is normally unreachable while signed out,
  // but the toasts/engine callbacks can fire from a stale surface).
  if (!auth) {
    await openLoginFallback();
    return;
  }
  const fresh = await ensureFreshSession(auth);
  if (!fresh) {
    // The stored session is dead — tell the user why they're seeing a login
    // window instead of billing, then fall back to a fresh sign-in.
    Message.info(i18n.t("navigation:cloud.billing.sessionExpired"));
    await openLoginFallback();
    return;
  }
  // Persist rotated tokens (refresh tokens are single-use) under compare-and-set,
  // then hand the fresh session to the billing window.
  commitRefreshedAuth(setAuth, auth, fresh);
  await invoke("org2_cloud_open_billing", {
    billingUrl: buildCloudBillingHandoffUrl(fresh),
    allowedOrigin,
  });
}

/**
 * Stable callback that opens the ORG2 Cloud billing page in an app-managed
 * webview window, pre-authenticated with the current desktop session.
 */
export function useOpenCloudBilling(): () => void {
  const [auth, setAuth] = useAtom(org2CloudAuthAtom);
  // Latest auth via ref so the returned callback stays stable across token
  // refreshes (same idiom as useCloudShareOrgSectionModel).
  const authRef = useRef(auth);
  useEffect(() => {
    authRef.current = auth;
  }, [auth]);

  return useCallback(() => {
    void openCloudBillingWindow(authRef.current, setAuth).catch(
      (error: unknown) => {
        log.error("failed to open ORG2 Cloud billing window", error);
        Message.error(i18n.t("navigation:cloud.billing.openFailed"));
      }
    );
  }, [setAuth]);
}
