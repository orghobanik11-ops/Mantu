import { ENGINEERING_REQUIRED_RUNNER_COMMANDS, type VerifiedEngineeringRunnerEvidence } from "./engineering-runner-attestation.js";
import {
  computeEngineeringPatchSha256,
  evaluateEngineeringIndependentReview,
  type EngineeringReviewEvidence,
} from "./engineering-review-gate.js";
import {
  validateEngineeringPatchSet,
  validateEngineeringPatchTreeTargets,
  type EngineeringRepositoryTreeEntry,
} from "./engineering-patch-policy.js";

const SHA_PATTERN = /^[a-f0-9]{40}$/i;
const ENGINEERING_BRANCH_PATTERN = /^mantu\/engineering\/[a-z0-9][a-z0-9-]{0,62}$/;

export type EngineeringGitTreeEntry = EngineeringRepositoryTreeEntry & { sha: string };

export type EngineeringGitHubTreeSnapshot = {
  sha: string;
  truncated: boolean;
  entries: readonly EngineeringGitTreeEntry[];
};

export type EngineeringGitHubTreeChange = {
  path: string;
  mode: "100644" | "100755";
  type: "blob";
  sha: string | null;
};

export type EngineeringGitHubRepositoryAdapter = {
  readBranchHead(branch: string): Promise<{ commitSha: string; treeSha: string; parentSha?: string }>;
  readDefaultBranchHead(): Promise<{ commitSha: string; treeSha: string }>;
  readCommitTree(commitSha: string): Promise<{ treeSha: string }>;
  readRecursiveTree(treeSha: string): Promise<EngineeringGitHubTreeSnapshot>;
  readBlob(blobSha: string): Promise<string>;
  createBlob(content: string): Promise<{ sha: string }>;
  createTree(baseTreeSha: string, changes: readonly EngineeringGitHubTreeChange[]): Promise<{ sha: string }>;
  createCommit(input: { message: string; treeSha: string; parentSha: string }): Promise<{ sha: string }>;
  updateBranchRef(input: { branch: string; newSha: string; expectedSha: string }): Promise<void>;
};

export type EngineeringGitHubCommitResult = {
  branch: string;
  parentSha: string;
  commitSha: string;
  changedFiles: number;
};

/**
 * Creates a commit only on a dedicated Mantu engineering branch.
 * The adapter must verify expectedSha and use a non-force ref update. GitHub's
 * non-fast-forward check prevents a concurrent branch advance from being overwritten.
 */
