import { describe, expect, it } from "vitest";

import { COLLAB_SESSION_ACCESS_MODE } from "@src/store/collaboration/types";

import type { CommentTaskRunProgress } from "../commentTaskRunner";
import type { CloudAccessSettingsByOrg } from "../org2CloudAccessSettings";
import { CLOUD_TASK_MAX_ATTEMPTS } from "../org2CloudCommentTasksClient";
import type { CloudCommentTask } from "../org2CloudCommentTasksClient";
import {
  TASK_CHIP_LABEL_KEYS,
  TASK_RUN_PHASE_LABEL_KEYS,
  buildCommentTaskCardModel,
  computeShareReplayDefault,
  readTaskRemoteProgress,
  readTaskResultSummary,
} from "./commentTaskCardModel";

const ORG_ID = "org-1";

function task(overrides: Partial<CloudCommentTask> = {}): CloudCommentTask {
  return {
    id: "task-1",
    sessionId: "agentsession-src-1",
    commentId: "c-head",
    state: "open",
    leaseExpired: false,
    attempt: 0,
    createdAt: "2026-07-08T09:00:00Z",
    updatedAt: "2026-07-08T09:00:00Z",
    ...overrides,
  };
}

function model(
  overrides: Partial<CloudCommentTask> = {},
  extras: {
    threadResolved?: boolean;
    localRun?: CommentTaskRunProgress | null;
    localRetention?: boolean;
    threadHasAgentReport?: boolean;
  } = {}
) {
  return buildCommentTaskCardModel({
    task: task(overrides),
    threadResolved: extras.threadResolved ?? false,
    localRun: extras.localRun ?? null,
    localRetention: extras.localRetention ?? false,
    threadHasAgentReport: extras.threadHasAgentReport ?? false,
  });
}

