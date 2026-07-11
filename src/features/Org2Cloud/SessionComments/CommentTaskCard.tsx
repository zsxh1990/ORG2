/**
 * CommentTaskCard — thread-head agent-task chrome (agent-pickup design §4
 * UI item 1). Composed into `CommentThreadList` on thread heads; consumes
 * `SessionCommentsContext` (null context ⇒ renders nothing, so non-cloud
 * surfaces are untouched — the TurnCommentChrome precedent).
 *
 * Never-promoted threads render only the "Assign to agent" affordance
 * (fail-open `canRunTasks`; the server is the real gate and create is
 * idempotent per comment). Promoted threads render the state chip from the
 * pure `buildCommentTaskCardModel` mapping plus the action set:
 * Run here (run dialog: share-replay checkbox whose default follows the
 * member's effective org access default — NEVER hardcoded ON — and the
 * reclaim-after-expiry advisory), Cancel (lease holder only; advisory
 * copy: stops coordination writes, the run continues locally), Re-open,
 * Reset attempts (at cap; server enforces the permission quad), Open agent
 * session (only when the fork exists locally — the runner's machine), and
 * the "agent reports done — resolve?" nudge riding the EXISTING resolve
 * path. Independent axes (binding copy): task `done` + thread unresolved
 * renders "work delivered, awaiting human sign-off", never an error.
 *
 * The workspace pre-flight (runner design step 3) renders HERE too: the
 * provider parks the runner's `confirmWorkspace` request on the context
 * and this card answers it when the request carries its task id — run
 * without a workspace, pick a folder (OS dialog), or decline (claim
 * released).
 */
