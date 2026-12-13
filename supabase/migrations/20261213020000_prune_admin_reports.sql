-- Abort the entire change if any settlement has been recorded.
do $$
begin
  perform set_config('lock_timeout','2s',true);
  if to_regclass('public.affiliate_report_snapshots') is not null then
    lock table public.affiliate_report_snapshots in access exclusive mode;
    if exists (select from public.affiliate_report_snapshots) then
      raise exception 'Settlement records exist; preserve reports';
    end if;
  end if;
  drop function if exists public.admin_fetch_affiliate_reports(jsonb),
    public.admin_upsert_affiliate_report(jsonb),
    public.admin_fetch_membership_readiness(jsonb),
    public.admin_fetch_commercial_candidates(jsonb),
    public.admin_fetch_commercial_validation(jsonb),
    public.admin_bulk_upsert_commercial_offers(jsonb),
    public.admin_fetch_telemetry_recent(jsonb) restrict;
  drop table if exists public.affiliate_report_snapshots restrict;
  notify pgrst, 'reload schema';
end $$;
