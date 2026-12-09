alter table public.workflow_approvals drop constraint if exists workflow_approvals_risk_check;
alter table public.workflow_approvals
  add constraint workflow_approvals_risk_check check (risk in ('moderate','high','critical'));