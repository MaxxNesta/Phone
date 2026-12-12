-- Retail add-ons (owner's go-ahead 2026-12-12, after the preview):
-- member tiers and points, offers the till applies itself, gift cards, and a
-- till shift close with a Z report.
--
-- The accounting, in one place:
--   points earned   Dr 4192 Loyalty Points Deferred  Cr 2270 Loyalty Points Outstanding
--                   (IFRS 15: part of the price buys points the customer will
--                   spend later, so it is not revenue yet)
--   points spent    a payment: Dr 2270, Cr the customer (the new sale's
--                   revenue is then earned in full)
--   points lapse    Dr 2270, Cr 4192 (breakage: earned after all)
--   gift card sold  Dr cash or bank, Cr 2260 Gift Cards Outstanding (not a sale)
--   gift card spent a payment: Dr 2260, Cr the customer
--   card expires    Dr 2260, Cr 4210 Other Incomes (breakage)
--   drawer gap      Dr or Cr 6321 Cash Excess/ Deficit against the till's cash

-- 1. Accounts and the roles that find them ---------------------------------
insert into account (company_id, code, name, account_type, is_postable, parent_id, cash_flow_class)
select p.company_id, x.code, x.name, 'LIABILITY', true, p.id, 'OPERATING'
  from account p
 cross join (values ('2260', 'Gift Cards Outstanding'), ('2270', 'Loyalty Points Outstanding')) x(code, name)
 where p.code = '22'
   and not exists (select 1 from account a where a.company_id = p.company_id and a.code = x.code);

insert into account (company_id, code, name, account_type, is_postable, parent_id, cash_flow_class)
select p.company_id, '4192', 'Loyalty Points Deferred', 'REVENUE', true, p.id, 'OPERATING'
  from account p
 where p.code = '41'
   and not exists (select 1 from account a where a.company_id = p.company_id and a.code = '4192');

alter table system_account drop constraint if exists system_account_role_check;
alter table system_account add constraint system_account_role_check check (role = any (array[
  'GRIR_CLEARING', 'PURCHASE_PRICE_VARIANCE', 'PURCHASE_DISCOUNT_RECEIVED', 'SALES_DISCOUNT_ALLOWED',
  'STOCK_ADJUSTMENT', 'PROMOTION_EXPENSE', 'FX_GAIN', 'FX_LOSS', 'ROUNDING_DIFFERENCE',
  'OPENING_BALANCE_EQUITY', 'RETAINED_EARNINGS', 'DELIVERY_INCOME', 'CUSTOMER_ADVANCE',
  'SUPPLIER_ADVANCE', 'OUTPUT_TAX', 'INPUT_TAX', 'SHIPPED_NOT_INVOICED', 'LANDED_COST_CLEARING',
  'OTHER_PAYABLE', 'CARRIAGE_INWARD', 'BILLED_NOT_DELIVERED', 'TRADE_IN_CLEARING',
  'FX_UNREALISED_GAIN', 'FX_UNREALISED_LOSS', 'FX_REVALUATION_CASH', 'FX_REVALUATION_AP',
  'INVENTORY_DAMAGE', 'LANDED_COST_VARIANCE', 'COD_RECEIVABLE', 'CARRIAGE_OUTWARD',
  'CASH_WITH_DRIVERS', 'BANK_CHARGES',
  'GIFT_CARDS_OUTSTANDING', 'GIFT_CARD_BREAKAGE', 'LOYALTY_POINTS_OUTSTANDING',
  'LOYALTY_POINTS_DEFERRED', 'CASH_OVER_SHORT']));

insert into system_account (company_id, role, account_id)
select a.company_id, r.role, a.id
  from (values ('GIFT_CARDS_OUTSTANDING', '2260'), ('GIFT_CARD_BREAKAGE', '4210'),
               ('LOYALTY_POINTS_OUTSTANDING', '2270'), ('LOYALTY_POINTS_DEFERRED', '4192'),
               ('CASH_OVER_SHORT', '6321')) r(role, code)
  join account a on a.code = r.code and a.is_postable
 where not exists (select 1 from system_account s where s.company_id = a.company_id and s.role = r.role);

-- 2. Member tiers ----------------------------------------------------------
-- A member is a customer with a member card (member_card_id, 0143). The tier
-- follows what they spent in the last twelve months, checked on the 1st of
-- each month; one set by hand (member_tier_locked) stays until unlocked.
create table if not exists member_tier (
    id               uuid primary key default gen_random_uuid(),
    company_id       uuid not null references company(id),
    code             text not null,
    name             text not null,
    -- Spent in the last 12 months to reach it. The lowest tier is 0: every card holder.
    min_spend        numeric(18,2) not null default 0 check (min_spend >= 0),
    -- Off every line the member buys at the till, after any offer.
    discount_pct     numeric(9,4) not null default 0 check (discount_pct >= 0 and discount_pct <= 100),
    -- Points per 1,000 spent; a point is worth loyalty_setting.point_value.
    points_per_1000  numeric(9,4) not null default 0 check (points_per_1000 >= 0),
    -- A tier may sell at its own price level (a dealer price); a customer's own level wins.
    price_level_id   uuid references price_level(id),
    sort_order       int not null default 0,
    is_active        boolean not null default true,
    created_at       timestamptz not null default now(),
    unique (company_id, code)
);

alter table business_partner
    add column if not exists member_tier_id uuid references member_tier(id),
    add column if not exists member_tier_locked boolean not null default false;

create table if not exists loyalty_setting (
    company_id        uuid primary key references company(id),
    point_value       numeric(18,4) not null default 1 check (point_value > 0),
    -- Points lapse when a member buys nothing for this many months.
    lapse_months      int not null default 12 check (lapse_months between 1 and 120),
    -- The month whose tiers and lapses were last worked out (its 1st).
    reviewed_for      date
);

create or replace function fn_seed_member_tiers(p_company uuid) returns void
language sql as $$
    insert into member_tier (company_id, code, name, min_spend, discount_pct, points_per_1000, sort_order)
    values (p_company, 'MEMBER', 'Member', 0, 0, 1, 1),
           (p_company, 'SILVER', 'Silver', 5000000, 2, 2, 2),
           (p_company, 'GOLD',   'Gold',  20000000, 5, 3, 3)
    on conflict do nothing;
    insert into loyalty_setting (company_id) values (p_company) on conflict do nothing;
$$;

select fn_seed_member_tiers(id) from company;

-- 3. Offers ---------------------------------------------------------------
-- promotion (0010) held buy-N-get-M and a percentage. Now four kinds:
--   BUY_GET     buy buy_qty of the item (or category), get free_qty of
--               get_item_id free (the same item when that is empty)
--   BUNDLE      every promotion_item together for bundle_price
--   AMOUNT_OFF  amount_off off each unit
--   PCT_OFF     discount_pct off
-- Any of them can be for members only, from a tier up.
alter table promotion
    add column if not exists kind text,
    add column if not exists amount_off numeric(18,4) check (amount_off is null or amount_off >= 0),
    add column if not exists bundle_price numeric(18,4) check (bundle_price is null or bundle_price >= 0),
    add column if not exists get_item_id uuid references item(id),
    add column if not exists members_only boolean not null default false,
    add column if not exists min_tier_id uuid references member_tier(id),
    add column if not exists note text;

update promotion set kind = case when coalesce(buy_qty, 0) > 0 then 'BUY_GET' else 'PCT_OFF' end where kind is null;
alter table promotion alter column kind set not null;
alter table promotion drop constraint if exists promotion_kind_check;
alter table promotion add constraint promotion_kind_check
    check (kind in ('BUY_GET', 'BUNDLE', 'AMOUNT_OFF', 'PCT_OFF'));

create table if not exists promotion_item (
    id            uuid primary key default gen_random_uuid(),
    company_id    uuid not null references company(id),
    promotion_id  uuid not null references promotion(id) on delete cascade,
    item_id       uuid not null references item(id),
    qty           numeric(18,4) not null default 1 check (qty > 0),
    unique (promotion_id, item_id)
);

-- Which offer took what off a line, kept apart from the other discounts.
alter table document_line
    add column if not exists promotion_id uuid references promotion(id),
    add column if not exists offer_discount_amount numeric(18,4) not null default 0,
    add column if not exists member_discount_pct numeric(9,6) not null default 0,
    add column if not exists member_discount_amount numeric(18,4) not null default 0;

create index if not exists document_line_promotion on document_line (promotion_id) where promotion_id is not null;

-- 4. Gift cards -----------------------------------------------------------
create table if not exists gift_card (
    id               uuid primary key default gen_random_uuid(),
    company_id       uuid not null references company(id),
    code             text not null,
    value            numeric(18,2) not null check (value > 0),
    sold_on          date not null,
    expires_on       date not null,
    location_id      uuid references location(id),
    buyer_partner_id uuid references business_partner(id),
    buyer_name       text,
    -- The cash or bank voucher that took the money; void it and the card is void.
    sale_doc_id      uuid not null references document(id),
    -- The journal that moved an unspent balance to income when it expired.
    expiry_doc_id    uuid references document(id),
    sold_by_id       uuid references app_user(id),
    created_at       timestamptz not null default now(),
    unique (company_id, code)
);

-- A payment made with a card names it; the balance is the value less these.
alter table document add column if not exists gift_card_id uuid references gift_card(id);
create index if not exists document_gift_card on document (gift_card_id) where gift_card_id is not null;

-- 5. Till shifts ----------------------------------------------------------
-- A shift runs from the last close at a till's branch to this one. Closing
-- counts the drawer against what the ledger says should be in it; the
-- figures are kept as they were at the close, like a printed Z report.
create table if not exists till_shift (
    id               uuid primary key default gen_random_uuid(),
    company_id       uuid not null references company(id),
    location_id      uuid not null references location(id),
    cash_account_id  uuid not null references account(id),
    opened_at        timestamptz not null,
    closed_at        timestamptz not null default now(),
    closed_by_id     uuid references app_user(id),
    float_in         numeric(18,2) not null default 0,
    expected         numeric(18,2) not null,
    counted          numeric(18,2) not null,
    left_in_drawer   numeric(18,2) not null default 0 check (left_in_drawer >= 0),
    counts           jsonb not null default '{}'::jsonb,
    note             text,
    approved_by_id   uuid references app_user(id),
    -- The cash voucher that booked a gap to Cash Excess/ Deficit, if any.
    gap_doc_id       uuid references document(id),
    report           jsonb not null default '{}'::jsonb
);
create index if not exists till_shift_location on till_shift (company_id, location_id, closed_at desc);