export async function commitEngineeringPatchesToBranch(
  adapter: EngineeringGitHubRepositoryAdapter,
  input: {
    branch: string;
    defaultBranch: string;
    expectedHeadSha: string;
    patches: unknown;
    commitMessage: string;
    loadPersistedReviews(baseHeadSha: string, patchSha256: string): Promise<unknown>;
    runnerAttestations: readonly unknown[];
    verifyAndRecordRunnerAttestation(
      attestation: unknown,
      expected: { baseHeadSha: string; patchSha256: string },
    ): Promise<{ recorded: boolean; evidence: VerifiedEngineeringRunnerEvidence | null }>;
  },
): Promise<EngineeringGitHubCommitResult> {
  if (!input.branch || input.branch === input.defaultBranch
    || !ENGINEERING_BRANCH_PATTERN.test(input.branch)) {
    throw new Error("engineering_repository_branch_not_allowed");
  }
  if (!SHA_PATTERN.test(input.expectedHeadSha)) {
    throw new Error("engineering_repository_expected_head_invalid");
  }
  if (typeof input.commitMessage !== "string" || input.commitMessage.trim().length < 1
    || input.commitMessage.length > 120 || /[\u0000-\u001f\u007f]/.test(input.commitMessage)) {
    throw new Error("engineering_repository_commit_message_invalid");
  }

  const patches = validateEngineeringPatchSet(input.patches);
  const patchSha256 = await computeEngineeringPatchSha256(patches, input.expectedHeadSha);
  if (!Array.isArray(input.runnerAttestations) || input.runnerAttestations.length < 1
    || input.runnerAttestations.length > 20
    || typeof input.verifyAndRecordRunnerAttestation !== "function"
    || typeof input.loadPersistedReviews !== "function") {
    throw new Error("engineering_runner_attestation_required");
  }
  const trustedTestEvidence: EngineeringReviewEvidence[] = [];
  const attestationIds = new Set<string>();
  const attestedCommands = new Set<string>();
  const evidenceDigests = new Set<string>();
  for (const attestation of input.runnerAttestations) {
    const consumed = await input.verifyAndRecordRunnerAttestation(attestation, {
      baseHeadSha: input.expectedHeadSha,
      patchSha256,
    });
    if (!consumed.evidence) throw new Error("engineering_runner_attestation_invalid");
    const verified = consumed.evidence;
    if (verified.baseHeadSha.toLowerCase() !== input.expectedHeadSha.toLowerCase()
      || verified.patchSha256.toLowerCase() !== patchSha256.toLowerCase()) {
      throw new Error("engineering_runner_attestation_context_mismatch");
    }
    if (attestationIds.has(verified.attestationId)) {
      throw new Error("engineering_runner_attestation_duplicate");
    }
    attestationIds.add(verified.attestationId);
    if (!(ENGINEERING_REQUIRED_RUNNER_COMMANDS as readonly string[]).includes(verified.command)) {
      throw new Error("engineering_runner_command_not_allowed");
    }
    if (attestedCommands.has(verified.command)) {
      throw new Error("engineering_runner_command_duplicate");
    }
    attestedCommands.add(verified.command);
    const evidenceDigest = verified.evidenceSha256.toLowerCase();
    if (evidenceDigests.has(evidenceDigest)) {
      throw new Error("engineering_runner_evidence_duplicate");
    }
    evidenceDigests.add(evidenceDigest);
    if (!consumed.recorded) throw new Error("engineering_runner_attestation_replay_or_lease_invalid");
    trustedTestEvidence.push({
      runId: verified.runId,
      command: verified.command,
      exitCode: verified.exitCode,
      evidenceSha256: verified.evidenceSha256,
    });
  }
  if (attestedCommands.size !== ENGINEERING_REQUIRED_RUNNER_COMMANDS.length
    || ENGINEERING_REQUIRED_RUNNER_COMMANDS.some((command) => !attestedCommands.has(command))) {
    throw new Error("engineering_runner_required_test_suite_incomplete");
  }
  const persistedReviews = await input.loadPersistedReviews(input.expectedHeadSha, patchSha256);
  const review = evaluateEngineeringIndependentReview(
    persistedReviews,
    patchSha256,
    trustedTestEvidence,
  );
  if (review.status !== "approved") {
    throw new Error("engineering_repository_review_not_approved");
  }
  const head = await adapter.readBranchHead(input.branch);
  if (!SHA_PATTERN.test(head.commitSha) || !SHA_PATTERN.test(head.treeSha)) {
    throw new Error("engineering_repository_head_invalid");
  }
  // Recover the narrow crash window where GitHub accepted our branch update
  // but the Worker could not persist its task checkpoint. Only accept a direct
  // child of the expected base, and later compare its complete tree to the
  // exact tree reconstructed from the reviewed patch.
  const branchAlreadyAdvanced = head.commitSha !== input.expectedHeadSha;
  if (branchAlreadyAdvanced && head.parentSha !== input.expectedHeadSha) {
    throw new Error("engineering_repository_head_mismatch");
  }
  let baseTreeSha = head.treeSha;
  if (branchAlreadyAdvanced) {
    const parent = await adapter.readCommitTree(input.expectedHeadSha);
    if (!SHA_PATTERN.test(parent.treeSha)) throw new Error("engineering_repository_parent_tree_invalid");
    baseTreeSha = parent.treeSha;
  }

  const snapshot = await adapter.readRecursiveTree(baseTreeSha);
  if (snapshot.truncated !== false || snapshot.sha !== baseTreeSha || !Array.isArray(snapshot.entries)
    || snapshot.entries.some((entry) => !entry || !SHA_PATTERN.test(entry.sha))) {
    throw new Error("engineering_repository_tree_incomplete");
  }
  validateEngineeringPatchTreeTargets(patches, snapshot.entries);

  const existingByPath = new Map(snapshot.entries.map((entry) => [entry.path, entry]));
  const changes: EngineeringGitHubTreeChange[] = [];
  for (const patch of patches) {
    if (patch.operation === "delete") {
      const existing = existingByPath.get(patch.path);
      if (!existing || (existing.mode !== "100644" && existing.mode !== "100755")) {
        throw new Error("engineering_patch_target_not_regular_file");
      }
      changes.push({ path: patch.path, mode: existing.mode, type: "blob", sha: null });
      continue;
    }
    if (typeof patch.content !== "string") {
      throw new Error("engineering_patch_content_invalid");
    }
    const blob = await adapter.createBlob(patch.content);
    if (!SHA_PATTERN.test(blob.sha)) throw new Error("engineering_repository_blob_invalid");
    const existing = existingByPath.get(patch.path);
    const mode = patch.operation === "update" && existing?.mode === "100755" ? "100755" : "100644";
    changes.push({ path: patch.path, mode, type: "blob", sha: blob.sha });
  }

  const tree = await adapter.createTree(baseTreeSha, changes);
  if (!SHA_PATTERN.test(tree.sha)) throw new Error("engineering_repository_tree_write_invalid");
  if (branchAlreadyAdvanced) {
    if (head.treeSha !== tree.sha) throw new Error("engineering_repository_head_mismatch");
    return {
      branch: input.branch,
      parentSha: input.expectedHeadSha,
      commitSha: head.commitSha,
      changedFiles: patches.length,
    };
  }
  const commit = await adapter.createCommit({
    message: input.commitMessage.trim(),
    treeSha: tree.sha,
    parentSha: head.commitSha,
  });
  if (!SHA_PATTERN.test(commit.sha)) throw new Error("engineering_repository_commit_invalid");

  // The adapter must verify expectedSha and perform a non-force ref update;
  // GitHub rejects a non-fast-forward race instead of overwriting the branch.
  await adapter.updateBranchRef({
    branch: input.branch,
    newSha: commit.sha,
    expectedSha: head.commitSha,
  });

  return {
    branch: input.branch,
    parentSha: head.commitSha,
    commitSha: commit.sha,
    changedFiles: patches.length,
  };
}
