-- Phase 2: one owner may maintain one override per built-in agent role.
-- NULL system agents remain globally unique under PostgreSQL NULL semantics.
create unique index if not exists idx_agents_owner_type_unique
  on public.agents (user_id, agent_type)
  where user_id is not null;
