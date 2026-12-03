begin;

create or replace function invest_private.import_market(
  caller uuid, p_id uuid, p_asset text, p_title text, p_url text, p_basis text, p_currency text, p_rows jsonb
) returns integer
language plpgsql set search_path = ''
as $$
declare
  new_seq bigint;
  asset_currency text;
  row_data jsonb;
  day_value date;
  close_value numeric;
  open_value numeric;
  low_value numeric;
  high_value numeric;
  opened_time timestamptz;
  available_time timestamptz;
  tehran_today date := (now() at time zone 'Asia/Tehran')::date;
  signed_value boolean;
  status_value text;
begin
  select currency into asset_currency from invest_private.assets where id=p_asset;
  if p_id is null or asset_currency is null or p_currency is null
      or (asset_currency<>p_currency and not (asset_currency='IRR' and p_currency='IRT'))
      or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 2000 then
    raise exception 'INVALID_IMPORT';
  end if;
  signed_value := asset_currency='PCT';

  insert into invest_private.imports(id,user_id,asset_id,source_title,source_url,basis,input_currency)
    values(p_id,caller,p_asset,trim(p_title),p_url,p_basis,p_currency)
    on conflict (user_id,id) do nothing returning seq into new_seq;
  if new_seq is null then
    return (select count(*)::integer from invest_private.bars b where b.import_seq =
      (select seq from invest_private.imports i where i.user_id=caller and i.id=p_id));
  end if;

  for row_data in select value from jsonb_array_elements(p_rows) loop
    day_value := (row_data->>'day')::date;
    close_value := invest_private.number(row_data->>'close',6,signed_value);
    open_value := invest_private.number(row_data->>'open',6,signed_value);
    low_value := invest_private.number(row_data->>'low',6,signed_value);
    high_value := invest_private.number(row_data->>'high',6,signed_value);
    opened_time := (row_data->>'openedAt')::timestamptz;
    available_time := (row_data->>'availableAt')::timestamptz;
    status_value := coalesce(row_data->>'status','unknown');
    if day_value is null or day_value not between '1900-01-01'::date and tehran_today
        or close_value is null or (not signed_value and least(close_value,open_value,low_value,high_value)<=0)
        or (opened_time is not null and (opened_time>now() or (opened_time at time zone 'Asia/Tehran')::date<>day_value))
        or (available_time is not null and (available_time>now() or (available_time at time zone 'Asia/Tehran')::date<day_value)) then
      raise exception 'INVALID_MARKET_ROW';
    end if;
    insert into invest_private.bars(import_seq,user_id,day,close,open,low,high,volume,opened_at,available_at,trade_status)
    values(new_seq,caller,day_value,close_value,open_value,low_value,high_value,invest_private.number(row_data->>'volume',6),opened_time,available_time,status_value);
  end loop;
  return jsonb_array_length(p_rows);
end
$$;

create or replace function public.invest_import(
  p_id uuid,p_asset text,p_title text,p_url text,p_basis text,p_currency text,p_rows jsonb
) returns integer
language sql security definer set search_path = ''
as $$
  select invest_private.import_market(invest_private.actor(),p_id,p_asset,p_title,p_url,p_basis,p_currency,p_rows)
$$;

create or replace function invest_private.check_paper(caller uuid,p_asset text) returns jsonb
language plpgsql set search_path = ''
as $$
declare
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
  perform pg_advisory_xact_lock(hashtextextended(caller::text||':invest-policy',0));
  if exists(select 1 from invest_private.cloud_settings c where c.user_id=caller and c.paused) then
    return jsonb_build_object('status','paused');
  end if;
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

create or replace function public.invest_check_paper(p_asset text) returns jsonb
language sql security definer set search_path = ''
as $$ select invest_private.check_paper(invest_private.actor(),p_asset) $$;

