-- A product's short name, beside its full one (2026-12-17, owner): the old
-- system's item report carries a "Short" column ("Camera" for OSMO-360,
-- "3 IN 1 ကြိုးလွတ်" for a J0973 cable) next to the Description that is the
-- name. Optional; nothing reads it in place of the name.

alter table item add column if not exists short_name text;
