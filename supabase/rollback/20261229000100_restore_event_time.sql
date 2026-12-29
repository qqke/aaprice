-- Manual rollback for 20261229000100 only. Never overwrite an existing timestamp.
do $restore$
begin
  perform set_config('lock_timeout','2s',true);
  lock table public.telemetry_events in access exclusive mode;
  if exists (select from pg_attribute where attrelid='public.telemetry_events'::regclass
     and attname='created_at' and not attisdropped) then return; end if;
  alter table public.telemetry_events add column created_at timestamptz;
  update public.telemetry_events set created_at = occurred_at;
  alter table public.telemetry_events alter column created_at set default now(),
    alter column created_at set not null;
  notify pgrst, 'reload schema';
end
$restore$;
