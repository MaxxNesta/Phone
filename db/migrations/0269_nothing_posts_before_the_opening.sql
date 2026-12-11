-- Nothing posts before the opening (2026-12-11).
--
-- Opening balances are what the business held the day before its start date
-- (postOpeningBatch). A sale or purchase dated earlier than that start, posted
-- afterwards, is already inside those balances: posting it counts it twice.
-- The opening screen refuses a start date after existing documents; this is
-- the other half, for everything posted once the opening is in.
--
-- The opening's own documents and reversals (voiding moves money back on the
-- original's terms) are let through. Existing rows are not re-checked.

create or replace function fn_document_not_before_opening() returns trigger
language plpgsql as $$
declare
    v_start date;
begin
    if new.status <> 'POSTED' or new.opening_batch_id is not null
       or new.reverses_document_id is not null then
        return new;
    end if;
    select cutover_date into v_start from opening_batch
     where company_id = new.company_id and status = 'POSTED';
    if v_start is not null and new.doc_date < v_start then
        raise exception 'Opening balances start on %, so % is already counted in them. Date this on or after %.',
            to_char(v_start, 'DD Mon YYYY'), to_char(new.doc_date, 'DD Mon YYYY'), to_char(v_start, 'DD Mon YYYY')
            using errcode = 'check_violation';
    end if;
    return new;
end $$;

drop trigger if exists trg_document_not_before_opening on document;
create trigger trg_document_not_before_opening
    before insert or update of doc_date, status on document
    for each row execute function fn_document_not_before_opening();
