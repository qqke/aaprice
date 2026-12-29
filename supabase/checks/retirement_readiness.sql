-- Read-only inventory. Missing or unused-looking tables are not proof of safe removal.
-- Run with an authorized database role before considering either 20261213 retirement.
begin read only;
with targets(name) as (
  values ('credit_ledger'), ('price_tasks'), ('search_usage_logs'),
         ('price_reference_logs'), ('app_settings'), ('affiliate_report_snapshots')
), inventory as (
  select name, to_regclass(format('public.%I', name)) as relation from targets
)
select i.name, i.relation is not null as present, s.n_live_tup as estimated_rows,
       s.seq_scan, s.idx_scan, s.n_tup_ins, s.n_tup_upd, s.n_tup_del,
       (select stats_reset from pg_stat_database where datname = current_database()) as counters_since,
       array(select v.view_schema || '.' || v.view_name
             from information_schema.view_table_usage v
             where v.table_schema = 'public' and v.table_name = i.name) as views,
       array(select c.conrelid::regclass::text from pg_constraint c
             where c.contype = 'f' and c.confrelid = i.relation) as referencing_tables,
       array(select p.oid::regprocedure::text from pg_proc p
             where p.pronamespace = 'public'::regnamespace
               and p.prosrc ~* ('\m' || i.name || '\M')) as possible_functions
from inventory i left join pg_stat_user_tables s on s.relid = i.relation
order by i.name;
rollback;
