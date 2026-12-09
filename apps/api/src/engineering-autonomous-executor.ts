import type { RouterEnv } from "@mantu/ai-router";
import {
  evaluateEngineeringIndependentReview,
  type EngineeringReviewEvidence,
} from "./engineering-review-gate.js";
import { commitEngineeringPatchesToBranch, type EngineeringGitHubRepositoryAdapter } from "./engineering-github-executor.js";
import { createEngineeringRunnerDispatchExecutor } from "./engineering-consumer.js";
import { planEngineeringPatchSet } from "./engineering-patch-planner.js";
import { executeAndPersistEngineeringReviews } from "./engineering-review-executor.js";
import {
  loadEngineeringRunnerPatchCheckpoint,
  readEngineeringRunnerPatch,
  type EngineeringRunnerObjectStore,
} from "./engineering-runner-patch-store.js";
import {
  loadEngineeringTaskCheckpoint,
  loadEngineeringTaskSpecification,
  renewEngineeringTaskLease,
  startEngineeringTaskImplementation,
  type ClaimedEngineeringTask,
  type LearningSql,
} from "./engineering-worker.js";
import type { EngineeringExecutionContext, EngineeringTaskExecutor } from "./engineering-consumer.js";
import type { EngineeringGitHubRunnerDispatcher } from "./engineering-runner-dispatch.js";

export type EngineeringAutonomousGitHubClient = EngineeringGitHubRunnerDispatcher & {
  createRepositoryAdapter(): Promise<EngineeringGitHubRepositoryAdapter>;
  createEngineeringPullRequest(input: {
    branch: string; title: string; body: string; draft?: boolean;
  }): Promise<{ number: number; url: string }>;
};

