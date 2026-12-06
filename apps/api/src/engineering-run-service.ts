import { MANTU_AGENT_TEAM, type NativeEngineeringPlan } from "@mantu/orchestrator";
import type { LearningSql } from "./engineering-worker.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type NativeEngineeringRunCreated = {
  runId: string;
  taskCount: number;
  outboxCount: number;
  status: "queued";
};

/**
 * Atomically persists the eleven scoped specialist tasks and their first
 * idempotent outbox deliveries. Dispatch remains controlled by the separate
 * engineering dispatch gate; creating a run never executes repository code.
 */
export async function createNativeEngineeringRun(
  sql: LearningSql,
  ownerUserId: string,
  plan: NativeEngineeringPlan,
): Promise<NativeEngineeringRunCreated> {
  if (!UUID.test(ownerUserId)) throw new Error("engineering_owner_identity_invalid");
  if (!plan || !Array.isArray(plan.tasks) || plan.tasks.length !== 11
    || plan.maxTasks !== 11 || typeof plan.goal !== "string" || !plan.goal.trim()) {
    throw new Error("engineering_plan_invalid");
  }
  const seen = new Set<string>();
  const taskRows = plan.tasks.map((task, index) => {
    const knownAgent = task && MANTU_AGENT_TEAM.find((agent) => agent.id === task.agentId);
    if (!task || task.sequence !== index || typeof task.agentId !== "string"
      || !knownAgent || JSON.stringify(task.allowedPathPatterns) !== JSON.stringify(knownAgent.owns)
      || seen.has(task.agentId) || !Array.isArray(task.allowedPathPatterns)
      || task.allowedPathPatterns.length < 1 || !Array.isArray(task.acceptanceCriteria)
      || task.acceptanceCriteria.length < 1) {
      throw new Error("engineering_plan_task_invalid");
    }
    seen.add(task.agentId);
    const instructions = [
      task.instructions,
      "",
      "Immutable execution metadata:",
      "Agent ID: " + task.agentId,
      "Allowed path patterns: " + task.allowedPathPatterns.join(", "),
      "The runner must enforce these path patterns again before any repository write.",
    ].join("\n");
    if (instructions.length > 12_000 || task.title.length > 240) {
      throw new Error("engineering_plan_task_too_large");
    }
    return {
      sequence: index,
      title: task.title,
      instructions,
      acceptance_criteria: task.acceptanceCriteria,
      checkpoint: {
        agent_id: task.agentId,
        allowed_path_patterns: task.allowedPathPatterns,
        work_branch: plan.workBranch,
        repository: plan.repository,
        base_ref: plan.baseRef,
      },
    };
  });
  if (seen.size !== 11) throw new Error("engineering_plan_agent_set_invalid");

  const rows = await sql`
    with task_input as materialized (
      select * from jsonb_to_recordset(${JSON.stringify(taskRows)}::jsonb) as item(
        sequence integer,
        title text,
        instructions text,
        acceptance_criteria jsonb,
        checkpoint jsonb
      )
    ),
    new_run as (
      insert into learning.engineering_runs
        (owner_user_id, goal, repository, base_ref, work_branch, status,
         max_tasks, max_attempts_per_task, max_runtime_seconds, max_provider_cost)
      values
        (${ownerUserId}::uuid, ${plan.goal}, ${plan.repository}, ${plan.baseRef},
         ${plan.workBranch}, 'queued', 11, 3, 3600, 5.00)
      returning id, owner_user_id
    ),
    inserted_tasks as (
      insert into learning.engineering_tasks
        (run_id, owner_user_id, sequence, title, instructions, acceptance_criteria, checkpoint)
      select r.id, r.owner_user_id, i.sequence, i.title, i.instructions,
        i.acceptance_criteria, i.checkpoint
      from new_run r cross join task_input i
      returning id, run_id, owner_user_id
    ),
    inserted_outbox as (
      insert into learning.engineering_task_outbox
        (owner_user_id, run_id, task_id, idempotency_key, payload)
      select t.owner_user_id, t.run_id, t.id,
        'engineering:' || t.run_id::text || ':' || t.id::text || ':attempt:1',
        jsonb_build_object('owner_user_id', t.owner_user_id, 'run_id', t.run_id, 'task_id', t.id)
      from inserted_tasks t
      returning id, run_id
    )
    select r.id as run_id,
      (select count(*)::integer from inserted_tasks) as task_count,
      (select count(*)::integer from inserted_outbox) as outbox_count
    from new_run r
  `;
  if (rows.length !== 1 || Number(rows[0].task_count) !== 11
    || Number(rows[0].outbox_count) !== 11) {
    throw new Error("engineering_run_persistence_incomplete");
  }
  return {
    runId: String(rows[0].run_id),
    taskCount: Number(rows[0].task_count),
    outboxCount: Number(rows[0].outbox_count),
    status: "queued",
  };
}

