create table if not exists tenants (
  tenant_id text primary key,
  status text not null default 'pending' check (status in ('pending', 'active', 'revoked')),
  consented_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists snapshots (
  id bigserial primary key,
  tenant_id text not null references tenants (tenant_id) on delete cascade,
  service text not null,
  collected_at timestamptz not null,
  ok boolean not null,
  payload jsonb not null
);

create index if not exists snapshots_latest on snapshots (tenant_id, service, collected_at desc);

-- Snapshots are only visible inside a transaction that sets app.tenant_id (see store.ts).
alter table snapshots enable row level security;
alter table snapshots force row level security;
drop policy if exists tenant_isolation on snapshots;
create policy tenant_isolation on snapshots
  using (tenant_id = current_setting('app.tenant_id', true))
  with check (tenant_id = current_setting('app.tenant_id', true));