create table if not exists invest_private.signal_execution (
  user_id uuid not null,
  signal_id uuid not null,
  status text not null check (status in ('modeled','not_executable')),
  reason text not null check (reason in ('observed_open','late','halted','out_of_range','volume_limit')),
  day date not null,
  price numeric,
  opened_at timestamptz,
  bar_import bigint not null references invest_private.imports(seq),
  evaluated_at timestamptz not null default now(),
  primary key(user_id,signal_id),
  foreign key(user_id,signal_id) references invest_private.signals(user_id,id) on delete cascade,
  check ((status='modeled' and price>0) or (status='not_executable' and price is null))
);

create table if not exists invest_private.signal_outcomes (
  user_id uuid not null,
  signal_id uuid not null,
  sessions integer not null check (sessions in (1,3,5,20,60,120,240)),
  market_day date not null,
  result_pct numeric(24,6) not null,
  gross_pct numeric(24,6) not null,
  close_price numeric(24,6) not null,
  bar_import bigint not null references invest_private.imports(seq),
  evaluated_at timestamptz not null default now(),
  primary key(user_id,signal_id,sessions),
  foreign key(user_id,signal_id) references invest_private.signal_execution(user_id,signal_id) on delete cascade
);

create table if not exists invest_private.signal_fills (
  user_id uuid not null,
  signal_id uuid not null,
  ledger_id uuid not null,
  linked_at timestamptz not null default now(),
  primary key(user_id,ledger_id),
  foreign key(user_id,signal_id) references invest_private.signals(user_id,id) on delete cascade,
  foreign key(user_id,ledger_id) references invest_private.ledger(user_id,id) on delete cascade
);
create index if not exists signal_fills_by_signal on invest_private.signal_fills(user_id,signal_id);

create table if not exists invest_private.evaluation_queue (
  user_id uuid not null,
  signal_id uuid not null,
  checked_at timestamptz not null default now(),
  primary key(user_id,signal_id),
  foreign key(user_id,signal_id) references invest_private.signals(user_id,id) on delete cascade
);

do $$
declare table_name text;
begin
  foreach table_name in array array['signal_execution','signal_outcomes','signal_fills','evaluation_queue'] loop
    execute format('alter table invest_private.%I enable row level security',table_name);
    execute format('revoke all on invest_private.%I from public,anon,authenticated,service_role',table_name);
  end loop;
end
$$;

