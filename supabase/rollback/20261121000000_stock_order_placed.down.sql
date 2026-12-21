-- Undo 20261121000000_stock_order_placed.sql: the stock list as it was
-- (20261021000000_stock_par.sql), then the new function and table.

create or replace function public.manager_stock_list(
  p_manager_id uuid,
  p_location text,
  p_department text
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  mgr public.staff%rowtype := public.mh_manager(p_manager_id);
  v_location text := case when mgr.role = 'admin' then coalesce(p_location, mgr.location) else mgr.location end;
  v_dep text := public.mh_stock_department(mgr.role, p_department);
  v_last public.stock_counts%rowtype;
begin
  select * into v_last from public.stock_counts
   where location = v_location and department = v_dep
   order by counted_at desc limit 1;

  return jsonb_build_object(
    'location', v_location,
    'department', v_dep,
    'can_choose_department', public.mh_scope(mgr.role) is null,
    'items', coalesce((
      select jsonb_agg(public.mh_stock_item_json(i) order by i.sort_order, i.name)
        from public.stock_items i
       where i.location = v_location and i.department = v_dep and i.active
    ), '[]'::jsonb),
    'suppliers', coalesce((
      select jsonb_agg(jsonb_build_object('name', s.name, 'min_order', s.min_order, 'note', s.note) order by s.name)
        from public.stock_suppliers s
       where s.location = v_location and s.department = v_dep
    ), '[]'::jsonb),
    'last_count', case when v_last.id is null then null else jsonb_build_object(
      'id', v_last.id,
      'counted_at', v_last.counted_at,
      'counted_by', (select name from public.staff where id = v_last.counted_by),
      'open', v_last.closed_at is null,
      'closed_at', v_last.closed_at,
      'lines', v_last.lines) end
  );
end $function$;

drop function if exists public.manager_stock_order_mark(uuid, text, text, text, boolean);
drop table if exists public.stock_order_placed;
