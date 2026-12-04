-- The unit Paddington is now called Palm Beach. Everything stored under
-- "Paddington" (people, roster services, stock, invoices, temperatures...) moves
-- to "Palm Beach", so nothing is lost or left behind. Past audit records keep
-- the name they had when they were written.
-- Changes: the list of units, the Administrator's unit choice, tablets paired to
-- the unit, and the location value in every table that has one. No function
-- bodies change.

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
    execute format('update public.%I set location = %L where location = %L', t.table_name, 'Palm Beach', 'Paddington');
  end loop;
end $$;
-- Tablets paired to manage that unit.
update public.auth_devices set management_location = 'Palm Beach' where management_location = 'Paddington';

alter table public.manager_unit_view add constraint manager_unit_view_location_check
  check (location in ('Hawthorne', 'Palm Beach', 'Clayfield'));

create or replace function public.mh_units()
returns text[] language sql immutable set search_path to 'public'
as $function$ select array['Hawthorne', 'Palm Beach', 'Clayfield'] $function$;
