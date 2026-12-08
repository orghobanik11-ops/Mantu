import { createDatabase } from "@mantu/db";

type AssignmentSql = ReturnType<typeof createDatabase>["sql"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AGENT_TYPE_RE = /^[a-z][a-z0-9_]{1,63}$/;
const ACTIVE_PRIORITIES = new Set(["low", "normal", "high", "urgent"]);

export type CreateQueuedAgentTaskInput = {
  ownerUserId: string;
  workflowRunId: string;
  agentType: string;
  taskName: string;
  taskDescription: string;
  input: Record<string, unknown>;
  priority: string;
  deadlineAt: Date | string;
  maxAttempts?: number;
};

/**
 * Atomically reserves an eligible agent slot and creates its queued task.
 * If every matching agent is at capacity (or currently locked), the task is
 * still created unassigned and can use the role's safe default runtime prompt.
 * The capacity_reserved flag prevents the task trigger from double-counting
 * the slot that this statement reserves explicitly.
 */
export async function createQueuedAgentTask(sql: AssignmentSql, input: CreateQueuedAgentTaskInput) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.workflowRunId)
    || !AGENT_TYPE_RE.test(input.agentType)
    || typeof input.taskName !== "string" || !input.taskName.trim() || input.taskName.length > 160
    || typeof input.taskDescription !== "string" || !input.taskDescription.trim() || input.taskDescription.length > 1000
    || !input.input || typeof input.input !== "object" || Array.isArray(input.input)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(input.input))
    || !ACTIVE_PRIORITIES.has(input.priority)
    || (!(input.deadlineAt instanceof Date) && (typeof input.deadlineAt !== "string" || !Number.isFinite(Date.parse(input.deadlineAt))))
    || (input.deadlineAt instanceof Date && !Number.isFinite(input.deadlineAt.getTime()))
    || (input.maxAttempts !== undefined && (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1 || input.maxAttempts > 10))) {
    throw new Error("agent_task_assignment_invalid");
  }
  let inputJson: string;
  try {
    inputJson = JSON.stringify(input.input);
  } catch {
    throw new Error("agent_task_assignment_invalid");
  }
  if (typeof inputJson !== "string" || new TextEncoder().encode(inputJson).byteLength > 24 * 1024) {
    throw new Error("agent_task_assignment_payload_too_large");
  }

  const rows = await sql`    with matching_agent as materialized (
      select exists (
        select 1
        from public.agents agent
        where (agent.user_id is null or agent.user_id = ${input.ownerUserId}::uuid)
          and agent.agent_type = ${input.agentType}
          and agent.enabled = true
      ) as has_enabled_agent
    ), eligible_agent as materialized (
      select agent.id
      from public.agents agent
      where (agent.user_id is null or agent.user_id = ${input.ownerUserId}::uuid)
        and agent.agent_type = ${input.agentType}
        and agent.enabled = true
        and agent.active_task_count < case
          when agent.config #>> '{manifest,maxConcurrentTasks}' ~ '^([1-9]|[1-9][0-9]|100)$'
            then (agent.config #>> '{manifest,maxConcurrentTasks}')::int
          else 3
        end
      order by (agent.user_id is not null) desc,
        case
          when agent.config #>> '{manifest,priority}' ~ '^(1000|[1-9][0-9]{0,2}|0)
      limit 1
      for update of agent skip locked
    ), reserved_agent as (
      update public.agents agent
      set active_task_count = agent.active_task_count + 1, last_assigned_at = now()
      from eligible_agent eligible
      where agent.id = eligible.id
      returning agent.id
    ), selected_agent as materialized (
      select id, true as capacity_reserved, 'reserved'::text as assignment_status from reserved_agent
      union all
      select null::uuid, false,
        case when matching_agent.has_enabled_agent
          then 'capacity_exhausted_or_locked' else 'no_enabled_agent' end
      from matching_agent
      where not exists (select 1 from reserved_agent)
    ), inserted_task as (
      insert into public.agent_tasks (
        workflow_run_id, agent_id, task_name, task_description, input,
        status, priority, deadline_at, max_attempts, capacity_reserved
      )
      select
        ${input.workflowRunId}::uuid, selected.id, ${input.taskName},
        ${input.taskDescription}, ${inputJson}::jsonb,
        'queued', ${input.priority}, ${input.deadlineAt},
        ${input.maxAttempts ?? 3}, selected.capacity_reserved
      from selected_agent selected
      returning id, agent_id, capacity_reserved
    )
    select inserted_task.id, inserted_task.agent_id, inserted_task.capacity_reserved, selected_agent.assignment_status
    from inserted_task cross join selected_agent
  `;
  if (!rows.length) throw new Error("agent_task_assignment_failed");
  return {
    taskId: String(rows[0].id),
    agentId: rows[0].agent_id ? String(rows[0].agent_id) : null,
    capacityReserved: rows[0].capacity_reserved === true,
    assignmentStatus: String(rows[0].assignment_status) as "reserved" | "capacity_exhausted_or_locked" | "no_enabled_agent",
  };
}

            then (agent.config #>> '{manifest,priority}')::int
          else 0
        end desc,
        agent.active_task_count::numeric / case
          when agent.config #>> '{manifest,maxConcurrentTasks}' ~ '^([1-9]|[1-9][0-9]|100)
      limit 1
      for update of agent skip locked
    ), reserved_agent as (
      update public.agents agent
      set active_task_count = agent.active_task_count + 1
      from eligible_agent eligible
      where agent.id = eligible.id
      returning agent.id
    ), selected_agent as materialized (
      select id, true as capacity_reserved, 'reserved'::text as assignment_status from reserved_agent
      union all
      select null::uuid, false,
        case when matching_agent.has_enabled_agent
          then 'capacity_exhausted_or_locked' else 'no_enabled_agent' end
      from matching_agent
      where not exists (select 1 from reserved_agent)
    ), inserted_task as (
      insert into public.agent_tasks (
        workflow_run_id, agent_id, task_name, task_description, input,
        status, priority, deadline_at, max_attempts, capacity_reserved
      )
      select
        ${input.workflowRunId}::uuid, selected.id, ${input.taskName},
        ${input.taskDescription}, ${inputJson}::jsonb,
        'queued', ${input.priority}, ${input.deadlineAt},
        ${input.maxAttempts ?? 3}, selected.capacity_reserved
      from selected_agent selected
      returning id, agent_id, capacity_reserved
    )
    select inserted_task.id, inserted_task.agent_id, inserted_task.capacity_reserved, selected_agent.assignment_status
    from inserted_task cross join selected_agent
  `;
  if (!rows.length) throw new Error("agent_task_assignment_failed");
  return {
    taskId: String(rows[0].id),
    agentId: rows[0].agent_id ? String(rows[0].agent_id) : null,
    capacityReserved: rows[0].capacity_reserved === true,
    assignmentStatus: String(rows[0].assignment_status) as "reserved" | "capacity_exhausted_or_locked" | "no_enabled_agent",
  };
}

            then (agent.config #>> '{manifest,maxConcurrentTasks}')::int
          else 3
        end asc,
        agent.last_assigned_at asc nulls first,
        agent.id
      limit 1
      for update of agent skip locked
    ), reserved_agent as (
      update public.agents agent
      set active_task_count = agent.active_task_count + 1
      from eligible_agent eligible
      where agent.id = eligible.id
      returning agent.id
    ), selected_agent as materialized (
      select id, true as capacity_reserved, 'reserved'::text as assignment_status from reserved_agent
      union all
      select null::uuid, false,
        case when matching_agent.has_enabled_agent
          then 'capacity_exhausted_or_locked' else 'no_enabled_agent' end
      from matching_agent
      where not exists (select 1 from reserved_agent)
    ), inserted_task as (
      insert into public.agent_tasks (
        workflow_run_id, agent_id, task_name, task_description, input,
        status, priority, deadline_at, max_attempts, capacity_reserved
      )
      select
        ${input.workflowRunId}::uuid, selected.id, ${input.taskName},
        ${input.taskDescription}, ${inputJson}::jsonb,
        'queued', ${input.priority}, ${input.deadlineAt},
        ${input.maxAttempts ?? 3}, selected.capacity_reserved
      from selected_agent selected
      returning id, agent_id, capacity_reserved
    )
    select inserted_task.id, inserted_task.agent_id, inserted_task.capacity_reserved, selected_agent.assignment_status
    from inserted_task cross join selected_agent
  `;
  if (!rows.length) throw new Error("agent_task_assignment_failed");
  return {
    taskId: String(rows[0].id),
    agentId: rows[0].agent_id ? String(rows[0].agent_id) : null,
    capacityReserved: rows[0].capacity_reserved === true,
    assignmentStatus: String(rows[0].assignment_status) as "reserved" | "capacity_exhausted_or_locked" | "no_enabled_agent",
  };
}
