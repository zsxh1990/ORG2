/**
 * CommentThreadList — presentational thread list + composer shared by the
 * turn-anchored inline panels and the session-level notes dialog (design
 * session-comments-design-0707 §4).
 *
 * PR-review semantics: flat threads (top-level + one reply level),
 * resolve/unresolve on thread heads, edit gated to the author, delete to
 * author/org-admin, tombstones rendered as "comment deleted" so reply
 * chains keep their anchor. The anchor itself (event id / session-level)
 * is baked into `onAdd` by the caller — this component never sees it.
 *
 * Draft restore (design §4 non-goals): composers clear ONLY on a
 * successful add/edit — a failed RPC keeps the text in place and surfaces
 * a toast, which is the local equivalent of the `restoreToInputAtom`
 * cancel-restore pattern (no cross-component atom needed: the composer
 * state never left this component).
 *
 * 0002 (agent-pickup design §4 item 2): thread heads compose in
 * `CommentTaskCard` (which consumes the context itself — null context ⇒
 * nothing, so the header notes dialog and non-cloud surfaces stay
 * untouched); `kind='agent_report'` replies swap the author name for the
 * robot attribution badge (tombstone/edit rules UNCHANGED — reports are
 * ordinary comments authored by the runner); the TOP-LEVEL composer runs
 * literal `@agent ` prefix detection COMMENT-FIRST (post verbatim through
 * the untouched add path, then create the task — a failed create leaves a
 * normal comment whose head still shows Assign; create is idempotent per
 * comment, so retry is safe) and otherwise parks the one-shot "Have an
 * agent address this" post-submit affordance.
 */
import { Bot, Check, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import React, { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import Button from "@src/components/Button";
import Message from "@src/components/Message";
import Textarea from "@src/components/Textarea";
import Tooltip from "@src/components/Tooltip";
import { formatRelativeTime } from "@src/util/time/formatRelativeTime";

import {
  CLOUD_COMMENT_MAX_BODY_LENGTH,
  type CloudSessionComment,
} from "../org2CloudCommentsClient";
import {
  type CommentThread,
  isThreadResolved,
} from "../org2CloudSessionCommentsAtom";
import CommentTaskCard from "./CommentTaskCard";
import { useSessionCommentsContext } from "./SessionCommentsContext";
import {
  detectAgentPrefix,
  resolvePendingAgentOffer,
} from "./commentAgentAffordances";

export interface CommentThreadListProps {
  threads: CommentThread[];
  viewerUserId: string | null;
  viewerIsAdmin: boolean;
  /** Hide the top-level composer (e.g. the orphaned "earlier version"
   *  bucket, where new anchors would be meaningless). Replies stay. */
  showComposer?: boolean;
  /** Disable the TOP-LEVEL composer with a tooltip (replay-access gate). */
  composerDisabled?: boolean;
  composerDisabledReason?: string;
  composerPlaceholder?: string;
  emptyLabel?: string;
  /**
   * Resolves with the created row when the caller's add path returns it
   * (context surfaces do) — the `@agent ` prefix and the post-submit
   * affordance need the new comment's id. Undefined = row unknown; both
   * agent affordances silently skip (comment-first, never comment-blocking).
   */
  onAdd: (
    body: string,
    parentId?: string
  ) => Promise<CloudSessionComment | undefined>;
  onEdit: (commentId: string, body: string) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
  onResolve: (commentId: string, resolved: boolean) => Promise<void>;
}

interface ComposerProps {
  placeholder: string;
  submitLabel: string;
  autoFocus?: boolean;
  disabled?: boolean;
  onSubmit: (body: string) => Promise<void>;
  onCancel?: () => void;
  testId?: string;
}

/** Clears only on success — a failed submit keeps the draft in place. */
const CommentComposer: React.FC<ComposerProps> = ({
  placeholder,
  submitLabel,
  autoFocus = false,
  disabled = false,
  onSubmit,
  onCancel,
  testId,
}) => {
  const { t } = useTranslation("navigation");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const trimmed = body.trim();

  const submit = useCallback(async () => {
    if (!trimmed || busy || disabled) return;
    setBusy(true);
    try {
      await onSubmit(trimmed);
      setBody("");
    } catch {
      // Draft restore: the text stays in the composer.
      Message.error(t("cloud.comments.addError"));
    } finally {
      setBusy(false);
    }
  }, [trimmed, busy, disabled, onSubmit, t]);

  return (
    <div className="flex flex-col gap-1.5" data-testid={testId}>
      <Textarea
        value={body}
        onChange={(value) => setBody(value)}
        placeholder={placeholder}
        size="small"
        autoSize
        rows={2}
        maxLength={CLOUD_COMMENT_MAX_BODY_LENGTH}
        disabled={disabled || busy}
        autoFocus={autoFocus}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            void submit();
          }
        }}
      />
      <div className="flex items-center justify-end gap-1.5">
        {onCancel && (
          <Button
            htmlType="button"
            variant="tertiary"
            size="mini"
            onClick={onCancel}
          >
            {t("cloud.comments.cancel")}
          </Button>
        )}
        <Button
          htmlType="button"
          variant="primary"
          size="mini"
          loading={busy}
          disabled={!trimmed || disabled}
          onClick={() => void submit()}
        >
          {submitLabel}
        </Button>
      </div>
    </div>
  );
};

