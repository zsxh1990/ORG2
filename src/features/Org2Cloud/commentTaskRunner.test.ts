import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ForkSessionResult,
  ForkTeammateSessionOptions,
} from "@src/features/TeamCollaboration/forkSession";
import type { RemoteTeammateSessionMetadata } from "@src/store/collaboration/types";

import type { AddressRoundResult } from "./addressCommentsRun";
import {
  buildDefaultCommentTaskRunnerDeps,
  createCommentTaskCancelHandle,
  runCommentTask,
  runInPlaceCommentTask,
} from "./commentTaskRunner";
import type {
  CommentTaskRunnerDeps,
  CommentTaskWorkspaceChoice,
  RunCommentTaskInput,
} from "./commentTaskRunner";
import { CLOUD_SESSION_FETCH_PROFILE } from "./org2CloudBackendAdapter";
import type { CloudSessionFetchClient } from "./org2CloudBackendAdapter";
import {
  CLOUD_TASK_HEARTBEAT_MS,
  Org2CloudTaskError,
  claimCommentTask,
  releaseCommentTask,
} from "./org2CloudCommentTasksClient";
import type {
  CloudCommentTask,
  CompleteCommentTaskInput,
  CompleteCommentTaskResult,
  HeartbeatCommentTaskInput,
} from "./org2CloudCommentTasksClient";
import type { CloudSessionComment } from "./org2CloudCommentsClient";
import { Org2CloudSyncError } from "./org2CloudSyncClient";
import type { CloudOrgSessions } from "./org2CloudSyncClient";

// The runner is exercised ONLY through its injected deps seam (design §5) —
// these mocks exist so importing the module never loads the heavy real
// implementations (SessionService / fork relay / event store) into the test.
vi.mock("@src/engines/SessionCore/services/SessionService", () => ({
  SessionService: { sendMessage: vi.fn(), getStatus: vi.fn() },
}));
vi.mock("@src/engines/SessionCore/core/store/EventStoreProxy", () => ({
  eventStoreProxy: { getPersistedEvents: vi.fn(async () => []) },
}));
vi.mock("@src/engines/SessionCore/storage/sqliteCache", () => ({
  getSessionMetadata: vi.fn(async () => null),
}));
vi.mock("@src/features/TeamCollaboration/forkSession", () => ({
  forkTeammateSession: vi.fn(),
  resolveForkWorkspacePath: vi.fn(),
}));

const ORG_ID = "org-1";
const TASK_ID = "task-1";
const SOURCE_SESSION_ID = "agentsession-src-1";
const FORK_ID = "agentsession-fork-1";
const LEASE_TOKEN = "lease-token-fencing-credential-1";

function comment(
  overrides: Partial<CloudSessionComment> & Pick<CloudSessionComment, "id">
): CloudSessionComment {
  return {
    authorUserId: "user-1",
    authorDisplayName: "Alice",
    body: `body of ${overrides.id}`,
    createdAt: "2026-07-08T09:00:00Z",
    ...overrides,
  };
}

const THREAD = {
  head: comment({
    id: "c-head",
    eventId: "evt-9",
    body: "The agent used the wrong migration file here.",
  }),
  replies: [comment({ id: "c-r1", body: "Also check the retention arm." })],
};

const REPORT_COMMENT = comment({
  id: "c-report",
  parentId: "c-head",
  body: "Fixed the migration and reran the suite.",
  kind: "agent_report",
});

function taskFixture(
  overrides: Partial<CloudCommentTask> = {}
): CloudCommentTask {
  return {
    id: TASK_ID,
    sessionId: SOURCE_SESSION_ID,
    commentId: "c-head",
    state: "open",
    leaseExpired: false,
    attempt: 0,
    instruction: "prefer a minimal patch",
    createdAt: "2026-07-08T09:00:00Z",
    updatedAt: "2026-07-08T09:00:00Z",
    ...overrides,
  };
}

function remoteSessionFixture(
  overrides: Partial<RemoteTeammateSessionMetadata> = {}
): RemoteTeammateSessionMetadata {
  return {
    id: `${ORG_ID}:user-owner:${SOURCE_SESSION_ID}`,
    orgId: ORG_ID,
    ownerMemberId: "member-owner",
    ownerUserId: "user-owner",
    ownerDisplayName: "Owner Olia",
    ownerIdentityKind: "human",
    sourceSessionId: SOURCE_SESSION_ID,
    title: "Broken migration session",
    eventsEpoch: 3,
    eventsFrozenSeq: 2,
    eventsCount: 40,
    eventsTailHash: "hash-1",
    ...overrides,
  };
}

const FETCH_CLIENT = {
  getSessionEventSegments: vi.fn(),
} as unknown as CloudSessionFetchClient;

const FORK_RESULT: ForkSessionResult = {
  localSessionId: FORK_ID,
  name: "⑂ Broken migration session",
  eventCount: 12,
  repoPath: "/repos/local-checkout",
};

