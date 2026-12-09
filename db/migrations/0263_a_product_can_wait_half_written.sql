-- A product can wait half written (2026-12-09).
--
-- The new-product form only saves once category, name, unit and codes are all
-- in place, so someone called away mid-way lost everything they had typed.
-- A draft keeps the form as it stood: no item, no code taken, no stock or
-- price effect, nothing anywhere else counts it. Saving the product for real
-- removes the draft.
--
-- Its own table, not a row in `item` with a flag: every stock, price, sales
-- and code query would otherwise have to remember to skip it — the same
-- reason document_draft (0103) is not a DRAFT row in `document`.

create table if not exists item_draft (
    id             uuid primary key default gen_random_uuid(),
    company_id     uuid not null references company(id) on delete cascade,
    -- Copied out of the payload so the list need not parse it; may be blank.
    name           text not null default '',
    item_group_id  uuid references item_group(id) on delete set null,
    payload        jsonb not null,
    created_by     uuid references app_user(id) on delete set null,
    created_at     timestamptz not null default now(),
    updated_at     timestamptz not null default now()
);

create index if not exists item_draft_company_idx on item_draft (company_id, updated_at desc);

comment on table item_draft is
    'A new product someone started and has not finished: the form as it stood. '
    'Not an item — no code, stock or price. Removed when the product is saved (0263).';
comment on column item_draft.payload is
    'The form''s state (components/item-form.tsx ItemDraftPayload). The only source '
    'of truth for what the draft holds; name and item_group_id exist for the list.';

-- Audit trail (0253): who started, renamed or deleted a draft; the bulky form itself is left out.
drop trigger if exists trg_record_change on item_draft;
create trigger trg_record_change after insert or update or delete on item_draft
  for each row execute function fn_record_change('payload');
