create or replace function public.admin_upsert_price(payload jsonb)
returns public.prices
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare
  saved public.prices;
  sampled timestamptz := coalesce(nullif(payload->>'collected_at', '')::timestamptz, now());
  day_start date := (sampled at time zone 'Asia/Tokyo')::date;
  member boolean := coalesce((payload->>'is_member_price')::boolean, false);
  quote_id uuid := nullif(payload->>'id', '')::uuid;
  current_quote public.prices;
begin
  perform public.require_admin_user();

  -- Explicit edits keep their ID. New manual entries and scanner retries share a Tokyo-day key.
  if coalesce(payload->>'source', 'manual') = 'manual'
     and (quote_id is null or coalesce((payload->>'daily')::boolean, false)) then
    perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
      payload->>'product_id', payload->>'store_id', member, day_start)::text, 0));
    select * into current_quote from public.prices
      where product_id = payload->>'product_id' and store_id = payload->>'store_id'
        and is_member_price = member and source = 'manual'
        and collected_at >= (day_start::timestamp at time zone 'Asia/Tokyo')
        and collected_at < ((day_start + 1)::timestamp at time zone 'Asia/Tokyo')
      order by collected_at desc, updated_at desc, id limit 1 for update;
    if current_quote.collected_at > sampled then
      raise exception 'A newer shelf price exists; review the latest observation before saving'
        using errcode = 'P0001', detail = current_quote.id::text;
    end if;
    quote_id := coalesce(current_quote.id, quote_id);
  end if;

  insert into public.prices
    (id, product_id, store_id, price_yen, is_member_price, source, note, collected_at)
  values (
    coalesce(quote_id, gen_random_uuid()),
    payload->>'product_id',
    payload->>'store_id',
    (payload->>'price_yen')::integer,
    member,
    coalesce(payload->>'source', 'manual'),
    coalesce(payload->>'note', ''),
    sampled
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