function buildDeps() {
  return {
    withFreshToken: vi.fn(async () => "jwt-fresh"),
    claimCommentTask: vi.fn(async () => ({
      task: taskFixture({ state: "claimed", attempt: 1 }),
      leaseToken: LEASE_TOKEN,
      attempt: 1,
      leaseExpiresAt: "2026-07-08T09:15:00Z",
    })),
    startCommentTask: vi.fn(async () => ({
      ok: true,
      leaseExpiresAt: "2026-07-08T09:30:00Z",
    })),
    heartbeatCommentTask: vi.fn(
      async (_accessToken: string, _input: HeartbeatCommentTaskInput) => ({
        ok: true,
        leaseExpiresAt: "2026-07-08T09:45:00Z",
      })
    ),
    completeCommentTask: vi.fn(
      async (
        _accessToken: string,
        _input: CompleteCommentTaskInput
      ): Promise<CompleteCommentTaskResult> => ({
        ok: true,
        reportComment: REPORT_COMMENT,
      })
    ),
    releaseCommentTask: vi.fn(async () => ({ ok: true })),
    listOrgSessions: vi.fn(
      async (): Promise<CloudOrgSessions> => ({
        sessions: [remoteSessionFixture()],
      })
    ),
    resolveForkWorkspacePath: vi.fn(
      async (): Promise<string | null> => "/repos/local-checkout"
    ),
    confirmWorkspace: vi.fn(
      async (): Promise<CommentTaskWorkspaceChoice> => ({ proceed: true })
    ),
    buildSessionFetchClient: vi.fn(() => FETCH_CLIENT),
    forkTeammateSession: vi.fn(
      async (
        _options: ForkTeammateSessionOptions
      ): Promise<ForkSessionResult | null> => FORK_RESULT
    ),
    applyReplayShareChoice: vi.fn(),
    mirrorSourceVisibility: vi.fn(),
    sendMessage: vi.fn(
      async (_params: Parameters<CommentTaskRunnerDeps["sendMessage"]>[0]) =>
        undefined
    ),
    getStatus: vi.fn(
      async (): Promise<{ status: string }> => ({
        status: "running",
      })
    ),
    countSessionEvents: vi.fn(async (): Promise<number | undefined> => 20),
    readRunSummary: vi.fn(
      async (): Promise<string | undefined> =>
        "Fixed the migration and reran the suite."
    ),
    onReportComment: vi.fn(),
    onStateChange: vi.fn(),
    setInterval: vi.fn((handler: () => void, ms: number) =>
      setInterval(handler, ms)
    ),
    clearInterval: vi.fn((handle: unknown) =>
      clearInterval(handle as ReturnType<typeof setInterval>)
    ),
    now: vi.fn(() => Date.now()),
  } satisfies CommentTaskRunnerDeps;
}

type TestDeps = ReturnType<typeof buildDeps>;

function baseInput(
  overrides: Partial<RunCommentTaskInput> = {}
): RunCommentTaskInput {
  return { orgId: ORG_ID, task: taskFixture(), thread: THREAD, ...overrides };
}

/** Drain the runner's microtask chains (every mocked dep is immediate). */
async function settle(): Promise<void> {
  for (let index = 0; index < 50; index += 1) {
    await Promise.resolve();
  }
}

/** Run to turn-terminal: settle the pre-loop phases, then one final tick. */
async function runToTerminal(
  deps: TestDeps,
  input: RunCommentTaskInput = baseInput()
) {
  deps.getStatus.mockResolvedValue({ status: "completed" });
  const run = runCommentTask(input, deps);
  await settle();
  await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
  await settle();
  return run;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("runCommentTask — claim outcomes (nothing held)", () => {
  it("aborts with 'already_claimed' on claim ORG2_CONFLICT", async () => {
    const deps = buildDeps();
    deps.claimCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_CONFLICT: task has a live holder")
    );

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toEqual({ kind: "already_claimed" });
    // No claim was held: no fork, no release, no complete, no timers.
    expect(deps.forkTeammateSession).not.toHaveBeenCalled();
    expect(deps.releaseCommentTask).not.toHaveBeenCalled();
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
    expect(deps.setInterval).not.toHaveBeenCalled();
  });

  it("returns the distinct 'retention' outcome on claim ORG2_RETENTION_EXPIRED", async () => {
    const deps = buildDeps();
    deps.claimCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_RETENTION_EXPIRED: session out of window")
    );

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toEqual({ kind: "retention" });
    expect(deps.forkTeammateSession).not.toHaveBeenCalled();
    expect(deps.releaseCommentTask).not.toHaveBeenCalled();
    expect(deps.setInterval).not.toHaveBeenCalled();
  });
});

