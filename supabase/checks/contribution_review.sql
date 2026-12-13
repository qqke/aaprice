-- Synthetic accounts and prices exist only inside this rolled-back transaction; no mail is sent.
begin;
set local statement_timeout = '15s';
do $$
declare
  contributor uuid := gen_random_uuid();
  other_user uuid := gen_random_uuid();
  admin_user uuid;
  third_user uuid := gen_random_uuid();
  tester uuid;
  product text;
  store text;
  submission public.user_price_logs;
  rejected public.user_price_logs;
  personal uuid;
  changed integer;
begin
  select id into admin_user from public.profiles where role = 'admin' limit 1;
  select p.id into product from public.products p where not exists (select 1 from public.user_price_logs l where l.product_id=p.id) limit 1;
  select id into store from public.stores where id <> 'sundrug-00000' and id !~* '-online$' limit 1;
  if admin_user is null or product is null or store is null then raise exception 'Missing review test prerequisites'; end if;
  insert into auth.users(id, email) values (contributor, contributor::text || '@example.invalid'),
    (other_user, other_user::text || '@example.invalid');
  perform set_config('request.jwt.claim.sub', contributor::text, true);
  execute 'set local role authenticated';
  insert into public.user_price_logs(user_id, product_id, price_yen)
    values(contributor, product, 123) returning id into personal;
  begin
    insert into public.user_price_logs(user_id, product_id, store_id, price_yen, share_to_public, review_status)
      values(contributor, product, store, 123, true, 'pending');
    raise exception 'Owner forged public submission through table API';
  exception when insufficient_privilege then null;
  end;
  submission := public.submit_store_price(jsonb_build_object('product_id', product, 'store_id', store,
    'price_yen', 123, 'share_to_public', true));
  if submission.review_status <> 'pending' then raise exception 'Contribution must await review'; end if;
  rejected := public.submit_store_price(jsonb_build_object('product_id', product, 'store_id', store,
    'price_yen', 124, 'share_to_public', true));
  begin
    perform public.admin_review_price_submission(jsonb_build_object('id', submission.id, 'action', 'approve'));
    raise exception 'Contributor approved their own submission';
  exception when raise_exception then
    if sqlerrm <> 'admin privileges required' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub', other_user::text, true);
  if exists(select 1 from public.user_price_logs where id in (personal, submission.id)) then
    raise exception 'Other user read private contribution records';
  end if;
  perform set_config('request.jwt.claim.sub', admin_user::text, true);
  rejected := public.admin_review_price_submission(jsonb_build_object('id', rejected.id, 'action', 'reject'));
  if rejected.promoted_price_id is not null then raise exception 'Rejection published a price'; end if;
  begin
    perform public.admin_review_price_submission(jsonb_build_object('id', personal, 'action', 'approve'));
    raise exception 'Private record was approved';
  exception when raise_exception then
    if sqlerrm <> 'price submission is not pending' then raise; end if;
  end;
  submission := public.admin_review_price_submission(jsonb_build_object('id', submission.id, 'action', 'approve'));
  execute 'reset role';
  if submission.review_status <> 'approved' or not exists(select 1 from public.prices
    where id = submission.promoted_price_id and price_yen = 123 and source = 'community') then
    raise exception 'Approval must publish matching price';
  end if;
  execute 'set local role authenticated';
  begin
    perform public.admin_review_price_submission(jsonb_build_object('id', submission.id, 'action', 'approve'));
    raise exception 'Repeated approval was accepted';
  exception when raise_exception then
    if sqlerrm <> 'price submission is not pending' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub', contributor::text, true);
  update public.user_price_logs set review_status = 'pending' where id = submission.id;
  get diagnostics changed = row_count;
  if changed <> 0 then raise exception 'Contributor reopened reviewed record'; end if;
  begin
    update public.user_price_logs set share_to_public = true, review_status = 'pending' where id = personal;
    raise exception 'Owner converted private record to review queue directly';
  exception when insufficient_privilege then null;
  end;
  update public.user_price_logs set note = 'Private edit remains supported' where id = personal;
  get diagnostics changed = row_count;
  if changed <> 1 then raise exception 'Private edits broken'; end if;
  submission := public.submit_store_price(jsonb_build_object('product_id', product, 'store_id', store,
    'price_yen', 123, 'share_to_public', true));
  if submission.review_status <> 'approved' then raise exception 'Resubmission reopened approved record'; end if;
  execute 'reset role';
  insert into auth.users(id,email) values(third_user,third_user::text||'@example.invalid');
  foreach tester in array array[contributor, contributor, other_user, third_user] loop
    perform set_config('request.jwt.claim.sub',tester::text,true);
    execute 'set local role authenticated';
    submission := public.submit_store_price(jsonb_build_object('product_id', product, 'store_id', store,
      'price_yen', 125, 'share_to_public', true));
    execute 'reset role';
    if submission.review_status is distinct from (case when tester=third_user then 'approved' else 'pending' end) then
      raise exception 'Consensus requires three different public contributors';
    end if;
  end loop;
  if (select count(*) from public.prices where product_id=product and store_id=store and price_yen=125 and source='community_consensus') <> 1 then
    raise exception 'Expected one consensus price';
  end if;
end;
$$;
rollback;
