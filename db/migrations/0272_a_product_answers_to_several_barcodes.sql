-- 0272: a product answers to several barcodes, and labels print the item code.
--
-- The same accessory comes from two suppliers with two barcodes, or in new
-- packaging with a new one: both find the one product, so its stock and cost
-- stay in one place. item.barcode stays the product's first barcode; these
-- are the others. One barcode still finds one thing only: across products,
-- packs (item_uom.barcode) and these, a barcode is used once.

create table if not exists item_barcode (
    id         uuid primary key default gen_random_uuid(),
    company_id uuid not null references company(id),
    item_id    uuid not null references item(id) on delete cascade,
    barcode    text not null check (length(trim(barcode)) > 0),
    -- Where it comes from: "Supplier 01-004", "New box 2026".
    note       text,
    created_at timestamptz not null default now(),
    unique (company_id, barcode)
);
create index if not exists ix_item_barcode_item on item_barcode (item_id);

-- Raised as a unique violation (23505), so the forms say "already on another
-- product" the way they do for the product barcode itself.
create or replace function fn_item_barcode_free() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'item_barcode' then
    if exists (select 1 from item where company_id = new.company_id and barcode = new.barcode)
       or exists (select 1 from item_uom where company_id = new.company_id and barcode = new.barcode) then
      raise exception 'Barcode % is already used by a product or a pack.', new.barcode using errcode = '23505';
    end if;
  elsif new.barcode is not null
        and exists (select 1 from item_barcode b where b.company_id = new.company_id and b.barcode = new.barcode) then
    raise exception 'Barcode % is already used by a product.', new.barcode using errcode = '23505';
  end if;
  return new;
end $$;

drop trigger if exists trg_item_barcode_free on item_barcode;
create trigger trg_item_barcode_free before insert or update of barcode on item_barcode
  for each row execute function fn_item_barcode_free();
drop trigger if exists trg_item_barcode_free on item;
create trigger trg_item_barcode_free before insert or update of barcode on item
  for each row execute function fn_item_barcode_free();
drop trigger if exists trg_item_barcode_free on item_uom;
create trigger trg_item_barcode_free before insert or update of barcode on item_uom
  for each row execute function fn_item_barcode_free();

drop trigger if exists trg_record_change on item_barcode;
create trigger trg_record_change after insert or update or delete on item_barcode
  for each row execute function fn_record_change('');

-- How labels print: size and what shows. One setup per company; null until
-- someone saves one, and the label page starts from 40 x 30 mm.
alter table company add column if not exists label_config jsonb;