describe("runCommentTask — replay availability (design step 2)", () => {
  it("releases the claim and returns local 'no_replay' when the owner published no segments", async () => {
    const deps = buildDeps();
    deps.listOrgSessions.mockResolvedValueOnce({
      sessions: [
        remoteSessionFixture({
          eventsEpoch: undefined,
          eventsFrozenSeq: undefined,
          eventsCount: undefined,
          eventsTailHash: undefined,
        }),
      ],
    });

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toEqual({ kind: "no_replay" });
    // Released (task back to 'open' server-side) — the condition is not
    // attributable to this runner: no complete, no report, no fork.
    expect(deps.releaseCommentTask).toHaveBeenCalledWith(
      "jwt-fresh",
      ORG_ID,
      TASK_ID,
      LEASE_TOKEN
    );
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
    expect(deps.forkTeammateSession).not.toHaveBeenCalled();
    expect(deps.setInterval).not.toHaveBeenCalled();
  });

  it("treats a session row missing from the listing the same way", async () => {
    const deps = buildDeps();
    deps.listOrgSessions.mockResolvedValueOnce({ sessions: [] });

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toEqual({ kind: "no_replay" });
    expect(deps.releaseCommentTask).toHaveBeenCalledTimes(1);
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
  });
});

describe("runCommentTask — workspace pre-flight (design step 3)", () => {
  it("skips the confirm entirely when a local checkout resolves (no override key)", async () => {
    const deps = buildDeps();
    // End the run right after fork+start without timers: a start conflict
    // is a clean lease-lost exit.
    deps.startCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_CONFLICT: fenced")
    );

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toEqual({ kind: "lease_lost", forkSessionId: FORK_ID });
    expect(deps.confirmWorkspace).not.toHaveBeenCalled();
    const options = deps.forkTeammateSession.mock.calls[0][0];
    // Key ABSENT ⇒ forkTeammateSession runs its own resolver default.
    expect("workspaceRepoPath" in options).toBe(false);
  });

  it("releases and returns 'cancelled' when the user declines", async () => {
    const deps = buildDeps();
    deps.resolveForkWorkspacePath.mockResolvedValueOnce(null);
    deps.confirmWorkspace.mockResolvedValueOnce({ proceed: false });

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toEqual({ kind: "cancelled" });
    expect(deps.releaseCommentTask).toHaveBeenCalledWith(
      "jwt-fresh",
      ORG_ID,
      TASK_ID,
      LEASE_TOKEN
    );
    expect(deps.forkTeammateSession).not.toHaveBeenCalled();
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
  });

  it("threads a picked folder through the key-presence passthrough verbatim", async () => {
    const deps = buildDeps();
    deps.resolveForkWorkspacePath.mockResolvedValueOnce(null);
    deps.confirmWorkspace.mockResolvedValueOnce({
      proceed: true,
      workspaceRepoPath: "/picked/path",
    });
    deps.startCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_CONFLICT: fenced")
    );

    await runCommentTask(baseInput(), deps);

    const options = deps.forkTeammateSession.mock.calls[0][0];
    expect(options.workspaceRepoPath).toBe("/picked/path");
  });

  it("passes an explicit PRESENT-but-undefined key for 'run without workspace'", async () => {
    const deps = buildDeps();
    deps.resolveForkWorkspacePath.mockResolvedValueOnce(null);
    deps.confirmWorkspace.mockResolvedValueOnce({ proceed: true });
    deps.startCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_CONFLICT: fenced")
    );

    await runCommentTask(baseInput(), deps);

    const options = deps.forkTeammateSession.mock.calls[0][0];
    expect("workspaceRepoPath" in options).toBe(true);
    expect(options.workspaceRepoPath).toBeUndefined();
  });
});