describe("buildCommentTaskCardModel — state→chip mapping", () => {
  it("open task offers 'Run here' and nothing else", () => {
    const result = model();
    expect(result.chip).toBe("open");
    expect(result.canRunHere).toBe(true);
    expect(result.reclaimAdvisory).toBe(false);
    expect(result.canCancel).toBe(false);
    expect(result.canReopen).toBe(false);
    expect(result.showReset).toBe(false);
    expect(result.showResolveNudge).toBe(false);
  });

  it("open at the attempt cap becomes the reset hatch (claim predicate blocks it)", () => {
    const result = model({ attempt: CLOUD_TASK_MAX_ATTEMPTS });
    expect(result.chip).toBe("attempt_cap");
    expect(result.canRunHere).toBe(false);
    expect(result.showReset).toBe(true);
  });

  it("claimed with a live lease renders the holder, no run/cancel affordance", () => {
    const result = model({
      state: "claimed",
      attempt: 1,
      claimedByUserId: "user-2",
      claimedByDisplayName: "Bob",
    });
    expect(result.chip).toBe("claimed");
    expect(result.claimedByName).toBe("Bob");
    expect(result.canRunHere).toBe(false);
    expect(result.canCancel).toBe(false);
  });

  it("remote running with a live lease is 'running', not 'running_here'", () => {
    const result = model({
      state: "running",
      attempt: 1,
      claimedByDisplayName: "Bob",
      forkSessionId: "agentsession-bob-fork",
    });
    expect(result.chip).toBe("running");
    expect(result.forkSessionId).toBe("agentsession-bob-fork");
  });

  it("lease-expired claimed/running is reclaimable WITH the advisory", () => {
    for (const state of ["claimed", "running"] as const) {
      const result = model({
        state,
        attempt: 1,
        leaseExpired: true,
        claimedByDisplayName: "Bob",
      });
      expect(result.chip).toBe("lease_expired");
      expect(result.canRunHere).toBe(true);
      expect(result.reclaimAdvisory).toBe(true);
      expect(result.reclaimConsumesFinalAttempt).toBe(false);
      expect(result.claimedByName).toBe("Bob");
    }
  });

  it("warns when the reclaim would mint the FINAL attempt", () => {
    const result = model({
      state: "running",
      attempt: CLOUD_TASK_MAX_ATTEMPTS - 1,
      leaseExpired: true,
      claimedByDisplayName: "Bob",
    });
    expect(result.chip).toBe("lease_expired");
    expect(result.canRunHere).toBe(true);
    expect(result.reclaimConsumesFinalAttempt).toBe(true);
  });

  it("GDPR-erased claimant leaves claimedByName undefined (generic copy)", () => {
    const result = model({ state: "claimed", attempt: 1, leaseExpired: true });
    expect(result.chip).toBe("lease_expired");
    expect(result.claimedByName).toBeUndefined();
  });

  it("lease-expired AT the cap is the reset hatch, not reclaimable", () => {
    const result = model({
      state: "running",
      attempt: CLOUD_TASK_MAX_ATTEMPTS,
      leaseExpired: true,
    });
    expect(result.chip).toBe("attempt_cap");
    expect(result.canRunHere).toBe(false);
    expect(result.showReset).toBe(true);
  });

  it("done + thread UNRESOLVED = independent axes: sign-off nudge, no error", () => {
    const result = model(
      { state: "done", attempt: 1 },
      { threadResolved: false }
    );
    expect(result.chip).toBe("done");
    expect(result.awaitingSignoff).toBe(true);
    expect(result.showResolveNudge).toBe(true);
    expect(result.canReopen).toBe(true);
  });

  it("done + thread resolved needs no nudge", () => {
    const result = model(
      { state: "done", attempt: 1 },
      { threadResolved: true }
    );
    expect(result.chip).toBe("done");
    expect(result.awaitingSignoff).toBe(false);
    expect(result.showResolveNudge).toBe(false);
  });

  it("failed is reopenable; reset appears only at the cap", () => {
    const below = model({ state: "failed", attempt: 1 });
    expect(below.chip).toBe("failed");
    expect(below.canReopen).toBe(true);
    expect(below.showReset).toBe(false);

    const capped = model({ state: "failed", attempt: CLOUD_TASK_MAX_ATTEMPTS });
    expect(capped.showReset).toBe(true);
  });

  it("failed with errorCode 'retention' renders the upgrade deep-link state", () => {
    const result = model({
      state: "failed",
      attempt: 1,
      errorCode: "retention",
    });
    expect(result.chip).toBe("retention_locked");
    expect(result.showUpgrade).toBe(true);
    expect(result.canReopen).toBe(true);
  });

  it("claim-time retention never wrote the row — the LOCAL override renders it WITH a retry", () => {
    const result = model({ state: "open" }, { localRetention: true });
    expect(result.chip).toBe("retention_locked");
    expect(result.showUpgrade).toBe(true);
    // The retry affordance: after an upgrade (or an owner re-push into the
    // window) the next click must be possible without remounting the card.
    expect(result.canRunHere).toBe(true);
  });

  it("the local retention override never masks a TERMINAL row's affordances", () => {
    // Post-claim retention completes the task as failed/retention — the
    // server branch (canReopen + upgrade) must win over the card-local flag.
    const failed = model(
      { state: "failed", attempt: 1, errorCode: "retention" },
      { localRetention: true }
    );
    expect(failed.chip).toBe("retention_locked");
    expect(failed.canReopen).toBe(true);

    const done = model({ state: "done", attempt: 1 }, { localRetention: true });
    expect(done.chip).toBe("done");
    expect(done.canReopen).toBe(true);
  });

  it("a live local run overrides every server state", () => {
    const result = model(
      { state: "claimed", attempt: 1 },
      { localRun: { phase: "running", forkSessionId: "agentsession-fork-1" } }
    );
    expect(result.chip).toBe("running_here");
    expect(result.canCancel).toBe(true);
    expect(result.forkSessionId).toBe("agentsession-fork-1");
    expect(result.canRunHere).toBe(false);
  });

  it("cancel is offered while running AND while parked at the workspace pre-flight", () => {
    for (const phase of [
      "claiming",
      "resolving_replay",
      "forking",
      "starting",
      "dispatching",
      "reporting",
    ] as const) {
      expect(model({}, { localRun: { phase } }).canCancel).toBe(false);
    }
    expect(model({}, { localRun: { phase: "running" } }).canCancel).toBe(true);
    // A pre-flight whose dialog never got answered (card unmounted during
    // the claim round-trips) needs an exit: cancel declines the confirm.
    expect(
      model({}, { localRun: { phase: "confirming_workspace" } }).canCancel
    ).toBe(true);
  });

  it("local-run fork id falls back to the row's forkSessionId", () => {
    const result = model(
      { state: "running", forkSessionId: "agentsession-row-fork" },
      { localRun: { phase: "running" } }
    );
    expect(result.forkSessionId).toBe("agentsession-row-fork");
  });

  it("terminal rows surface task.result.summary when the thread has no agent report (§9 floor)", () => {
    const result = { ok: true, summary: "  Patched and retested.  " };
    for (const state of ["done", "failed"] as const) {
      const withFloor = model({ state, attempt: 1, result });
      expect(withFloor.resultSummary).toBe("Patched and retested.");
      // Redundant next to a live report reply — hidden.
      const withReport = model(
        { state, attempt: 1, result },
        { threadHasAgentReport: true }
      );
      expect(withReport.resultSummary).toBeUndefined();
    }
    // Never on live rows (progress is the live surface).
    expect(model({ state: "open", result }).resultSummary).toBeUndefined();
    // Retention-terminal keeps the floor too.
    expect(
      model({ state: "failed", attempt: 1, errorCode: "retention", result })
        .resultSummary
    ).toBe("Patched and retested.");
  });
});

