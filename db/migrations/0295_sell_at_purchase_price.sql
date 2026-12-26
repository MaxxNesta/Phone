-- 0295: a customer who is sold everything at what it cost.
--
-- Another shop's branch that does not use this program takes goods and pays
-- what they cost, sometimes now, sometimes later. It is an ordinary customer
-- and an ordinary invoice; only the price is not a choice: each line is
-- charged the cost of the units that leave (lib/posting.ts, applyAtCost), so
-- the sale earns nothing.
--
-- The invoice carries the mark itself. The customer's tick can change later,
-- and what an old invoice was must not change with it. The reports read it to
-- keep these out of the shop's own sales and margin.

alter table business_partner add column if not exists at_cost boolean not null default false;
alter table document         add column if not exists at_cost boolean not null default false;

-- What undoes one is marked like it: its void, a return, a credit note. Here
-- rather than at each place that writes such a document, so none can miss it.
create or replace function fn_document_at_cost() returns trigger language plpgsql as $$
begin
  if not new.at_cost then
    select o.at_cost into new.at_cost from document o
     where o.id = coalesce(new.reverses_document_id, new.source_document_id) and o.doc_type = 'SALES_INVOICE';
    new.at_cost := coalesce(new.at_cost, false);
  end if;
  return new;
end $$;

drop trigger if exists trg_document_at_cost on document;
create trigger trg_document_at_cost before insert on document
  for each row when (new.doc_type in ('SALES_INVOICE', 'SALES_RETURN', 'CREDIT_NOTE')
                     and coalesce(new.reverses_document_id, new.source_document_id) is not null)
  execute function fn_document_at_cost();
