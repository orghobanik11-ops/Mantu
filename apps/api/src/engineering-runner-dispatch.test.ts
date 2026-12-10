import { describe, expect, it, vi } from "vitest";
import { dispatchEngineeringTaskRunner } from "./engineering-runner-dispatch.js";

const task = {
  task_id: "11111111-1111-4111-8111-111111111111",
  run_id: "22222222-2222-4222-8222-222222222222",
  owner_user_id: "33333333-3333-4333-8333-333333333333",
  lease_token: "44444444-4444-4444-8444-444444444444",
  attempts: 1,
  lease_expires_at: "2026-12-09T19:00:00.000Z",
};
const checkpoint = {
  baseHeadSha: "a".repeat(40), patchSha256: "b".repeat(64), patchObjectSha256: "c".repeat(64),
  patchObjectKey: `runner-patches/${task.run_id}/${task.task_id}/${"c".repeat(64)}.json`,
  patchCount: 2, changedFiles: ["apps/api/src/a.ts", "packages/core/src/b.ts"],
  createdAt: "2026-12-09T18:00:00.000Z",
};
function sqlWithRows(rows: unknown[][]) {
  const sql = vi.fn(async () => rows.shift() ?? []) as any;
  return sql;
}
describe("dispatchEngineeringTaskRunner", () => {
  it("starts and renews the task lease before creating a branch and dispatching OIDC runner", async () => {
    const sql = sqlWithRows([[{ id: task.task_id }], [{ id: task.task_id }], [{ runner_patch: checkpoint }]]);
    const github = {
      ensureEngineeringBranch: vi.fn(async () => undefined),
      dispatchEngineeringWorkflow: vi.fn(async () => undefined),
    };
    const result = await dispatchEngineeringTaskRunner(sql, task, github);
    expect(result).toMatchObject({ baseHeadSha: checkpoint.baseHeadSha, patchSha256: checkpoint.patchSha256, patchCount: 2 });
    expect(github.ensureEngineeringBranch).toHaveBeenCalledWith(
      "mantu/engineering/22222222-11111111-1111-4111-8111-111111111111", checkpoint.baseHeadSha,
    );
    expect(github.dispatchEngineeringWorkflow).toHaveBeenCalledWith({
      runId: task.run_id, taskId: task.task_id,
      targetRef: "mantu/engineering/22222222-11111111-1111-4111-8111-111111111111",
      targetSha: checkpoint.baseHeadSha,
    });
  });
  it("does not touch GitHub when the lease cannot be transitioned", async () => {
    const sql = sqlWithRows([[]]);
    const github = { ensureEngineeringBranch: vi.fn(), dispatchEngineeringWorkflow: vi.fn() };
    await expect(dispatchEngineeringTaskRunner(sql, task, github)).rejects.toThrow("engineering_runner_task_start_lease_invalid");
    expect(github.ensureEngineeringBranch).not.toHaveBeenCalled();
  });
});
