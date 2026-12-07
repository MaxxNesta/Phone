-- Customer follow-up on a phone without internet (2026-12-07). A contact or
-- money received is saved on the phone with its own id and the time it
-- happened, and sent when the line is back. The id makes sending twice
-- harmless: the second copy is recognised and nothing is added.
alter table crm_contact add column if not exists client_id uuid;
alter table crm_payment add column if not exists client_id uuid;
create unique index if not exists crm_contact_client on crm_contact (company_id, client_id) where client_id is not null;
create unique index if not exists crm_payment_client on crm_payment (company_id, client_id) where client_id is not null;
