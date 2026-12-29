-- Reconstruct the old constant and require exact original RPC bodies.
do $restore$
declare
  f record;
  body text;
  restored integer := 0;
begin
  perform set_config('lock_timeout','2s',true);
  alter table public.product_submissions add column tone text not null default 'sunset';
  for f in select oid,proname,pg_get_functiondef(oid) as def from pg_proc
    where pronamespace='public'::regnamespace and proname in ('submit_product_submission','admin_review_product_submission')
      and prosrc like '%/* default submission style */%'
  loop
    if f.proname='submit_product_submission' then
      body := replace(f.def,'category, description, image_url','category, tone, description, image_url');
      body := replace(body,'/* default submission style */',$old$coalesce(nullif(payload->>'tone', ''), 'sunset'),$old$);
    else
      body := replace(f.def,$new$'sunset'::text, /* default submission style */$new$,'target_submission.tone,');
    end if;
    execute body;
    if (select md5(prosrc) from pg_proc where oid=f.oid) not in
       ('e2616fcda8518933c9bd7a8cb81c12a6','8a2b5bc89bae161d63c6bb85bdaec801') then
      raise exception 'Function drift detected, rolling back';
    end if;
    restored := restored + 1;
  end loop;
  if restored <> 2 then raise exception 'Missing expected function'; end if;
  notify pgrst, 'reload schema';
end
$restore$;
