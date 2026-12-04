-- Undo 20261119000000_unit_palm_beach.sql: Palm Beach is called Paddington again.
alter table public.manager_unit_view drop constraint if exists manager_unit_view_location_check;

do $$
declare
  t record;
begin
  for t in
    select c.table_name
      from information_schema.columns c
      join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
     where c.table_schema = 'public' and c.column_name = 'location' and c.data_type = 'text'
  loop
    execute format('update public.%I set location = %L where location = %L', t.table_name, 'Paddington', 'Palm Beach');
  end loop;
end $$;
-- Tablets paired to manage that unit.
update public.auth_devices set management_location = 'Paddington' where management_location = 'Palm Beach';

alter table public.manager_unit_view add constraint manager_unit_view_location_check
  check (location in ('Hawthorne', 'Paddington', 'Clayfield'));

create or replace function public.mh_units()
returns text[] language sql immutable set search_path to 'public'
as $function$ select array['Hawthorne', 'Paddington', 'Clayfield'] $function$;
