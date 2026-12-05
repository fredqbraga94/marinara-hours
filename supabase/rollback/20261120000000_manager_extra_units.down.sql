-- Undo 20261120000000_manager_extra_units.sql: only the Administrator switches
-- unit again (functions as in 20261029020000_unit_switch.sql), then the new
-- functions and table go.

create or replace function public.mh_unit_of(p_staff_id uuid)
returns text
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce(
    (select v.location from public.manager_unit_view v
       join public.staff s on s.id = v.staff_id
      where v.staff_id = p_staff_id and s.role = 'manager' and s.active),
    (select s.location from public.staff s where s.id = p_staff_id))
$function$;

create or replace function public.mh_manager(p_manager_id uuid)
returns public.staff
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare mgr public.staff%rowtype;
begin
  select * into mgr from public.staff where id = p_manager_id and active = true;
  if not found or mgr.role not in ('manager', 'kitchen_manager', 'floor_manager') then
    raise exception 'MANAGER_REQUIRED';
  end if;
  if mgr.role = 'manager' then
    mgr.location := public.mh_unit_of(mgr.id);
  end if;
  return mgr;
end $function$;

create or replace function public.manager_units(p_manager_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  mgr public.staff%rowtype := public.mh_manager(p_manager_id);
begin
  if mgr.role <> 'manager' then raise exception 'GM_REQUIRED'; end if;
  return jsonb_build_object(
    'home', (select s.location from public.staff s where s.id = mgr.id),
    'current', mgr.location,
    'units', (select jsonb_agg(jsonb_build_object('location', u,
                 'people', (select count(*) from public.staff s where s.location = u and s.active))
                 order by ord)
                from unnest(public.mh_units()) with ordinality as t(u, ord)));
end $function$;

create or replace function public.manager_unit_set(p_manager_id uuid, p_location text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  mgr public.staff%rowtype := public.mh_manager(p_manager_id);
  v_home text;
begin
  if mgr.role <> 'manager' then raise exception 'GM_REQUIRED'; end if;
  if p_location is null or not (p_location = any(public.mh_units())) then raise exception 'INVALID_INPUT'; end if;
  select s.location into v_home from public.staff s where s.id = mgr.id;
  if p_location = v_home then
    delete from public.manager_unit_view where staff_id = mgr.id;
  else
    insert into public.manager_unit_view (staff_id, location) values (mgr.id, p_location)
    on conflict (staff_id) do update set location = excluded.location, updated_at = now();
  end if;
  insert into public.staff_audit (staff_id, staff_ref, changed_by, action, old_data, new_data)
  values (mgr.id, mgr.id, mgr.id, 'manager_unit_set',
          jsonb_build_object('location', mgr.location), jsonb_build_object('location', p_location));
  return public.manager_units(p_manager_id);
end $function$;

delete from public.manager_unit_view v using public.staff s where s.id = v.staff_id and s.role <> 'manager';
drop function if exists public.mh_manager_extra_units_set(uuid, uuid, jsonb);
drop function if exists public.mh_manager_extra_units(uuid);
drop table if exists public.manager_unit_access;
