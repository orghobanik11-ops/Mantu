-- Phase 2: server-controlled tool policy versions and owner-scoped audit metadata.
update public.agents agent
set config = jsonb_set(
  agent.config,
  '{toolPolicy}',
  coalesce(agent.config->'toolPolicy', '{}'::jsonb) || jsonb_build_object(
    'version', case
      when agent.config->'toolPolicy'->>'version' ~ '^(1000000|[1-9][0-9]{0,5})$'
        then (agent.config->'toolPolicy'->>'version')::int
      else 1
    end,
    'updatedAt', coalesce(agent.config->'toolPolicy'->>'updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  ),
  true
)
where jsonb_typeof(agent.config->'toolPolicy') = 'object'
  and (
    agent.config->'toolPolicy'->>'version' !~ '^(1000000|[1-9][0-9]{0,5})$'
    or agent.config->'toolPolicy'->>'updatedAt' is null
    or not (agent.config->'toolPolicy'->>'updatedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T')
  );

create or replace function public.maintain_agent_tool_policy_version()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  policy jsonb;
  previous_version integer := 0;
  next_version integer := 1;
begin
  if tg_op = 'INSERT' then
    if jsonb_typeof(new.config->'toolPolicy') = 'object' then
      policy := new.config->'toolPolicy';
      new.config := jsonb_set(new.config, '{toolPolicy}',
        policy || jsonb_build_object('version', 1, 'updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), true);
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      values (new.user_id, case when new.user_id is null then 'system' else 'user' end, 'agent.tool_policy.created', 'agent', new.id::text,
        jsonb_build_object('previous_policy_version', null, 'policy_version', 1, 'agent_type', new.agent_type, 'owner_user_id', new.user_id));
    end if;
    return new;
  end if;

  if new.config->'toolPolicy' is distinct from old.config->'toolPolicy' then
    if jsonb_typeof(new.config->'toolPolicy') is distinct from 'object' then
      raise exception 'agent_tool_policy_must_be_object';
    end if;
    if old.config->'toolPolicy'->>'version' ~ '^(1000000|[1-9][0-9]{0,5})$' then
      previous_version := (old.config->'toolPolicy'->>'version')::int;
    end if;
    if previous_version >= 1000000 then
      raise exception 'agent_tool_policy_version_exhausted';
    end if;
    next_version := previous_version + 1;
    policy := new.config->'toolPolicy';
    new.config := jsonb_set(new.config, '{toolPolicy}',
      policy || jsonb_build_object('version', next_version, 'updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), true);
    insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
    values (new.user_id, case when new.user_id is null then 'system' else 'user' end, 'agent.tool_policy.updated', 'agent', new.id::text,
      jsonb_build_object('previous_policy_version', previous_version, 'policy_version', next_version, 'agent_type', new.agent_type));
  end if;
  return new;
end;
$$;

drop trigger if exists agents_tool_policy_version on public.agents;
create trigger agents_tool_policy_version
before insert or update of config on public.agents
for each row execute function public.maintain_agent_tool_policy_version();
