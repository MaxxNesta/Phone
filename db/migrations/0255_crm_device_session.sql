-- A phone signed in by QR (0254) keeps the session it last opened, so
-- disconnecting the phone ends that session at once rather than at its
-- idle timeout: a lost phone stops working the moment a manager says so.
alter table crm_device add column if not exists session_hash text;
