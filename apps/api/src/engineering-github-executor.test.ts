import { describe, expect, it, vi } from "vitest";
import {
  commitEngineeringPatchesToBranch,
  type EngineeringGitHubRepositoryAdapter,
} from "./engineering-github-executor.js";
import { computeEngineeringPatchSha256 } from "./engineering-review-gate.js";
import { ENGINEERING_REQUIRED_RUNNER_COMMANDS, verifyEngineeringRunnerAttestation, type EngineeringRunnerAttestationPayload } from "./engineering-runner-attestation.js";

const HEAD = "1".repeat(40);
const TREE = "2".repeat(40);
const NEW_BLOB = "3".repeat(40);
const NEW_TREE = "4".repeat(40);
const NEW_COMMIT = "5".repeat(40);

function makeAdapter(overrides: Partial<EngineeringGitHubRepositoryAdapter> = {}) {
  const adapter: EngineeringGitHubRepositoryAdapter = {
    readBranchHead: vi.fn(async () => ({ commitSha: HEAD, treeSha: TREE })),
    readDefaultBranchHead: vi.fn(async () => ({ commitSha: HEAD, treeSha: TREE })),
    readCommitTree: vi.fn(async () => ({ treeSha: TREE })),
    readBlob: vi.fn(async () => "export const context = true;"),
    readRecursiveTree: vi.fn(async () => ({
      sha: TREE,
      truncated: false,
      entries: [
        { path: "apps", mode: "040000", type: "tree", sha: "a".repeat(40) },
        { path: "apps/api", mode: "040000", type: "tree", sha: "b".repeat(40) },
        { path: "apps/api/src", mode: "040000", type: "tree", sha: "c".repeat(40) },
        { path: "apps/api/src/executable.ts", mode: "100755", type: "blob", sha: "d".repeat(40) },
        { path: "apps/api/src/remove.ts", mode: "100644", type: "blob", sha: "e".repeat(40) },
      ],
    })),
    createBlob: vi.fn(async () => ({ sha: NEW_BLOB })),
    createTree: vi.fn(async () => ({ sha: NEW_TREE })),
    createCommit: vi.fn(async () => ({ sha: NEW_COMMIT })),
    updateBranchRef: vi.fn(async () => undefined),
    ...overrides,
  };
  return adapter;
}

const validInput = {
  branch: "mantu/engineering/run-123",
  defaultBranch: "main",
  expectedHeadSha: HEAD,
  commitMessage: "Apply reviewed engineering patch",
  patches: [
    { path: "apps/api/src/executable.ts", operation: "update", content: "new executable" },
    { path: "apps/api/src/remove.ts", operation: "delete" },
    { path: "apps/api/src/new.ts", operation: "add", content: "new file" },
  ],
};

const runnerExpectation = {
  runId: "66666666-6666-4666-8666-666666666666",
  taskId: "77777777-7777-4777-8777-777777777777",
  ownerUserId: "88888888-8888-4888-8888-888888888888",
};

function toBase64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

