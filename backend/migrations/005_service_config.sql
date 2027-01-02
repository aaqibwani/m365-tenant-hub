-- Exchange configuration from the latest collection only (see saveConfiguration in store.ts). One row per
-- source, plus one named 'findings' with the results of the configuration checks.
-- Every file runs in name order at every start, so this file can also be added to a database that has 006.
create table if not exists service_config (
  tenant_id text not null references tenants (tenant_id) on delete cascade,
  service text not null,
  source text not null,
  collected_at timestamptz not null,
  status text not null check (status in ('notConfigured', 'denied', 'available', 'failed')),
  total integer not null default 0 check (total >= 0),
  incomplete boolean not null default false,
  items jsonb not null default '[]'
    check (case when jsonb_typeof(items) = 'array' then jsonb_array_length(items) <= 500 else false end),
  primary key (tenant_id, service, source)
);

alter table service_config enable row level security;
alter table service_config force row level security;
drop policy if exists config_tenant_isolation on service_config;
create policy config_tenant_isolation on service_config
  using (tenant_id = current_setting('app.tenant_id', true))
  with check (tenant_id = current_setting('app.tenant_id', true));

do $$ begin
  if exists (select from pg_roles where rolname = 'hub_app') then
    grant select, insert, update, delete on service_config to hub_app;
  end if;
end $$;
