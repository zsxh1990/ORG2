/**
 * CommentTaskCard pure rendering logic (agent-pickup design §4 UI item 1).
 *
 * Extracted from the card so the state→chip mapping, the run-dialog
 * share-replay default, and the opaque-progress reader are unit-testable:
 * this repo's vitest is node-env `*.test.ts` only (no component rendering
 * harness), so every branch the card renders from lives HERE as data.
 *
 * The independent-axes rule (binding UI copy): task state and thread
 * resolution are separate axes — `done` + thread unresolved is
 * "work delivered, awaiting human sign-off" (the PR-review mental model),
 * never an error. That is why `awaitingSignoff` is a model output distinct
 * from the chip itself.
 */
import { COLLAB_SESSION_ACCESS_MODE } from "@src/store/collaboration/types";

import type { CommentTaskRunProgress } from "../commentTaskRunner";
import {
  type CloudAccessSettingsByOrg,
  getCloudOrgAccessSettings,
  resolveCloudPushAccess,
} from "../org2CloudAccessSettings";
import { CLOUD_TASK_MAX_ATTEMPTS } from "../org2CloudCommentTasksClient";
import type { CloudCommentTask } from "../org2CloudCommentTasksClient";

// ---------------------------------------------------------------------------
// Chip mapping
// ---------------------------------------------------------------------------

export type CommentTaskChipKind =
  | "open"
  /** Live lease held by a teammate (or a resumed viewer claim elsewhere). */
  | "claimed"
  /** Remote `running` with a live lease. */
  | "running"
  /** THIS provider drives the run (local progress is authoritative). */
  | "running_here"
  | "done"
  | "failed"
  /** claimed/running whose lease lazily expired — reclaimable. */
  | "lease_expired"
  /** ORG2_RETENTION_EXPIRED surface — upgrade deep-link (design §4). */
  | "retention_locked"
  /** attempt ≥ CLOUD_TASK_MAX_ATTEMPTS and unclaimable — reset hatch. */
  | "attempt_cap";

export interface CommentTaskCardModel {
  chip: CommentTaskChipKind;
  /** Claimant display name for claimed/running/lease_expired chips.
   *  Undefined = unknown/GDPR-erased (render the generic "a teammate"). */
  claimedByName?: string;
  attempt: number;
  maxAttempts: number;
  /** Binding copy axis: done + thread unresolved ⇒ sign-off nudge row. */
  awaitingSignoff: boolean;
  /** "Run here" offered (open, lease-expired reclaim, or a retention
   *  retry after the plan/window may have changed). */
  canRunHere: boolean;
  /** The run confirm must carry the reclaim-after-expiry advisory copy. */
  reclaimAdvisory: boolean;
  /**
   * The reclaim would mint the FINAL attempt (claim increments server-side
   * and the cap then locks the task behind the privileged reset) — the run
   * dialog must say so before the click spends it.
   */
  reclaimConsumesFinalAttempt: boolean;
  /** Cancel offered: this machine holds the run (heartbeat loop live, or
   *  parked at the workspace pre-flight whose decline IS the cancel). */
  canCancel: boolean;
  canReopen: boolean;
  /** Reset-attempts hatch (server enforces the permission quad). */
  showReset: boolean;
  /** One-click "agent reports done — resolve?" (EXISTING resolve path). */
  showResolveNudge: boolean;
  /** Billing upgrade deep-link (retention-locked state). */
  showUpgrade: boolean;
  /**
   * The spec §9 floor: `task.result.summary` rendered on terminal rows
   * whose thread carries NO agent report reply (replay not shared, report
   * skipped on quota, or report write failed) — without it the run's
   * outcome is invisible to every viewer.
   */
  resultSummary?: string;
  /** The agent fork, when one was recorded (start RPC / local progress). */
  forkSessionId?: string;
}

export interface CommentTaskCardModelInput {
  task: CloudCommentTask;
  threadResolved: boolean;
  /** This provider's live run for the task, else null. */
  localRun: CommentTaskRunProgress | null;
  /**
   * Card-local retention override: `ORG2_RETENTION_EXPIRED` at claim time
   * holds no claim and writes NOTHING server-side (the task row still says
   * `open`), so the retention-locked rendering can only come from the
   * run's local outcome. Applies ONLY over non-terminal server states —
   * a terminal failed/retention row carries its own (richer) affordances.
   */
  localRetention: boolean;
  /**
   * The thread already shows a live `agent_report` reply — the §9 result
   * floor is then redundant and stays hidden.
   */
  threadHasAgentReport: boolean;
}

