begin isolation level repeatable read read only;
select json_build_array('stores',id,name,pref,city,address) from public.stores
where id<>'sundrug-00000' and coalesce(name,'') !~* 'オンライン|online';
select json_build_array('products',id,barcode,name,category,pack)
from public.products where not coalesce(needs_details,false)
order by last_seen_at desc nulls last, updated_at desc nulls last, id;
select json_build_array('prices', q.product_id,q.store_id,q.price_yen,
(q.collected_at at time zone 'Asia/Tokyo')::date)
from (
 select distinct on (product_id,store_id) product_id,store_id,price_yen,collected_at
 from public.prices where not coalesce(is_member_price,false) and collected_at is not null
 and price_yen between 1 and 1000000
 order by product_id,store_id,collected_at desc,id
) q order by q.collected_at desc;
commit;
