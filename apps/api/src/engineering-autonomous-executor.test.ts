import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENGINEERING_REQUIRED_RUNNER_COMMANDS } from "./engineering-runner-attestation.js";
import { createEngineeringAutonomousExecutor } from "./engineering-autonomous-executor.js";

const task = {
  task_id: "11111111-1111-4111-8111-111111111111",
  run_id: "22222222-2222-4222-8222-222222222222",
  owner_user_id: "33333333-3333-4333-8333-333333333333",
  lease_token: "44444444-4444-4444-8444-444444444444",
  attempts: 1, lease_expires_at: "2026-12-09T19:00:00.000Z",
};
const patches = [{ path: "apps/api/src/example.ts", operation: "add", content: "export const ok = true;" }];
const patchBytes = new TextEncoder().encode(JSON.stringify(patches));
const patchObjectSha = createHash("sha256").update(patchBytes).digest("hex");
const baseHeadSha = "a".repeat(40);
const patchSha = createHash("sha256").update(JSON.stringify({
  baseHeadSha,
  patches: [{ path: "apps/api/src/example.ts", operation: "add", content: "export const ok = true;" }],
})).digest("hex");
const patchCheckpoint = {
  baseHeadSha, patchSha256: patchSha, patchObjectSha256: patchObjectSha,
  patchObjectKey: `runner-patches/${task.run_id}/${task.task_id}/${patchObjectSha}.json`,
  patchCount: 1, changedFiles: ["apps/api/src/example.ts"], createdAt: "2026-12-09T18:00:00.000Z",
};
const attestations = ENGINEERING_REQUIRED_RUNNER_COMMANDS.map((command, index) => ({
  payload: {
    version: 1 as const,
    attestationId: `55555555-5555-4555-8555-${String(index + 1).padStart(12, "0")}`,
    runId: task.run_id, taskId: task.task_id, ownerUserId: task.owner_user_id,
    baseHeadSha: patchCheckpoint.baseHeadSha, patchSha256: patchSha,
    command, exitCode: 0 as const, evidenceSha256: createHash("sha256").update(command).digest("hex"),
    issuedAt: "2026-12-09T18:00:00.000Z", expiresAt: "2026-12-09T18:15:00.000Z",
  },
  signature: "signature",
}));
const evidence = attestations.map(({ payload }) => ({
  runId: payload.runId, command: payload.command, exitCode: 0, evidenceSha256: payload.evidenceSha256,
}));
const reviews = [
  { reviewerId: "reviewer-gemini", provider: "gemini" as const, modelId: "gemini-review", requestId: "review-gemini", verdict: "approve" as const, acceptanceCriteriaCovered: true, patchSha256: patchSha, testEvidence: evidence, findings: [], unsupportedClaims: [] },
  { reviewerId: "reviewer-openrouter", provider: "openrouter" as const, modelId: "openrouter-review", requestId: "review-openrouter", verdict: "approve" as const, acceptanceCriteriaCovered: true, patchSha256: patchSha, testEvidence: evidence, findings: [], unsupportedClaims: [] },
];

function makeContext(stage: "execute" | "runner-completed") {
  return {
    task, stage, renewLease: vi.fn(async () => true), saveCheckpoint: vi.fn(async () => true),
    recordUsage: vi.fn(async () => ({ recorded: true, budgetUsed: 0.01 })),
    persistReview: vi.fn(async () => ({ recorded: true, reviewId: "review-id" })),
    loadPersistedReviews: vi.fn(async () => reviews),
    verifyAndRecordRunnerAttestation: vi.fn(async () => ({ recorded: true, evidence: null })),
    loadRunnerAttestations: vi.fn(async () => attestations),
  };
}

