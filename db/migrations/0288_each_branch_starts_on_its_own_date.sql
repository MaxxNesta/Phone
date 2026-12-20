-- 0288: nothing posts before the opening, per branch (2026-12-20).
--
-- 0269 read one start date for the whole company. Since 0285 each branch
-- opens on its own, so that read took whichever branch's batch came first:
-- with two branches on different dates, a document at one could be checked
-- against the other's start. Now a document is checked against the opening
-- of its own branch, and a company-wide opening. Both parts of a branch's
-- opening (0287) share a date, so the latest one standing is that date.
--
-- A document with no location is checked against a company-wide opening only.

create or replace function fn_document_not_before_opening() returns trigger
language plpgsql as $$
declare
    v_start date;
begin
    if new.status <> 'POSTED' or new.opening_batch_id is not null
       or new.reverses_document_id is not null then
        return new;
    end if;
    select max(cutover_date) into v_start from opening_batch
     where company_id = new.company_id and status = 'POSTED'
       and (location_id is null or location_id = (select fn_location_branch(new.location_id)));
    if v_start is not null and new.doc_date < v_start then
        raise exception 'Opening balances start on %, so % is already counted in them. Date this on or after %.',
            to_char(v_start, 'DD Mon YYYY'), to_char(new.doc_date, 'DD Mon YYYY'), to_char(v_start, 'DD Mon YYYY')
            using errcode = 'check_violation';
    end if;
    return new;
end $$;
