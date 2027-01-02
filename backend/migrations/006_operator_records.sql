-- Records that Hub operators enter: who owns a Message Center change, and the confirmed SharePoint
-- storage capacity. Nothing here is written to Microsoft 365.
-- Number 005 is reserved. Every file runs in name order at every start (see migrate in store.ts), so this
-- file must not depend on 005 and 005 can be added later.
create table if not exists change_records (
  tenant_id text not null references tenants (tenant_id) on delete cascade,
  message_id text not null check (message_id ~ '^MC[0-9]{1,10}$'),
  owner text check (char_length(owner) between 1 and 100),
  state text not null check (state in ('open', 'inProgress', 'done')),
  due_on date check (due_on between '2020-01-01' and '2099-12-31'),
  version integer not null default 1 check (version > 0),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, message_id)
);

create table if not exists capacity_records (
  tenant_id text primary key references tenants (tenant_id) on delete cascade,
  capacity_gb numeric(12, 2) not null check (capacity_gb between 1 and 104857600),
  confirmed_at timestamptz not null default now(),
  -- Enabled seats per SharePoint product at confirmation, to notice a license change. Null when unknown.
  licenses jsonb,
  version integer not null default 1 check (version > 0)
);

-- Who changed what and when. No cascade: deleting a tenant row must not erase its history.
create table if not exists operator_history (
  id bigint generated always as identity primary key,
  tenant_id text not null references tenants (tenant_id),
  changed_at timestamptz not null default now(),
  actor_id uuid not null,
  actor text not null check (char_length(actor) <= 320),
  record_type text not null check (record_type in ('change', 'capacity')),
  record_key text not null check (char_length(record_key) <= 20),
  before jsonb,
  after jsonb not null
);

create index if not exists operator_history_tenant on operator_history (tenant_id, changed_at);

alter table change_records enable row level security;
alter table change_records force row level security;
drop policy if exists change_tenant_isolation on change_records;
create policy change_tenant_isolation on change_records
  using (tenant_id = current_setting('app.tenant_id', true))
  with check (tenant_id = current_setting('app.tenant_id', true));

alter table capacity_records enable row level security;
alter table capacity_records force row level security;
drop policy if exists capacity_tenant_isolation on capacity_records;
create policy capacity_tenant_isolation on capacity_records
  using (tenant_id = current_setting('app.tenant_id', true))
  with check (tenant_id = current_setting('app.tenant_id', true));

-- Separate policies, so that there is none for updates. This also covers an installation where the app
-- connects as the table owner, which grants cannot limit.
alter table operator_history enable row level security;
alter table operator_history force row level security;
drop policy if exists operator_history_read on operator_history;
create policy operator_history_read on operator_history for select
  using (tenant_id = current_setting('app.tenant_id', true));
drop policy if exists operator_history_append on operator_history;
create policy operator_history_append on operator_history for insert
  with check (tenant_id = current_setting('app.tenant_id', true));
drop policy if exists operator_history_expire on operator_history;
create policy operator_history_expire on operator_history for delete
  using (tenant_id = current_setting('app.tenant_id', true) and (
    changed_at < now() - interval '90 days'
    or exists (select from tenants t where t.tenant_id = operator_history.tenant_id and t.status = 'revoked')
  ));

-- The only way for the app role to delete these records. It takes no arguments and acts on the tenant of
-- the current transaction: everything after a revocation, otherwise what is older than 90 days. A change
-- record stays longer while its change is in the newest Message Center list. If that list is missing or
-- could not be read, nobody knows whether the change is still open, so the record stays as well.
create or replace function purge_operator_records() returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  tid text := current_setting('app.tenant_id', true);
  gone boolean;
  listed jsonb;
begin
  select status = 'revoked' into gone from public.tenants where tenant_id = tid;
  if gone is null then return; end if;
  delete from public.operator_history where tenant_id = tid and (gone or changed_at < now() - interval '90 days');
  select payload -> 'messageIds' into listed from public.snapshots
    where tenant_id = tid and service = 'health' order by collected_at desc, id desc limit 1;
  delete from public.change_records where tenant_id = tid and (gone or (
    updated_at < now() - interval '90 days' and jsonb_typeof(listed) = 'array' and not listed ? message_id
  ));
  delete from public.capacity_records where tenant_id = tid and gone;
end $$;
revoke all on function purge_operator_records() from public;

do $$ begin
  if exists (select from pg_roles where rolname = 'hub_app') then
    grant select, insert, update on change_records, capacity_records to hub_app;
    -- Without changed_at, so the app cannot choose the time of an entry. The revoke also removes a wider, older grant.
    revoke insert on operator_history from hub_app;
    grant select, insert (tenant_id, actor_id, actor, record_type, record_key, before, after) on operator_history to hub_app;
    grant execute on function purge_operator_records() to hub_app;
  end if;
end $$;