describe("Engineering autonomous task executor", () => {
  beforeEach(() => vi.clearAllMocks());

  it("dispatches implementation tasks to the isolated GitHub runner", async () => {
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join("");
      if (query.includes("SELECT t.checkpoint")) return [{ checkpoint: { runnerPatch: patchCheckpoint } }];
      if (query.includes("runner_patch")) return [{ runner_patch: patchCheckpoint }];
      return [{ id: task.task_id }];
    }) as any;
    const github = {
      ensureEngineeringBranch: vi.fn(async () => undefined),
      dispatchEngineeringWorkflow: vi.fn(async () => undefined),
      createRepositoryAdapter: vi.fn(),
      createEngineeringPullRequest: vi.fn(),
    };
    const executor = createEngineeringAutonomousExecutor({
      sql, github: github as any, patchBucket: { get: vi.fn() } as any, routerEnv: {} as any,
    });
    const result = await executor(task, makeContext("execute") as any);
    expect(result).toMatchObject({ awaitingRunner: true, result: { runner_dispatched: true } });
    expect(github.ensureEngineeringBranch).toHaveBeenCalledOnce();
    expect(github.dispatchEngineeringWorkflow).toHaveBeenCalledOnce();
  });

  it("reuses a verified saved commit and persisted reviews without requiring expired runner attestations", async () => {
    const context = makeContext("runner-completed");
    const savedEvidence = evidence;
    const taskCheckpoint = {
      runnerPatch: patchCheckpoint,
      githubCommit: {
        branch: `mantu/engineering/${task.run_id.slice(0, 8)}-${task.task_id}`,
        commitSha: "c".repeat(40),
        patchSha256: patchSha,
        trustedTestEvidence: savedEvidence,
      },
    };
    const adapter = { readBranchHead: vi.fn(async () => ({ commitSha: "c".repeat(40), treeSha: "d".repeat(40) })) };
    const github = {
      ensureEngineeringBranch: vi.fn(), dispatchEngineeringWorkflow: vi.fn(),
      createRepositoryAdapter: vi.fn(async () => adapter),
      createEngineeringPullRequest: vi.fn(async () => ({ number: 11, url: "https://github.com/orghobanik11-ops/Mantu/pull/11" })),
    };
    const executeReviews = vi.fn();
    const commitPatches = vi.fn();
    const result = await createEngineeringAutonomousExecutor({
      sql: vi.fn() as any, github: github as any, patchBucket: { get: vi.fn() } as any, routerEnv: {} as any,
      loadTaskCheckpoint: vi.fn(async () => taskCheckpoint),
      loadPatchCheckpoint: vi.fn(async () => patchCheckpoint),
      loadTaskSpec: vi.fn(async () => ({ title: "Test task", instructions: "Implement the change", acceptanceCriteria: ["Tests pass"] })),
      loadPatchBundle: vi.fn(async () => ({ checkpoint: patchCheckpoint, patches, bytes: patchBytes })),
      executeReviews, commitPatches,
    })(task, context as any);
    expect(result).toMatchObject({ commitSha: "c".repeat(40), result: { pull_request_number: 11 } });
    expect(context.loadRunnerAttestations).not.toHaveBeenCalled();
    expect(executeReviews).not.toHaveBeenCalled();
    expect(commitPatches).not.toHaveBeenCalled();
    expect(adapter.readBranchHead).toHaveBeenCalledOnce();
    expect(github.createEngineeringPullRequest).toHaveBeenCalledOnce();
  });

  it("reviews signed evidence, commits the approved patch, and opens an idempotent draft PR", async () => {
    const sql = vi.fn() as any;
    const context = makeContext("runner-completed");
    const bucket = {
      get: vi.fn(async () => ({
        body: new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(patchBytes); controller.close(); },
        }),
      })),
    };
    const adapter = { readBranchHead: vi.fn(async () => ({ commitSha: "c".repeat(40), treeSha: "d".repeat(40) })) };
    const github = {
      ensureEngineeringBranch: vi.fn(), dispatchEngineeringWorkflow: vi.fn(),
      createRepositoryAdapter: vi.fn(async () => adapter),
      createEngineeringPullRequest: vi.fn(async () => ({ number: 10, url: "https://github.com/orghobanik11-ops/Mantu/pull/10" })),
    };
    const executeReviews = vi.fn(async (ctx: any) => {
      await ctx.persistReview(patchCheckpoint.baseHeadSha, reviews[0]);
      await ctx.persistReview(patchCheckpoint.baseHeadSha, reviews[1]);
      return { reviews, persisted: [] };
    });
    const commitPatches = vi.fn(async (_adapter: any, input: any) => ({
      branch: input.branch, parentSha: input.expectedHeadSha, commitSha: "c".repeat(40), changedFiles: 1,
    }));
    const result = await createEngineeringAutonomousExecutor({
      sql, github: github as any, patchBucket: bucket as any, routerEnv: {} as any,
      loadTaskCheckpoint: vi.fn(async () => ({ runnerPatch: patchCheckpoint })),
      loadTaskSpec: vi.fn(async () => ({ title: "Test task", instructions: "Implement the change", acceptanceCriteria: ["Tests pass"] })),
      loadPatchCheckpoint: vi.fn(async () => patchCheckpoint),
      executeReviews,
      commitPatches,
    })(task, context as any);
    expect(result).toMatchObject({ commitSha: "c".repeat(40), result: { review_status: "approved", pull_request_number: 10 } });
    expect(executeReviews).toHaveBeenCalledOnce();
    expect(commitPatches).toHaveBeenCalledOnce();
    expect(github.createEngineeringPullRequest).toHaveBeenCalledOnce();
    expect(context.saveCheckpoint).toHaveBeenCalledTimes(2);
  });
});
