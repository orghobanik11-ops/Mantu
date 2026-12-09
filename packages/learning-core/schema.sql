-- Mantu Learning Master AI: isolated, additive schema.
-- Apply manually to a Neon development branch first. Never run on startup.
-- Existing Platform tables and records are not modified.

create schema if not exists learning;

create table if not exists learning.curricula (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  title text not null,
  description text,
  status text not null default 'draft' check (status in ('draft','active','paused','completed','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists learning.curriculum_topics (
  id uuid primary key default gen_random_uuid(),
  curriculum_id uuid not null references learning.curricula(id) on delete cascade,
  parent_topic_id uuid references learning.curriculum_topics(id) on delete set null,
  title text not null,
  description text,
  level integer not null default 0 check (level >= 0),
  sequence integer not null default 0,
  prerequisites jsonb not null default '[]'::jsonb,
  mastery_threshold numeric(4,3) not null default 0.850 check (mastery_threshold between 0 and 1),
  status text not null default 'not_started' check (status in ('not_started','learning','practicing','mastered','needs_review')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists learning.jobs (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  topic_id uuid references learning.curriculum_topics(id) on delete set null,
  job_type text not null check (job_type in ('discover','ingest','compare','verify','practice','assess','review')),
  status text not null default 'queued' check (status in ('queued','claimed','collecting','verifying','assessing','published','rejected','failed','paused')),
  priority integer not null default 0,
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 20),
  idempotency_key text not null,
  checkpoint jsonb not null default '{}'::jsonb,
  input jsonb not null default '{}'::jsonb,
  output jsonb,
  worker_id text,
  lease_expires_at timestamptz,
  next_run_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  unique(owner_user_id, idempotency_key)
);

create index if not exists learning_jobs_claim_idx
  on learning.jobs(status, priority desc, next_run_at, created_at);
create index if not exists learning_jobs_owner_idx
  on learning.jobs(owner_user_id, created_at desc);

create table if not exists learning.evidence_sources (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  source_kind text not null check (source_kind in ('documentation','research','repository','educational_media','teacher_model','practical_test','other')),
  uri text,
  title text not null,
  publisher text,
  retrieved_at timestamptz not null default now(),
  license text,
  content_hash text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists learning.knowledge_items (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  topic_id uuid references learning.curriculum_topics(id) on delete set null,
  claim text not null,
  explanation text not null,
  verification_status text not null default 'unverified' check (verification_status in ('unverified','corroborated','tested','rejected')),
  confidence numeric(4,3) not null default 0.000 check (confidence between 0 and 1),
  version integer not null default 1 check (version > 0),
  provenance jsonb not null default '{}'::jsonb,
  reviewed_at timestamptz,
  supersedes_id uuid references learning.knowledge_items(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists learning_knowledge_owner_topic_idx
  on learning.knowledge_items(owner_user_id, topic_id, updated_at desc);

create table if not exists learning.knowledge_evidence (
  knowledge_id uuid not null references learning.knowledge_items(id) on delete cascade,
  evidence_id uuid not null references learning.evidence_sources(id) on delete cascade,
  relation text not null default 'supports' check (relation in ('supports','contradicts','context')),
  primary key (knowledge_id, evidence_id, relation)
);

create table if not exists learning.teacher_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  topic_id uuid references learning.curriculum_topics(id) on delete set null,
  provider text not null,
  model_id text not null,
  session_kind text not null check (session_kind in ('lesson','question','debate','review','exam')),
  prompt_hash text,
  result_summary text,
  evidence_ids uuid[] not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists learning.assessments (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  topic_id uuid references learning.curriculum_topics(id) on delete set null,
  assessment_type text not null check (assessment_type in ('quiz','practical','project','debate','recall')),
  score numeric(5,2) check (score between 0 and 100),
  max_score numeric(5,2) not null default 100 check (max_score > 0),
  passed boolean,
  questions jsonb not null default '[]'::jsonb,
  answers jsonb not null default '[]'::jsonb,
  evaluation jsonb not null default '{}'::jsonb,
  assessed_at timestamptz not null default now()
);

create index if not exists learning_assessments_owner_topic_idx
  on learning.assessments(owner_user_id, topic_id, assessed_at desc);

create table if not exists learning.skills (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  name text not null,
  description text,
  version integer not null default 1 check (version > 0),
  status text not null default 'draft' check (status in ('draft','tested','approved','deprecated')),
  package jsonb not null default '{}'::jsonb,
  test_results jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(owner_user_id, name, version)
);

create table if not exists learning.publication_proposals (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  resource_type text not null check (resource_type in ('knowledge','skill')),
  resource_id uuid not null,
  target_system text not null default 'platform' check (target_system in ('platform')),
  status text not null default 'pending' check (status in ('pending','approved','rejected','published')),
  reviewer_notes text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create table if not exists learning.conversations (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  title text not null default 'Learning Master conversation',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (id, owner_user_id)
);

create index if not exists learning_conversations_owner_updated_idx
  on learning.conversations(owner_user_id, updated_at desc)
  where archived_at is null;

create table if not exists learning.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content text not null check (length(content) between 1 and 20000),
  provider text,
  model_id text,
  verification_status text check (verification_status in ('unverified','corroborated','tested')),
  created_at timestamptz not null default now(),
  foreign key (conversation_id, owner_user_id)
    references learning.conversations(id, owner_user_id) on delete cascade
);

create index if not exists learning_messages_conversation_created_idx
  on learning.messages(conversation_id, created_at asc);

create index if not exists learning_messages_owner_created_idx
  on learning.messages(owner_user_id, created_at desc);

create table if not exists learning.audit_events (
  id bigserial primary key,
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  actor text not null,
  action text not null,
  resource_type text not null,
  resource_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists learning_audit_owner_idx
  on learning.audit_events(owner_user_id, created_at desc);

-- The API connects with the least-privilege server role. No client role receives access.
grant usage on schema learning to mantu_app;
grant select, insert, update, delete on all tables in schema learning to mantu_app;
grant usage, select on all sequences in schema learning to mantu_app;
alter default privileges in schema learning
  grant select, insert, update, delete on tables to mantu_app;
alter default privileges in schema learning
  grant usage, select on sequences to mantu_app;

-- This schema intentionally does not enable client access or create permissive
-- policies. All access is through authenticated server routes that scope every
-- query by the verified app_users.id. Only the server-side mantu_app role is granted access.
