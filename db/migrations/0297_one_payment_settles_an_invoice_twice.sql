-- One payment may settle the same invoice more than once.
--
-- A cash-on-delivery invoice sent in two parcels is billed at each handover
-- (0233). When the customer pays the whole invoice with the first parcel,
-- that one receipt is applied twice: its share at the first handover and the
-- rest at the second. The old rule, one row for a payment and an invoice,
-- refused the second. So did an advance applied again after its first
-- application was voided (0062).
--
-- One row for each application instead: a payment's own settlement (no
-- application) is still written once for an invoice.

alter table payment_allocation drop constraint if exists payment_allocation_payment_id_invoice_id_key;
alter table payment_allocation drop constraint if exists payment_allocation_once_per_application;
alter table payment_allocation
    add constraint payment_allocation_once_per_application
    unique nulls not distinct (payment_id, invoice_id, applied_by_document_id);
