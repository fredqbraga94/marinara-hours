-- The Administrator moves a person to another unit (e.g. a Kitchen Manager from
-- Hawthorne to Clayfield): from then on they sign in, work and manage only in
-- the new unit. Their hours and roster go with them (the app finds them by the
-- person's unit), so the Administrator moves someone after the pay week is
-- closed; the app says so before the move.
-- Not allowed: moving an Administrator or yourself, someone clocked in now, or
-- someone who is not in the unit the Administrator is looking at.
-- The person is signed out everywhere, so their next sign-in is in the new unit.
-- Additive: one new function.

create or replace function public.mh_staff_move_unit(p_manager_id uuid, p_staff_id uuid, p_location text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  mgr public.staff%rowtype := public.mh_manager(p_manager_id);
  st public.staff%rowtype;
begin
  if mgr.role <> 'manager' then raise exception 'GM_REQUIRED'; end if;
  if p_location is null or not (p_location = any (public.mh_units())) then raise exception 'INVALID_INPUT'; end if;
  select * into st from public.staff where id = p_staff_id for update;
  if not found or st.location is distinct from mgr.location then raise exception 'STAFF_NOT_FOUND'; end if;
  if st.id = mgr.id or st.role = 'manager' then raise exception 'INVALID_ROLE'; end if;
  if st.location = p_location then raise exception 'INVALID_INPUT'; end if;
  if exists (select 1 from public.shifts where staff_id = st.id and clock_out is null) then
    raise exception 'STAFF_CLOCKED_IN';
  end if;
  update public.staff set location = p_location where id = st.id;
  update public.staff_sessions set revoked_at = now() where staff_id = st.id and revoked_at is null;
  insert into public.staff_audit (staff_id, staff_ref, changed_by, action, old_data, new_data)
  values (st.id, st.id, mgr.id, 'manager_staff_move_unit',
          jsonb_build_object('name', st.name, 'location', st.location),
          jsonb_build_object('name', st.name, 'location', p_location, 'from', st.location));
  return jsonb_build_object('staff_id', st.id, 'name', st.name, 'from', st.location, 'location', p_location);
end $function$;

revoke all on function public.mh_staff_move_unit(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.mh_staff_move_unit(uuid, uuid, text) to service_role;
