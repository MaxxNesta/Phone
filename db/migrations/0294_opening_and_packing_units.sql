-- 0294: a carton opened into boxes, or loose pieces packed into one.
--
-- Stock is kept in pieces, so neither changes how much there is, its cost or
-- its batches, and nothing posts. What changes is how it stands on the shelf:
-- 5 boxes and 2 packs become 4 boxes and 8 packs. The counts per unit on the
-- Stock page are replayed from the stock movements and these rows together
-- (lib/pack-split.ts), so no count is stored.

create table if not exists unit_conversion (
  -- Made by the form: the same press sent twice is one row.
  id            uuid primary key,
  company_id    uuid not null references company(id),
  item_id       uuid not null references item(id),
  location_id   uuid not null references location(id),
  -- OPEN: qty of unit_id opened into into_unit_id. PACK: qty of unit_id made from what was smaller.
  kind          text not null check (kind in ('OPEN', 'PACK')),
  unit_id       uuid not null references uom(id),
  -- What one held in pieces that day; a pack resized later does not rewrite the past.
  factor        numeric(18,6) not null check (factor > 1),
  into_unit_id  uuid references uom(id),
  into_factor   numeric(18,6) check (into_factor >= 1),
  qty           numeric(18,4) not null check (qty > 0 and qty = trunc(qty)),
  created_by    uuid references app_user(id) on delete set null,
  created_at    timestamptz not null default now(),
  check ((kind = 'OPEN') = (into_unit_id is not null)),
  check ((into_unit_id is null) = (into_factor is null)),
  check (into_factor is null or into_factor < factor)
);
create index if not exists unit_conversion_item on unit_conversion (item_id, location_id);
create index if not exists unit_conversion_company on unit_conversion (company_id, created_at desc);

drop trigger if exists trg_record_change on unit_conversion;
create trigger trg_record_change after insert or update or delete on unit_conversion
  for each row execute function fn_record_change('');
