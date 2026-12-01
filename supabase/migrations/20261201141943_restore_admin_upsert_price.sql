create or replace function public.admin_upsert_price(payload jsonb)
returns public.prices
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare
  saved public.prices;
begin
  perform public.require_admin_user();

  insert into public.prices
    (id, product_id, store_id, price_yen, is_member_price, source, note, collected_at)
  values (
    coalesce(nullif(payload->>'id', '')::uuid, gen_random_uuid()),
    payload->>'product_id',
    payload->>'store_id',
    (payload->>'price_yen')::integer,
    coalesce((payload->>'is_member_price')::boolean, false),
    coalesce(payload->>'source', 'manual'),
    coalesce(payload->>'note', ''),
    coalesce(nullif(payload->>'collected_at', '')::timestamptz, now())
  )
  on conflict (id) do update set
    product_id = excluded.product_id,
    store_id = excluded.store_id,
    price_yen = excluded.price_yen,
    is_member_price = excluded.is_member_price,
    source = excluded.source,
    note = excluded.note,
    collected_at = excluded.collected_at,
    updated_at = now()
  returning * into saved;
  return saved;
end;
$$;

revoke all on function public.admin_upsert_price(jsonb) from public, anon;
grant execute on function public.admin_upsert_price(jsonb) to authenticated;
notify pgrst, 'reload schema';
