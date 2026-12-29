-- The app always submits the default presentation style. Keep products.tone
-- for existing product styles, and preserve the original review behavior.
do $lean$
declare
  f record;
  body text;
  changed integer := 0;
begin
  perform set_config('lock_timeout','2s',true);
  lock table public.product_submissions in access exclusive mode;
  if exists(select from public.product_submissions where tone is distinct from 'sunset') then
    raise exception 'Submission styles are no longer constant';
  end if;
  if not exists(select from information_schema.columns where table_schema='public'
    and table_name='product_submissions' and column_name='tone' and data_type='text'
    and is_nullable='NO' and column_default=$d$'sunset'::text$d$) then
    raise exception 'Submission schema changed';
  end if;
  for f in select oid,proname,pg_get_functiondef(oid) as def from pg_proc
    where pronamespace='public'::regnamespace and (proname,md5(prosrc)) in (
      ('submit_product_submission','e2616fcda8518933c9bd7a8cb81c12a6'),
      ('admin_review_product_submission','8a2b5bc89bae161d63c6bb85bdaec801'))
  loop
    if f.proname='submit_product_submission' then
      body := replace(f.def,'category, tone, description','category, description');
      body := replace(body, $old$coalesce(nullif(payload->>'tone', ''), 'sunset'),$old$, '/* default submission style */');
      if body like '%category, tone,%' or body like '%''tone''%' or body not like '%/* default submission style */%' then
        raise exception 'Unexpected submission function';
      end if;
    else
      body := replace(f.def,'target_submission.tone,',$new$'sunset'::text, /* default submission style */$new$);
      if body = f.def then raise exception 'Unexpected review function'; end if;
    end if;
    execute body;
    changed := changed + 1;
  end loop;
  if changed <> 2 or exists (select from pg_proc where pronamespace='public'::regnamespace
    and prosrc ~* '\mproduct_submissions\M' and prosrc ~* '\mtone\M' and proname <> 'admin_review_product_submission') then
    raise exception 'Recheck submission function dependencies';
  end if;
  alter table public.product_submissions drop column tone restrict;
  notify pgrst, 'reload schema';
end
$lean$;
