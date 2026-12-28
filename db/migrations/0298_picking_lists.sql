-- Picking lists: one paper for the warehouse with the goods of several
-- invoices added up (owner, 2026-12-28).
--
-- A list says what was asked for and never moves stock: the goods leave when
-- the invoice is sent. It is fixed once printed. The invoices on it are off
-- "To pick", and one made afterwards waits for the next list, so a paper
-- already handed over is never wrong. Kept by invoice line and pieces, so an
-- invoice sent in part, or brought back, asks only for what is still wanted.

create table if not exists pick_list (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references company(id) on delete cascade,
  -- One warehouse, one paper.
  location_id  uuid not null references location(id),
  -- PL-01 is the first list of its day.
  list_date    date not null,
  no           integer not null check (no > 0),
  created_by   uuid references app_user(id),
  created_at   timestamptz not null default now(),
  -- Printed by mistake: its goods wait to be picked again. The number is not reused.
  cancelled_by uuid references app_user(id),
  cancelled_at timestamptz,
  unique (company_id, list_date, no)
);

create table if not exists pick_list_line (
  pick_list_id uuid not null references pick_list(id) on delete cascade,
  line_id      uuid not null references document_line(id) on delete cascade,
  -- Pieces asked for: what was still to go when it was printed.
  qty          numeric(18,4) not null check (qty > 0),
  primary key (pick_list_id, line_id)
);
create index if not exists pick_list_line_line on pick_list_line (line_id);