describe("runCommentTask — fork, share choice, start (design steps 4-5)", () => {
  it("stamps the registry taskContext with a bounded head excerpt and starts with the fork id", async () => {
    const deps = buildDeps();
    const longBody = `  fix   the\nmigration ${"z".repeat(200)}  `;
    const input = baseInput({
      thread: {
        head: comment({ id: "c-head", eventId: "evt-9", body: longBody }),
        replies: [],
      },
      shareFullReplay: true,
    });

    const outcome = await runToTerminal(deps, input);

    expect(outcome.kind).toBe("completed");
    const options = deps.forkTeammateSession.mock.calls[0][0];
    expect(options.client).toBe(FETCH_CLIENT);
    expect(options.profile).toBe(CLOUD_SESSION_FETCH_PROFILE);
    expect(options.taskContext).toMatchObject({
      orgId: ORG_ID,
      sourceSessionId: SOURCE_SESSION_ID,
      commentId: "c-head",
      taskId: TASK_ID,
    });
    const excerpt = options.taskContext?.excerpt ?? "";
    expect(excerpt.length).toBeLessThanOrEqual(81);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(excerpt).not.toMatch(/\s{2,}/); // whitespace collapsed
    // Share choice applied to the fork BEFORE the fenced start transition.
    expect(deps.applyReplayShareChoice).toHaveBeenCalledWith(
      ORG_ID,
      FORK_ID,
      true
    );
    expect(
      deps.applyReplayShareChoice.mock.invocationCallOrder[0]
    ).toBeLessThan(deps.startCommentTask.mock.invocationCallOrder[0]);
    expect(deps.startCommentTask).toHaveBeenCalledWith(
      "jwt-fresh",
      ORG_ID,
      TASK_ID,
      LEASE_TOKEN,
      FORK_ID
    );
  });

  it("leaves the access ladder untouched when no share choice was made", async () => {
    const deps = buildDeps();
    await runToTerminal(deps);
    expect(deps.applyReplayShareChoice).not.toHaveBeenCalled();
  });

  it("mirrors a RESTRICTED source's visibility onto the fork BEFORE start", async () => {
    const deps = buildDeps();
    deps.listOrgSessions.mockResolvedValueOnce({
      sessions: [remoteSessionFixture({ visibility: "restricted" })],
    });

    const outcome = await runToTerminal(deps);

    expect(outcome.kind).toBe("completed");
    expect(deps.mirrorSourceVisibility).toHaveBeenCalledWith(
      ORG_ID,
      FORK_ID,
      "restricted"
    );
    // Before the fenced start — the auto-tagged fork must never get a push
    // window at the 'org' visibility default.
    expect(
      deps.mirrorSourceVisibility.mock.invocationCallOrder[0]
    ).toBeLessThan(deps.startCommentTask.mock.invocationCallOrder[0]);
  });

  it("never writes a visibility entry for org-visible (or pre-M4) sources", async () => {
    const orgDeps = buildDeps();
    orgDeps.listOrgSessions.mockResolvedValueOnce({
      sessions: [remoteSessionFixture({ visibility: "org" })],
    });
    await runToTerminal(orgDeps);
    expect(orgDeps.mirrorSourceVisibility).not.toHaveBeenCalled();

    const legacyDeps = buildDeps(); // fixture has no visibility field at all
    await runToTerminal(legacyDeps);
    expect(legacyDeps.mirrorSourceVisibility).not.toHaveBeenCalled();
  });

  it("aborts the attempt (fail closed) when the visibility mirror write fails", async () => {
    const deps = buildDeps();
    deps.listOrgSessions.mockResolvedValueOnce({
      sessions: [remoteSessionFixture({ visibility: "restricted" })],
    });
    deps.mirrorSourceVisibility.mockRejectedValueOnce(
      new Error("settings write failed")
    );

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toMatchObject({
      kind: "failed",
      errorKind: "dispatch_failed",
      forkSessionId: FORK_ID,
    });
    // The task never started under an unmirrored visibility.
    expect(deps.startCommentTask).not.toHaveBeenCalled();
    expect(deps.sendMessage).not.toHaveBeenCalled();
  });

  it("stops silently with 'lease_lost' on start ORG2_CONFLICT (fork stays local)", async () => {
    const deps = buildDeps();
    deps.startCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_CONFLICT: stale token")
    );

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toEqual({ kind: "lease_lost", forkSessionId: FORK_ID });
    expect(deps.sendMessage).not.toHaveBeenCalled();
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
    expect(deps.releaseCommentTask).not.toHaveBeenCalled();
    expect(deps.setInterval).not.toHaveBeenCalled();
  });

  it("completes ok:false with a human-readable report when the fork fails", async () => {
    const deps = buildDeps();
    deps.forkTeammateSession.mockRejectedValueOnce(
      new Error("segments fetch exploded")
    );

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toMatchObject({
      kind: "failed",
      errorKind: "fork_failed",
      reported: true,
    });
    const [, completeInput] = deps.completeCommentTask.mock.calls[0];
    expect(completeInput.ok).toBe(false);
    expect(completeInput.leaseToken).toBe(LEASE_TOKEN);
    expect(completeInput.result).toMatchObject({ errorKind: "fork_failed" });
    // The report names the reason, not just an errorKind stamp.
    expect(completeInput.reportBody).toContain("segments fetch exploded");
    expect(completeInput.reportBody).toContain("forking");
    expect(deps.releaseCommentTask).not.toHaveBeenCalled();
    expect(deps.setInterval).not.toHaveBeenCalled();
  });

  it("maps a fork-time retention race to the distinct 'retention' outcome, still reporting", async () => {
    const deps = buildDeps();
    deps.forkTeammateSession.mockRejectedValueOnce(
      new Org2CloudSyncError("ORG2_RETENTION_EXPIRED: window closed mid-run")
    );

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toEqual({ kind: "retention" });
    const [, completeInput] = deps.completeCommentTask.mock.calls[0];
    expect(completeInput.ok).toBe(false);
    expect(completeInput.result).toMatchObject({ errorKind: "retention" });
  });

  it("completes ok:false with 'dispatch_failed' when the briefing send fails", async () => {
    const deps = buildDeps();
    deps.sendMessage.mockRejectedValueOnce(new Error("adapter refused"));

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toMatchObject({
      kind: "failed",
      errorKind: "dispatch_failed",
      forkSessionId: FORK_ID,
      reported: true,
    });
    const [, completeInput] = deps.completeCommentTask.mock.calls[0];
    expect(completeInput.reportBody).toContain("adapter refused");
    expect(deps.setInterval).not.toHaveBeenCalled();
  });
});