create or replace function invest_private.refresh_evaluations(owner_id uuid) returns integer
language plpgsql set search_path = ''
as $$
declare signal invest_private.signals%rowtype;
        execution invest_private.signal_execution%rowtype;
        session_bar invest_private.bars%rowtype;
        source_currency text;
        reason text;
        assumed_fill numeric;
        fee numeric;
        impact numeric;
        net_result numeric;
        gross_result numeric;
        inserted integer;
        complete_count integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text||':outcomes',0));
  for signal in select g.* from invest_private.signals g
    left join invest_private.signal_execution e on e.user_id=g.user_id and e.signal_id=g.id
    left join invest_private.evaluation_queue q on q.user_id=g.user_id and q.signal_id=g.id
    where g.user_id=owner_id and g.strategy='sma20-50-next-open-v1'
      and (e.signal_id is null or (e.status='modeled' and not exists(
        select 1 from invest_private.signal_outcomes o where o.user_id=owner_id and o.signal_id=g.id and o.sessions=240)))
      and exists(select 1 from invest_private.imports i join invest_private.bars b on b.import_seq=i.seq
        where i.user_id=owner_id and i.asset_id=g.asset_id and i.source_url=g.source_url and i.basis='raw' and b.day>g.market_day)
    order by q.checked_at nulls first,g.issued_at,g.id limit 200
  loop
    insert into invest_private.evaluation_queue(user_id,signal_id) values(owner_id,signal.id)
      on conflict (user_id,signal_id) do update set checked_at=clock_timestamp();
    select i.input_currency into source_currency from invest_private.imports i
      where i.user_id=owner_id and i.asset_id=signal.asset_id and i.source_url=signal.source_url and i.basis='raw'
        and i.imported_at<=signal.issued_at order by i.seq desc limit 1;
    if not found then continue; end if;
    fee := signal.fee_bps::numeric/10000;
    impact := signal.impact_bps::numeric/10000;
    select * into execution from invest_private.signal_execution e where e.user_id=owner_id and e.signal_id=signal.id;
    if not found then
      select b.* into session_bar from invest_private.bars b join invest_private.imports i
        on i.seq=b.import_seq and i.user_id=b.user_id
      where i.user_id=owner_id and i.asset_id=signal.asset_id and i.source_url=signal.source_url
        and i.basis='raw' and i.input_currency=source_currency and b.day>signal.market_day
      order by b.day,b.import_seq desc limit 1;
      if not found or session_bar.available_at is null or session_bar.available_at>now() then continue; end if;

      reason := null;
      assumed_fill := null;
      if session_bar.trade_status='halted' then reason := 'halted';
      elsif session_bar.trade_status='open' and session_bar.opened_at is not null and session_bar.open is not null
        and session_bar.volume is not null then
        assumed_fill := session_bar.open*(1+case signal.side when 'buy' then impact else -impact end);
        reason := case
          when session_bar.opened_at<=signal.issued_at or session_bar.opened_at>signal.expires_at then 'late'
          when signal.quantity>session_bar.volume*0.01 then 'volume_limit'
          when assumed_fill<session_bar.low or assumed_fill>session_bar.high then 'out_of_range'
          else 'observed_open' end;
      end if;
      if reason is null then continue; end if;
      insert into invest_private.signal_execution(user_id,signal_id,status,reason,day,price,opened_at,bar_import)
      values(owner_id,signal.id,case when reason='observed_open' then 'modeled' else 'not_executable' end,reason,
        session_bar.day,case when reason='observed_open' then assumed_fill end,session_bar.opened_at,session_bar.import_seq)
      returning * into execution;
    end if;
    if execution.status<>'modeled' then continue; end if;

    -- An incomplete published session blocks later horizons. An observed halt adds zero trading sessions.
    with latest_by_day as (
      select distinct on (b.day) b.*
      from invest_private.bars b join invest_private.imports i on i.seq=b.import_seq and i.user_id=b.user_id
      where i.user_id=owner_id and i.asset_id=signal.asset_id and i.source_url=signal.source_url
        and i.basis='raw' and i.input_currency=source_currency and b.day>=execution.day
      order by b.day,b.import_seq desc
    ), dated as (
      select day,close,import_seq,trade_status,
        min(day) filter(where trade_status='unknown' or available_at is null or available_at>now()) over () as unknown_day
      from latest_by_day
    ), ranked as (
      select day,close,import_seq,row_number() over(order by day) sessions
      from dated where trade_status='open' and (unknown_day is null or day<unknown_day)
    ), marks as (
      select r.*, r.close*(1-impact)*(1-fee) as exit_sale from ranked r where r.sessions in (1,3,5,20,60,120,240)
    )
    insert into invest_private.signal_outcomes(user_id,signal_id,sessions,market_day,close_price,bar_import,result_pct,gross_pct)
      select owner_id,signal.id,m.sessions,m.day,m.close,m.import_seq,
        round(100*case when signal.side='buy' then m.exit_sale/(execution.price*(1+fee))-1
          else (execution.price*(1-fee)-m.exit_sale)/(execution.price*(1-fee)) end,6),
        round(100*case when signal.side='buy' then m.close/execution.price-1 else 1-m.close/execution.price end,6)
      from marks m
      on conflict (user_id,signal_id,sessions) do nothing;
    get diagnostics inserted=row_count;
    complete_count := complete_count+inserted;
  end loop;
  return complete_count;
end
$$;

create or replace function public.invest_refresh_evaluations() returns integer
language sql security definer set search_path = ''
as $$ select invest_private.refresh_evaluations(invest_private.actor()) $$;