describe("computeShareReplayDefault — never hardcoded ON", () => {
  function byOrg(
    defaultMode:
      | typeof COLLAB_SESSION_ACCESS_MODE.OFF
      | typeof COLLAB_SESSION_ACCESS_MODE.METADATA_ONLY
      | typeof COLLAB_SESSION_ACCESS_MODE.FULL_REPLAY,
    sessionModes: Record<
      string,
      typeof COLLAB_SESSION_ACCESS_MODE.FULL_REPLAY
    > = {}
  ): CloudAccessSettingsByOrg {
    return {
      [ORG_ID]: { defaultMode, sessionModes, sessionVisibility: {} },
    };
  }

  it("unknown org (no settings entry) defaults OFF ⇒ unchecked", () => {
    expect(computeShareReplayDefault({}, ORG_ID)).toBe(false);
  });

  it("OFF default floors a tagged fork to metadata_only ⇒ unchecked", () => {
    expect(
      computeShareReplayDefault(byOrg(COLLAB_SESSION_ACCESS_MODE.OFF), ORG_ID)
    ).toBe(false);
  });

  it("metadata_only default ⇒ unchecked", () => {
    expect(
      computeShareReplayDefault(
        byOrg(COLLAB_SESSION_ACCESS_MODE.METADATA_ONLY),
        ORG_ID
      )
    ).toBe(false);
  });

  it("full_replay org default is the ONLY checked case", () => {
    expect(
      computeShareReplayDefault(
        byOrg(COLLAB_SESSION_ACCESS_MODE.FULL_REPLAY),
        ORG_ID
      )
    ).toBe(true);
  });

  it("per-session overrides of OTHER sessions never leak into a new fork's default", () => {
    expect(
      computeShareReplayDefault(
        byOrg(COLLAB_SESSION_ACCESS_MODE.OFF, {
          "agentsession-other": COLLAB_SESSION_ACCESS_MODE.FULL_REPLAY,
        }),
        ORG_ID
      )
    ).toBe(false);
  });
});

describe("readTaskResultSummary — opaque jsonb, defensive", () => {
  it("reads and trims the runner-written summary", () => {
    expect(readTaskResultSummary({ ok: false, summary: " boom " })).toBe(
      "boom"
    );
  });

  it("rejects non-objects, missing/non-string/blank summaries", () => {
    expect(readTaskResultSummary(undefined)).toBeUndefined();
    expect(readTaskResultSummary(null)).toBeUndefined();
    expect(readTaskResultSummary("summary")).toBeUndefined();
    expect(readTaskResultSummary({})).toBeUndefined();
    expect(readTaskResultSummary({ summary: 7 })).toBeUndefined();
    expect(readTaskResultSummary({ summary: "   " })).toBeUndefined();
  });
});

describe("readTaskRemoteProgress — opaque jsonb, defensive", () => {
  it("reads the heartbeat's {phase, eventCount} shape", () => {
    expect(
      readTaskRemoteProgress({ phase: "running", eventCount: 42 })
    ).toEqual({ phase: "running", eventCount: 42 });
  });

  it("keeps partial shapes and drops junk fields", () => {
    expect(readTaskRemoteProgress({ phase: "waiting_for_input" })).toEqual({
      phase: "waiting_for_input",
    });
    expect(readTaskRemoteProgress({ eventCount: 7, phase: 3 })).toEqual({
      eventCount: 7,
    });
  });

  it("rejects non-objects, null, NaN counts and empty shapes", () => {
    expect(readTaskRemoteProgress(undefined)).toBeNull();
    expect(readTaskRemoteProgress(null)).toBeNull();
    expect(readTaskRemoteProgress("running")).toBeNull();
    expect(readTaskRemoteProgress({})).toBeNull();
    expect(readTaskRemoteProgress({ eventCount: Number.NaN })).toBeNull();
  });
});

describe("i18n key maps are total", () => {
  it("every chip kind has a label key under cloud.comments.task.*", () => {
    for (const key of Object.values(TASK_CHIP_LABEL_KEYS)) {
      expect(key.startsWith("cloud.comments.task.")).toBe(true);
    }
  });

  it("every runner phase has a label key under cloud.comments.task.*", () => {
    for (const key of Object.values(TASK_RUN_PHASE_LABEL_KEYS)) {
      expect(key.startsWith("cloud.comments.task.")).toBe(true);
    }
  });
});
