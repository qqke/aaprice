-- Bound the admin feed before joining any catalog or store rows.
create or replace function public.admin_recent_prices(payload jsonb)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare
  result jsonb;
begin
  perform public.require_admin_user();
  with recent as materialized (
    select p.* from public.prices p
    order by p.collected_at desc, p.id desc
    limit least(100, greatest(1, coalesce((payload->>'limit')::integer, 50)))
  )
  select coalesce(jsonb_agg(to_jsonb(r) || jsonb_build_object(
    'products', case when prod.id is not null then jsonb_build_object('id', prod.id, 'name', prod.name, 'barcode', prod.barcode) end,
    'stores', case when shop.id is not null then jsonb_build_object('id', shop.id, 'name', shop.name, 'chain_name', shop.chain_name) end
  ) order by r.collected_at desc, r.id desc), '[]'::jsonb)
  into result
  from recent r
  left join public.products prod on prod.id = r.product_id
  left join public.stores shop on shop.id = r.store_id;
  return result;
end;
$$;
revoke all on function public.admin_recent_prices(jsonb) from public, anon;
grant execute on function public.admin_recent_prices(jsonb) to authenticated;
notify pgrst, 'reload schema';