export function buildCommentTaskCardModel(
  input: CommentTaskCardModelInput
): CommentTaskCardModel {
  const { task, threadResolved, localRun, localRetention } = input;
  const atCap = task.attempt >= CLOUD_TASK_MAX_ATTEMPTS;
  // §9 floor: on terminal rows without a visible report reply, the result
  // summary is the ONLY place the run's outcome exists for viewers.
  const resultSummary =
    (task.state === "done" || task.state === "failed") &&
    !input.threadHasAgentReport
      ? readTaskResultSummary(task.result)
      : undefined;
  const base: CommentTaskCardModel = {
    chip: "open",
    attempt: task.attempt,
    maxAttempts: CLOUD_TASK_MAX_ATTEMPTS,
    awaitingSignoff: false,
    canRunHere: false,
    reclaimAdvisory: false,
    reclaimConsumesFinalAttempt: false,
    canCancel: false,
    canReopen: false,
    showReset: false,
    showResolveNudge: false,
    showUpgrade: false,
    ...(task.forkSessionId !== undefined
      ? { forkSessionId: task.forkSessionId }
      : {}),
  };

  if (localRun) {
    const forkSessionId = localRun.forkSessionId ?? task.forkSessionId;
    return {
      ...base,
      chip: "running_here",
      // Cancel = interrupt + release once the heartbeat loop is live; a run
      // PARKED at the workspace pre-flight is cancellable too (the cancel
      // path declines the confirm, which releases the claim) — without it a
      // pre-flight whose dialog never got answered has no exit at all. The
      // other pre-loop phases resolve in seconds and stay uncancellable.
      canCancel:
        localRun.phase === "running" ||
        localRun.phase === "confirming_workspace",
      ...(forkSessionId !== undefined ? { forkSessionId } : {}),
    };
  }

  if (localRetention && task.state !== "done" && task.state !== "failed") {
    // Claim-time lock over a still-open row: keep "Run here" as the retry
    // affordance — after an upgrade (or the owner re-pushing into the
    // window) the next click either runs or re-raises retention. Without
    // it the card dead-ends until the component happens to unmount.
    return {
      ...base,
      chip: "retention_locked",
      showUpgrade: true,
      canRunHere: true,
    };
  }

  switch (task.state) {
    case "open":
      return atCap
        ? { ...base, chip: "attempt_cap", showReset: true }
        : { ...base, chip: "open", canRunHere: true };
    case "claimed":
    case "running": {
      if (task.leaseExpired) {
        // Lazy expiry: stealable at claim time — unless the attempt cap
        // already blocks the claim predicate.
        return atCap
          ? { ...base, chip: "attempt_cap", showReset: true }
          : {
              ...base,
              chip: "lease_expired",
              canRunHere: true,
              reclaimAdvisory: true,
              // The next claim bumps attempt to the cap: warn BEFORE the
              // click spends the final attempt and locks the task behind
              // the privileged reset quad.
              reclaimConsumesFinalAttempt:
                task.attempt >= CLOUD_TASK_MAX_ATTEMPTS - 1,
              ...(task.claimedByDisplayName !== undefined
                ? { claimedByName: task.claimedByDisplayName }
                : {}),
            };
      }
      return {
        ...base,
        chip: task.state === "running" ? "running" : "claimed",
        ...(task.claimedByDisplayName !== undefined
          ? { claimedByName: task.claimedByDisplayName }
          : {}),
      };
    }
    case "done":
      return {
        ...base,
        chip: "done",
        awaitingSignoff: !threadResolved,
        showResolveNudge: !threadResolved,
        canReopen: true,
        ...(resultSummary !== undefined ? { resultSummary } : {}),
      };
    case "failed":
      if (task.errorCode === "retention") {
        return {
          ...base,
          chip: "retention_locked",
          showUpgrade: true,
          canReopen: true,
          ...(resultSummary !== undefined ? { resultSummary } : {}),
        };
      }
      return {
        ...base,
        chip: "failed",
        canReopen: true,
        showReset: atCap,
        ...(resultSummary !== undefined ? { resultSummary } : {}),
      };
  }
}

// ---------------------------------------------------------------------------
// Run-dialog share default (privacy ratchet — NEVER hardcoded ON)
// ---------------------------------------------------------------------------