describe("runCommentTask — the one briefing turn (design step 6)", () => {
  it("sends exactly one message with the briefing content/displayText separation", async () => {
    const deps = buildDeps();
    const outcome = await runToTerminal(deps);

    expect(outcome.kind).toBe("completed");
    expect(deps.sendMessage).toHaveBeenCalledTimes(1);
    const [params] = deps.sendMessage.mock.calls[0];
    expect(params.sessionId).toBe(FORK_ID);
    expect(params.content).toContain(
      "The agent used the wrong migration file here."
    );
    expect(params.content).toContain("Also check the retention arm.");
    expect(params.content).toContain("prefer a minimal patch"); // instruction
    expect(params.content).toContain("evt-9"); // fork-stable anchor callout
    expect(params.content).toContain("Owner Olia"); // takeover framing
    expect(params.displayText).toBe(
      'Addressing review comment: "The agent used the wrong migration file here."'
    );
  });

  it("threads agentOptions (runner settings) into the drive turn", async () => {
    const deps = buildDeps();
    await runToTerminal(
      deps,
      baseInput({
        agentOptions: { model: "m-1", accountId: "acc-1", mode: "build" },
      })
    );
    const [params] = deps.sendMessage.mock.calls[0];
    expect(params).toMatchObject({
      model: "m-1",
      accountId: "acc-1",
      mode: "build",
    });
  });
});

