-- Offline till sales a manager should look at (2026-12-15).
--
-- A sale rung up without internet is sent when the till is back online. Most
-- post as they are and need nothing. Two kinds land here:
--   * posted, but flagged: a line the books were short of, or a price under
--     the price guard (both accepted, the goods and money already changed hands);
--   * refused: kept whole in `sale`, so the till can forget it and nothing the
--     customer paid is lost; a manager posts it from here (on the day it was
--     sold, or today when that day can no longer take it) or marks it handled.
-- One row per till attempt, the same key the posting is held under.

create table if not exists till_offline_sale (
    id            uuid primary key default gen_random_uuid(),
    company_id    uuid not null references company(id),
    attempt       text not null,
    till_no       text not null,
    location_id   uuid not null references location(id),
    cashier_id    uuid references app_user(id),
    sold_at       timestamptz not null,
    total         numeric(18,2) not null default 0,
    -- The sale as the till sent it, for posting it from the list.
    sale          jsonb not null,
    document_id   uuid references document(id),
    -- Why it was refused; null once it has posted.
    problem       text,
    -- Posted, but worth a look: 'short' (stock), 'price' (under the guard).
    flags         text[] not null default '{}',
    price_note    text,
    handled_at    timestamptz,
    handled_by_id uuid references app_user(id),
    handled_note  text,
    created_at    timestamptz not null default now(),
    unique (company_id, attempt)
);
create index if not exists till_offline_sale_open on till_offline_sale (company_id, created_at desc) where handled_at is null;

comment on table till_offline_sale is
    'Offline till sales to check: posted with a flag (short stock, price under the guard) or refused and kept whole (0279).';
