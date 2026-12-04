-- AI assistant usage (owner, 2026-12-04).
--
-- Every question asked is kept: who asked, when, the question, and which
-- lookups answered it, never the answer itself (it repeats balances and
-- IMEIs the shop already keeps). The shop's admins read all of them under
-- Reports; everyone else reads their own. The provider counts rows only.
--
-- A monthly cap per company keeps one shop from running up the AI bill. It is
-- the provider's to set, not the shop's: null means no cap. Failed questions
-- (the AI service down, a refused key) do not count against it.
alter table company add column if not exists assistant_monthly_cap int default 500
  check (assistant_monthly_cap is null or assistant_monthly_cap >= 0);

create table if not exists assistant_question (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references company(id),
  user_id       uuid references app_user(id) on delete set null,
  asked_at      timestamptz not null default now(),
  question      text not null check (length(btrim(question)) > 0),
  -- [{"key": "agingOver", "vars": {"days": 90}}, ...]: the steps the panel showed.
  lookups       jsonb not null default '[]',
  input_tokens  int not null default 0,
  output_tokens int not null default 0,
  failed        boolean not null default false
);
create index if not exists assistant_question_company_asked on assistant_question (company_id, asked_at desc);
