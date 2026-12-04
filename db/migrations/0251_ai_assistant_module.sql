-- AI assistant: an add-on module (owner, 2026-12-04), on any package. Off
-- until a company buys it: existing companies' module lists do not name it.
alter table company drop constraint if exists company_modules_known;
alter table company add constraint company_modules_known check (
  modules <@ array['sales', 'purchases', 'inventory', 'landed_cost', 'accounting', 'fixed_assets', 'hr', 'equity', 'logistics', 'management', 'product_photos', 'ai_assistant']
);
