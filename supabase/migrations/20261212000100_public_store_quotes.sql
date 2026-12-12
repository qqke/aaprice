-- Same visibility window as the public preview. Never return contributor or receipt fields.
create or replace function public.public_store_quotes(payload jsonb)
returns setof jsonb language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  with latest as (
    select distinct on (p.store_id) p.store_id, p.price_yen, p.collected_at
    from public.prices p
    where p.product_id = nullif(trim(payload->>'product_id'), '')
      and p.price_yen > 0 and p.is_member_price is not true
      and p.collected_at between now() - interval '30 days' and now()
    order by p.store_id, p.collected_at desc, p.id desc
  )
  select jsonb_build_object('store_id', q.store_id, 'price_yen', q.price_yen,
    'collected_at', q.collected_at, 'stores', jsonb_build_object(
      'name', s.name, 'chain_name', s.chain_name, 'pref', s.pref, 'city', s.city,
      'address', s.address, 'lat', s.lat, 'lng', s.lng))
  from latest q join public.stores s on s.id = q.store_id
  order by q.price_yen, q.collected_at desc limit 120
$$;
revoke all on function public.public_store_quotes(jsonb) from public;
grant execute on function public.public_store_quotes(jsonb) to anon, authenticated;
notify pgrst, 'reload schema';
