-- Exchange revaluation restates each branch's own foreign balance and posts
-- it at that branch, so a single branch's statements carry their share.
-- Runs posted before this have no branch on their lines; void and post again.
alter table fx_revaluation_line add column if not exists location_id uuid references location(id);
