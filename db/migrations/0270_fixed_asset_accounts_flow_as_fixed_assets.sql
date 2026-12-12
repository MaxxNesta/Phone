-- A fixed asset subcategory's accounts flow as fixed assets (2026-12-12).
--
-- The cash flow statement reads each account's classification. An asset or
-- accumulated-depreciation account set up by hand could be filed as operating,
-- and a depreciation expense named only for its asset ("gun") was not marked
-- non-cash: depreciation then showed as a change in current assets instead of
-- being added back. The subcategory says what the accounts are, so they are
-- set from it. Saving a subcategory does the same from now on.

update account a
   set cash_flow_class = 'INVESTING', indirect_role = 'FIXED_ASSET', cash_flow_confirmed = true
  from fa_category c
 where a.id in (c.asset_account_id, c.accum_account_id)
   and (a.cash_flow_class, a.indirect_role) is distinct from ('INVESTING', 'FIXED_ASSET');

update account a
   set cash_flow_class = 'OPERATING', indirect_role = 'NON_CASH', cash_flow_confirmed = true
  from fa_category c
 where a.id = c.expense_account_id
   and (a.cash_flow_class, a.indirect_role) is distinct from ('OPERATING', 'NON_CASH');