interface CommentRowProps {
  comment: CloudSessionComment;
  isReply: boolean;
  resolved: boolean;
  viewerUserId: string | null;
  viewerIsAdmin: boolean;
  busy: boolean;
  onEdit: (commentId: string, body: string) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
  onResolve?: (resolved: boolean) => Promise<void>;
}

const CommentRow: React.FC<CommentRowProps> = ({
  comment,
  isReply,
  resolved,
  viewerUserId,
  viewerIsAdmin,
  busy,
  onEdit,
  onDelete,
  onResolve,
}) => {
  const { t } = useTranslation("navigation");
  const [editing, setEditing] = useState(false);
  const [editBody, setEditBody] = useState("");
  const [rowBusy, setRowBusy] = useState(false);

  const isTombstone = Boolean(comment.deletedAt);
  const isAuthor = Boolean(
    viewerUserId && comment.authorUserId === viewerUserId
  );
  const canEdit = isAuthor && !isTombstone;
  const canDelete = (isAuthor || viewerIsAdmin) && !isTombstone;
  const anyBusy = busy || rowBusy;

  const run = useCallback(
    async (operation: () => Promise<void>, errorKey: string) => {
      if (anyBusy) return;
      setRowBusy(true);
      try {
        await operation();
      } catch {
        Message.error(t(errorKey));
      } finally {
        setRowBusy(false);
      }
    },
    [anyBusy, t]
  );

  const saveEdit = useCallback(async () => {
    const trimmed = editBody.trim();
    if (!trimmed) return;
    setRowBusy(true);
    try {
      await onEdit(comment.id, trimmed);
      setEditing(false);
    } catch {
      // Draft restore: the edited text stays in the editor.
      Message.error(t("cloud.comments.addError"));
    } finally {
      setRowBusy(false);
    }
  }, [editBody, onEdit, comment.id, t]);

  return (
    <div
      className={`group/commentrow flex flex-col gap-1 ${isReply ? "ml-5" : ""}`}
      data-testid="session-comment-row"
    >
      <div className="flex items-center gap-1.5 text-[11px] leading-none">
        {comment.kind === "agent_report" ? (
          // Robot attribution badge (design §4 item 2) — replaces the bare
          // author name; everything else (tombstone, edit, delete gating)
          // treats the report as an ordinary comment by the runner.
          <span
            className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-full bg-fill-2 px-1.5 py-0.5 font-medium text-text-2"
            data-testid="comment-agent-report-badge"
          >
            <Bot size={10} strokeWidth={2} className="shrink-0" />
            {t("cloud.comments.task.agentReportBadge", {
              name: comment.authorDisplayName ?? comment.authorUserId,
              defaultValue: "Agent · run by @{{name}}",
            })}
          </span>
        ) : (
          <span className="max-w-[140px] truncate font-medium text-text-2">
            {comment.authorDisplayName ?? comment.authorUserId}
          </span>
        )}
        <span className="text-text-3">
          {formatRelativeTime(comment.createdAt, "short")}
        </span>
        {comment.editedAt && !isTombstone && (
          <span className="text-text-3">
            ({t("cloud.comments.editedMarker")})
          </span>
        )}
        {!isReply && resolved && (
          <span className="inline-flex items-center gap-0.5 text-success-6">
            <Check size={10} strokeWidth={2.5} />
            {t("cloud.comments.resolved")}
          </span>
        )}
        <span className="ml-auto inline-flex items-center gap-0.5 opacity-0 transition-opacity group-hover/commentrow:opacity-100">
          {!isReply && onResolve && !resolved && (
            <Tooltip content={t("cloud.comments.resolve")} framedPanel>
              <Button
                htmlType="button"
                variant="tertiary"
                size="mini"
                iconOnly
                disabled={anyBusy}
                aria-label={t("cloud.comments.resolve")}
                data-testid="session-comment-resolve"
                icon={<Check size={12} strokeWidth={2} />}
                onClick={() =>
                  void run(() => onResolve(true), "cloud.comments.actionError")
                }
              />
            </Tooltip>
          )}
          {!isReply && onResolve && resolved && (
            <Tooltip content={t("cloud.comments.unresolve")} framedPanel>
              <Button
                htmlType="button"
                variant="tertiary"
                size="mini"
                iconOnly
                disabled={anyBusy}
                aria-label={t("cloud.comments.unresolve")}
                data-testid="session-comment-unresolve"
                icon={<RotateCcw size={12} strokeWidth={2} />}
                onClick={() =>
                  void run(() => onResolve(false), "cloud.comments.actionError")
                }
              />
            </Tooltip>
          )}
          {canEdit && (
            <Tooltip content={t("cloud.comments.edit")} framedPanel>
              <Button
                htmlType="button"
                variant="tertiary"
                size="mini"
                iconOnly
                disabled={anyBusy}
                aria-label={t("cloud.comments.edit")}
                data-testid="session-comment-edit"
                icon={<Pencil size={12} strokeWidth={2} />}
                onClick={() => {
                  setEditBody(comment.body);
                  setEditing(true);
                }}
              />
            </Tooltip>
          )}
          {canDelete && (
            <Tooltip content={t("cloud.comments.delete")} framedPanel>
              <Button
                htmlType="button"
                variant="tertiary"
                size="mini"
                iconOnly
                disabled={anyBusy}
                aria-label={t("cloud.comments.delete")}
                data-testid="session-comment-delete"
                icon={<Trash2 size={12} strokeWidth={2} />}
                onClick={() =>
                  void run(
                    () => onDelete(comment.id),
                    "cloud.comments.actionError"
                  )
                }
              />
            </Tooltip>
          )}
        </span>
      </div>
      {editing ? (
        <div className="flex flex-col gap-1.5">
          <Textarea
            value={editBody}
            onChange={(value) => setEditBody(value)}
            size="small"
            autoSize
            rows={2}
            maxLength={CLOUD_COMMENT_MAX_BODY_LENGTH}
            disabled={rowBusy}
            autoFocus
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button
              htmlType="button"
              variant="tertiary"
              size="mini"
              onClick={() => setEditing(false)}
            >
              {t("cloud.comments.cancel")}
            </Button>
            <Button
              htmlType="button"
              variant="primary"
              size="mini"
              loading={rowBusy}
              disabled={!editBody.trim()}
              onClick={() => void saveEdit()}
            >
              {t("cloud.comments.save")}
            </Button>
          </div>
        </div>
      ) : isTombstone ? (
        <div className="text-[12px] italic text-text-3">
          {t("cloud.comments.deletedComment")}
        </div>
      ) : (
        <div className="whitespace-pre-wrap break-words text-[12px] text-text-1">
          {comment.body}
        </div>
      )}
    </div>
  );
};