async function withIndependentReviews(input: typeof validInput = validInput) {
  const patchSha256 = await computeEngineeringPatchSha256(input.patches, input.expectedHeadSha);
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = toBase64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const issuedAt = new Date(Date.now() - 30_000).toISOString();
  const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
  const runnerAttestations: Array<{ payload: EngineeringRunnerAttestationPayload; signature: string }> = [];
  const trustedTestEvidence: Array<{ runId: string; command: string; exitCode: 0; evidenceSha256: string }> = [];

  for (let index = 0; index < ENGINEERING_REQUIRED_RUNNER_COMMANDS.length; index += 1) {
    const command = ENGINEERING_REQUIRED_RUNNER_COMMANDS[index];
    const payload: EngineeringRunnerAttestationPayload = {
      version: 1,
      attestationId: `99999999-9999-4999-8999-${String(index + 1).padStart(12, "0")}`,
      ...runnerExpectation,
      baseHeadSha: input.expectedHeadSha,
      patchSha256,
      command,
      exitCode: 0,
      evidenceSha256: String(index + 1).repeat(64),
      issuedAt,
      expiresAt,
    };
    const signature = await crypto.subtle.sign(
      "Ed25519", pair.privateKey, new TextEncoder().encode(JSON.stringify(payload)),
    );
    runnerAttestations.push({ payload, signature: toBase64(new Uint8Array(signature)) });
    trustedTestEvidence.push({
      runId: runnerExpectation.runId,
      command,
      exitCode: 0,
      evidenceSha256: payload.evidenceSha256,
    });
  }

  const review = {
    reviewerId: "reviewer-gemini-1",
    provider: "gemini",
    modelId: "gemini-review",
    requestId: "gemini-request-123",
    verdict: "approve",
    acceptanceCriteriaCovered: true,
    patchSha256,
    testEvidence: trustedTestEvidence,
    findings: [],
    unsupportedClaims: [],
  };
  const durableReviews = [review, {
    ...review,
    reviewerId: "reviewer-openrouter-1",
    provider: "openrouter",
    modelId: "openrouter-review",
    requestId: "openrouter-request-456",
  }];
  return {
    ...input,
    loadPersistedReviews: vi.fn(async () => durableReviews),
    runnerAttestations,
    verifyAndRecordRunnerAttestation: vi.fn(async (
      attestation: unknown, expected: { baseHeadSha: string; patchSha256: string },
    ) => {
      const evidence = await verifyEngineeringRunnerAttestation(attestation, {
        ...runnerExpectation, ...expected,
      }, publicKey);
      return { recorded: true, evidence };
    }),
  };
}

