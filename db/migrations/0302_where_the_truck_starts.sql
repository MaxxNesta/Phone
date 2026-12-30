-- Where a trip's truck sets off from (owner, 2026-12-30).
--
-- Until now the route planner borrowed the branch's clock-in pin from HR. A
-- truck may leave from a warehouse the staff do not clock in at, and moving
-- one must never move the other, so a location gets a pin of its own for
-- trips. Pins already set are copied once; after that the two are separate.

alter table location add column if not exists truck_lat numeric(9,6) check (truck_lat between -90 and 90);
alter table location add column if not exists truck_lng numeric(9,6) check (truck_lng between -180 and 180);
do $$ begin
  alter table location add constraint location_truck_pair check ((truck_lat is null) = (truck_lng is null));
exception when duplicate_object then null; end $$;
update location set truck_lat = geo_lat, truck_lng = geo_lng where geo_lat is not null and geo_lng is not null and truck_lat is null;
