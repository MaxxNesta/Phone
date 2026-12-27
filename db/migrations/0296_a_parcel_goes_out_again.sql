-- A parcel nobody was home for goes out again, and a handover names the
-- receipt it took (0296).
--
-- SENT: sent out for another try after "not home". The parcel never left its
-- driver, so no stock moves; the event puts it back on the road.
--
-- receipt_id: the receipt posted with a handover, so a list can say who holds
-- the money of this parcel without reading it out of the memo. Older ones are
-- filled in from the memo, which names the parcel.

alter table dispatch_event drop constraint if exists dispatch_event_kind_check;
alter table dispatch_event add constraint dispatch_event_kind_check
    check (kind in ('NOT_HOME', 'REFUSED', 'RETURNED', 'HANDED_OVER', 'DELIVERED', 'LOST', 'SENT'));

alter table dispatch_event add column if not exists receipt_id uuid references document(id);
create index if not exists dispatch_event_receipt on dispatch_event (receipt_id);

update dispatch_event e
   set receipt_id = r.id
  from document p, document r
 where e.kind = 'HANDED_OVER' and e.receipt_id is null
   and p.id = e.parcel_id
   and r.company_id = e.company_id and r.doc_type = 'CUSTOMER_RECEIPT' and r.partner_id = p.partner_id
   and r.memo like 'Cash on delivery · ' || p.doc_no || ' · %'
   and not exists (select 1 from dispatch_event x where x.receipt_id = r.id);
