-- Phone sells parts to Service (owner, 2027-01-01).
--
-- 0305 moved a part to Service at cost only when a repair was billed, and said
-- what Service owed from the parts used. The owner's rule is plainer: Phone
-- sells to Service, at the price an outside customer pays, and Service writes
-- no purchase. So the transfer that takes the goods over also carries that
-- price, and the transfer of money that pays for them carries what it pays.
--
-- It is one company, so the ledger is as before: goods at cost, no income and
-- no customer. Company sales count the part once, when the customer pays.

-- On a STOCK_TRANSFER: what the goods were sold for, below zero when they are taken back. On a CASH_TRANSFER: what it paid of that. Null on any other.
alter table document add column if not exists branch_total numeric(18,4);
-- For one, in the item's own unit. Null on a sale line: the shop had no price for it.
alter table document_line add column if not exists branch_price numeric(18,4) check (branch_price >= 0);

create index if not exists document_between_branches on document (company_id, doc_date) where branch_total is not null;
