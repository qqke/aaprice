-- Remove only a reproducible timestamp. Do not apply when ingestion and event
-- times differ or when an installed function might need the old column.
do $migration$
declare
  t constant regclass := 'public.telemetry_events'::regclass;
  old_col smallint;
  blockers text;
begin
  perform set_config('lock_timeout','2s',true);
  lock table public.telemetry_events in access exclusive mode;
  select attnum into old_col from pg_attribute
    where attrelid=t and attname='created_at' and not attisdropped;
  if old_col is null then
    perform occurred_at from public.telemetry_events limit 0;
    return;
  end if;
  if (select count(*) from pg_attribute a
      join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
      where a.attrelid=t and a.attname in ('created_at','occurred_at')
        and a.atttypid='timestamptz'::regtype and a.atttypmod=-1
        and a.attnotnull and not a.attisdropped and a.attgenerated=''
        and pg_get_expr(d.adbin,d.adrelid)='now()') <> 2 then
    raise exception 'Timestamp types or defaults differ from expected schema';
  end if;
  if exists (select from public.telemetry_events where created_at is distinct from occurred_at) then
    raise exception 'Distinct event and ingestion times must be preserved';
  end if;
  if exists (select from pg_depend where refclassid='pg_class'::regclass
       and refobjid=t and refobjsubid=old_col and classid<>'pg_attrdef'::regclass)
     or exists (select from pg_trigger where tgrelid=t and not tgisinternal)
     or col_description(t,old_col) is not null
     or exists (select from pg_attribute where attrelid=t and attnum=old_col and attacl is not null) then
    raise exception 'Column dependencies or metadata require review';
  end if;
  select string_agg(proname, ', ') into blockers from pg_proc
    where prosrc ~* '\mtelemetry_events\M'
      and (prosrc ~* '\mcreated_at\M' or prosrc ~* '\mtelemetry_events\s+values\M');
  if blockers is not null then
    raise exception 'Check telemetry column references in %', blockers;
  end if;
  alter table public.telemetry_events drop column created_at restrict;
  perform occurred_at from public.telemetry_events limit 0;
  notify pgrst, 'reload schema';
end
$migration$;
