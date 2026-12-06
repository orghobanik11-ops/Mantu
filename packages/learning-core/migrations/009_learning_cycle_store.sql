-- Additive Learning Cycle persistence. Draft for isolated development review only.
-- Do not apply automatically or to the production/main branch.

create table if not exists learning.learning_cycles (
  id text not null check (id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}
  curriculum_id text not null check (length(curriculum_id) between 1 and 128),
  status text not null check (status in ('planned','active','paused','completed','cancelled')),
  version integer not null check (version >= 1),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  check ((aggregate->>'id') = id),
  check ((aggregate->>'ownerId') = owner_user_id::text),
  check ((aggregate->>'version')::integer = version),
  check ((aggregate->>'status') = status)
);

create index if not exists learning_cycles_owner_updated_idx
  on learning.learning_cycles(owner_user_id, updated_at desc);

create table if not exists learning.learning_cycle_events (
  owner_user_id uuid not null,
  cycle_id text not null check (cycle_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id),
  check ((event->>'id') = event_id),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id text not null check (cycle_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  curriculum_id text not null check (length(curriculum_id) between 1 and 128),
  status text not null check (status in ('planned','active','paused','completed','cancelled')),
  version integer not null check (version >= 1),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  check ((aggregate->>'id') = id::text),
  check ((aggregate->>'ownerId') = owner_user_id::text),
  check ((aggregate->>'version')::integer = version),
  check ((aggregate->>'status') = status)
);

create index if not exists learning_cycles_owner_updated_idx
  on learning.learning_cycles(owner_user_id, updated_at desc);

create table if not exists learning.learning_cycle_events (
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  event_id text not null check (event_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  curriculum_id text not null check (length(curriculum_id) between 1 and 128),
  status text not null check (status in ('planned','active','paused','completed','cancelled')),
  version integer not null check (version >= 1),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  check ((aggregate->>'id') = id::text),
  check ((aggregate->>'ownerId') = owner_user_id::text),
  check ((aggregate->>'version')::integer = version),
  check ((aggregate->>'status') = status)
);

create index if not exists learning_cycles_owner_updated_idx
  on learning.learning_cycles(owner_user_id, updated_at desc);

create table if not exists learning.learning_cycle_events (
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  curriculum_id text not null check (length(curriculum_id) between 1 and 128),
  status text not null check (status in ('planned','active','paused','completed','cancelled')),
  version integer not null check (version >= 1),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  check ((aggregate->>'id') = id::text),
  check ((aggregate->>'ownerId') = owner_user_id::text),
  check ((aggregate->>'version')::integer = version),
  check ((aggregate->>'status') = status)
);

create index if not exists learning_cycles_owner_updated_idx
  on learning.learning_cycles(owner_user_id, updated_at desc);

create table if not exists learning.learning_cycle_events (
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  event_id text not null check (event_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  curriculum_id text not null check (length(curriculum_id) between 1 and 128),
  status text not null check (status in ('planned','active','paused','completed','cancelled')),
  version integer not null check (version >= 1),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  check ((aggregate->>'id') = id::text),
  check ((aggregate->>'ownerId') = owner_user_id::text),
  check ((aggregate->>'version')::integer = version),
  check ((aggregate->>'status') = status)
);

create index if not exists learning_cycles_owner_updated_idx
  on learning.learning_cycles(owner_user_id, updated_at desc);

create table if not exists learning.learning_cycle_events (
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  event_id text not null check (event_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  curriculum_id text not null check (length(curriculum_id) between 1 and 128),
  status text not null check (status in ('planned','active','paused','completed','cancelled')),
  version integer not null check (version >= 1),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  check ((aggregate->>'id') = id::text),
  check ((aggregate->>'ownerId') = owner_user_id::text),
  check ((aggregate->>'version')::integer = version),
  check ((aggregate->>'status') = status)
);

create index if not exists learning_cycles_owner_updated_idx
  on learning.learning_cycles(owner_user_id, updated_at desc);

create table if not exists learning.learning_cycle_events (
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  curriculum_id text not null check (length(curriculum_id) between 1 and 128),
  status text not null check (status in ('planned','active','paused','completed','cancelled')),
  version integer not null check (version >= 1),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  check ((aggregate->>'id') = id::text),
  check ((aggregate->>'ownerId') = owner_user_id::text),
  check ((aggregate->>'version')::integer = version),
  check ((aggregate->>'status') = status)
);

create index if not exists learning_cycles_owner_updated_idx
  on learning.learning_cycles(owner_user_id, updated_at desc);

create table if not exists learning.learning_cycle_events (
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  curriculum_id text not null check (length(curriculum_id) between 1 and 128),
  status text not null check (status in ('planned','active','paused','completed','cancelled')),
  version integer not null check (version >= 1),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  check ((aggregate->>'id') = id::text),
  check ((aggregate->>'ownerId') = owner_user_id::text),
  check ((aggregate->>'version')::integer = version),
  check ((aggregate->>'status') = status)
);

create index if not exists learning_cycles_owner_updated_idx
  on learning.learning_cycles(owner_user_id, updated_at desc);

create table if not exists learning.learning_cycle_events (
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  event_id text not null check (event_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  curriculum_id text not null check (length(curriculum_id) between 1 and 128),
  status text not null check (status in ('planned','active','paused','completed','cancelled')),
  version integer not null check (version >= 1),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  check ((aggregate->>'id') = id::text),
  check ((aggregate->>'ownerId') = owner_user_id::text),
  check ((aggregate->>'version')::integer = version),
  check ((aggregate->>'status') = status)
);

create index if not exists learning_cycles_owner_updated_idx
  on learning.learning_cycles(owner_user_id, updated_at desc);

create table if not exists learning.learning_cycle_events (
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  curriculum_id text not null check (length(curriculum_id) between 1 and 128),
  status text not null check (status in ('planned','active','paused','completed','cancelled')),
  version integer not null check (version >= 1),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  check ((aggregate->>'id') = id::text),
  check ((aggregate->>'ownerId') = owner_user_id::text),
  check ((aggregate->>'version')::integer = version),
  check ((aggregate->>'status') = status)
);

create index if not exists learning_cycles_owner_updated_idx
  on learning.learning_cycles(owner_user_id, updated_at desc);

create table if not exists learning.learning_cycle_events (
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null check (event_type in ('started','paused','resumed','objective_started','objective_completed','objective_blocked','objective_unblocked','objective_retry_scheduled','completed','cancelled')),
  occurred_at timestamptz not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  command_fingerprint text not null check (length(command_fingerprint) between 1 and 1024),
  created_at timestamptz not null default now(),
  primary key (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id)
    references learning.learning_cycles(owner_user_id, id) on delete cascade,
  check ((event->>'ownerId') = owner_user_id::text),
  check ((event->>'cycleId') = cycle_id::text),
  check ((event->>'id') = event_id::text),
  check ((event->>'type') = event_type)
);

create index if not exists learning_cycle_events_history_idx
  on learning.learning_cycle_events(owner_user_id, cycle_id, occurred_at, event_id);

create table if not exists learning.learning_cycle_outbox (
  id bigserial primary key,
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  owner_user_id uuid not null,
  cycle_id uuid not null,
  event_id uuid not null,
  event_type text not null,
  aggregate_version integer not null check (aggregate_version >= 2),
  occurred_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','delivered','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_user_id, cycle_id, event_id),
  foreign key (owner_user_id, cycle_id, event_id)
    references learning.learning_cycle_events(owner_user_id, cycle_id, event_id) on delete cascade
);

create index if not exists learning_cycle_outbox_pending_idx
  on learning.learning_cycle_outbox(available_at, id)
  where status in ('pending','leased');

grant select, insert, update, delete on
  learning.learning_cycles, learning.learning_cycle_events, learning.learning_cycle_outbox to mantu_app;
grant usage, select on sequence learning.learning_cycle_outbox_id_seq to mantu_app;

-- Preserve the append-only event log and prevent application-side aggregate
-- deletion from cascading through the event/outbox audit trail. Account-level
-- deletion remains a separately reviewed privileged operation.
revoke delete on table learning.learning_cycles from mantu_app;
revoke update, delete on table learning.learning_cycle_events from mantu_app;
revoke delete on table learning.learning_cycle_outbox from mantu_app;
