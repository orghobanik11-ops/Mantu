-- Preserve the exact, immutable action arguments that the owner is being asked to approve.
-- Existing approval rows predate payload visibility; keep them readable with an empty object.
alter table public.workflow_approvals
  add column if not exists action_payload jsonb not null default '{}'::jsonb;

comment on column public.workflow_approvals.action_payload is
  'Exact action arguments bound by action_digest and visible only through the authenticated owner approval API';
