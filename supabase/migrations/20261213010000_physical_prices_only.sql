-- Production retirement was performed separately with a verified source/store
-- allowlist and row counts. Never repeat a bulk delete on another database.
set local lock_timeout = '2s';
do $$
begin
  if not exists (select from pg_constraint where conrelid='public.prices'::regclass
                 and conname='prices_physical_only') then
    alter table public.prices add constraint prices_physical_only
      check (source is distinct from 'crawler' and store_id <> 'sundrug-00000'
             and store_id !~* '-online$');
  end if;
end $$;
alter table public.prices validate constraint prices_physical_only;

-- Covered by prices_product_store_collected_idx and prices_recent_admin_idx.
drop index if exists public.prices_product_store_idx, public.prices_collected_idx restrict;
