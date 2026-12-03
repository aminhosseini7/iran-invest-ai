begin;

create or replace function public.invest_export_workspace() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
begin
  return jsonb_build_object(
    'format','iran-invest-workspace-v1',
    'exportedAt',now(),
    'ledger',(select coalesce(jsonb_agg(jsonb_build_object(
      'id',l.id,'book',l.book,'assetId',l.asset_id,'kind',l.kind,'quantity',l.quantity::text,'price',l.price::text,
      'amount',l.amount::text,'fee',l.fee::text,'settled',l.settled,'reference',l.reference,'note',l.note,
      'occurredAt',l.occurred_at,'recordedAt',l.recorded_at
    ) order by l.seq),'[]'::jsonb) from invest_private.ledger l where l.user_id=caller),
    'assumptions',(select to_jsonb(a)-'user_id' from invest_private.assumptions a where a.user_id=caller),
    'imports',(select coalesce(jsonb_agg(jsonb_build_object(
      'id',i.id,'seq',i.seq::text,'assetId',i.asset_id,'sourceTitle',i.source_title,'sourceUrl',i.source_url,
      'basis',i.basis,'inputCurrency',i.input_currency,'importedAt',i.imported_at,
      'bars',(select coalesce(jsonb_agg(jsonb_build_object(
        'day',b.day,'close',b.close::text,'open',b.open::text,'low',b.low::text,'high',b.high::text,
        'volume',b.volume::text,'openedAt',b.opened_at,'availableAt',b.available_at,'status',b.trade_status
      ) order by b.day),'[]'::jsonb) from invest_private.bars b where b.import_seq=i.seq and b.user_id=caller)
    ) order by i.seq),'[]'::jsonb) from invest_private.imports i where i.user_id=caller),
    'signals',(select coalesce(jsonb_agg((to_jsonb(g)-'user_id'-'price'-'quantity') ||
      jsonb_build_object('price',g.price::text,'quantity',g.quantity::text) order by g.issued_at),'[]'::jsonb)
      from invest_private.signals g where g.user_id=caller),
    'decisions',(select coalesce(jsonb_agg(to_jsonb(d)-'user_id' order by d.seq),'[]'::jsonb)
      from invest_private.signal_events d where d.user_id=caller),
    'execution',(select coalesce(jsonb_agg((to_jsonb(e)-'user_id'-'price'-'bar_import') ||
      jsonb_build_object('price',e.price::text,'bar_import',e.bar_import::text) order by e.evaluated_at),'[]'::jsonb)
      from invest_private.signal_execution e where e.user_id=caller),
    'outcomes',(select coalesce(jsonb_agg((to_jsonb(o)-'user_id'-'result_pct'-'gross_pct'-'close_price'-'bar_import') ||
      jsonb_build_object('result_pct',o.result_pct::text,'gross_pct',o.gross_pct::text,'close_price',o.close_price::text,
        'bar_import',o.bar_import::text) order by o.evaluated_at,o.sessions),'[]'::jsonb)
      from invest_private.signal_outcomes o where o.user_id=caller),
    'fills',(select coalesce(jsonb_agg(to_jsonb(f)-'user_id' order by f.linked_at),'[]'::jsonb)
      from invest_private.signal_fills f where f.user_id=caller),
    'news',(select coalesce(jsonb_agg(to_jsonb(n)-'user_id' order by n.published_at),'[]'::jsonb)
      from invest_private.news n where n.user_id=caller),
    'fundamentals',(select coalesce(jsonb_agg((to_jsonb(fr)-'user_id'-'eps'-'book_per_share'-'nav'-'annual_return_pct') ||
      jsonb_build_object('eps',fr.eps::text,'book_per_share',fr.book_per_share::text,'nav',fr.nav::text,
      'annual_return_pct',fr.annual_return_pct::text) order by fr.seq),'[]'::jsonb)
      from invest_private.fundamental_reports fr where fr.user_id=caller)
  );
end
$$;

revoke execute on function public.invest_export_workspace() from public,anon,authenticated,service_role;
grant execute on function public.invest_export_workspace() to authenticated;

commit;