describe("runCommentTask — heartbeat loop (design step 7)", () => {
  it("renews with bounded progress and checks status on the same tick", async () => {
    const deps = buildDeps();
    const run = runCommentTask(baseInput(), deps);
    await settle();

    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();
    expect(deps.getStatus).toHaveBeenCalledTimes(1);
    expect(deps.heartbeatCommentTask).toHaveBeenCalledTimes(1);
    const [, heartbeatInput] = deps.heartbeatCommentTask.mock.calls[0];
    expect(heartbeatInput).toMatchObject({
      orgId: ORG_ID,
      taskId: TASK_ID,
      leaseToken: LEASE_TOKEN,
      progress: { phase: "running", eventCount: 20 },
    });
    expect(deps.completeCommentTask).not.toHaveBeenCalled();

    deps.getStatus.mockResolvedValue({ status: "completed" });
    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();
    const outcome = await run;
    expect(outcome.kind).toBe("completed");
  });

  it("treats waiting_for_user as PROGRESS, never terminal", async () => {
    const deps = buildDeps();
    deps.getStatus.mockResolvedValue({ status: "waiting_for_user" });
    const run = runCommentTask(baseInput(), deps);
    await settle();

    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();
    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();

    expect(deps.completeCommentTask).not.toHaveBeenCalled();
    expect(deps.heartbeatCommentTask).toHaveBeenCalledTimes(2);
    const [, heartbeatInput] = deps.heartbeatCommentTask.mock.calls[0];
    expect(heartbeatInput.progress).toMatchObject({
      phase: "waiting_for_input",
    });

    deps.getStatus.mockResolvedValue({ status: "completed" });
    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();
    const outcome = await run;
    expect(outcome.kind).toBe("completed");
  });

  it("stops all coordination writes on heartbeat ORG2_CONFLICT (lease lost, session untouched)", async () => {
    const deps = buildDeps();
    deps.heartbeatCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_CONFLICT: lease stolen")
    );
    const run = runCommentTask(baseInput(), deps);
    await settle();

    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();
    const outcome = await run;

    expect(outcome).toEqual({ kind: "lease_lost", forkSessionId: FORK_ID });
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
    expect(deps.releaseCommentTask).not.toHaveBeenCalled();
    // The loop is dead: more time produces no further coordination writes.
    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS * 3);
    expect(deps.heartbeatCommentTask).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("runCommentTask — completion & report (design step 8)", () => {
  it("completes ok:true with the structured result and inserts the returned report", async () => {
    const deps = buildDeps();
    const outcome = await runToTerminal(deps);

    expect(deps.completeCommentTask).toHaveBeenCalledTimes(1);
    const [token, completeInput] = deps.completeCommentTask.mock.calls[0];
    expect(token).toBe("jwt-fresh");
    expect(completeInput.ok).toBe(true);
    expect(completeInput.leaseToken).toBe(LEASE_TOKEN);
    expect(completeInput.result).toMatchObject({
      ok: true,
      summary: "Fixed the migration and reran the suite.",
      forkSessionId: FORK_ID,
      eventCount: 20,
    });
    expect(
      (completeInput.result as { durationMs: number }).durationMs
    ).toBeGreaterThanOrEqual(0);
    expect(completeInput.reportBody).toBe(
      "Fixed the migration and reran the suite."
    );
    expect(deps.onReportComment).toHaveBeenCalledWith(REPORT_COMMENT);
    expect(outcome).toMatchObject({
      kind: "completed",
      ok: true,
      forkSessionId: FORK_ID,
      reportComment: REPORT_COMMENT,
    });
  });

  it("reports a terminal non-completed status as ok:false with the status as errorKind", async () => {
    const deps = buildDeps();
    deps.getStatus.mockResolvedValue({ status: "failed" });
    const run = runCommentTask(baseInput(), deps);
    await settle();
    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();
    const outcome = await run;

    expect(outcome).toMatchObject({ kind: "completed", ok: false });
    const [, completeInput] = deps.completeCommentTask.mock.calls[0];
    expect(completeInput.ok).toBe(false);
    expect(completeInput.result).toMatchObject({ errorKind: "failed" });
  });

  it("maps complete ORG2_CONFLICT to 'lease_lost' and other failures to an unreported 'failed'", async () => {
    const conflictDeps = buildDeps();
    conflictDeps.completeCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_CONFLICT: fenced at complete")
    );
    expect(await runToTerminal(conflictDeps)).toEqual({
      kind: "lease_lost",
      forkSessionId: FORK_ID,
    });

    const failedDeps = buildDeps();
    failedDeps.completeCommentTask.mockRejectedValueOnce(
      new Error("network down")
    );
    expect(await runToTerminal(failedDeps)).toMatchObject({
      kind: "failed",
      errorKind: "report_failed",
      reported: false,
      forkSessionId: FORK_ID,
    });
  });
});

describe("runCommentTask — hygiene", () => {
  it("never leaks the lease token into progress events or the outcome", async () => {
    const deps = buildDeps();
    const outcome = await runToTerminal(deps);

    const rendered = JSON.stringify({
      outcome,
      progress: deps.onStateChange.mock.calls,
    });
    expect(rendered).not.toContain(LEASE_TOKEN);
  });

  it("clears the heartbeat interval on every exit path (CPU rule)", async () => {
    // Success path.
    const successDeps = buildDeps();
    await runToTerminal(successDeps);
    expect(successDeps.setInterval).toHaveBeenCalledTimes(1);
    expect(successDeps.clearInterval).toHaveBeenCalledTimes(1);
    expect(successDeps.clearInterval).toHaveBeenCalledWith(
      successDeps.setInterval.mock.results[0].value
    );
    expect(vi.getTimerCount()).toBe(0);

    // Terminal-failure path (agent status 'failed').
    const failureDeps = buildDeps();
    failureDeps.getStatus.mockResolvedValue({ status: "error" });
    const failureRun = runCommentTask(baseInput(), failureDeps);
    await settle();
    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();
    await failureRun;
    expect(failureDeps.clearInterval).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    // Lease-lost path (heartbeat conflict).
    const lostDeps = buildDeps();
    lostDeps.heartbeatCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_CONFLICT: stolen")
    );
    const lostRun = runCommentTask(baseInput(), lostDeps);
    await settle();
    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();
    await lostRun;
    expect(lostDeps.clearInterval).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the loop alive through a transient heartbeat failure (non-conflict)", async () => {
    const deps = buildDeps();
    deps.heartbeatCommentTask.mockRejectedValueOnce(new Error("blip"));
    const run = runCommentTask(baseInput(), deps);
    await settle();

    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();
    expect(deps.completeCommentTask).not.toHaveBeenCalled();

    deps.getStatus.mockResolvedValue({ status: "completed" });
    await vi.advanceTimersByTimeAsync(CLOUD_TASK_HEARTBEAT_MS);
    await settle();
    const outcome = await run;
    expect(outcome.kind).toBe("completed");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("runCommentTask — cooperative cancel (design §4 'Cancel')", () => {
  it("releases (never completes) and resolves 'cancelled' without waiting a full interval", async () => {
    const deps = buildDeps();
    const cancel = createCommentTaskCancelHandle();
    const run = runCommentTask(baseInput({ cancel }), deps);
    await settle(); // loop live, phase 'running'

    cancel.cancel();
    await settle(); // subscription-triggered tick — no timer advance needed

    const outcome = await run;
    expect(outcome).toEqual({ kind: "cancelled", forkSessionId: FORK_ID });
    // Coordination writes stopped at the release: the fenced token freed
    // the claim; no report, no terminal transition, no leaked timer.
    expect(deps.releaseCommentTask).toHaveBeenCalledWith(
      "jwt-fresh",
      ORG_ID,
      TASK_ID,
      LEASE_TOKEN
    );
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
    expect(deps.onReportComment).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("observes a cancel that landed before the loop went live", async () => {
    const deps = buildDeps();
    const cancel = createCommentTaskCancelHandle();
    // Flip during dispatch: the send resolves, then the loop's immediate
    // cancelled-check (not the 60s interval) must pick it up.
    deps.sendMessage.mockImplementationOnce(async () => {
      cancel.cancel();
    });

    const outcome = await runCommentTask(baseInput({ cancel }), deps);

    expect(outcome).toEqual({ kind: "cancelled", forkSessionId: FORK_ID });
    expect(deps.releaseCommentTask).toHaveBeenCalledTimes(1);
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a completed run ignores a late cancel (terminal wins, no double write)", async () => {
    const deps = buildDeps();
    const cancel = createCommentTaskCancelHandle();
    const outcome = await runToTerminal(deps, baseInput({ cancel }));
    expect(outcome.kind).toBe("completed");

    cancel.cancel(); // listener already unsubscribed by finish()
    await settle();

    expect(deps.releaseCommentTask).not.toHaveBeenCalled();
    expect(deps.completeCommentTask).toHaveBeenCalledTimes(1);
  });

  it("cancel handle is idempotent and notifies subscribers exactly once", () => {
    const cancel = createCommentTaskCancelHandle();
    const listener = vi.fn();
    cancel.subscribe(listener);

    expect(cancel.cancelled).toBe(false);
    cancel.cancel();
    cancel.cancel();

    expect(cancel.cancelled).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("buildDefaultCommentTaskRunnerDeps", () => {
  it("wires the real RPC wrappers and the caller's UI hooks", () => {
    const confirmWorkspace = vi.fn();
    const onReportComment = vi.fn();
    const onStateChange = vi.fn();
    const deps = buildDefaultCommentTaskRunnerDeps({
      confirmWorkspace,
      onReportComment,
      onStateChange,
    });

    expect(deps.claimCommentTask).toBe(claimCommentTask);
    expect(deps.releaseCommentTask).toBe(releaseCommentTask);
    expect(deps.confirmWorkspace).toBe(confirmWorkspace);
    expect(deps.onReportComment).toBe(onReportComment);
    expect(deps.onStateChange).toBe(onStateChange);
    expect(typeof deps.withFreshToken).toBe("function");
    expect(typeof deps.mirrorSourceVisibility).toBe("function");
    expect(typeof deps.setInterval).toBe("function");
    expect(typeof deps.clearInterval).toBe("function");
  });

  it("counts heartbeat events from the cheap SQLite metadata row, never the full transcript", async () => {
    const deps = buildDefaultCommentTaskRunnerDeps({
      confirmWorkspace: vi.fn(),
      onReportComment: vi.fn(),
    });
    const metadataMock = vi.mocked(
      (await import("@src/engines/SessionCore/storage/sqliteCache"))
        .getSessionMetadata
    );
    metadataMock.mockResolvedValueOnce({
      sessionId: FORK_ID,
      eventCount: 321,
      cachedAt: 1,
    });

    await expect(deps.countSessionEvents(FORK_ID)).resolves.toBe(321);
    // No metadata row (evicted / never persisted) degrades to undefined —
    // the heartbeat's count is cosmetic and must not fall back to a full
    // getPersistedEvents read.
    metadataMock.mockResolvedValueOnce(null);
    await expect(deps.countSessionEvents(FORK_ID)).resolves.toBeUndefined();
    const { eventStoreProxy } =
      await import("@src/engines/SessionCore/core/store/EventStoreProxy");
    expect(
      vi.mocked(eventStoreProxy.getPersistedEvents)
    ).not.toHaveBeenCalled();
  });
});

describe("in-place run (locally owned writable session)", () => {
  function buildInPlaceDeps() {
    return {
      ...buildDeps(),
      resolveLocalWritableSessionId: vi.fn(
        (sessionId: string): string | null => sessionId
      ),
      runAddressRound: vi.fn(
        async (): Promise<AddressRoundResult> => ({
          status: "ran",
          threadCount: 2,
          replyCount: 2,
          summary: "Addressed both threads.",
        })
      ),
    };
  }

  it("runCommentTask delegates in place and never touches the fork machinery", async () => {
    const deps = buildInPlaceDeps();

    const outcome = await runCommentTask(baseInput(), deps);

    expect(outcome).toMatchObject({
      kind: "completed",
      ok: true,
      forkSessionId: SOURCE_SESSION_ID,
      summary:
        "Addressed 2 comment thread(s) in place; posted 2 replies below.",
    });
    expect(deps.forkTeammateSession).not.toHaveBeenCalled();
    expect(deps.listOrgSessions).not.toHaveBeenCalled();
    expect(deps.sendMessage).not.toHaveBeenCalled();
    expect(deps.startCommentTask).toHaveBeenCalledWith(
      "jwt-fresh",
      ORG_ID,
      TASK_ID,
      LEASE_TOKEN,
      SOURCE_SESSION_ID
    );
    expect(deps.runAddressRound).toHaveBeenCalledWith({
      orgId: ORG_ID,
      cloudSessionId: SOURCE_SESSION_ID,
      localSessionId: SOURCE_SESSION_ID,
      holdReplyForCommentId: taskFixture().commentId,
    });
    expect(deps.completeCommentTask).toHaveBeenCalledWith(
      "jwt-fresh",
      expect.objectContaining({
        ok: true,
        leaseToken: LEASE_TOKEN,
        reportBody:
          "Addressed 2 comment thread(s) in place; posted 2 replies below.",
      })
    );
    expect(deps.onReportComment).toHaveBeenCalledWith(REPORT_COMMENT);
  });

  it("reports the task thread's HELD parsed reply as the completion body (dedupe)", async () => {
    const deps = buildInPlaceDeps();
    deps.runAddressRound.mockResolvedValueOnce({
      status: "ran",
      threadCount: 2,
      replyCount: 1,
      summary: "Round summary.",
      heldReply: "Fixed the null check on the task's own thread.",
    });

    const outcome = await runInPlaceCommentTask(
      { orgId: ORG_ID, task: taskFixture(), localSessionId: SOURCE_SESSION_ID },
      deps
    );

    expect(outcome).toMatchObject({
      kind: "completed",
      ok: true,
      summary: "Fixed the null check on the task's own thread.",
    });
    expect(deps.completeCommentTask).toHaveBeenCalledWith(
      "jwt-fresh",
      expect.objectContaining({
        reportBody: "Fixed the null check on the task's own thread.",
      })
    );
  });

  it("aborts with 'already_claimed' on claim ORG2_CONFLICT before the round", async () => {
    const deps = buildInPlaceDeps();
    deps.claimCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_CONFLICT: task has a live holder")
    );

    const outcome = await runInPlaceCommentTask(
      { orgId: ORG_ID, task: taskFixture(), localSessionId: SOURCE_SESSION_ID },
      deps
    );

    expect(outcome).toEqual({ kind: "already_claimed" });
    expect(deps.runAddressRound).not.toHaveBeenCalled();
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
    expect(deps.releaseCommentTask).not.toHaveBeenCalled();
  });

  it("completes ok:false with errorKind 'run_failed' when the round throws", async () => {
    const deps = buildInPlaceDeps();
    deps.runAddressRound.mockRejectedValueOnce(new Error("round exploded"));

    const outcome = await runInPlaceCommentTask(
      { orgId: ORG_ID, task: taskFixture(), localSessionId: SOURCE_SESSION_ID },
      deps
    );

    expect(outcome).toMatchObject({
      kind: "failed",
      errorKind: "run_failed",
      forkSessionId: SOURCE_SESSION_ID,
      reported: true,
    });
    expect(deps.completeCommentTask).toHaveBeenCalledWith(
      "jwt-fresh",
      expect.objectContaining({ ok: false, leaseToken: LEASE_TOKEN })
    );
    expect(deps.clearInterval).toHaveBeenCalled();
  });

  it("releases the claim and resolves 'cancelled' when another round already drives the session", async () => {
    const deps = buildInPlaceDeps();
    deps.runAddressRound.mockResolvedValueOnce({ status: "skipped_active" });

    const outcome = await runInPlaceCommentTask(
      { orgId: ORG_ID, task: taskFixture(), localSessionId: SOURCE_SESSION_ID },
      deps
    );

    expect(outcome).toEqual({
      kind: "cancelled",
      forkSessionId: SOURCE_SESSION_ID,
    });
    expect(deps.releaseCommentTask).toHaveBeenCalledWith(
      "jwt-fresh",
      ORG_ID,
      TASK_ID,
      LEASE_TOKEN
    );
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
  });

  it("stops reporting on start ORG2_CONFLICT (lease lost)", async () => {
    const deps = buildInPlaceDeps();
    deps.startCommentTask.mockRejectedValueOnce(
      new Org2CloudTaskError("ORG2_CONFLICT: lease stolen")
    );

    const outcome = await runInPlaceCommentTask(
      { orgId: ORG_ID, task: taskFixture(), localSessionId: SOURCE_SESSION_ID },
      deps
    );

    expect(outcome).toEqual({
      kind: "lease_lost",
      forkSessionId: SOURCE_SESSION_ID,
    });
    expect(deps.runAddressRound).not.toHaveBeenCalled();
    expect(deps.completeCommentTask).not.toHaveBeenCalled();
  });
});