import Modal from "@/src/scaffold/ModalSystem";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { useAtomValue } from "jotai";
import {
  Bot,
  Check,
  ExternalLink,
  Play,
  RotateCcw,
  Square,
} from "lucide-react";
import React, { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import Button from "@src/components/Button";
import Checkbox from "@src/components/Checkbox";
import Message from "@src/components/Message";
import { useSessionView } from "@src/hooks/ui/tabs/useSessionView";
import { sessionsAtom } from "@src/store/session";

import type { CommentTaskRunOutcome } from "../commentTaskRunner";
import {
  type CommentThread,
  isThreadResolved,
} from "../org2CloudSessionCommentsAtom";
import { useOpenCloudBilling } from "../useOpenCloudBilling";
import { useSessionCommentsContext } from "./SessionCommentsContext";
import {
  type CommentTaskChipKind,
  TASK_CHIP_LABEL_KEYS,
  TASK_RUN_PHASE_LABEL_KEYS,
  buildCommentTaskCardModel,
  readTaskRemoteProgress,
} from "./commentTaskCardModel";

/** English fallbacks: the UI stays legible until the i18n batch lands. */
const CHIP_DEFAULT_LABELS: Record<CommentTaskChipKind, string> = {
  open: "Open for an agent",
  claimed: "Claimed by @{{name}}",
  running: "Running on @{{name}}'s machine",
  running_here: "Running here",
  done: "Agent done",
  failed: "Agent run failed",
  lease_expired: "Lease expired — reclaimable",
  retention_locked: "Replay window expired",
  attempt_cap: "Attempt limit reached",
};

const PHASE_DEFAULT_LABELS: Record<
  keyof typeof TASK_RUN_PHASE_LABEL_KEYS,
  string
> = {
  claiming: "Claiming…",
  resolving_replay: "Fetching replay…",
  confirming_workspace: "Waiting for workspace choice…",
  forking: "Forking session…",
  starting: "Starting…",
  dispatching: "Briefing agent…",
  running: "Agent running…",
  reporting: "Reporting…",
};

const CHIP_TONE_CLASSES: Record<CommentTaskChipKind, string> = {
  open: "text-text-2",
  claimed: "text-text-2",
  running: "text-primary-6",
  running_here: "text-primary-6",
  done: "text-success-6",
  failed: "text-danger-6",
  lease_expired: "text-warning-6",
  retention_locked: "text-warning-6",
  attempt_cap: "text-warning-6",
};

export interface CommentTaskCardProps {
  /** The thread whose HEAD anchors the (potential) task. */
  thread: CommentThread;
}

const CommentTaskCard: React.FC<CommentTaskCardProps> = ({ thread }) => {
  const { t } = useTranslation("navigation");
  const context = useSessionCommentsContext();
  const openBilling = useOpenCloudBilling();
  const { openSession } = useSessionView();
  const localSessions = useAtomValue(sessionsAtom);

  /** Short RPC actions (assign/reopen/reset/resolve) share one busy flag. */
  const [busy, setBusy] = useState(false);
  const [runDialogOpen, setRunDialogOpen] = useState(false);
  const [shareFullReplay, setShareFullReplay] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  /**
   * Claim-time ORG2_RETENTION_EXPIRED writes nothing server-side (no claim
   * was held), so the retention-locked rendering is card-local state.
   */
  const [localRetention, setLocalRetention] = useState(false);

  const task = context?.taskForThread(thread.top.id);
  const resolved = isThreadResolved(thread);
  const localRun = (task && context?.activeTaskRuns[task.id]) || null;
  const workspaceConfirm =
    (task && context?.workspaceConfirms[task.id]) || null;
  const threadHasAgentReport = thread.replies.some(
    (reply) => reply.kind === "agent_report" && !reply.deletedAt
  );

  const model = useMemo(
    () =>
      task
        ? buildCommentTaskCardModel({
            task,
            threadResolved: resolved,
            localRun,
            localRetention,
            threadHasAgentReport,
          })
        : null,
    [task, resolved, localRun, localRetention, threadHasAgentReport]
  );

  const claimantName =
    model?.claimedByName ??
    t("cloud.comments.task.teammate", { defaultValue: "a teammate" });

  const forkIsLocal = Boolean(
    model?.forkSessionId &&
    localSessions.some(
      (candidate) => candidate.session_id === model.forkSessionId
    )
  );

  /** Guarded short action: one at a time, generic failure toast. */
  const runAction = useCallback(
    async (operation: () => Promise<void>): Promise<void> => {
      if (busy) return;
      setBusy(true);
      try {
        await operation();
      } catch {
        Message.error(t("cloud.comments.actionError"));
      } finally {
        setBusy(false);
      }
    },
    [busy, t]
  );

  const notifyOutcome = useCallback(
    (outcome: CommentTaskRunOutcome): void => {
      switch (outcome.kind) {
        case "completed":
          // "reported to the thread" is only true when NO skip degraded the
          // report (spec §3 invariant 6: quota completes without a reply) —
          // the skipped variants point at the task card's result summary
          // instead of a reply that does not exist.
          if (outcome.reportSkipped !== undefined) {
            Message.warning(
              outcome.ok
                ? t("cloud.comments.task.runReportSkipped", {
                    defaultValue:
                      "Agent run finished, but the thread report was skipped — see the result summary on the task card",
                  })
                : t("cloud.comments.task.runFailedReportSkipped", {
                    defaultValue:
                      "Agent run failed and the thread report was skipped — see the result summary on the task card",
                  })
            );
          } else if (outcome.ok) {
            Message.success(
              t("cloud.comments.task.runReported", {
                defaultValue: "Agent run reported to the thread",
              })
            );
          } else {
            Message.warning(
              t("cloud.comments.task.runFailedToast", {
                defaultValue: "Agent run failed — see the thread report",
              })
            );
          }
          return;
        case "failed":
          // 'reported: false' means precisely that NO report reached the
          // thread (report_failed / complete never landed) — never send the
          // user looking for one.
          Message.error(
            outcome.reported
              ? t("cloud.comments.task.runFailedToast", {
                  defaultValue: "Agent run failed — see the thread report",
                })
              : t("cloud.comments.task.runFailedNoReport", {
                  defaultValue:
                    "Agent run failed — no report reached the thread",
                })
          );
          return;
        case "already_claimed":
          Message.info(
            t("cloud.comments.task.runAlreadyClaimed", {
              defaultValue: "This task is already being handled",
            })
          );
          return;
        case "no_replay":
          Message.info(
            t("cloud.comments.task.runNoReplay", {
              defaultValue: "No replay published yet — the task was released",
            })
          );
          return;
        case "lease_lost":
          Message.warning(
            t("cloud.comments.task.runLeaseLost", {
              defaultValue: "Lease lost — another machine took over this task",
            })
          );
          return;
        case "cancelled":
          Message.info(
            t("cloud.comments.task.runCancelled", {
              defaultValue: "Run cancelled — the task is open again",
            })
          );
          return;
        case "retention":
          Message.warning(
            t("cloud.comments.task.runRetentionToast", {
              defaultValue: "Replay window expired on your plan",
            })
          );
          return;
      }
    },
    [t]
  );

  const executeRun = useCallback(async (): Promise<void> => {
    if (!context || !task) return;
    setLocalRetention(false);
    try {
      const outcome = await context.runTask(task, thread, { shareFullReplay });
      if (outcome.kind === "retention") setLocalRetention(true);
      notifyOutcome(outcome);
    } catch {
      // Infrastructure failure with nothing held (runner contract) —
      // generic retryable error.
      Message.error(t("cloud.comments.actionError"));
    }
  }, [context, task, thread, shareFullReplay, notifyOutcome, t]);

  const pickWorkspaceFolder = useCallback(async (): Promise<void> => {
    if (!workspaceConfirm) return;
    try {
      const selected = await openFolderDialog({
        directory: true,
        multiple: false,
        title: t("cloud.comments.task.workspacePickerTitle", {
          defaultValue: "Choose a workspace folder",
        }),
      });
      if (selected && typeof selected === "string") {
        workspaceConfirm.choose({ proceed: true, workspaceRepoPath: selected });
      }
      // OS picker dismissed ⇒ stay in the pre-flight dialog.
    } catch {
      Message.error(t("cloud.comments.actionError"));
    }
  }, [workspaceConfirm, t]);

  if (!context) return null;

  // ---- Never-promoted thread: the assign affordance only -------------------
  if (!task || !model) {
    if (!context.canRunTasks || resolved || thread.top.deletedAt) return null;
    return (
      <div className="flex" data-testid="comment-task-card">
        <Button
          htmlType="button"
          variant="tertiary"
          size="mini"
          loading={busy}
          icon={<Bot size={12} strokeWidth={2} />}
          data-testid="comment-task-assign"
          onClick={() =>
            void runAction(() => context.createTask(thread.top.id))
          }
        >
          {t("cloud.comments.task.assign", { defaultValue: "Assign to agent" })}
        </Button>
      </div>
    );
  }

  const chipLabel = t(TASK_CHIP_LABEL_KEYS[model.chip], {
    name: claimantName,
    defaultValue: CHIP_DEFAULT_LABELS[model.chip],
  });
  const remoteProgress =
    model.chip === "running" ? readTaskRemoteProgress(task.progress) : null;

  return (
    <div
      className="flex flex-col gap-1.5 rounded-md border border-border-2 bg-bg-1 px-2 py-1.5"
      data-testid="comment-task-card"
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] leading-none">
        <Bot size={12} strokeWidth={2} className="shrink-0 text-text-2" />
        <span
          className={`inline-flex items-center gap-1 rounded-full border border-border-2 px-1.5 py-0.5 font-medium ${CHIP_TONE_CLASSES[model.chip]}`}
          data-testid="comment-task-state"
          data-state={model.chip}
        >
          {chipLabel}
        </span>
        {model.attempt > 0 && (
          <span className="text-text-3">
            {t("cloud.comments.task.attempts", {
              current: model.attempt,
              max: model.maxAttempts,
              defaultValue: "Attempt {{current}}/{{max}}",
            })}
          </span>
        )}
        {localRun && (
          <span className="text-text-3">
            {t(TASK_RUN_PHASE_LABEL_KEYS[localRun.phase], {
              defaultValue: PHASE_DEFAULT_LABELS[localRun.phase],
            })}
            {localRun.eventCount !== undefined &&
              ` · ${t("cloud.comments.task.eventsProgress", {
                count: localRun.eventCount,
                defaultValue: "{{count}} events",
              })}`}
          </span>
        )}
        {remoteProgress?.eventCount !== undefined && (
          <span className="text-text-3">
            {t("cloud.comments.task.eventsProgress", {
              count: remoteProgress.eventCount,
              defaultValue: "{{count}} events",
            })}
          </span>
        )}
        <span className="ml-auto inline-flex items-center gap-1">
          {model.canRunHere && (
            <Button
              htmlType="button"
              variant="primary"
              size="mini"
              icon={<Play size={11} strokeWidth={2} />}
              data-testid="comment-task-run"
              onClick={() => {
                // Default follows the member's effective org access default
                // at OPEN time — never hardcoded ON (privacy ratchet).
                setShareFullReplay(context.shareReplayDefault);
                setRunDialogOpen(true);
              }}
            >
              {t("cloud.comments.task.runHere", { defaultValue: "Run here" })}
            </Button>
          )}
          {model.canCancel && (
            <Button
              htmlType="button"
              variant="danger"
              appearance="ghost"
              size="mini"
              icon={<Square size={11} strokeWidth={2} />}
              data-testid="comment-task-cancel"
              onClick={() => setCancelConfirmOpen(true)}
            >
              {t("cloud.comments.task.cancelRun", {
                defaultValue: "Cancel run",
              })}
            </Button>
          )}
          {model.canReopen && (
            <Button
              htmlType="button"
              variant="tertiary"
              size="mini"
              loading={busy}
              icon={<RotateCcw size={11} strokeWidth={2} />}
              data-testid="comment-task-reopen"
              onClick={() =>
                void runAction(async () => {
                  setLocalRetention(false);
                  await context.reopenTask(task.id);
                })
              }
            >
              {t("cloud.comments.task.reopen", {
                defaultValue: "Re-open task",
              })}
            </Button>
          )}
          {model.showReset && (
            <Button
              htmlType="button"
              variant="tertiary"
              size="mini"
              loading={busy}
              data-testid="comment-task-reset"
              onClick={() =>
                void runAction(() => context.resetTaskAttempts(task.id))
              }
            >
              {t("cloud.comments.task.resetAttempts", {
                defaultValue: "Reset attempts",
              })}
            </Button>
          )}
          {forkIsLocal && model.forkSessionId && (
            <Button
              htmlType="button"
              variant="tertiary"
              size="mini"
              icon={<ExternalLink size={11} strokeWidth={2} />}
              data-testid="comment-task-open-fork"
              onClick={() => openSession(model.forkSessionId as string)}
            >
              {t("cloud.comments.task.openForkSession", {
                defaultValue: "Open agent session",
              })}
            </Button>
          )}
        </span>
      </div>

      {model.resultSummary && (
        // Spec §9 floor: the run's outcome for terminal rows whose thread
        // has no agent report reply (replay unshared / report skipped).
        <div
          className="whitespace-pre-wrap break-words text-[11px] text-text-2"
          data-testid="comment-task-result-summary"
        >
          {model.resultSummary}
        </div>
      )}

      {model.awaitingSignoff && (
        // Independent axes (binding copy): done + unresolved is the
        // PR-review "delivered, pending review" state — never an error.
        <div className="flex items-center gap-1.5 text-[11px] text-text-2">
          <span>
            {t("cloud.comments.task.awaitingSignoff", {
              // Binding copy (design §4 independent axes) — verbatim.
              defaultValue: "Work delivered, awaiting human sign-off",
            })}
          </span>
          {model.showResolveNudge && (
            <Button
              htmlType="button"
              variant="secondary"
              size="mini"
              loading={busy}
              icon={<Check size={11} strokeWidth={2} />}
              data-testid="comment-task-resolve-nudge"
              onClick={() =>
                // The EXISTING human-only resolve path — the server enforces
                // author/owner/admin; the agent never resolves.
                void runAction(() =>
                  context.resolveComment(thread.top.id, true)
                )
              }
            >
              {t("cloud.comments.task.resolveNudge", {
                defaultValue: "Agent reports done — resolve?",
              })}
            </Button>
          )}
        </div>
      )}

      {model.showUpgrade && (
        <div className="flex items-center gap-1.5 text-[11px] text-text-2">
          <span>
            {t("cloud.comments.task.retentionHint", {
              defaultValue:
                "This session's replay window has expired on your plan.",
            })}
          </span>
          <Button
            htmlType="button"
            variant="tertiary"
            size="mini"
            data-testid="comment-task-upgrade"
            onClick={openBilling}
          >
            {t("cloud.comments.task.upgrade", { defaultValue: "Upgrade plan" })}
          </Button>
        </div>
      )}

      {/* ---- Run dialog (share checkbox + reclaim advisory) ------------- */}
      <Modal
        visible={runDialogOpen}
        title={t("cloud.comments.task.runDialogTitle", {
          defaultValue: "Run agent on this thread",
        })}
        onCancel={() => setRunDialogOpen(false)}
        onOk={() => {
          setRunDialogOpen(false);
          void executeRun();
        }}
        okText={t("cloud.comments.task.runStart", {
          defaultValue: "Start run",
        })}
        cancelText={t("cloud.comments.cancel")}
        width={460}
      >
        <div className="flex flex-col gap-3">
          <div className="text-[12px] text-text-2">
            {t("cloud.comments.task.runDialogIntro", {
              defaultValue:
                "Forks the commented session on this machine and drives one agent turn briefed from this thread. The run executes here, with your account's tokens.",
            })}
          </div>
          {model.reclaimAdvisory && (
            <div className="rounded-lg bg-warning-1 px-3 py-2 text-[12px] text-warning-6">
              {t("cloud.comments.task.reclaimAdvisory", {
                name: claimantName,
                defaultValue:
                  "The previous run on @{{name}}'s machine may still be executing; it can no longer report.",
              })}
            </div>
          )}
          {model.reclaimConsumesFinalAttempt && (
            <div
              className="rounded-lg bg-warning-1 px-3 py-2 text-[12px] text-warning-6"
              data-testid="comment-task-final-attempt-warning"
            >
              {t("cloud.comments.task.reclaimFinalAttempt", {
                max: model.maxAttempts,
                defaultValue:
                  "This reclaim uses the final attempt ({{max}}/{{max}}). If it fails, only the task creator, thread author, session owner, or an org admin can reset attempts.",
              })}
            </div>
          )}
          <Checkbox
            checked={shareFullReplay}
            size="small"
            onChange={(checked) => setShareFullReplay(checked)}
          >
            {t("cloud.comments.task.shareReplayLabel", {
              defaultValue: "Share full replay of the agent run",
            })}
          </Checkbox>
          <div className="text-[11px] text-text-3">
            {t("cloud.comments.task.shareReplayHint", {
              defaultValue:
                "When off, teammates see only the agent's report summary.",
            })}
          </div>
        </div>
      </Modal>

      {/* ---- Cancel confirm (advisory copy — binding) -------------------- */}
      <Modal
        visible={cancelConfirmOpen}
        title={t("cloud.comments.task.cancelTitle", {
          defaultValue: "Cancel agent run?",
        })}
        onCancel={() => setCancelConfirmOpen(false)}
        onOk={() => {
          setCancelConfirmOpen(false);
          void context.cancelTask(task.id);
        }}
        okText={t("cloud.comments.task.cancelConfirm", {
          defaultValue: "Cancel run",
        })}
        cancelText={t("cloud.comments.task.cancelKeep", {
          defaultValue: "Keep running",
        })}
        okButtonProps={{ status: "danger" }}
        width={420}
      >
        <div className="text-[12px] text-text-2">
          {t("cloud.comments.task.cancelBody", {
            defaultValue:
              "Cancelling stops coordination writes — the task returns to open and no report is posted. The run continues locally: the forked session stays on this machine.",
          })}
        </div>
      </Modal>

      {/* ---- Workspace pre-flight (runner step 3; provider-parked) ------- */}
      {workspaceConfirm && (
        <Modal
          visible
          title={t("cloud.comments.task.workspaceTitle", {
            defaultValue: "No local checkout found",
          })}
          onCancel={() => workspaceConfirm.choose({ proceed: false })}
          footer={null}
          width={460}
        >
          <div className="flex flex-col gap-3">
            <div className="text-[12px] text-text-2">
              {t("cloud.comments.task.workspaceBody", {
                defaultValue:
                  "No local checkout matching this session's repository was found on this machine. Run without a workspace, or pick a folder.",
              })}
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <Button
                htmlType="button"
                variant="tertiary"
                size="small"
                onClick={() => workspaceConfirm.choose({ proceed: false })}
              >
                {t("cloud.comments.cancel")}
              </Button>
              <Button
                htmlType="button"
                variant="secondary"
                size="small"
                data-testid="comment-task-workspace-skip"
                onClick={() => workspaceConfirm.choose({ proceed: true })}
              >
                {t("cloud.comments.task.workspaceRunWithout", {
                  defaultValue: "Run without workspace",
                })}
              </Button>
              <Button
                htmlType="button"
                variant="primary"
                size="small"
                data-testid="comment-task-workspace-pick"
                onClick={() => void pickWorkspaceFolder()}
              >
                {t("cloud.comments.task.workspacePick", {
                  defaultValue: "Choose folder…",
                })}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

export default CommentTaskCard;