describe("engineering GitHub branch executor", () => {
  it("writes bounded patches as one commit on a dedicated engineering branch", async () => {
    const adapter = makeAdapter();
    const result = await commitEngineeringPatchesToBranch(adapter, await withIndependentReviews());

    expect(result).toEqual({
      branch: validInput.branch,
      parentSha: HEAD,
      commitSha: NEW_COMMIT,
      changedFiles: 3,
    });
    expect(adapter.createBlob).toHaveBeenCalledTimes(2);
    expect(adapter.createTree).toHaveBeenCalledWith(TREE, [
      { path: "apps/api/src/executable.ts", mode: "100755", type: "blob", sha: NEW_BLOB },
      { path: "apps/api/src/remove.ts", mode: "100644", type: "blob", sha: null },
      { path: "apps/api/src/new.ts", mode: "100644", type: "blob", sha: NEW_BLOB },
    ]);
    expect(adapter.createCommit).toHaveBeenCalledWith({
      message: validInput.commitMessage,
      treeSha: NEW_TREE,
      parentSha: HEAD,
    });
    expect(adapter.updateBranchRef).toHaveBeenCalledWith({
      branch: validInput.branch,
      newSha: NEW_COMMIT,
      expectedSha: HEAD,
    });
  });

  it("rejects duplicate attestation IDs before consuming any evidence", async () => {
    const adapter = makeAdapter();
    const reviewed = await withIndependentReviews();
    reviewed.runnerAttestations = [reviewed.runnerAttestations[0], reviewed.runnerAttestations[0]];
    await expect(commitEngineeringPatchesToBranch(adapter, reviewed))
      .rejects.toThrow("engineering_runner_attestation_duplicate");
    expect(reviewed.verifyAndRecordRunnerAttestation).toHaveBeenCalledTimes(2);
    expect(adapter.readBranchHead).not.toHaveBeenCalled();
  });

  it("rejects reused evidence digests across different required commands", async () => {
    const adapter = makeAdapter();
    const reviewed = await withIndependentReviews();
    const originalVerify = reviewed.verifyAndRecordRunnerAttestation.getMockImplementation();
    if (!originalVerify) throw new Error("test_verifier_missing");
    let callCount = 0;
    reviewed.verifyAndRecordRunnerAttestation.mockImplementation(async (...args) => {
      const result = await originalVerify(...args);
      callCount += 1;
      if (callCount === 2 && result.evidence) {
        return { ...result, evidence: { ...result.evidence, evidenceSha256: "1".repeat(64) } };
      }
      return result;
    });
    await expect(commitEngineeringPatchesToBranch(adapter, reviewed))
      .rejects.toThrow("engineering_runner_evidence_duplicate");
    expect(adapter.readBranchHead).not.toHaveBeenCalled();
  });

  it("requires durable lease-bound review records before reading the repository", async () => {
    const adapter = makeAdapter();
    const reviewed = await withIndependentReviews();
    reviewed.loadPersistedReviews.mockRejectedValue(new Error("engineering_durable_independent_reviews_missing"));
    await expect(commitEngineeringPatchesToBranch(adapter, reviewed))
      .rejects.toThrow("engineering_durable_independent_reviews_missing");
    expect(adapter.readBranchHead).not.toHaveBeenCalled();
    expect(adapter.createBlob).not.toHaveBeenCalled();
  });

  it("rejects an attestation replay or stale lease before any repository read", async () => {
    const adapter = makeAdapter();
    const reviewed = await withIndependentReviews();
    const payload = (reviewed.runnerAttestations[0] as { payload: EngineeringRunnerAttestationPayload }).payload;
    reviewed.verifyAndRecordRunnerAttestation.mockResolvedValue({
      recorded: false,
      evidence: {
        attestationId: payload.attestationId,
        runId: payload.runId,
        taskId: payload.taskId,
        ownerUserId: payload.ownerUserId,
        baseHeadSha: payload.baseHeadSha,
        patchSha256: payload.patchSha256,
        command: payload.command,
        exitCode: 0,
        evidenceSha256: payload.evidenceSha256,
        issuedAt: payload.issuedAt,
        expiresAt: payload.expiresAt,
      },
    });
    await expect(commitEngineeringPatchesToBranch(adapter, reviewed))
      .rejects.toThrow("engineering_runner_attestation_replay_or_lease_invalid");
    expect(adapter.readBranchHead).not.toHaveBeenCalled();
    expect(adapter.createBlob).not.toHaveBeenCalled();
  });

  it("rejects signed evidence when the worker verifier returns a context mismatch", async () => {
    const adapter = makeAdapter();
    const reviewed = await withIndependentReviews();
    reviewed.verifyAndRecordRunnerAttestation.mockRejectedValue(
      new Error("engineering_runner_attestation_context_mismatch"),
    );
    await expect(commitEngineeringPatchesToBranch(adapter, reviewed))
      .rejects.toThrow("engineering_runner_attestation_context_mismatch");
    expect(adapter.readBranchHead).not.toHaveBeenCalled();
  });

  it("rejects missing or stale independent review before reading the repository", async () => {
    const adapter = makeAdapter();
    await expect(commitEngineeringPatchesToBranch(adapter, validInput as never))
      .rejects.toThrow("engineering_runner_attestation_required");
    const reviewed = await withIndependentReviews();
    const tampered = {
      ...reviewed,
      patches: reviewed.patches.map((patch, index) => index === 0
        ? { ...patch, content: "changed after review" }
        : patch),
    };
    await expect(commitEngineeringPatchesToBranch(adapter, tampered))
      .rejects.toThrow("engineering_runner_attestation_context_mismatch");
    const changedBase = {
      ...reviewed,
      expectedHeadSha: "9".repeat(40),
    };
    await expect(commitEngineeringPatchesToBranch(adapter, changedBase))
      .rejects.toThrow("engineering_runner_attestation_context_mismatch");
    expect(adapter.readBranchHead).not.toHaveBeenCalled();
    expect(adapter.createBlob).not.toHaveBeenCalled();
  });

  it("never writes to the default branch or a non-engineering branch", async () => {
    const adapter = makeAdapter();
    await expect(commitEngineeringPatchesToBranch(adapter, await withIndependentReviews({
      ...validInput, branch: "main",
    }))).rejects.toThrow("engineering_repository_branch_not_allowed");
    await expect(commitEngineeringPatchesToBranch(adapter, await withIndependentReviews({
      ...validInput, branch: "architecture/two-brain-foundation",
    }))).rejects.toThrow("engineering_repository_branch_not_allowed");
    expect(adapter.readBranchHead).not.toHaveBeenCalled();
  });

  it("rejects stale branch heads before reading or writing a tree", async () => {
    const adapter = makeAdapter({
      readBranchHead: vi.fn(async () => ({ commitSha: "9".repeat(40), treeSha: TREE })),
    });
    await expect(commitEngineeringPatchesToBranch(adapter, await withIndependentReviews()))
      .rejects.toThrow("engineering_repository_head_mismatch");
    expect(adapter.readRecursiveTree).not.toHaveBeenCalled();
    expect(adapter.createBlob).not.toHaveBeenCalled();
  });

  it("recovers an already-created exact branch commit after checkpoint persistence failed", async () => {
    const adapter = makeAdapter({
      readBranchHead: vi.fn(async () => ({
        commitSha: NEW_COMMIT,
        treeSha: NEW_TREE,
        parentSha: HEAD,
      })),
    });
    const result = await commitEngineeringPatchesToBranch(adapter, await withIndependentReviews());
    expect(result).toEqual({
      branch: validInput.branch,
      parentSha: HEAD,
      commitSha: NEW_COMMIT,
      changedFiles: 3,
    });
    expect(adapter.readCommitTree).toHaveBeenCalledWith(HEAD);
    expect(adapter.createTree).toHaveBeenCalledWith(TREE, expect.any(Array));
    expect(adapter.createCommit).not.toHaveBeenCalled();
    expect(adapter.updateBranchRef).not.toHaveBeenCalled();
  });

  it("rejects truncated or mismatched tree snapshots before creating blobs", async () => {
    const truncated = makeAdapter({
      readRecursiveTree: vi.fn(async () => ({
        sha: TREE, truncated: true, entries: [],
      })),
    });
    await expect(commitEngineeringPatchesToBranch(truncated, await withIndependentReviews()))
      .rejects.toThrow("engineering_repository_tree_incomplete");
    expect(truncated.createBlob).not.toHaveBeenCalled();

    const mismatched = makeAdapter({
      readRecursiveTree: vi.fn(async () => ({
        sha: "8".repeat(40), truncated: false, entries: [],
      })),
    });
    await expect(commitEngineeringPatchesToBranch(mismatched, await withIndependentReviews()))
      .rejects.toThrow("engineering_repository_tree_incomplete");
  });

  it("rejects unsafe repository targets before creating blobs", async () => {
    const adapter = makeAdapter({
      readRecursiveTree: vi.fn(async () => ({
        sha: TREE,
        truncated: false,
        entries: [
          { path: "apps", mode: "040000", type: "tree", sha: "a".repeat(40) },
          { path: "apps/api", mode: "040000", type: "tree", sha: "b".repeat(40) },
          { path: "apps/api/src", mode: "120000", type: "blob", sha: "c".repeat(40) },
          { path: "apps/api/src/executable.ts", mode: "100755", type: "blob", sha: "d".repeat(40) },
          { path: "apps/api/src/remove.ts", mode: "100644", type: "blob", sha: "e".repeat(40) },
        ],
      })),
    });
    await expect(commitEngineeringPatchesToBranch(adapter, await withIndependentReviews()))
      .rejects.toThrow("engineering_patch_symlink_ancestor");
    expect(adapter.createBlob).not.toHaveBeenCalled();
  });

  it("does not advance the branch when commit creation fails", async () => {
    const adapter = makeAdapter({
      createCommit: vi.fn(async () => { throw new Error("commit_write_failed"); }),
    });
    await expect(commitEngineeringPatchesToBranch(adapter, await withIndependentReviews()))
      .rejects.toThrow("commit_write_failed");
    expect(adapter.updateBranchRef).not.toHaveBeenCalled();
  });

  it("propagates a rejected non-fast-forward branch update", async () => {
    const adapter = makeAdapter({
      updateBranchRef: vi.fn(async () => { throw new Error("branch_update_rejected"); }),
    });
    await expect(commitEngineeringPatchesToBranch(adapter, await withIndependentReviews()))
      .rejects.toThrow("branch_update_rejected");
  });
});
