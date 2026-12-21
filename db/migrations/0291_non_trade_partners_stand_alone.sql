-- Trade and non-trade stay apart (owner, 2026-12-21).
--
-- A Non-trade partner (0290) is a person the shop lends to or borrows from
-- outside buying and selling. Were the same partner also a customer, supplier,
-- courier or hundi agent, its trade and non-trade balances would sit under one
-- name: one record page, one picker entry, statements and settlements a click
-- from each other. So a partner is one or the other; someone who is both is
-- added twice. The app says so before this refuses it.

alter table business_partner drop constraint if exists business_partner_non_trade_alone;
alter table business_partner add constraint business_partner_non_trade_alone
  check (not (is_non_trade and (is_customer or is_supplier or is_courier or is_hundi)));
