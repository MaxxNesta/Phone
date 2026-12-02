-- A sales invoice's voucher discount (2026-12-02)
--
-- The old system's "Voucher Discount": an amount taken off the whole bill,
-- typed on the sales invoice or at the till. The engine spreads it over the
-- lines (document_line.invoice_discount_amount, with any invoice-total band)
-- so revenue per item stays right, and it posts to Sales Discounts like every
-- other discount. What was typed is kept here as well, so a correction, a
-- copy or a reprint carries the same voucher instead of guessing it back out
-- of the lines, where a band's share would be mixed in.

alter table document
    add column if not exists voucher_discount_amount numeric(18,4) not null default 0;

alter table document drop constraint if exists document_voucher_discount_not_negative;
alter table document
    add constraint document_voucher_discount_not_negative check (voucher_discount_amount >= 0);

comment on column document.voucher_discount_amount is
    'Sales invoice: the whole-bill discount as typed (in the invoice currency), spread onto the lines'' invoice_discount_amount.';
