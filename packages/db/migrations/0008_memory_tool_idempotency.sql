alter table public.memories add column if not exists source_idempotency_key text;
create unique index if not exists idx_memories_owner_idempotency
  on public.memories (user_id, source_idempotency_key)
  where source_idempotency_key is not null;