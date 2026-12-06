-- Exercise the same named JSON argument as PostgREST. Keep all writes transactional.
begin;
do $$
declare
  admin_id uuid;
  quote jsonb;
begin
  if has_function_privilege('anon', 'public.admin_upsert_price(jsonb)', 'EXECUTE')
    or has_function_privilege('anon', 'public.admin_save_unlisted_shelf_price(jsonb)', 'EXECUTE') then
    raise exception 'Anonymous users can execute admin_upsert_price';
  end if;
  select id into strict admin_id from public.profiles where role = 'admin' limit 1;
  select jsonb_build_object('id', '', 'product_id', p.id, 'store_id', s.id,
    'price_yen', 123, 'is_member_price', false, 'collected_at', now(),
    'source', 'manual', 'note', 'RPC rollback check') into strict quote
    from (select id from public.products limit 1) p cross join (select id from public.stores limit 1) s;
  perform set_config('aprice.check_admin', admin_id::text, true);
  perform set_config('aprice.check_quote', quote::text, true);
end;
$$;

set local role authenticated;
do $$
declare
  quote jsonb := current_setting('aprice.check_quote')::jsonb;
  saved public.prices;
  edited public.prices;
  denied boolean := false;
  code text;
  gtin_body text;
  shelf_payload jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  begin
    perform public.admin_upsert_price(payload => quote);
  exception when raise_exception or insufficient_privilege then
    denied := true;
  end;
  if not denied then raise exception 'Non-admin write succeeded'; end if;
  denied := false;
  begin
    perform public.admin_save_unlisted_shelf_price(payload => quote);
  exception when raise_exception or insufficient_privilege then
    if sqlerrm = '报价缺少重试编号' then raise exception 'Missing admin gate'; end if;
    denied := true;
  end;
  if not denied then raise exception 'Non-admin shelf write succeeded'; end if;

  denied := false;
  begin
    perform public.admin_recent_prices('{"limit":1}');
  exception when raise_exception or insufficient_privilege then
    denied := true;
  end;
  if not denied then raise exception 'Non-admin read recent admin quotes'; end if;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('aprice.check_admin'), 'role', 'authenticated')::text, true);
  saved := public.admin_upsert_price(payload => quote);
  edited := public.admin_upsert_price(payload => quote || jsonb_build_object('id', saved.id, 'price_yen', 456, 'is_member_price', true));
  if saved.id is null or saved.price_yen is distinct from 123 or edited.id is distinct from saved.id
    or edited.price_yen is distinct from 456 or edited.is_member_price is distinct from true then
    raise exception 'Admin price insert or update failed';
  end if;

  -- Tokyo midnight starts a fresh quote. A second scanner has its own retry ID.
  quote := quote || jsonb_build_object('daily', true, 'collected_at', '2026-01-12T14:59:00Z');
  saved := public.admin_upsert_price(quote);
  edited := public.admin_upsert_price(quote || jsonb_build_object('id', gen_random_uuid(), 'price_yen', 234));
  if edited.id <> saved.id or edited.price_yen <> 234 then raise exception 'Daily overwrite failed'; end if;
  begin
    perform public.admin_upsert_price(quote || '{"collected_at":"2026-01-12T14:58:00Z"}'::jsonb);
    raise exception 'Older observation replaced a newer quote';
  exception when raise_exception then
    if sqlerrm not like 'A newer shelf price exists%' then raise; end if;
  end;
  edited := public.admin_upsert_price(quote || '{"is_member_price":true}'::jsonb);
  if edited.id = saved.id then raise exception 'Member quote replaced ordinary quote'; end if;
  edited := public.admin_upsert_price(quote || '{"collected_at":"2026-01-12T15:00:00Z"}'::jsonb);
  if edited.id = saved.id then raise exception 'Tokyo midnight reused yesterday''s quote'; end if;

  -- Use an unlisted valid JAN, then read back the actual quote and retry its ID.
  loop
    gtin_body := '29' || lpad(floor(random() * 10000000000)::bigint::text, 10, '0');
    select gtin_body || ((10 - sum(substr(gtin_body, n, 1)::int * case when n % 2 = 0 then 3 else 1 end) % 10) % 10)::text
      into code from generate_series(1, 12) as digits(n);
    exit when public.resolve_catalog_product_id(code) is null and not exists (select from public.products where id = code);
  end loop;
  shelf_payload := (quote - 'product_id') || jsonb_build_object('id', gen_random_uuid(), 'barcode', code);
  begin
    perform public.admin_save_unlisted_shelf_price(shelf_payload || '{"price_yen":null}'::jsonb);
    raise exception 'Missing price was accepted';
  exception when not_null_violation then null;
  end;
  if exists (select from public.products where id = code) then raise exception 'Orphan shelf product'; end if;
  -- Make the rollback quote deterministically recent for the bounded feed check.
  shelf_payload := shelf_payload || jsonb_build_object('collected_at',
    greatest(now(), (public.admin_recent_prices('{"limit":1}')->0->>'collected_at')::timestamptz) + interval '1 second');
  saved := public.admin_save_unlisted_shelf_price(shelf_payload);
  perform set_config('aprice.check_shelf_id', saved.id::text, true);
  edited := public.admin_save_unlisted_shelf_price(shelf_payload || '{"price_yen":456}'::jsonb);
  if saved.id is distinct from (shelf_payload->>'id')::uuid or edited.id is distinct from saved.id
    or not exists (select from public.prices where id = saved.id and product_id = code and price_yen = 456
      and store_id = quote->>'store_id' and note = '价签快速录入')
    or not exists (select from public.products where id = code and needs_details)
    or (select count(*) from public.product_submissions where promoted_product_id = code) <> 1 then
    raise exception 'Unlisted shelf price or retry did not persist correctly';
  end if;
end;
$$;

-- Exercise the complete list request as an authenticated administrator under an API-sized timeout.
set local statement_timeout = '4s';
do $$
declare
  feed jsonb := public.admin_recent_prices('{"limit":100}');
begin
  if jsonb_array_length(feed) not between 1 and 100 or not exists (
    select from jsonb_array_elements(feed) q
    where q->>'id' = current_setting('aprice.check_shelf_id') and q->>'note' = '价签快速录入'
      and q->>'price_yen' = '456' and q->'products'->>'id' = q->>'product_id'
      and q->'stores'->>'id' = q->>'store_id'
  ) then raise exception 'Saved shelf quote missing from recent admin feed'; end if;
end;
$$;
rollback;
