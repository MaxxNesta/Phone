-- The console's shop function, brought up to today's packages (0217 was
-- written before them): Equity, Logistics, Fixed Assets and Landed cost come
-- with Standard and Advanced and are no longer sold alone; Product photos, the
-- AI assistant and CRM are add-ons; Management reports still need Standard.
-- Switches: spare parts left (built in since 2026-11-24); consignment, HR only
-- and CRM only joined. The state now says which migration the shop is at, so
-- the console can show which shops are behind.

create or replace function fn_console_state() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
           'code', c.code, 'name', c.name, 'plan', c.plan, 'modules', to_jsonb(c.modules),
           'package_seats', coalesce(c.package_seats, '{}'::jsonb), 'module_seats', coalesce(c.module_seats, '{}'::jsonb),
           'features', coalesce(c.features, '{}'::jsonb), 'retail_mode', c.retail_mode,
           'access_until', c.access_until, 'access_status', c.access_status,
           'migration', (select max(filename) from schema_migration))
    from company c order by c.created_at limit 1
$$;

create or replace function fn_apply_entitlement(p_key uuid, p_change jsonb, p_actor text, p_summary text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  core   text[] := array['sales', 'purchases', 'inventory', 'accounting'];
  -- Sold on their own (lib/plans.ts MODULES less the core and PACKAGE_MODULES).
  addons text[] := array['hr', 'management', 'product_photos', 'ai_assistant', 'crm'];
  -- Need Standard or Advanced underneath (lib/plans.ts STANDARD_UP_ADDONS).
  standard_up text[] := array['management'];
  -- The provider's switches (lib/features.ts); unit_packs is the shop's own.
  switches text[] := array['serial_tracking', 'orders_deliveries', 'consignment', 'hr_only', 'crm_only'];
  c company%rowtype;
  before jsonb;
  new_plan text;
  picked text[];
  feats jsonb;
  k text;
  v jsonb;
begin
  if p_key is null then raise exception 'A change needs its key'; end if;
  -- Seen before: the change already stands. Say so, change nothing.
  if exists (select 1 from entitlement_history where apply_key = p_key) then
    return jsonb_build_object('already', true, 'state', fn_console_state());
  end if;

  select * into c from company order by created_at limit 1 for update;
  if not found then raise exception 'This database has no company'; end if;
  before := fn_console_state();
  new_plan := coalesce(p_change->>'plan', c.plan);
  if new_plan not in ('STARTER', 'BUSINESS', 'ENTERPRISE') then
    raise exception 'Unknown package %', new_plan;
  end if;

  if p_change ? 'addons' then
    picked := array(select jsonb_array_elements_text(p_change->'addons'));
    if exists (select 1 from unnest(picked) a where a <> all (addons)) then
      raise exception 'Unknown add-on in %', picked;
    end if;
    c.modules := core || picked;
  end if;
  -- Management reports start at Standard. Equity, logistics, fixed assets and
  -- landed cost come with Standard and Advanced and are never sold alone.
  if new_plan = 'STARTER' and c.modules && standard_up then
    raise exception 'Essential cannot have management reports';
  end if;

  if p_change ? 'package_seats' then
    if jsonb_typeof(p_change->'package_seats') <> 'object' then raise exception 'package_seats must be an object'; end if;
    c.package_seats := p_change->'package_seats';
  end if;
  if p_change ? 'module_seats' then
    if jsonb_typeof(p_change->'module_seats') <> 'object' then raise exception 'module_seats must be an object'; end if;
    c.module_seats := p_change->'module_seats';
  end if;

  -- Switches: true or false sets one; null removes it, so the app's own
  -- default applies again (lib/features.ts).
  if p_change ? 'features' then
    feats := coalesce(c.features, '{}'::jsonb);
    for k, v in select * from jsonb_each(p_change->'features') loop
      -- null clears any key, so an old switch (spare_parts) can be removed.
      if jsonb_typeof(v) = 'null' then feats := feats - k;
      elsif k <> all (switches) then raise exception 'Unknown switch %', k;
      elsif jsonb_typeof(v) = 'boolean' then feats := feats || jsonb_build_object(k, v);
      else raise exception 'Switch % must be true, false or null', k; end if;
    end loop;
    if coalesce((feats->>'hr_only')::boolean, false) and coalesce((feats->>'crm_only')::boolean, false) then
      raise exception 'A shop is HR only or CRM only, not both';
    end if;
    c.features := feats;
  end if;

  if p_change ? 'access_until' then
    c.access_until := nullif(p_change->>'access_until', '')::date;
  end if;
  if p_change ? 'access_status' then
    c.access_status := p_change->>'access_status';
  end if;

  update company set plan = new_plan, modules = c.modules, package_seats = c.package_seats,
         module_seats = c.module_seats, features = c.features,
         access_until = c.access_until, access_status = c.access_status
   where id = c.id;

  insert into entitlement_history (apply_key, actor, summary, before, after)
  values (p_key, p_actor, p_summary, before, fn_console_state());
  return jsonb_build_object('applied', true, 'state', fn_console_state());
end $$;

revoke all on function fn_console_state() from public;
revoke all on function fn_apply_entitlement(uuid, jsonb, text, text) from public;
grant execute on function fn_console_state() to console_agent;
grant execute on function fn_apply_entitlement(uuid, jsonb, text, text) to console_agent;
