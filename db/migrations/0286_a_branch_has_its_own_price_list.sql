-- A branch can sell from its own price list (owner, 2026-12-20).
--
-- Artharwaddy's Pyin Oo Lwin branch sells the same phones as the main store
-- for less: one Sale price for the company would send every POL sale to a
-- manager. A branch now names a price list; what its POS and invoices
-- charge is found in this order: the customer's own list (or their member
-- tier's), the branch's list, then the company's sale price. A product with
-- no price on the branch's list sells at the sale price, so the branch list
-- only needs the prices that differ.
alter table location add column if not exists price_level_id uuid references price_level(id);

comment on column location.price_level_id is
  'A branch''s own price list (set on the top-level location only); null sells at the company''s sale price.';

-- The price list of the branch a location sits in (fn_location_branch, 0141),
-- so a warehouse or its quarantine bin answers for its branch.
create or replace function fn_branch_price_level(p_location uuid) returns uuid
language sql stable as $$
  select price_level_id from location where id = fn_location_branch(p_location)
$$;
