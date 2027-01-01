-- Fiscal years open by themselves (owner, 2027-01-01).
--
-- Setup made only the year a shop started in, and the next one waited for an
-- administrator to press a button on Year end. On 1 January every posting was
-- refused: "No fiscal year covers 2027-01-01". Each sign-in now keeps the
-- calendar three months ahead (lib/auth.ts createSession), and an opening
-- balance opens the year its own day falls in.
--
-- Three months, not a full year: a date typed a year ahead is still refused.
-- Backwards at most ten years, and never before a closed year, whose opening
-- figures must not move.
create or replace function fn_open_fiscal_years(p_company uuid, p_date date default null) returns void
language plpgsql as $$
declare
    v_to    date := coalesce(p_date, (fn_shop_today() + interval '3 months')::date);
    v_first date;
    v_last  date;
    v_start date;
    v_year  uuid;
begin
    if exists (select 1 from fiscal_year where company_id = p_company and v_to between start_date and end_date)
       or v_to not between fn_shop_today() - interval '10 years' and fn_shop_today() + interval '3 months' then
        return;
    end if;

    -- Two people signing in at once: the second waits, then finds it done.
    perform pg_advisory_xact_lock(hashtextextended('fiscal-year:' || p_company, 0));
    loop
        select min(start_date), max(end_date) into v_first, v_last from fiscal_year where company_id = p_company;
        exit when v_first is null or v_to between v_first and v_last;
        if v_to < v_first then
            exit when exists (select 1 from fiscal_year where company_id = p_company and start_date = v_first and status = 'CLOSED');
            v_start := (v_first - interval '1 year')::date;
        else
            v_start := v_last + 1;
        end if;
        insert into fiscal_year (company_id, code, start_date, end_date)
        values (p_company,
                to_char(v_start, 'YYYY') || case when to_char(v_start, 'MM-DD') = '01-01' then ''
                                                 else '-' || to_char(v_start + interval '1 year', 'YY') end,
                v_start, (v_start + interval '1 year' - interval '1 day')::date)
        returning id into v_year;
        insert into fiscal_period (company_id, fiscal_year_id, period_no, start_date, end_date, status)
        select p_company, v_year, g, (v_start + make_interval(months => g - 1))::date,
               (v_start + make_interval(months => g) - interval '1 day')::date, 'OPEN'
          from generate_series(1, 12) g;
    end loop;
end $$;

select fn_open_fiscal_years(id) from company;
