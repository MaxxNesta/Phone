-- 0289: every company has its landed cost types (2026-12-20).
--
-- 0135 and 0162 seeded the types into the companies that existed then;
-- setup (lib/setup.ts) never did. A shop set up since had none, so Record
-- carriage inward showed no amount and Preview never lit, and a courier
-- charge on a purchase invoice was refused. Seen on mytest and Artharwaddy.
--
-- The same set an older company has after 0163: Carriage Inward on, the
-- eight import types off until a shop that imports that way turns them on.

create or replace function fn_seed_landed_cost_types(p_company uuid) returns void
language sql as $$
    insert into landed_cost_type (company_id, code, name, default_method, is_active)
    select p_company, t.code, t.name, t.method, t.code = 'CARRIAGE'
      from (values
        ('CARRIAGE',  'Carriage Inward',       'EQUAL'),
        ('FREIGHT',   'International Freight', 'VALUE'),
        ('INSURANCE', 'Insurance',             'VALUE'),
        ('DUTY',      'Customs Duty',          'VALUE'),
        ('CLEARANCE', 'Customs Clearance',     'EQUAL'),
        ('LOCAL',     'Local Transport',       'EQUAL'),
        ('HANDLING',  'Handling',              'EQUAL'),
        ('INSPECT',   'Inspection',            'EQUAL'),
        ('OTHER',     'Other Import Cost',     'VALUE')
      ) as t(code, name, method)
    on conflict (company_id, code) do nothing;
$$;

-- Only companies with none at all: one that switched a type off keeps it off.
select fn_seed_landed_cost_types(c.id)
  from company c
 where not exists (select 1 from landed_cost_type t where t.company_id = c.id);
