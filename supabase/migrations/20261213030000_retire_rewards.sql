-- Keep the deployed review and reporting bodies, ownership and grants. The
-- original submission and consensus functions predate this repo. Fail closed
-- on a different definition instead of silently rewriting a newer function.
do $retire$
declare f record; s text; n int := 0;
begin
  perform set_config('lock_timeout','2s',true);
  lock table public.credit_ledger,public.price_tasks,public.search_usage_logs,public.price_reference_logs,public.app_settings in access exclusive mode;
  if exists(select from public.credit_ledger)
    or exists(select from public.price_tasks where status not in ('expired','skipped','open') or status is null)
    or (select count(*) from public.price_tasks)>100
    or (select count(*) from public.search_usage_logs)>9
    or (select count(*) from public.price_reference_logs)>12
    or exists(select from public.search_usage_logs where charged_points<>0)
    or exists(select from public.price_reference_logs where charged_points<>0)
    or (select count(*) from public.app_settings)>11
    or public.app_setting_int('consensus_window_days',0) is distinct from 30
    or public.app_setting_int('consensus_required_users',0) is distinct from 3
  then raise exception 'Usage or settings changed'; end if;
  for f in select proname, pg_get_functiondef(oid) as def from pg_proc where pronamespace='public'::regnamespace and (proname,md5(prosrc)) in (
    ('admin_fetch_telemetry_summary','ceeee18431fad20b54b890936c8f60cc'),
    ('admin_review_price_submission','9bfad404c75d2b59d1268ce59091830d'),
    ('submit_store_price','dce5a951f2c8cef450e47a41c81938a5'),
    ('try_promote_consensus_price','874a8bf22115372afe2d3e3a156a2981')) loop
    s := replace(f.def, 'greatest(1, public.app_setting_int(''consensus_window_days'', 30))','30');
    s := replace(s,'greatest(1, public.app_setting_int(''consensus_required_users'', 3))','3');
    s := regexp_replace(s,'reward integer[^;]*;|reward := [^;]*;|if reward > 0 then[^;]*;\s*end if;|update public\.price_tasks[^;]*;', '', 'g');
    s := regexp_replace(s,',\s*credit_summary as \([^;]*?\)\s*select jsonb_build_object', E'\n  select jsonb_build_object');
    s := replace(s,'cross join credit_summary','');
    s := regexp_replace(s,'(?n)^ +[^\n]*(tasks_claimed|tasks_submitted|tasks_approved|credits_issued|credits_spent)[^\n]*\n','','g');
    if s ~ 'price_tasks|credit_|app_setting|reward|tasks_|task_claim_' then raise exception 'Unresolved dependency in %',f.proname; end if;
    if f.proname='submit_store_price' then
      s := replace(s,'should_share :=', $body$
  perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(target_product_id,target_store_id,target_price_yen)::text, 0));
  should_share :=$body$);
      s := replace(s,'return result;', $body$
  if result.share_to_public and result.review_status='pending' then
    perform public.try_promote_consensus_price(target_product_id,target_store_id,target_price_yen);
    select * into strict result from public.user_price_logs l where l.id=result.id;
  end if;
  return result;$body$);
    end if;
    execute s;
    n := n+1;
  end loop;
  if n<>4 then raise exception 'Function definitions changed'; end if;
  drop function public.fetch_product_prices_page(jsonb),public.fetch_product_prices(jsonb),public.consume_price_reference(text),public.record_product_search(jsonb),public.fetch_credit_summary(),public.consume_credit(uuid,integer,text,text,uuid,text),public.credit_balance(uuid),public.admin_adjust_credits(jsonb),public.claim_random_price_task(jsonb),public.get_active_price_task(),public.skip_price_task(jsonb),public.refill_price_tasks(jsonb),public.admin_update_app_setting(jsonb),public.fetch_app_settings(),public.app_setting_int(text,integer) restrict;
  drop table public.credit_ledger,public.price_tasks,public.search_usage_logs,public.price_reference_logs,public.app_settings restrict;
  notify pgrst,'reload schema';
end $retire$;
