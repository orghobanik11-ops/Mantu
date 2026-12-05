-- Task-scoped manifest for signed runner evidence objects.
-- Depends on migration 002 (engineering runs/tasks).
-- attestation_id intentionally has no FK to migration 006: the isolated runner
-- must reserve/upload evidence before the consumer can verify the signed
-- attestation and durably consume its ID. The consumer binds the exact signed
-- ID to this task-scoped manifest, verifies the bytes, then persists it.
-- Apply only to the isolated development branch after review; never auto-apply.

create table if not exists learning.engineering_runner_artifacts (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  run_id uuid not null,
  task_id uuid not null,
  attestation_id uuid not null,
  object_key text not null unique check (
    length(object_key) between 32 and 512
    and object_key like 'runner-evidence/%'
    and object_key !~ '[[:cntrl:]]'
    and object_key !~ '(^|/)\.\.(/|$)'
    and object_key !~ '(^|/)(/|$)'
    and object_key !~ '(^|/)\.(/|$)'
  ),
  sha256 text not null check (sha256 ~ '^[a-fA-F0-9]{64}$'),
  size_bytes bigint not null check (size_bytes between 1 and 10485760),
  status text not null default 'pending' check (status in ('pending','ready')),
  created_at timestamptz not null default now(),
  ready_at timestamptz,
  check ((status = 'pending' and ready_at is null) or (status = 'ready' and ready_at is not null)),
  unique (run_id, task_id, attestation_id),
  foreign key (run_id, owner_user_id)
    references learning.engineering_runs(id, owner_user_id) on delete cascade,
  foreign key (task_id, run_id, owner_user_id)
    references learning.engineering_tasks(id, run_id, owner_user_id) on delete cascade
);

create index if not exists learning_engineering_runner_artifacts_task_idx
  on learning.engineering_runner_artifacts(owner_user_id, task_id, created_at desc);

-- The application may reserve a manifest row and read it, but cannot rewrite or
-- delete the canonical key, digest, size, or readiness state directly.
revoke all on learning.engineering_runner_artifacts from mantu_app;
grant select on learning.engineering_runner_artifacts to mantu_app;
grant insert (owner_user_id, run_id, task_id, attestation_id, object_key, sha256, size_bytes)
  on learning.engineering_runner_artifacts to mantu_app;

-- The only mutable transition is pending -> ready, and it is fenced by the
-- same live task lease used for attestation persistence. No manifest metadata
-- is accepted as an update parameter.
create or replace function learning.finalize_engineering_runner_artifact(
  p_run_id uuid,
  p_task_id uuid,
  p_owner_user_id uuid,
  p_attestation_id uuid,
  p_lease_token uuid
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, learning
as $$
declare
  changed integer;
begin
  -- Lock the task first, then the run. Every worker/maintenance path that
  -- needs both rows uses this order to avoid task/run lock inversion.
  perform 1
    from learning.engineering_tasks t
   where t.id = p_task_id
     and t.run_id = p_run_id
     and t.owner_user_id = p_owner_user_id
   for update of t;

  if not found then
    return false;
  end if;

  perform 1
    from learning.engineering_runs r
   where r.id = p_run_id
     and r.owner_user_id = p_owner_user_id
     and r.status in ('queued','running')
   for update of r;

  if not found then
    return false;
  end if;

  -- Check the lease after acquiring both locks, using wall-clock time rather
  -- than the transaction-start timestamp. Queued is valid only after Resume;
  -- paused and cancelled runs remain fenced.
  if not exists (
    select 1
      from learning.engineering_tasks t
     where t.id = p_task_id
       and t.run_id = p_run_id
       and t.owner_user_id = p_owner_user_id
       and t.lease_token = p_lease_token
       and t.lease_expires_at > clock_timestamp()
       and t.status in ('claimed','implementing','testing','reviewing')
  ) then
    return false;
  end if;

  update learning.engineering_runner_artifacts a
     set status = 'ready', ready_at = clock_timestamp()
   where a.run_id = p_run_id
     and a.task_id = p_task_id
     and a.owner_user_id = p_owner_user_id
     and a.attestation_id = p_attestation_id
     and a.status = 'pending';

  get diagnostics changed = row_count;
  if changed = 1 then
    return true;
  end if;

  -- Exact idempotent retry: an already-ready row remains ready, but only while
  -- the caller still owns the same live lease under the held row locks.
  return exists (
    select 1
      from learning.engineering_runner_artifacts a
     where a.run_id = p_run_id
       and a.task_id = p_task_id
       and a.owner_user_id = p_owner_user_id
       and a.attestation_id = p_attestation_id
       and a.status = 'ready'
  );
end;
$$;

revoke all on function learning.finalize_engineering_runner_artifact(uuid,uuid,uuid,uuid,uuid) from public;
grant execute on function learning.finalize_engineering_runner_artifact(uuid,uuid,uuid,uuid,uuid) to mantu_app;

-- A manifest row is reserved before object upload. The object store must use
-- atomic create-only writes; retries reuse the canonical key and verify exact
-- bytes. The consumer may read only status='ready' rows and must hash bytes.
