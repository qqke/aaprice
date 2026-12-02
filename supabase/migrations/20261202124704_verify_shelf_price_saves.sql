-- The public discovery index excludes member prices. The admin feed shows all quotes.
create index if not exists prices_recent_admin_idx on public.prices (collected_at desc, id desc);

create or replace function public.admin_save_unlisted_shelf_price(payload jsonb)
returns public.prices
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare
  code text := payload->>'barcode';
  gtin text := public.catalog_gtin(code);
  product_id_value text;
  pending_id uuid;
begin
  perform public.require_admin_user();
  if nullif(payload->>'id', '') is null then raise exception '报价缺少重试编号'; end if;
  if gtin is null or gtin = repeat('0', 14) or (
    select sum(substr(gtin, n, 1)::integer * case when n % 2 = 1 then 3 else 1 end) % 10
    from generate_series(1, 14) as positions(n)
  ) <> 0 then raise exception '新商品条码校验失败，请核对包装上的完整条码。'; end if;

  -- Share the same product lock and identity rules as public.register_scanned_product.
  perform pg_advisory_xact_lock(hashtextextended('scanned-product:' || gtin, 0));
  product_id_value := public.resolve_catalog_product_id(code);
  if product_id_value is null then
    if exists (select from public.products p where public.catalog_gtin(p.barcode) = gtin) then
      raise exception '条码对应多个历史商品，请核对商品名和包装';
    end if;
    insert into public.products(id, barcode, name, catalog_source, needs_details)
      values (code, code, '待完善商品 · JAN ' || code, 'scan_stub', true)
      on conflict do nothing returning id into product_id_value;
    if product_id_value is null then
      product_id_value := public.resolve_catalog_product_id(code);
      if product_id_value is null then raise exception '商品编号冲突，请核对条码'; end if;
    else
      select s.id into pending_id from public.product_submissions s
        where s.barcode = code and s.review_status = 'pending' order by s.created_at limit 1 for update;
      if pending_id is null then
        insert into public.product_submissions(user_id, barcode, name, promoted_product_id)
          values (auth.uid(), code, '待完善商品 · JAN ' || code, product_id_value);
      else
        update public.product_submissions set promoted_product_id = product_id_value where id = pending_id;
      end if;
    end if;
  end if;
  return public.admin_upsert_price(payload || jsonb_build_object('product_id', product_id_value,
    'source', 'manual', 'note', '价签快速录入'));
end;
$$;

revoke all on function public.admin_save_unlisted_shelf_price(jsonb) from public, anon;
grant execute on function public.admin_save_unlisted_shelf_price(jsonb) to authenticated;
notify pgrst, 'reload schema';
