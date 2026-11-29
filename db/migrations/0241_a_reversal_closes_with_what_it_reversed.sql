-- A reversal closes with what it reversed (2026-11-29).
--
-- v_grir_balance pairs each receipt with the bill that answers it: a line is
-- counted under the receipt (its own document, or the source of a bill that
-- billed it), and a pair that cancels drops out. A reversal document has no
-- source of its own, so it fell into a group by itself and read as open: a
-- receipt voided with its bill left two rows, -3,114,372 and +3,114,372, and
-- the reversal's page offered "Create purchase invoice — -3,114,372".
--
-- Now a reversal is counted as the document it reverses, so the original, its
-- bill and both reversals meet under one receipt and net to nothing. Nothing
-- else about the view changes.
create or replace view v_grir_balance as
select
    jl.company_id,
    jl.partner_id,
    case
      when src.doc_type in ('GOODS_RECEIPT', 'PURCHASE_INVOICE') then b.source_document_id
      else b.id
    end as document_id,
    sum(jl.base_amount) as balance,
    min(je.entry_date)  as oldest_entry_date,
    current_date - min(je.entry_date) as days_open
  from journal_line   jl
  join journal_entry  je on je.id = jl.journal_entry_id
  join system_account sa on sa.account_id = jl.account_id
                         and sa.company_id = jl.company_id
                         and sa.role       = 'GRIR_CLEARING'
  join document       d0 on d0.id = je.source_id
  -- The document this line belongs to for pairing: a reversal stands for what it reversed.
  join document        b on b.id = coalesce(d0.reverses_document_id, d0.id)
  left join document  src on src.id = b.source_document_id
 group by jl.company_id, jl.partner_id,
          case
            when src.doc_type in ('GOODS_RECEIPT', 'PURCHASE_INVOICE') then b.source_document_id
            else b.id
          end
having sum(jl.base_amount) <> 0;
