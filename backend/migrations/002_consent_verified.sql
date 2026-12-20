alter table tenants add column if not exists consent_verified boolean not null default false;
