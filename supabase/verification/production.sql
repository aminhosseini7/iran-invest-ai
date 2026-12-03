-- Verification only. Run after the upgrade in the Supabase SQL Editor.
select jsonb_build_object(
  'status','IRAN_INVEST_PRODUCTION_CHECK',
  'authorized_users',(select count(*) from invest_private.members),
  'ledger_rows',(select count(*) from invest_private.ledger),
  'market_rows',(select count(*) from invest_private.bars),
  'cron_enabled',exists(select 1 from cron.job where jobname='iran-invest-cloud-sync' and active),
  'endpoint_configured',exists(select 1 from invest_private.cloud_endpoint),
  'source_count',(select count(distinct source) from invest_private.source_state where last_success is not null),
  'operations_locked',
      not has_function_privilege('anon','public.invest_worker_claim(uuid)','execute')
      and not has_function_privilege('authenticated','public.invest_worker_claim(uuid)','execute')
      and not has_function_privilege('authenticated','public.invest_worker_finish(uuid,jsonb,text)','execute')
      and has_function_privilege('service_role','public.invest_worker_claim(uuid)','execute')
      and not has_function_privilege('anon','public.invest_export_workspace()','execute')
      and not has_schema_privilege('authenticated','invest_private','usage'),
  'last_run',(select jsonb_build_object('status',r.status,'region',r.results->'region',
      'queued_at',r.queued_at,'finished_at',r.finished_at,'result',r.results)
    from invest_private.sync_runs r order by r.queued_at desc limit 1)
) as result;
