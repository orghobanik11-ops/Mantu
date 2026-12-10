import type { ClaimedEngineeringTask, LearningSql } from "./engineering-worker.js";
import { renewEngineeringTaskLease, startEngineeringTaskImplementation } from "./engineering-worker.js";
import { loadEngineeringRunnerPatchCheckpoint } from "./engineering-runner-patch-store.js";

export type EngineeringGitHubRunnerDispatcher = {
  ensureEngineeringBranch(branch: string, baseSha: string): Promise<void>;
  dispatchEngineeringWorkflow(input: {
    runId: string; taskId: string; targetRef: string; targetSha: string;
  }): Promise<void>;
};

export type EngineeringRunnerDispatchResult = {
  branch: string;
  baseHeadSha: string;
  patchSha256: string;
  patchCount: number;
};

/**
 * Starts a task's isolated GitHub Actions run. The task remains leased in
 * implementing state; only the later OIDC-verified finalization/review path
 * may complete it.
 */
export async function dispatchEngineeringTaskRunner(
  sql: LearningSql,
  task: ClaimedEngineeringTask,
  github: EngineeringGitHubRunnerDispatcher,
): Promise<EngineeringRunnerDispatchResult> {
  if (!await startEngineeringTaskImplementation(sql, task)) {
    throw new Error("engineering_runner_task_start_lease_invalid");
  }
  if (!await renewEngineeringTaskLease(sql, task, 1800)) {
    throw new Error("engineering_runner_task_lease_renewal_failed");
  }
  const checkpoint = await loadEngineeringRunnerPatchCheckpoint(sql, task);
  const branch = `mantu/engineering/${task.run_id.slice(0, 8)}-${task.task_id}`;
  await github.ensureEngineeringBranch(branch, checkpoint.baseHeadSha);
  await github.dispatchEngineeringWorkflow({
    runId: task.run_id,
    taskId: task.task_id,
    targetRef: branch,
    targetSha: checkpoint.baseHeadSha,
  });
  return {
    branch,
    baseHeadSha: checkpoint.baseHeadSha,
    patchSha256: checkpoint.patchSha256,
    patchCount: checkpoint.patchCount,
  };
}
