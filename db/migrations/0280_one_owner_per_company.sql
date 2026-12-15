-- One owner per company: an administrator who works across every branch and
-- is the only one who may add, change or remove administrators. The owner
-- may hand the role to another company-wide administrator.

alter table app_user add column if not exists is_owner boolean not null default false;

-- With one branch an administrator works company-wide: the users form used to
-- save the only branch on them, which would now make them branch admins.
update app_user u set branch_id = null
 where u.role = 'ADMIN' and u.branch_id is not null
   and (select count(*) from location l
         where l.company_id = u.company_id and l.parent_id is null and l.is_active) <= 1;

-- The earliest active company-wide administrator becomes the owner; one who
-- can sign in comes before the stand-in "Owner" row used while sign-in is off.
update app_user set is_owner = true
 where id in (
   select distinct on (company_id) id from app_user
    where role = 'ADMIN' and branch_id is null and is_active
    order by company_id, (password_hash is null), created_at, id)
   and not exists (select 1 from app_user o where o.company_id = app_user.company_id and o.is_owner);

create unique index if not exists app_user_one_owner on app_user (company_id) where is_owner;

alter table app_user drop constraint if exists app_user_owner_is_company_admin;
alter table app_user add constraint app_user_owner_is_company_admin
  check (not is_owner or (role = 'ADMIN' and branch_id is null and is_active));