/**
 * A session id that can never carry a per-session override: the fork this
 * default is being computed FOR does not exist yet.
 */
const NEW_FORK_SENTINEL_SESSION_ID = "__comment-task-new-fork__";

/**
 * The "share full replay of the agent run" checkbox default = the runner's
 * effective org access default (design §4): the fork is cloud-org
 * auto-TAGGED, so its push access is `resolveCloudPushAccess(settings, id,
 * tagged=true)` — full_replay ONLY when the member's org default is already
 * full_replay (an OFF default floors to metadata_only for tagged rows).
 * Everything else renders the checkbox unchecked: sharing the replay is an
 * explicit per-run opt-in, never a silent widening.
 */
export function computeShareReplayDefault(
  byOrg: CloudAccessSettingsByOrg,
  orgId: string
): boolean {
  const settings = getCloudOrgAccessSettings(byOrg, orgId);
  const access = resolveCloudPushAccess(
    settings,
    NEW_FORK_SENTINEL_SESSION_ID,
    true
  );
  return access?.accessMode === COLLAB_SESSION_ACCESS_MODE.FULL_REPLAY;
}

// ---------------------------------------------------------------------------
// Opaque task-row progress reader (heartbeat writes {phase, eventCount})
// ---------------------------------------------------------------------------

export interface CommentTaskRemoteProgress {
  phase?: string;
  eventCount?: number;
}

/**
 * Defensive reader for the task row's opaque `result` jsonb (same
 * best-effort contract as `readTaskRemoteProgress` below): pulls the
 * runner-written `summary` string — the spec §9 guaranteed floor when the
 * replay isn't shared or the report reply never reached the thread.
 */
export function readTaskResultSummary(result: unknown): string | undefined {
  if (result === null || typeof result !== "object") return undefined;
  const summary = (result as Record<string, unknown>).summary;
  if (typeof summary !== "string") return undefined;
  const trimmed = summary.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Defensive reader for the task row's opaque `progress` jsonb: the server
 * bounds only its serialized SIZE, so the shape is best-effort — a remote
 * runner on a different app version must never crash this card.
 */
export function readTaskRemoteProgress(
  progress: unknown
): CommentTaskRemoteProgress | null {
  if (progress === null || typeof progress !== "object") return null;
  const record = progress as Record<string, unknown>;
  const phase = typeof record.phase === "string" ? record.phase : undefined;
  const eventCount =
    typeof record.eventCount === "number" && Number.isFinite(record.eventCount)
      ? record.eventCount
      : undefined;
  if (phase === undefined && eventCount === undefined) return null;
  return {
    ...(phase !== undefined ? { phase } : {}),
    ...(eventCount !== undefined ? { eventCount } : {}),
  };
}

// ---------------------------------------------------------------------------
// i18n key maps (data, so the mapping is testable and the card stays lean)
// ---------------------------------------------------------------------------

/** Chip label keys — `cloud.comments.task.*` (design §4 item 8). */
export const TASK_CHIP_LABEL_KEYS: Record<CommentTaskChipKind, string> = {
  open: "cloud.comments.task.stateOpen",
  claimed: "cloud.comments.task.stateClaimed",
  running: "cloud.comments.task.stateRunning",
  running_here: "cloud.comments.task.stateRunningHere",
  done: "cloud.comments.task.stateDone",
  failed: "cloud.comments.task.stateFailed",
  lease_expired: "cloud.comments.task.stateLeaseExpired",
  retention_locked: "cloud.comments.task.stateRetention",
  attempt_cap: "cloud.comments.task.stateAttemptCap",
};

/** Local-run phase line keys (runner `CommentTaskRunProgress.phase`). */
export const TASK_RUN_PHASE_LABEL_KEYS: Record<
  CommentTaskRunProgress["phase"],
  string
> = {
  claiming: "cloud.comments.task.phaseClaiming",
  resolving_replay: "cloud.comments.task.phaseResolvingReplay",
  confirming_workspace: "cloud.comments.task.phaseConfirmingWorkspace",
  forking: "cloud.comments.task.phaseForking",
  starting: "cloud.comments.task.phaseStarting",
  dispatching: "cloud.comments.task.phaseDispatching",
  running: "cloud.comments.task.phaseRunning",
  reporting: "cloud.comments.task.phaseReporting",
};
