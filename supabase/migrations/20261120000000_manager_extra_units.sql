-- More units for a Kitchen or Floor Manager: the Administrator lets, say, the
-- Floor Manager of Hawthorne also work in Palm Beach. The manager then switches
-- unit like the Administrator does (the unit at the top), and in the other unit
-- has the same role and the same areas as at home: their own department's
-- team, hours, roster, stock... Their own clock, sign-in and phone
-- notifications stay in their home unit.
-- Changes: one new table (the extra units per manager), two new functions
-- (list and set them, Administrator only), and four functions redefined so a
-- manager with extra units can look at them (mh_unit_of, mh_manager,
-- manager_units, manager_unit_set). Nothing changes for anyone without extra
-- units.

create table if not exists public.manager_unit_access (
  staff_id uuid not null references public.staff(id),
  location text not null,
  granted_by uuid references public.staff(id),
  granted_at timestamptz not null default now(),
  primary key (staff_id, location)
);
alter table public.manager_unit_access enable row level security;
revoke all on public.manager_unit_access from anon, authenticated;

-- The unit a person works in now: the unit they chose (the Administrator any
-- unit; a Kitchen or Floor Manager one of their extra units), otherwise their own.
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
      where v.staff_id = p_staff_id and s.active
        and (s.role = 'manager'
             or (s.role in ('kitchen_manager', 'floor_manager')
                 and exists (select 1 from public.manager_unit_access a
                              where a.staff_id = s.id and a.location = v.location)))),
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
  mgr.location := public.mh_unit_of(mgr.id);
  return mgr;
end $function$;

-- The units a manager can look at, and the one they are looking at: every unit
-- for the Administrator; home and extra units for a Kitchen or Floor Manager.
create or replace function public.manager_units(p_manager_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  mgr public.staff%rowtype := public.mh_manager(p_manager_id);
  v_home text := (select s.location from public.staff s where s.id = mgr.id);
begin
  return jsonb_build_object(
    'home', v_home,
    'current', mgr.location,
    'units', (select jsonb_agg(jsonb_build_object('location', u,
                 'people', (select count(*) from public.staff s where s.location = u and s.active))
                 order by ord)
                from unnest(public.mh_units()) with ordinality as t(u, ord)
               where mgr.role = 'manager' or u = v_home
                  or exists (select 1 from public.manager_unit_access a where a.staff_id = mgr.id and a.location = u)));
end $function$;

-- Switch the unit a manager is looking at. Back to their own unit = no row.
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
  if p_location is null or not (p_location = any(public.mh_units())) then raise exception 'INVALID_INPUT'; end if;
  select s.location into v_home from public.staff s where s.id = mgr.id;
  if mgr.role <> 'manager' and p_location <> v_home
     and not exists (select 1 from public.manager_unit_access a where a.staff_id = mgr.id and a.location = p_location) then
    raise exception 'UNIT_DENIED';
  end if;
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

-- Administrator: the extra units of every Kitchen and Floor Manager of the unit
-- being looked at.
create or replace function public.mh_manager_extra_units(p_manager_id uuid)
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
  return jsonb_build_object('units', public.mh_units(), 'managers', coalesce((
    select jsonb_agg(jsonb_build_object('staff_id', s.id, 'home', s.location,
             'locations', coalesce((select jsonb_agg(a.location order by a.location)
                                      from public.manager_unit_access a where a.staff_id = s.id), '[]'::jsonb)))
      from public.staff s
     where s.location = mgr.location and s.role in ('kitchen_manager', 'floor_manager')), '[]'::jsonb));
end $function$;

-- Administrator: set the extra units of one Kitchen or Floor Manager of the
-- unit being looked at (an empty list takes them all away). A unit taken away
-- while the manager looks at it sends them home.
create or replace function public.mh_manager_extra_units_set(p_manager_id uuid, p_staff_id uuid, p_locations jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  mgr public.staff%rowtype := public.mh_manager(p_manager_id);
  st public.staff%rowtype;
  v_old jsonb;
  v_new text[];
begin
  if mgr.role <> 'manager' then raise exception 'GM_REQUIRED'; end if;
  if jsonb_typeof(p_locations) is distinct from 'array' then raise exception 'INVALID_INPUT'; end if;
  v_new := coalesce((select array_agg(distinct l order by l) from jsonb_array_elements_text(p_locations) l), '{}'::text[]);
  select * into st from public.staff where id = p_staff_id for update;
  if not found or st.location is distinct from mgr.location then raise exception 'STAFF_NOT_FOUND'; end if;
  if st.role not in ('kitchen_manager', 'floor_manager') then raise exception 'NOT_A_MANAGER'; end if;
  if exists (select 1 from unnest(v_new) l where not (l = any(public.mh_units())) or l = st.location) then
    raise exception 'INVALID_INPUT';
  end if;
  select coalesce(jsonb_agg(location order by location), '[]'::jsonb) into v_old from public.manager_unit_access where staff_id = st.id;
  delete from public.manager_unit_access where staff_id = st.id and not (location = any(v_new));
  insert into public.manager_unit_access (staff_id, location, granted_by)
  select st.id, l, mgr.id from unnest(v_new) l
  on conflict (staff_id, location) do nothing;
  delete from public.manager_unit_view where staff_id = st.id and not (location = any(v_new));
  insert into public.staff_audit (staff_id, staff_ref, changed_by, action, old_data, new_data)
  values (st.id, st.id, mgr.id, 'manager_extra_units_set',
          jsonb_build_object('name', st.name, 'locations', v_old),
          jsonb_build_object('name', st.name, 'locations', to_jsonb(v_new)));
  return jsonb_build_object('staff_id', st.id, 'home', st.location, 'locations', to_jsonb(v_new));
end $function$;

revoke all on function public.mh_manager_extra_units(uuid) from public, anon, authenticated;
revoke all on function public.mh_manager_extra_units_set(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.mh_manager_extra_units(uuid) to service_role;
grant execute on function public.mh_manager_extra_units_set(uuid, uuid, jsonb) to service_role;