export function createEngineeringAutonomousExecutor(options: {
  sql: LearningSql;
  github: EngineeringAutonomousGitHubClient;
  patchBucket: EngineeringRunnerObjectStore;
  routerEnv: RouterEnv;
  loadTaskCheckpoint?: typeof loadEngineeringTaskCheckpoint;
  loadPatchCheckpoint?: typeof loadEngineeringRunnerPatchCheckpoint;
  loadTaskSpec?: typeof loadEngineeringTaskSpecification;
  loadPatchBundle?: typeof readEngineeringRunnerPatch;
  executeReviews?: typeof executeAndPersistEngineeringReviews;
  commitPatches?: typeof commitEngineeringPatchesToBranch;
}): EngineeringTaskExecutor {
  const dispatch = createEngineeringRunnerDispatchExecutor(options.sql, options.github);
  const loadTaskCheckpoint = options.loadTaskCheckpoint ?? loadEngineeringTaskCheckpoint;
  const loadPatchCheckpoint = options.loadPatchCheckpoint ?? loadEngineeringRunnerPatchCheckpoint;
  const loadTaskSpec = options.loadTaskSpec ?? loadEngineeringTaskSpecification;
  const loadPatchBundle = options.loadPatchBundle ?? readEngineeringRunnerPatch;
  const executeReviews = options.executeReviews ?? executeAndPersistEngineeringReviews;
  const commitPatches = options.commitPatches ?? commitEngineeringPatchesToBranch;

  return async (task: ClaimedEngineeringTask, context: EngineeringExecutionContext) => {
    if (context.stage === "execute") {
      if (!await startEngineeringTaskImplementation(options.sql, task)) {
        throw new Error("engineering_patch_planner_task_lease_invalid");
      }
      if (!await renewEngineeringTaskLease(options.sql, task, 1800)) {
        throw new Error("engineering_patch_planner_lease_renewal_failed");
      }
      const existing = await loadEngineeringTaskCheckpoint(options.sql, task);
      if (existing.runnerPatch) {
        // Validate the stored checkpoint before dispatch; stale or malformed
        // patch objects must fail closed rather than be silently reused.
        await loadEngineeringRunnerPatchCheckpoint(options.sql, task);
      } else {
        const taskSpec = await loadEngineeringTaskSpecification(options.sql, task);
        const adapter = await options.github.createRepositoryAdapter();
        await planEngineeringPatchSet({
          adapter,
          task: taskSpec,
          context,
          routerEnv: options.routerEnv,
          sql: options.sql,
          patchBucket: options.patchBucket,
        });
      }
      return dispatch(task, context);
    }
    if (context.stage !== "runner-completed") throw new Error("engineering_runner_stage_invalid");

    const [taskCheckpoint, patchCheckpoint, taskSpec, attestations] = await Promise.all([
      loadTaskCheckpoint(options.sql, task),
      loadPatchCheckpoint(options.sql, task),
      loadTaskSpec(options.sql, task),
      context.loadRunnerAttestations(),
    ]);
    const bundle = await loadPatchBundle(options.patchBucket, patchCheckpoint);
    const trustedTestEvidence: EngineeringReviewEvidence[] = attestations.map((item) => ({
      runId: item.payload.runId,
      command: item.payload.command,
      exitCode: item.payload.exitCode,
      evidenceSha256: item.payload.evidenceSha256,
    }));
    if (attestations.length !== 7) throw new Error("engineering_runner_review_evidence_incomplete");

    await executeReviews(
      context,
      options.routerEnv,
      bundle.patches,
      patchCheckpoint.baseHeadSha,
      taskSpec.acceptanceCriteria,
      trustedTestEvidence,
    );
    const persistedReviews = await context.loadPersistedReviews(
      patchCheckpoint.baseHeadSha,
      patchCheckpoint.patchSha256,
    );
    const decision = evaluateEngineeringIndependentReview(
      persistedReviews,
      patchCheckpoint.patchSha256,
      trustedTestEvidence,
    );
    if (decision.status !== "approved") {
      throw new Error(`engineering_review_not_approved:${decision.reasons.join(",")}`);
    }
    if (!await context.renewLease()) throw new Error("engineering_runner_review_lease_renewal_failed");

    const branch = `mantu/engineering/${task.run_id.slice(0, 8)}-${task.task_id}`;
    const adapter = await options.github.createRepositoryAdapter();
    const savedCommit = taskCheckpoint.githubCommit;
    let commitSha: string;
    if (savedCommit && typeof savedCommit === "object" && !Array.isArray(savedCommit)) {
      const saved = savedCommit as Record<string, unknown>;
      if (saved.branch !== branch || saved.patchSha256 !== patchCheckpoint.patchSha256
        || typeof saved.commitSha !== "string" || !/^[a-f0-9]{40}$/i.test(saved.commitSha)) {
        throw new Error("engineering_runner_saved_commit_checkpoint_invalid");
      }
      const head = await adapter.readBranchHead(branch);
      if (head.commitSha !== saved.commitSha) throw new Error("engineering_runner_saved_commit_head_mismatch");
      commitSha = saved.commitSha;
    } else {
      const committed = await commitPatches(adapter, {
        branch,
        defaultBranch: "main",
        expectedHeadSha: patchCheckpoint.baseHeadSha,
        patches: bundle.patches,
        commitMessage: `feat(montu): complete engineering task ${task.task_id.slice(0, 8)}`,
        loadPersistedReviews: context.loadPersistedReviews,
        runnerAttestations: attestations,
        verifyAndRecordRunnerAttestation: context.verifyAndRecordRunnerAttestation,
      });
      commitSha = committed.commitSha;
      const checkpoint = {
        ...taskCheckpoint,
        runnerPatch: patchCheckpoint,
        githubCommit: {
          branch,
          commitSha,
          patchSha256: patchCheckpoint.patchSha256,
          changedFiles: committed.changedFiles,
          savedAt: new Date().toISOString(),
        },
      };
      if (!await context.saveCheckpoint(checkpoint)) {
        throw new Error("engineering_runner_commit_checkpoint_save_failed");
      }
    }

    if (!await context.renewLease()) throw new Error("engineering_runner_pr_lease_renewal_failed");
    const title = `Montu: ${taskSpec.title}`.slice(0, 200);
    const body = [
      "## Automated engineering task",
      "",
      `- Run: ${task.run_id}`,
      `- Task: ${task.task_id}`,
      `- Base commit: ${patchCheckpoint.baseHeadSha}`,
      `- Patch SHA-256: ${patchCheckpoint.patchSha256}`,
      `- Verified runner attestations: ${attestations.length}`,
      `- Independent reviewers: ${persistedReviews.map((review) => `${review.provider}/${review.modelId}`).join(", ")}`,
      "",
      "## Task",
      taskSpec.instructions,
      "",
      "## Acceptance criteria",
      ...taskSpec.acceptanceCriteria.map((item) => `- [x] ${item}`),
      "",
      "## Runner evidence",
      ...trustedTestEvidence.map((item) => `- PASS: ${item.command} (${item.evidenceSha256})`),
    ].join("\n");
    const pullRequest = await options.github.createEngineeringPullRequest({
      branch, title, body, draft: true,
    });
    const finalCheckpoint = {
      ...taskCheckpoint,
      runnerPatch: patchCheckpoint,
      githubCommit: {
        branch, commitSha, patchSha256: patchCheckpoint.patchSha256,
      },
      githubPullRequest: { number: pullRequest.number, url: pullRequest.url },
    };
    if (!await context.saveCheckpoint(finalCheckpoint)) {
      throw new Error("engineering_runner_pr_checkpoint_save_failed");
    }
    return {
      result: {
        review_status: "approved",
        branch,
        pull_request_number: pullRequest.number,
        pull_request_url: pullRequest.url,
        patch_sha256: patchCheckpoint.patchSha256,
        runner_attestations: attestations.length,
        reviewers: persistedReviews.length,
      },
      commitSha,
    };
  };
}
