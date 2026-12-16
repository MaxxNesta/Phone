-- A receipt template may print on A5 as well: the size of the voucher pads
-- Myanmar shops have long written by hand. Its "Voucher pad" layout (banner,
-- the shop's own labels and colour) lives in the template's config, which the
-- app checks; only the paper needs the database to agree.

alter table receipt_template drop constraint if exists receipt_template_paper_check;
alter table receipt_template add constraint receipt_template_paper_check
    check (paper in ('58', '80', 'A4', 'A5'));

alter table receipt_template_version drop constraint if exists receipt_template_version_paper_check;
alter table receipt_template_version add constraint receipt_template_version_paper_check
    check (paper in ('58', '80', 'A4', 'A5'));