interface ThreadBlockProps {
  thread: CommentThread;
  viewerUserId: string | null;
  viewerIsAdmin: boolean;
  onAdd: CommentThreadListProps["onAdd"];
  onEdit: CommentThreadListProps["onEdit"];
  onDelete: CommentThreadListProps["onDelete"];
  onResolve: CommentThreadListProps["onResolve"];
}

const ThreadBlock: React.FC<ThreadBlockProps> = ({
  thread,
  viewerUserId,
  viewerIsAdmin,
  onAdd,
  onEdit,
  onDelete,
  onResolve,
}) => {
  const { t } = useTranslation("navigation");
  const [replying, setReplying] = useState(false);
  const resolved = isThreadResolved(thread);

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border-1 bg-bg-2 px-2.5 py-2">
      <CommentRow
        comment={thread.top}
        isReply={false}
        resolved={resolved}
        viewerUserId={viewerUserId}
        viewerIsAdmin={viewerIsAdmin}
        busy={false}
        onEdit={onEdit}
        onDelete={onDelete}
        onResolve={(nextResolved) => onResolve(thread.top.id, nextResolved)}
      />
      {/* Thread-head agent-task chrome (design §4 items 1+2). The card
          consumes the context itself: null context (header notes dialog,
          non-cloud surfaces) renders nothing. */}
      <CommentTaskCard thread={thread} />
      {thread.replies.map((reply) => (
        <CommentRow
          key={reply.id}
          comment={reply}
          isReply
          resolved={false}
          viewerUserId={viewerUserId}
          viewerIsAdmin={viewerIsAdmin}
          busy={false}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      ))}
      {replying ? (
        <div className="ml-5">
          <CommentComposer
            placeholder={t("cloud.comments.replyPlaceholder")}
            submitLabel={t("cloud.comments.reply")}
            autoFocus
            onSubmit={async (body) => {
              await onAdd(body, thread.top.id);
              setReplying(false);
            }}
            onCancel={() => setReplying(false)}
            testId="session-comment-reply-composer"
          />
        </div>
      ) : (
        <button
          type="button"
          className="self-start text-[11px] text-text-3 hover:text-text-1"
          data-testid="session-comment-reply"
          onClick={() => setReplying(true)}
        >
          {t("cloud.comments.reply")}
        </button>
      )}
    </div>
  );
};

