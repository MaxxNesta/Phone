-- Stock counts (2026-12-08, owner): scan every box on a shelf, compare with
-- what the books say is there, and settle the difference with the documents
-- that already do it (a stock adjustment, a write-off, a transfer, a sale, a
-- goods receipt). The count itself posts nothing: it is the evidence.
--
-- A count is open while people scan (several phones at once, each scan with
-- who and when), sent when someone finishes, and closed by a manager. When it
-- is sent, its differences are written down (stock_count_line) so the record
-- stays as it was found even after the adjustment fixes the books.

create table if not exists stock_count (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references company(id) on delete cascade,
  count_no       text not null,
  location_id    uuid not null references location(id),
  -- What is counted: a top category (and everything under it), or everything there.
  item_group_id  uuid references item_group(id),
  -- Counters without stock rights do not see what the books expect.
  blind          boolean not null default false,
  status         text not null default 'OPEN' check (status in ('OPEN', 'SENT', 'CLOSED')),
  note           text,
  -- System vs counted per product, written when the count is sent.
  summary        jsonb,
  started_by     uuid references app_user(id) on delete set null,
  started_at     timestamptz not null default now(),
  sent_by        uuid references app_user(id) on delete set null,
  sent_at        timestamptz,
  closed_by      uuid references app_user(id) on delete set null,
  closed_at      timestamptz,
  unique (company_id, count_no)
);
create index if not exists stock_count_company on stock_count (company_id, started_at desc);

-- Every scan, as it happened. A phone without signal keeps its scans and
-- sends them later: client_id makes a resend harmless.
create table if not exists stock_count_scan (
  id          uuid primary key default gen_random_uuid(),
  count_id    uuid not null references stock_count(id) on delete cascade,
  company_id  uuid not null references company(id) on delete cascade,
  value       text not null,
  -- FOUND: expected here. ELSEWHERE: in stock at another place. UNKNOWN: not
  -- in stock anywhere. QTY: an untracked item counted by quantity.
  kind        text not null check (kind in ('FOUND', 'ELSEWHERE', 'UNKNOWN', 'QTY')),
  item_id     uuid references item(id),
  serial      text,
  qty         numeric(18,4) not null default 1,
  user_id     uuid references app_user(id) on delete set null,
  scanned_at  timestamptz not null default now(),
  client_id   text not null,
  unique (count_id, client_id)
);
create index if not exists stock_count_scan_count on stock_count_scan (count_id, scanned_at);

-- The differences, written when the count is sent, each with what is to be
-- done about it and the document that did it.
create table if not exists stock_count_line (
  id            uuid primary key default gen_random_uuid(),
  count_id      uuid not null references stock_count(id) on delete cascade,
  company_id    uuid not null references company(id) on delete cascade,
  item_id       uuid references item(id),
  serial        text,
  -- MISSING / EXTRA: a phone; SHORT / OVER: a quantity.
  kind          text not null check (kind in ('MISSING', 'EXTRA', 'SHORT', 'OVER')),
  qty           numeric(18,4) not null,
  unit_cost     numeric(18,4),
  -- Where an extra phone is booked, when it is booked somewhere else.
  booked_at     uuid references location(id),
  reason        text not null default 'NOT_CHECKED'
                check (reason in ('NOT_CHECKED', 'LOST', 'DAMAGED', 'SOLD', 'MOVED', 'REPAIR', 'FOUND', 'PURCHASE')),
  resolved_document_id uuid references document(id),
  handled_by    uuid references app_user(id) on delete set null,
  handled_at    timestamptz
);
create index if not exists stock_count_line_count on stock_count_line (count_id);

drop trigger if exists trg_record_change on stock_count;
create trigger trg_record_change after insert or update or delete on stock_count
  for each row execute function fn_record_change('summary');
drop trigger if exists trg_record_change on stock_count_line;
create trigger trg_record_change after insert or update or delete on stock_count_line
  for each row execute function fn_record_change('');
