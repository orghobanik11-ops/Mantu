-- Preserve sub-cent provider charges in Engineering Agent budget accounting.
-- Additive migration; apply to the isolated development branch first.

alter table learning.engineering_runs
  alter column budget_used type numeric(18,8)
  using budget_used::numeric(18,8);

alter table learning.engineering_provider_usage
  alter column cost_usd type numeric(18,8)
  using cost_usd::numeric(18,8);
