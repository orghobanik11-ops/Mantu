-- Consumer deduplication receipts for at-least-once Learning Cycle queue delivery.
-- Draft only: review and apply to an isolated development branch explicitly; never auto-apply.

create table if not exists learning.learning_cycle_consumer_receipts (
  id bigserial primary key,
  consumer_name text not null check (consumer_name ~ '^[a-z][a-z0-9_-]{1,62}$'),
  idempotency_key text not null check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id text not null,
  event_id text not null,
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  aggregate_version integer not null check (aggregate_version >= 2),
  event_payload jsonb not null check (jsonb_typeof(event_payload) = 'object'),
  received_at timestamptz not null default now(),
  unique (consumer_name, idempotency_key),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade,
  check ((event_payload->>'ownerId') = owner_user_id::text),
  check ((event_payload->>'cycleId') = cycle_id),
  check ((event_payload->>'id') = event_id),
  check ((event_payload->>'type') = event_type),
  check (idempotency_key = 'cycle-event:' || lower(owner_user_id::text) || ':' || lower(cycle_id) || ':' || lower(event_id)),
  check (
    (event_type in ('objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled')
      and event_payload->>'objectiveId' ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}

create index if not exists learning_cycle_consumer_receipts_owner_idx
  on learning.learning_cycle_consumer_receipts(owner_user_id, cycle_id, received_at desc);

grant select, insert on learning.learning_cycle_consumer_receipts to mantu_app;
grant usage, select on sequence learning.learning_cycle_consumer_receipts_id_seq to mantu_app;
revoke update, delete on table learning.learning_cycle_consumer_receipts from mantu_app;
)
    or (event_type not in ('objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled')
      and not (event_payload ? 'objectiveId'))
  )
);

create index if not exists learning_cycle_consumer_receipts_owner_idx
  on learning.learning_cycle_consumer_receipts(owner_user_id, cycle_id, received_at desc);

grant select, insert on learning.learning_cycle_consumer_receipts to mantu_app;
grant usage, select on sequence learning.learning_cycle_consumer_receipts_id_seq to mantu_app;
