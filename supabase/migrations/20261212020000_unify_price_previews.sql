-- Keep installed clients working while maintaining only one preview query.
create or replace function public.fetch_public_product_price_preview(payload jsonb)
returns table(min_price_yen integer, store_count integer, latest_collected_at timestamptz)
language plpgsql stable security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  target text := nullif(btrim(payload->>'product_id'), '');
begin
  if target is null then raise exception 'product_id is required'; end if;
  return query
    select p.min_price_yen, p.store_count, p.latest_collected_at
    from public.fetch_public_catalog_price_previews(
      jsonb_build_object('product_ids', jsonb_build_array(target))
    ) p;
end;
$$;

-- Verify both entry points see identical results, without exporting any rows.
do $$
declare
  target text;
begin
  select product_id into target from public.prices where price_yen > 0 order by collected_at desc limit 1;
  if target is null then return; end if;
  if exists (
    select 1 from public.fetch_public_product_price_preview(jsonb_build_object('product_id', target)) a
    full join public.fetch_public_catalog_price_previews(jsonb_build_object('product_ids',jsonb_build_array(target))) b
    using (min_price_yen, store_count, latest_collected_at)
    where a.store_count is null or b.store_count is null
  ) then raise exception 'Preview mismatch'; end if;
end;
$$;
