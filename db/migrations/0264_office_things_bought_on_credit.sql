-- Office things bought on credit (2026-12-10).
--
-- A stapler bought from a supplier on credit had no clean home. A journal
-- cannot credit Payables (control accounts are refused there, so every
-- supplier balance comes from a document that names the supplier), and a
-- purchase invoice line for a non-stock item posts to its category's COGS
-- rule, which fell back to 5110 Cost of Goods Sold.
--
-- So: an "Office & expenses" category whose cost goes to 6331 Office Use, with
-- a "Printing & Stationery" sub-category going to 6313. One non-stock item in
-- each. Bought on a normal purchase invoice: Dr the expense, Cr the supplier;
-- paid later with Pay supplier. No stock, nothing in cost of sales.
--
-- Only for a company whose chart has 6331 and 6313; idempotent.

insert into item_group (company_id, segment, name, name_my)
select c.id, 'OFC', 'Office & expenses', 'ရုံးသုံး'
  from company c
 where exists (select 1 from account a where a.company_id = c.id and a.code = '6331')
on conflict (company_id, code) do nothing;

insert into item_group (company_id, parent_id, segment, name, name_my)
select c.id, g.id, '-ST', 'Printing & Stationery', 'စာရေးကိရိယာ'
  from company c
  join item_group g on g.company_id = c.id and g.code = 'OFC'
 where exists (select 1 from account a where a.company_id = c.id and a.code = '6313')
on conflict (company_id, code) do nothing;

insert into account_determination (company_id, role, item_group_id, account_id)
select g.company_id, 'COGS', g.id, a.id
  from item_group g
  join account a on a.company_id = g.company_id
                and a.code = case g.code when 'OFC' then '6331' else '6313' end
 where g.code in ('OFC', 'OFC-ST')
   and not exists (select 1 from account_determination d
                    where d.company_id = g.company_id and d.role = 'COGS'
                      and d.item_group_id = g.id);

-- Codes are composed by triggers (0012): group OFC, sub-group OFC + '-ST';
-- items group code + '-' + serial: OFC-001, OFC-ST-001.
insert into item (company_id, item_group_id, serial, code, name, base_uom_id, is_stocked, identity)
select g.company_id, g.id, '001', '',
       case g.code when 'OFC' then 'Office use items' else 'Stationery (stapler, paper, pens)' end,
       u.id, false, 'NONE'
  from item_group g
  join uom u on u.company_id = g.company_id and u.code = 'PCS'
 where g.code in ('OFC', 'OFC-ST')
   and not exists (select 1 from item i where i.company_id = g.company_id
                     and i.code = g.code || '-001')
on conflict (company_id, code) do nothing;
