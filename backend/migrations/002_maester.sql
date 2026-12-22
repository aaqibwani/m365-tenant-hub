create table if not exists maester_runs (
  tenant_id text not null references tenants (tenant_id) on delete cascade,
  collected_at timestamptz not null,
  payload jsonb not null,
  primary key (tenant_id, collected_at)
);

create index if not exists maester_runs_latest on maester_runs (tenant_id, collected_at desc);

alter table maester_runs enable row level security;
alter table maester_runs force row level security;
drop policy if exists maester_tenant_isolation on maester_runs;
create policy maester_tenant_isolation on maester_runs
  for all using (tenant_id = current_setting('app.tenant_id', true));