const CommentThreadList: React.FC<CommentThreadListProps> = ({
  threads,
  viewerUserId,
  viewerIsAdmin,
  showComposer = true,
  composerDisabled = false,
  composerDisabledReason,
  composerPlaceholder,
  emptyLabel,
  onAdd,
  onEdit,
  onDelete,
  onResolve,
}) => {
  const { t } = useTranslation("navigation");
  const context = useSessionCommentsContext();
  const [showResolved, setShowResolved] = useState(false);
  /** Head id of the last composed top-level comment awaiting the offer. */
  const [agentOfferCommentId, setAgentOfferCommentId] = useState<string | null>(
    null
  );
  const [agentOfferBusy, setAgentOfferBusy] = useState(false);

  const openThreads = threads.filter((thread) => !isThreadResolved(thread));
  const resolvedThreads = threads.filter(isThreadResolved);

  const createTask = context?.createTask;
  const submitTopLevel = useCallback(
    async (body: string): Promise<void> => {
      const comment = await onAdd(body);
      // Beyond here the comment IS posted — never throw (a throw would
      // trigger the composer's draft restore for a send that succeeded).
      setAgentOfferCommentId(null);
      if (!comment || comment.parentId) return;
      if (!createTask || !context?.canRunTasks) {
        if (detectAgentPrefix(body)) {
          // No task surface here (header notes dialog mounts outside the
          // provider; or no cloud sign-in): the advertised `@agent ` sugar
          // must not be SILENTLY inert — the comment posted verbatim, say
          // that no agent was assigned instead of letting the user believe
          // one was.
          Message.info(
            t("cloud.comments.task.assignUnavailableHere", {
              defaultValue:
                "Comment posted — agent assignment isn't available in this view",
            })
          );
        }
        return;
      }
      if (detectAgentPrefix(body)) {
        // Comment-first (design §4 item 2): the body landed VERBATIM above,
        // so a failed create degrades to a normal thread whose head still
        // shows Assign — and create is idempotent per comment (retry-safe).
        try {
          await createTask(comment.id);
        } catch {
          Message.warning(
            t("cloud.comments.task.assignFailed", {
              defaultValue:
                "Comment posted, but assigning the agent failed — retry from the thread",
            })
          );
        }
      } else {
        // Capture intent at the moment it exists (post-submit affordance).
        setAgentOfferCommentId(comment.id);
      }
    },
    [onAdd, createTask, context?.canRunTasks, t]
  );

  const assignFromOffer = useCallback(
    async (commentId: string): Promise<void> => {
      if (!createTask || agentOfferBusy) return;
      setAgentOfferBusy(true);
      try {
        await createTask(commentId);
        setAgentOfferCommentId(null);
      } catch {
        Message.error(t("cloud.comments.actionError"));
      } finally {
        setAgentOfferBusy(false);
      }
    },
    [createTask, agentOfferBusy, t]
  );

  // The offer self-retires once the thread has a task (created here, via
  // the card's Assign, or discovered by a refetch) AND when its comment
  // stops being live (deleted heads can't be promoted) — no duplicate
  // paths, no offers pointing at tombstones.
  const pendingAgentOffer = resolvePendingAgentOffer({
    offerCommentId: agentOfferCommentId,
    threads,
    canRunTasks: Boolean(context?.canRunTasks),
    taskForThread: context?.taskForThread ?? (() => undefined),
  });

  const composer = showComposer ? (
    <CommentComposer
      placeholder={composerPlaceholder ?? t("cloud.comments.addPlaceholder")}
      submitLabel={t("cloud.comments.send")}
      disabled={composerDisabled}
      onSubmit={submitTopLevel}
      testId="session-comment-composer"
    />
  ) : null;

  const addressAll = context?.addressAllComments ?? null;
  const addressRunActive = Boolean(context?.addressRunActive);
  const handleAddressAll = useCallback(() => {
    if (!addressAll) return;
    void addressAll().catch(() => {
      Message.error(t("cloud.comments.actionError"));
    });
  }, [addressAll, t]);

  return (
    <div className="flex flex-col gap-2">
      {/* Batch follow-up: one in-place agent round addressing every
          unresolved thread, replying per-comment (design 2026-07-11). */}
      {(addressAll !== null || addressRunActive) && (
        <button
          type="button"
          data-testid="address-comments-button"
          disabled={addressRunActive}
          onClick={handleAddressAll}
          className="inline-flex w-fit items-center gap-1.5 rounded-md border border-solid border-border-2 bg-fill-1 px-2 py-1 text-[12px] font-medium text-text-1 transition-colors hover:bg-fill-2 disabled:cursor-default disabled:opacity-60"
        >
          <Bot size={12} strokeWidth={2} />
          {addressRunActive
            ? t("cloud.comments.addressRunning")
            : t("cloud.comments.addressButton", {
                count: context?.unresolvedThreadCount ?? 0,
              })}
        </button>
      )}
      {threads.length === 0 && emptyLabel && (
        <div className="text-[12px] text-text-3">{emptyLabel}</div>
      )}
      {openThreads.map((thread) => (
        <ThreadBlock
          key={thread.top.id}
          thread={thread}
          viewerUserId={viewerUserId}
          viewerIsAdmin={viewerIsAdmin}
          onAdd={onAdd}
          onEdit={onEdit}
          onDelete={onDelete}
          onResolve={onResolve}
        />
      ))}
      {resolvedThreads.length > 0 && (
        <button
          type="button"
          className="self-start text-[11px] text-text-3 hover:text-text-1"
          data-testid="session-comment-resolved-toggle"
          onClick={() => setShowResolved((current) => !current)}
        >
          {t("cloud.comments.resolvedToggle", {
            count: resolvedThreads.length,
          })}
        </button>
      )}
      {showResolved &&
        resolvedThreads.map((thread) => (
          <ThreadBlock
            key={thread.top.id}
            thread={thread}
            viewerUserId={viewerUserId}
            viewerIsAdmin={viewerIsAdmin}
            onAdd={onAdd}
            onEdit={onEdit}
            onDelete={onDelete}
            onResolve={onResolve}
          />
        ))}
      {composer &&
        (composerDisabled && composerDisabledReason ? (
          <Tooltip content={composerDisabledReason} framedPanel>
            <div>{composer}</div>
          </Tooltip>
        ) : (
          composer
        ))}
      {pendingAgentOffer && (
        <div
          className="flex items-center gap-1 self-start"
          data-testid="comment-task-post-submit-offer"
        >
          <Button
            htmlType="button"
            variant="tertiary"
            size="mini"
            loading={agentOfferBusy}
            icon={<Bot size={12} strokeWidth={2} />}
            onClick={() => void assignFromOffer(pendingAgentOffer)}
          >
            {t("cloud.comments.task.postSubmitOffer", {
              defaultValue: "Have an agent address this",
            })}
          </Button>
          <Button
            htmlType="button"
            variant="tertiary"
            size="mini"
            iconOnly
            aria-label={t("cloud.comments.task.postSubmitDismiss", {
              defaultValue: "Dismiss",
            })}
            icon={<X size={12} strokeWidth={2} />}
            onClick={() => setAgentOfferCommentId(null)}
          />
        </div>
      )}
    </div>
  );
};

export default CommentThreadList;
