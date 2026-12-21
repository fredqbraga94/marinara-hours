-- Order tab: mark each supplier's order as placed ("Placed" button), so orders
-- done in the morning and at night are not forgotten. The mark belongs to the
-- open order list (a new count starts with none) and keeps what that supplier's
-- order had when it was placed: if more items are added later, the app says so.
-- Every manager of that list sees the marks.
-- Changes: one new table, one new function, and the stock list redefined to
-- give the marks. Nothing else changes.

create table if not exists public.stock_order_placed (
  count_id uuid not null references public.stock_counts(id) on delete cascade,
  supplier text not null check (length(supplier) <= 80),
  placed_by uuid references public.staff(id),
  placed_at timestamptz not null default now(),
  lines jsonb not null default '[]'::jsonb,
  primary key (count_id, supplier)
);
alter table public.stock_order_placed enable row level security;
revoke all on public.stock_order_placed from anon, authenticated;

-- Mark (p_placed true) or unmark one supplier's order on the list being shown.
create or replace function public.manager_stock_order_mark(
  p_manager_id uuid,
  p_location text,
  p_department text,
  p_supplier text,
  p_placed boolean
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  mgr public.staff%rowtype := public.mh_manager(p_manager_id);
  v_location text := case when mgr.role = 'admin' then coalesce(p_location, mgr.location) else mgr.location end;
  v_dep text := public.mh_stock_department(mgr.role, p_department);
  v_last public.stock_counts%rowtype;
  v_supplier text := coalesce(p_supplier, '');
begin
  if length(v_supplier) > 80 or p_placed is null then raise exception 'INVALID_INPUT'; end if;
  select * into v_last from public.stock_counts
   where location = v_location and department = v_dep
   order by counted_at desc limit 1;
  if v_last.id is null then raise exception 'NO_COUNT'; end if;
  if p_placed then
    insert into public.stock_order_placed (count_id, supplier, placed_by, lines)
    select v_last.id, v_supplier, mgr.id, coalesce(jsonb_agg(jsonb_build_object('name', l->>'name', 'order_qty', l->'order_qty')
                                                    order by l->>'name'), '[]'::jsonb)
      from jsonb_array_elements(v_last.lines) l
     where coalesce(l->>'supplier', '') = v_supplier and (l->>'counted')::boolean
       and coalesce((l->>'order_qty')::numeric, 0) > 0
    on conflict (count_id, supplier) do update
      set placed_by = excluded.placed_by, placed_at = now(), lines = excluded.lines;
  else
    delete from public.stock_order_placed where count_id = v_last.id and supplier = v_supplier;
  end if;
  insert into public.stock_audit (kind, ref, changed_by, old_value, new_value)
  values (case when p_placed then 'order_placed' else 'order_unplaced' end, v_last.id::text, mgr.id, null,
          jsonb_build_object('location', v_location, 'department', v_dep, 'supplier', v_supplier));
  return jsonb_build_object('count_id', v_last.id, 'supplier', v_supplier, 'placed', p_placed);
end $function$;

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
      'lines', v_last.lines,
      -- Supplier orders marked as placed on this list, with what they had then.
      'placed', coalesce((
        select jsonb_agg(jsonb_build_object('supplier', p.supplier, 'placed_at', p.placed_at,
                 'placed_by', (select name from public.staff where id = p.placed_by), 'lines', p.lines)
                 order by p.placed_at)
          from public.stock_order_placed p where p.count_id = v_last.id), '[]'::jsonb)) end
  );
end $function$;

revoke all on function public.manager_stock_order_mark(uuid, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.manager_stock_order_mark(uuid, text, text, text, boolean) to service_role;
