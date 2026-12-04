-- The unit Paddington is now called Palm Beach. Everything stored under
-- "Paddington" (people, roster services, stock, invoices, temperatures...) moves
-- to "Palm Beach", so nothing is lost or left behind. Past audit records keep
-- the name they had when they were written.
-- Changes: the list of units, the checks that list them (staff, the
-- Administrator's unit choice), tablets paired to the unit, and the location
-- value in every table that has one. No function bodies change.

alter table public.manager_unit_view drop constraint if exists manager_unit_view_location_check;

do $$
declare
  t record;
  c record;
  saved jsonb := '[]'::jsonb;
begin
  -- Checks that list the units (staff, the Administrator's choice): set aside,
  -- then put back with the new name.
  for c in
    select conrelid::regclass::text as tbl, conname, pg_get_constraintdef(oid) as def
      from pg_constraint
     where contype = 'c' and connamespace = 'public'::regnamespace and pg_get_constraintdef(oid) like '%''Paddington''%'
  loop
    saved := saved || jsonb_build_object('tbl', c.tbl, 'name', c.conname, 'def', c.def);
    execute format('alter table %s drop constraint %I', c.tbl, c.conname);
  end loop;
  for t in
    select c2.table_name
      from information_schema.columns c2
      join information_schema.tables tb on tb.table_schema = c2.table_schema and tb.table_name = c2.table_name and tb.table_type = 'BASE TABLE'
     where c2.table_schema = 'public' and c2.column_name = 'location' and c2.data_type = 'text'
  loop
    execute format('update public.%I set location = %L where location = %L', t.table_name, 'Palm Beach', 'Paddington');
  end loop;
  -- Tablets paired to manage that unit.
  update public.auth_devices set management_location = 'Palm Beach' where management_location = 'Paddington';
  for c in select * from jsonb_to_recordset(saved) as x(tbl text, name text, def text) loop
    execute format('alter table %s add constraint %I %s', c.tbl, c.name, replace(c.def, '''Paddington''', '''Palm Beach'''));
  end loop;
end $$;

alter table public.manager_unit_view drop constraint if exists manager_unit_view_location_check;
alter table public.manager_unit_view add constraint manager_unit_view_location_check
  check (location in ('Hawthorne', 'Palm Beach', 'Clayfield'));

create or replace function public.mh_units()
returns text[] language sql immutable set search_path to 'public'
as $function$ select array['Hawthorne', 'Palm Beach', 'Clayfield'] $function$;