create or replace function public.invest_record_signal_fill(
  p_id uuid,p_signal uuid,p_book text,p_at timestamptz,p_quantity text,p_price text,p_fee text,p_settled boolean,p_note text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
        proposal invest_private.signals%rowtype;
begin
  select * into proposal from invest_private.signals s where s.user_id=caller and s.id=p_signal;
  if not found or p_at is null or p_at<proposal.issued_at then raise exception 'INVALID_SIGNAL_FILL'; end if;
  if exists(select 1 from invest_private.signal_fills f where f.user_id=caller and f.ledger_id=p_id and f.signal_id<>p_signal) then
    raise exception 'REQUEST_CONFLICT';
  end if;
  perform public.invest_record(p_id,p_book,proposal.side,p_at,proposal.asset_id,p_quantity,p_price,null,p_fee,p_settled,null,p_note);
  insert into invest_private.signal_fills(user_id,signal_id,ledger_id) values(caller,p_signal,p_id)
    on conflict (user_id,ledger_id) do nothing;
  if not exists(select 1 from invest_private.signal_fills f where f.user_id=caller and f.ledger_id=p_id and f.signal_id=p_signal) then
    raise exception 'REQUEST_CONFLICT';
  end if;
  return p_id;
end
$$;

create or replace function public.invest_signal_report(p_signal uuid default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
begin
  if p_signal is not null and not exists(select 1 from invest_private.signals where user_id=caller and id=p_signal) then
    raise exception 'SIGNAL_UNAVAILABLE' using errcode='42501';
  end if;
  return jsonb_build_object(
    'count',(select count(*) from invest_private.signals where user_id=caller),
    'modeled',(select count(*) from invest_private.signal_execution where user_id=caller and status='modeled'),
    'blocked',(select count(*) from invest_private.signal_execution where user_id=caller and status='not_executable'),
    'horizons',(select coalesce(jsonb_agg(item order by sessions),'[]'::jsonb) from (
      select o.sessions,jsonb_build_object('sessions',o.sessions,'count',count(*),
        'positive',count(*) filter(where o.result_pct>0),'mean',round(avg(o.result_pct),4)::text) item
      from invest_private.signal_outcomes o where o.user_id=caller group by o.sessions
    ) grouped),
    'signal',case when p_signal is not null then jsonb_build_object(
      'execution',(select jsonb_build_object('status',e.status,'reason',e.reason,'day',e.day,
        'fill',e.price::text,'openedAt',e.opened_at,'evaluatedAt',e.evaluated_at)
        from invest_private.signal_execution e where e.user_id=caller and e.signal_id=p_signal),
      'outcomes',(select coalesce(jsonb_agg(jsonb_build_object('sessions',o.sessions,'day',o.market_day,
        'result',o.result_pct::text,'gross',o.gross_pct::text,'close',o.close_price::text,'evaluatedAt',o.evaluated_at)
        order by o.sessions),'[]'::jsonb) from invest_private.signal_outcomes o where o.user_id=caller and o.signal_id=p_signal),
      'fills',(select coalesce(jsonb_agg(jsonb_build_object('book',l.book,'quantity',l.quantity::text,'price',l.price::text,
        'fee',l.fee::text,'at',l.occurred_at) order by l.occurred_at,l.seq),'[]'::jsonb)
        from invest_private.signal_fills f join invest_private.ledger l on l.user_id=f.user_id and l.id=f.ledger_id
        where f.user_id=caller and f.signal_id=p_signal and not exists(
          select 1 from invest_private.ledger rev where rev.user_id=caller and rev.book=l.book and rev.kind='reversal' and rev.reference=l.id))
    ) end
  );
end
$$;

create or replace function invest_private.store_reference(owner_id uuid,p_asset text,p_rows jsonb) returns integer
language plpgsql set search_path = ''
as $$
declare provider_url text;
        provider_title text;
        currency_code text;
        changes jsonb;
begin
  if p_asset='brent' then
    provider_url := 'https://www.eia.gov/dnav/pet/hist/RBRTED.htm';
    provider_title := 'U.S. Energy Information Administration';
    currency_code := 'USD';
  elsif p_asset='dgs10' then
    provider_url := 'https://fred.stlouisfed.org/series/DGS10';
    provider_title := 'Federal Reserve Board via FRED';
    currency_code := 'PCT';
  else raise exception 'INVALID_PROVIDER';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 50 and 300
    then raise exception 'INVALID_PROVIDER_ROWS'; end if;
  with previous as (
    select distinct on (b.day) b.day,b.close,
      b.open is null and b.opened_at is null and b.available_at is null and b.trade_status='unknown' as reference_only
    from invest_private.bars b join invest_private.imports i on i.seq=b.import_seq and i.user_id=b.user_id
    where i.user_id=owner_id and i.asset_id=p_asset and i.source_url=provider_url
      and i.basis='raw' and i.input_currency=currency_code
    order by b.day,b.import_seq desc
  ), observations as (
    select (item->>'day')::date as day,invest_private.number(item->>'close',6,currency_code='PCT') close
    from jsonb_array_elements(p_rows) observations(item)
  )
  select jsonb_agg(jsonb_build_object('day',o.day,'close',o.close::text) order by o.day) into changes
    from observations o left join previous p on p.day=o.day
    where p.close is distinct from o.close or not p.reference_only;
  if changes is null then return 0; end if;
  return invest_private.import_market(caller=>owner_id,p_id=>gen_random_uuid(),p_asset=>p_asset,
    p_title=>provider_title,p_url=>provider_url,p_basis=>'raw',p_currency=>currency_code,p_rows=>changes);
end
$$;

create or replace function invest_private.store_feed(owner_id uuid,selected_source text,p_rows jsonb) returns integer
language plpgsql set search_path = ''
as $$
declare publisher text;
        language_code text;
        link_pattern text;
        inserted integer;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 30 then
    raise exception 'INVALID_PROVIDER_ROWS';
  end if;
  if selected_source='mehr' then
    publisher := 'خبرگزاری مهر'; language_code := 'fa'; link_pattern := '^https://(www\.)?mehrnews\.com/';
  elsif selected_source='irna' then
    publisher := 'ایرنا'; language_code := 'fa'; link_pattern := '^https://(www\.)?irna\.ir/';
  elsif selected_source='eia_news' then
    publisher := 'U.S. Energy Information Administration'; language_code := 'en'; link_pattern := '^https://www\.eia\.gov/';
  else raise exception 'INVALID_PROVIDER';
  end if;

  if exists(select 1 from jsonb_array_elements(p_rows) n(r)
    where not coalesce(r->>'url' ~ link_pattern,false) or coalesce(length(r->>'title'),0) not between 2 and 300
      or (r->>'publishedAt')::timestamptz is null or (r->>'publishedAt')::timestamptz>now()
      or (r->>'publishedAt')::timestamptz<now()-interval '31 days') then raise exception 'INVALID_PROVIDER_ROWS'; end if;
  insert into invest_private.news(user_id,title,source_title,source_url,published_at,language)
    select owner_id,r->>'title',publisher,r->>'url',(r->>'publishedAt')::timestamptz,language_code
    from jsonb_array_elements(p_rows) n(r)
    on conflict (user_id,source_url) do nothing;
  get diagnostics inserted=row_count;
  return inserted;
end
$$;

create or replace function public.invest_worker_finish(p_run uuid,p_results jsonb,p_region text) returns text
language plpgsql security definer set search_path = ''
as $$
declare owner_id uuid;
        name text;
        payload jsonb;
        source_result text;
        fetched integer;
        imported integer;
        fail_count integer;
        data_time timestamptz;
        previous invest_private.source_state%rowtype;
        final_status text := 'ok';
        report jsonb := jsonb_build_object('region',case when p_region ~ '^[a-z]{2}-[a-z]+-[0-9]$' then p_region end);
        outcomes integer;
        paper_enabled boolean;
        candidate text;
        candidate_result jsonb;
begin
  select r.user_id into owner_id from invest_private.sync_runs r
    where r.id=p_run and r.status='running' and r.valid_until>now() for update;
  if not found or jsonb_typeof(p_results) is distinct from 'object' then raise exception 'RUN_UNAVAILABLE'; end if;

  for name in select jsonb_object_keys(p_results) loop
    if name not in ('brent','dgs10','mehr','irna','eia_news') then raise exception 'INVALID_PROVIDER'; end if;
    payload := p_results->name;
    source_result := coalesce(payload->>'status','invalid');
    if source_result not in ('ok','unavailable','invalid') then source_result := 'invalid'; end if;
    select * into previous from invest_private.source_state s where s.user_id=owner_id and s.source=name;
    fetched := 0; imported := 0; data_time := null;
    if source_result='ok' then
      begin
        if name in ('brent','dgs10') then
          imported := invest_private.store_reference(owner_id,name,payload->'rows');
          select max((b->>'day')::date)::timestamp at time zone 'UTC' into data_time
            from jsonb_array_elements(payload->'rows') b;
        else
          imported := invest_private.store_feed(owner_id,name,payload->'rows');
          select max((r->>'publishedAt')::timestamptz) into data_time from jsonb_array_elements(payload->'rows') r;
        end if;
        fetched := jsonb_array_length(payload->'rows');
      exception when others then
        source_result := 'store_error';
      end;
    end if;
    fail_count := case when source_result='ok' then 0 else least(8,coalesce(previous.failures,0)+1) end;
    if source_result<>'ok' then final_status := 'partial'; end if;
    if fail_count=2 then
      insert into invest_private.notifications(user_id,kind,subject) values(owner_id,'source_failure',name);
    elsif source_result='ok' and previous.failures>=2 then
      insert into invest_private.notifications(user_id,kind,subject) values(owner_id,'source_recovered',name);
    end if;
    insert into invest_private.source_state(user_id,source,checked_at,last_success,data_at,status,reported_rows,changed_rows,failures,next_check)
      values(owner_id,name,now(),case when source_result='ok' then now() else previous.last_success end,
        coalesce(data_time,previous.data_at),source_result,fetched,imported,fail_count,
        now()+make_interval(hours=>case when fail_count>0 then least(24,fail_count*2)
          when name in ('brent','dgs10','eia_news') then 6 else 2 end))
    on conflict(user_id,source) do update set checked_at=excluded.checked_at,last_success=excluded.last_success,
      data_at=excluded.data_at,status=excluded.status,reported_rows=excluded.reported_rows,changed_rows=excluded.changed_rows,
      failures=excluded.failures,next_check=excluded.next_check;
    report := report||jsonb_build_object(name,source_result);
  end loop;

  begin
    select c.automatic and c.auto_paper and not c.paused into paper_enabled from invest_private.cloud_settings c where c.user_id=owner_id;
    if coalesce(paper_enabled,false) then
      for candidate in select distinct i.asset_id from invest_private.imports i join invest_private.assets a on a.id=i.asset_id
        where i.user_id=owner_id and a.paper_tradeable order by i.asset_id limit 6
      loop
        candidate_result := invest_private.check_paper(owner_id,candidate);
        report := report||jsonb_build_object('paper',coalesce(report->'paper','{}'::jsonb)||
          jsonb_build_object(candidate,candidate_result->>'status'));
      end loop;
    end if;
    outcomes := invest_private.refresh_evaluations(owner_id);
    report := report||jsonb_build_object('evaluations',outcomes);
  exception when others then
    final_status := 'partial';
    report := report||jsonb_build_object('research','store_error');
  end;

  update invest_private.sync_runs set status=final_status,finished_at=now(),results=report where id=p_run;
  return final_status;
end
$$;

revoke execute on function public.invest_worker_finish(uuid,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.invest_worker_finish(uuid,jsonb,text) to service_role;
revoke execute on function public.invest_refresh_evaluations(),public.invest_signal_report(uuid),
  public.invest_record_signal_fill(uuid,uuid,text,timestamptz,text,text,text,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.invest_refresh_evaluations(),public.invest_signal_report(uuid),
  public.invest_record_signal_fill(uuid,uuid,text,timestamptz,text,text,text,boolean,text) to authenticated;
revoke execute on all functions in schema invest_private from public,anon,authenticated,service_role;

commit;
