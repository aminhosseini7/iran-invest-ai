begin;

create function public.invest_check_paper(p_asset text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := invest_private.actor();
  asset invest_private.assets%rowtype;
  config invest_private.assumptions%rowtype;
  portfolio jsonb;
  series jsonb;
  samples jsonb;
  last_bar jsonb;
  current_day date;
  sample_count integer;
  recent boolean;
  fast numeric;
  slow numeric;
  prior_fast numeric;
  prior_slow numeric;
  side_value text;
  closing_price numeric;
  size_value numeric;
  cash numeric;
  capital_basis numeric;
  symbol_basis numeric;
  purchase_limit numeric;
  recent_id uuid;
begin
  select * into asset from invest_private.assets where id=p_asset and paper_tradeable;
  if not found then return jsonb_build_object('status','reference'); end if;
  perform pg_advisory_xact_lock(hashtextextended(caller::text||':paper',0));
  select * into config from invest_private.assumptions where user_id=caller;
  if not found then return jsonb_build_object('status','assumptions'); end if;

  series := invest_private.history(caller,p_asset);
  if series is null or series->>'basis'<>'raw' then return jsonb_build_object('status','no_data'); end if;
  last_bar := series->'bars'->-1;
  current_day := (last_bar->>'day')::date;
  if current_day is null or current_day < ((now() at time zone 'Asia/Tehran')::date-1)
    then return jsonb_build_object('status','old'); end if;

  select jsonb_agg(b.bar order by b.pos),count(*),
    bool_and(b.bar->>'status'='open' and (b.bar->>'availableAt')::timestamptz<=now()
      and b.bar->>'availableAt' is not null and b.bar->>'openedAt' is not null
      and b.bar->>'open' is not null and coalesce((b.bar->>'volume')::numeric,0)>0),
    avg((b.bar->>'close')::numeric) filter(where b.pos>n.count-20),
    avg((b.bar->>'close')::numeric) filter(where b.pos>n.count-50),
    avg((b.bar->>'close')::numeric) filter(where b.pos between n.count-20 and n.count-1),
    avg((b.bar->>'close')::numeric) filter(where b.pos between n.count-50 and n.count-1)
  into samples,sample_count,recent,fast,slow,prior_fast,prior_slow
  from jsonb_array_elements(series->'bars') with ordinality as b(bar,pos),
       (select jsonb_array_length(series->'bars') as count) n
  where b.pos>n.count-51;

  if sample_count<51 or not coalesce(recent,false) then return jsonb_build_object('status','quality'); end if;
  if prior_fast<=prior_slow and fast>slow then side_value:='buy';
  elsif prior_fast>=prior_slow and fast<slow then side_value:='sell';
  else return jsonb_build_object('status','no_cross'); end if;

  select id into recent_id from invest_private.signals where user_id=caller and asset_id=p_asset and
    (expires_at>now() or (market_day=current_day and strategy='sma20-50-next-open-v1'))
    limit 1;
  if found then return jsonb_build_object('status','existing','id',recent_id); end if;

  portfolio := invest_private.portfolio(caller,'paper',false);
  closing_price := (last_bar->>'close')::numeric;
  cash := (portfolio->>'cash')::numeric;
  select cash+coalesce(sum((p.value->>'basis')::numeric),0) into capital_basis
    from jsonb_each(portfolio->'positions') p;
  symbol_basis := coalesce((portfolio->'positions'->p_asset->>'basis')::numeric,0);
  if side_value='buy' then
    purchase_limit := least(cash-capital_basis*config.reserve_bps/10000,capital_basis*config.allocation_bps/10000-symbol_basis);
    size_value := floor(purchase_limit / (closing_price*(1+config.impact_bps::numeric/10000)*(1+config.fee_bps::numeric/10000)) / asset.lot)*asset.lot;
  else
    size_value := coalesce((portfolio->'positions'->p_asset->>'quantity')::numeric,0);
  end if;
  size_value := least(size_value,floor((last_bar->>'volume')::numeric*0.01/asset.lot)*asset.lot);
  if size_value<=0 then return jsonb_build_object('status','budget'); end if;

  insert into invest_private.signals(user_id,asset_id,side,quantity,price,market_day,expires_at,strategy,source_title,source_url,fee_bps,impact_bps,evidence)
  values(caller,p_asset,side_value,size_value,closing_price,current_day,now()+interval '24 hours','sma20-50-next-open-v1',
    series->>'sourceTitle',series->>'sourceUrl',config.fee_bps,config.impact_bps,
    jsonb_build_object('candles',samples,'fast',fast,'slow',slow,'priorFast',prior_fast,'priorSlow',prior_slow,
      'cash',cash,'allocatedBasis',symbol_basis,'allocationBps',config.allocation_bps,'reserveBps',config.reserve_bps))
  returning id into recent_id;
  return jsonb_build_object('status','issued','id',recent_id);
end
$$;

create function public.invest_decide(p_id uuid,p_decision text) returns void
language plpgsql security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
        previous_decision text;
begin
  if p_decision is null or p_decision not in ('accepted','rejected') then raise exception 'INVALID_DECISION'; end if;
  perform 1 from invest_private.signals where id=p_id and user_id=caller and expires_at>now() for update;
  if not found then raise exception 'SIGNAL_UNAVAILABLE'; end if;
  select decision into previous_decision from invest_private.signal_events where user_id=caller and signal_id=p_id order by seq desc limit 1;
  if previous_decision is distinct from p_decision then
    insert into invest_private.signal_events(user_id,signal_id,decision) values(caller,p_id,p_decision);
  end if;
end
$$;

revoke execute on function public.invest_check_paper(text),public.invest_decide(uuid,text) from public,anon,authenticated;
grant execute on function public.invest_check_paper(text),public.invest_decide(uuid,text) to authenticated;

commit;
