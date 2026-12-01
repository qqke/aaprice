-- Exercise the same named JSON argument as PostgREST. Keep all writes transactional.
begin;
do $$
declare
  admin_id uuid;
  quote jsonb;
begin
  if has_function_privilege('anon', 'public.admin_upsert_price(jsonb)', 'EXECUTE') then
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
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  begin
    perform public.admin_upsert_price(payload => quote);
  exception when raise_exception or insufficient_privilege then
    denied := true;
  end;
  if not denied then raise exception 'Non-admin write succeeded'; end if;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('aprice.check_admin'), 'role', 'authenticated')::text, true);
  saved := public.admin_upsert_price(payload => quote);
  edited := public.admin_upsert_price(payload => quote || jsonb_build_object('id', saved.id, 'price_yen', 456, 'is_member_price', true));
  if saved.id is null or saved.price_yen is distinct from 123 or edited.id is distinct from saved.id
    or edited.price_yen is distinct from 456 or edited.is_member_price is distinct from true then
    raise exception 'Admin price insert or update failed';
  end if;
end;
$$;
rollback;
