create table if not exists insight_history (
  tenant_id text not null references tenants (tenant_id) on delete cascade,
  kind text not null,
  observed_at timestamptz not null,
  measures jsonb not null,
  primary key (tenant_id, kind, observed_at)
);

alter table insight_history enable row level security;
alter table insight_history force row level security;
drop policy if exists insight_tenant_isolation on insight_history;
create policy insight_tenant_isolation on insight_history
  using (tenant_id = current_setting('app.tenant_id', true))
  with check (tenant_id = current_setting('app.tenant_id', true));
