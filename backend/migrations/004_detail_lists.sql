-- The items behind KPIs, from the latest collection only (see saveSnapshot in store.ts). One row per
-- source; list_key is the source name, and totals has the KPI count of each list the source serves.
create table if not exists detail_lists (
  tenant_id text not null references tenants (tenant_id) on delete cascade,
  service text not null,
  list_key text not null,
  collected_at timestamptz not null,
  totals jsonb not null default '{}',
  notes jsonb not null default '[]',
  items jsonb not null,
  primary key (tenant_id, service, list_key)
);

-- Upgrades a table made by an earlier draft of this file, which had one total per list.
alter table detail_lists add column if not exists totals jsonb not null default '{}';
alter table detail_lists add column if not exists notes jsonb not null default '[]';
alter table detail_lists drop column if exists total;

alter table detail_lists enable row level security;
alter table detail_lists force row level security;
drop policy if exists detail_tenant_isolation on detail_lists;
create policy detail_tenant_isolation on detail_lists
  using (tenant_id = current_setting('app.tenant_id', true))
  with check (tenant_id = current_setting('app.tenant_id', true));

-- Lists are saved in the same transaction as the snapshot, so a missing grant would stop collection.
do $$ begin
  if exists (select from pg_roles where rolname = 'hub_app') then
    grant select, insert, update, delete on detail_lists to hub_app;
  end if;
end $$;