/** Returns only the authenticated owner's run and task progress. */
export async function getNativeEngineeringRun(
  sql: LearningSql,
  ownerUserId: string,
  runId: string,
): Promise<Record<string, unknown> | null> {
  if (!UUID.test(ownerUserId) || !UUID.test(runId)) return null;
  const rows = await sql`
    select r.id, r.goal, r.repository, r.base_ref, r.work_branch, r.status,
      r.max_tasks, r.tasks_completed, r.tasks_failed, r.budget_used,
      r.max_provider_cost, r.created_at, r.updated_at, r.completed_at,
      coalesce(jsonb_agg(
        jsonb_build_object(
          'id', t.id, 'sequence', t.sequence, 'title', t.title,
          'status', t.status, 'attempts', t.attempts, 'max_attempts', t.max_attempts, 'last_error', t.last_error,
          'commit_sha', t.commit_sha, 'updated_at', t.updated_at,
          'agent_id', t.checkpoint->>'agent_id'
        ) order by t.sequence
      ) filter (where t.id is not null), '[]'::jsonb) as tasks
    from learning.engineering_runs r
    left join learning.engineering_tasks t
      on t.run_id = r.id and t.owner_user_id = r.owner_user_id
    where r.id = ${runId}::uuid and r.owner_user_id = ${ownerUserId}::uuid
    group by r.id
    limit 1
  `;
  return rows.length === 1 ? rows[0] as Record<string, unknown> : null;
}

/** Lists recent runs without crossing the authenticated owner's tenant boundary. */
export async function listNativeEngineeringRuns(
  sql: LearningSql,
  ownerUserId: string,
  limit = 20,
): Promise<Record<string, unknown>[]> {
  if (!UUID.test(ownerUserId)) return [];
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error("engineering_run_list_limit_invalid");
  }
  const rows = await sql`
    select r.id, r.goal, r.repository, r.base_ref, r.work_branch, r.status,
      r.max_tasks, r.tasks_completed, r.tasks_failed, r.budget_used,
      r.max_provider_cost, r.created_at, r.updated_at, r.completed_at,
      coalesce(jsonb_agg(
        jsonb_build_object(
          'id', t.id, 'sequence', t.sequence, 'title', t.title,
          'status', t.status, 'attempts', t.attempts, 'max_attempts', t.max_attempts,
          'last_error', t.last_error, 'commit_sha', t.commit_sha,
          'updated_at', t.updated_at, 'agent_id', t.checkpoint->>'agent_id'
        ) order by t.sequence
      ) filter (where t.id is not null), '[]'::jsonb) as tasks
    from learning.engineering_runs r
    left join learning.engineering_tasks t
      on t.run_id = r.id and t.owner_user_id = r.owner_user_id
    where r.owner_user_id = ${ownerUserId}::uuid
    group by r.id
    order by r.created_at desc
    limit ${limit}
  `;
  return rows as Record<string, unknown>[];
}

