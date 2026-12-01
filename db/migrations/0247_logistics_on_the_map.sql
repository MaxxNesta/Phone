-- Logistics on the map (2026-12-01).
--
-- Where a customer is: a pin set once, from the office map or by the driver
-- standing at the door. Where a stop is: the customer's pin, or, for a stop
-- that is only a place (a test run, a pick-up, a shop not yet a customer), its
-- own pin and name. Where a driver is: the driver phone's GPS points, kept
-- while a trip is on the road.
--
-- Driver phones pair the way staff phones do (0245): a ten-minute one-time
-- code shown as a QR, traded for a key whose hash alone is kept.

alter table business_partner add column if not exists geo_lat numeric(9,6) check (geo_lat between -90 and 90);
alter table business_partner add column if not exists geo_lng numeric(9,6) check (geo_lng between -180 and 180);
alter table business_partner add column if not exists geo_source text check (geo_source in ('OFFICE', 'DRIVER'));
alter table business_partner add column if not exists geo_at timestamptz;
do $$ begin
  alter table business_partner add constraint business_partner_geo_pair check ((geo_lat is null) = (geo_lng is null));
exception when duplicate_object then null; end $$;

alter table delivery_trip_stop add column if not exists place_name text;
alter table delivery_trip_stop add column if not exists geo_lat numeric(9,6) check (geo_lat between -90 and 90);
alter table delivery_trip_stop add column if not exists geo_lng numeric(9,6) check (geo_lng between -180 and 180);
-- When the driver's phone first came within reach of the stop.
alter table delivery_trip_stop add column if not exists arrived_at timestamptz;
alter table delivery_trip_stop drop constraint if exists delivery_trip_stop_has_a_target;
alter table delivery_trip_stop add constraint delivery_trip_stop_has_a_target
  check (document_id is not null or partner_id is not null or (geo_lat is not null and length(trim(coalesce(place_name, ''))) > 0));
do $$ begin
  alter table delivery_trip_stop add constraint delivery_trip_stop_geo_pair check ((geo_lat is null) = (geo_lng is null));
exception when duplicate_object then null; end $$;

create table if not exists driver_device (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  driver_id       uuid not null references driver(id),
  name            text not null check (length(trim(name)) > 0),
  key_hash        text not null unique,
  platform        text,
  created_by      uuid references app_user(id),
  created_at      timestamptz not null default now(),
  last_seen_at    timestamptz,
  revoked_at      timestamptz,
  revoked_by      uuid references app_user(id)
);
create index if not exists driver_device_driver on driver_device (driver_id) where revoked_at is null;

create table if not exists driver_pair_code (
  code_hash       text primary key,
  company_id      uuid not null references company(id) on delete cascade,
  driver_id       uuid not null references driver(id),
  created_by      uuid references app_user(id),
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  used_at         timestamptz,
  device_id       uuid references driver_device(id)
);
create index if not exists driver_pair_code_driver on driver_pair_code (driver_id);

create table if not exists driver_ping (
  id              bigint generated always as identity primary key,
  company_id      uuid not null references company(id) on delete cascade,
  driver_id       uuid not null references driver(id),
  device_id       uuid references driver_device(id),
  trip_id         uuid references delivery_trip(id) on delete set null,
  at              timestamptz not null,
  lat             numeric(9,6) not null check (lat between -90 and 90),
  lng             numeric(9,6) not null check (lng between -180 and 180),
  accuracy_m      real,
  speed_mps       real,
  heading         real,
  received_at     timestamptz not null default now()
);
create index if not exists driver_ping_driver_at on driver_ping (driver_id, at desc);
create index if not exists driver_ping_trip_at on driver_ping (trip_id, at) where trip_id is not null;
