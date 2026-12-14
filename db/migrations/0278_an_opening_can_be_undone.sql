-- An opening can be undone while nothing is built on it (2026-12-14, owner).
--
-- The big systems agree: an opening is corrected by reversing it, never by
-- editing it, and only while no later document depends on it. undoOpeningBatch
-- (lib/posting.ts) voids every document of the batch in one transaction and
-- marks the batch REVERSED, which frees the one-posted-batch index for the
-- corrected set. The entries as typed are kept on the batch, so the screen
-- comes back filled in rather than empty.

alter table opening_batch
    add column if not exists draft          jsonb,
    add column if not exists reversed_at    timestamptz,
    add column if not exists reverse_reason text;

-- The opening's own depreciation figure goes with the opening. Only that
-- source, and only inside the undo's own transaction (set local
-- opening.undo = 'on'); the 0184 split rule is unchanged.
create or replace function fn_fa_depreciation_posted_is_fixed() returns trigger
language plpgsql as $$
begin
    if tg_op = 'UPDATE' and old.journal_line_id is not null
       and (new.amount, new.asset_id, new.period_month, new.journal_line_id)
           is distinct from (old.amount, old.asset_id, old.period_month, old.journal_line_id) then
        if not (coalesce(current_setting('fa.split', true), '') = 'on'
                and (new.asset_id, new.period_month, new.journal_line_id) is not distinct from (old.asset_id, old.period_month, old.journal_line_id)
                and new.amount >= 0 and new.amount <= old.amount) then
            raise exception 'Posted depreciation is not edited; record a correction instead.';
        end if;
    end if;
    if tg_op = 'DELETE' and old.journal_line_id is not null and old.source <> 'HISTORICAL'
       and not (old.source = 'OPENING' and coalesce(current_setting('opening.undo', true), '') = 'on') then
        raise exception 'Posted depreciation is not deleted; record a correction instead.';
    end if;
    return coalesce(new, old);
end $$;

-- The undo voids opening stock, so its reversal moves Inventory the way the
-- cutover did, with the stock movement beside it (0048's exemption, extended
-- to a document that reverses an opening one).
create or replace function fn_journal_line_account_guard() returns trigger
language plpgsql as $$
declare
    a account;
    e journal_entry;
    owner text;
    from_cutover boolean;
begin
    select * into a from account where id = new.account_id;
    if not found then
        raise exception 'Account % does not exist', new.account_id;
    end if;

    select * into e from journal_entry where id = new.journal_entry_id;
    if not found then
        raise exception 'Journal entry % does not exist', new.journal_entry_id;
    end if;

    -- A line, its entry and its account are three references to one company.
    -- If they disagree, one company's ledger is carrying another's balance.
    if new.company_id <> e.company_id then
        raise exception
            'Journal line belongs to a different company than entry %', e.entry_no;
    end if;

    if a.company_id <> new.company_id then
        raise exception
            'Account % (%) belongs to another company and cannot be posted to here',
            a.code, a.name;
    end if;

    if not a.is_postable then
        raise exception
            'Account % (%) is a heading and cannot be posted to', a.code, a.name;
    end if;

    if not a.is_active then
        raise exception 'Account % (%) is inactive', a.code, a.name;
    end if;

    if a.currency is not null and a.currency <> new.currency then
        raise exception
            'Account % is denominated in % but the line is in %',
            a.code, a.currency, new.currency;
    end if;

    -- The cutover, or the void of one of its documents (undo opening).
    select coalesce(d.opening_batch_id, o.opening_batch_id) is not null into from_cutover
      from document d left join document o on o.id = d.reverses_document_id
     where d.id = e.source_id;

    -- A subledger-owned balance may only be moved by something that moves the
    -- subledger with it. The cutover does; a hand-typed voucher or opening
    -- balance does not.
    if a.subledger is not null
       and not coalesce(from_cutover, false)
       and (e.source_type is null
            or e.source_type in ('JOURNAL_VOUCHER', 'CASH_VOUCHER', 'BANK_VOUCHER',
                                 'OPENING_BALANCE'))
    then
        owner := case a.subledger
            when 'CUSTOMER' then
                'the customer subledger. Raise a sales invoice, customer return '
                || 'or customer receipt instead, or enter it in the opening setup'
            when 'SUPPLIER' then
                'the supplier subledger. Raise a purchase invoice, supplier return '
                || 'or supplier payment instead, or enter it in the opening setup'
            when 'INVENTORY' then
                'the inventory subledger. Opening stock is entered in the opening '
                || 'setup, and stock afterwards moves on a goods receipt, delivery, '
                || 'adjustment or transfer — so the stock ledger moves with it'
            when 'PURCHASE_MATCHING' then
                'goods receipt and invoice matching. It clears when the bill for a '
                || 'receipt arrives, and is not posted to by hand'
        end;
        raise exception
            'Account % (%) is maintained by %', a.code, a.name, owner;
    end if;

    -- Control accounts additionally need to say whose balance moved, or the
    -- subledger cannot be reconciled back to them line by line.
    if a.is_control and new.partner_id is null then
        raise exception
            'Control account % requires partner_id on the line', a.code;
    end if;

    return new;
end;
$$;

-- An undone opening takes its phones off the shelf, as a voided receipt does (0212).
create or replace function fn_serial_issue_stands(p_movement uuid)
returns boolean language sql stable as $$
    select coalesce((
        select case
                 when d.reverses_document_id is not null
                   then (select o.doc_type = 'GOODS_RECEIPT' or o.opening_batch_id is not null
                           from document o where o.id = d.reverses_document_id)
                 else d.status <> 'REVERSED'
               end
          from stock_movement sm
          join document d on d.id = sm.document_id
         where sm.id = p_movement), true);
$$;
