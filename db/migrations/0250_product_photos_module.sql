-- Product photos: an add-on module (owner, 2026-12-03), on any package.
-- Off until a company buys it: existing companies' module lists do not name
-- it. No company has a photo stored yet, so nothing that shows today is hidden.
alter table company drop constraint if exists company_modules_known;
alter table company add constraint company_modules_known check (
  modules <@ array['sales', 'purchases', 'inventory', 'landed_cost', 'accounting', 'fixed_assets', 'hr', 'equity', 'logistics', 'management', 'product_photos']
);
