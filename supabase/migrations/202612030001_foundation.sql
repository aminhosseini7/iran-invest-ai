begin;

create schema invest_private;
revoke all on schema invest_private from public, anon, authenticated;

create table invest_private.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table invest_private.assets (
  id text primary key,
  currency text not null check (currency in ('IRR','USD','PCT')),
  lot numeric(24,6) not null check (lot > 0),
  paper_tradeable boolean not null
);

insert into invest_private.assets(id, currency, lot, paper_tradeable) values
  ('foolad','IRR',1,true), ('fameli','IRR',1,true),
  ('tala','IRR',1,true), ('ayar','IRR',1,true),
  ('yaghoot','IRR',1,true), ('kamand','IRR',1,true),
  ('gold18','IRR',0.001,false), ('usdirr','IRR',1,false),
  ('xauusd','USD',1,false), ('brent','USD',1,false), ('dgs10','PCT',1,false);

create table invest_private.ledger (
  seq bigint generated always as identity primary key,
  id uuid not null,
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  book text not null check (book in ('real','paper')),
  kind text not null check (kind in ('deposit','withdrawal','buy','sell','dividend','expense','settlement','reversal')),
  asset_id text references invest_private.assets(id),
  quantity numeric(24,6),
  price numeric(24,6),
  amount numeric(24,2),
  fee numeric(24,2) not null default 0,
  settled boolean not null default true,
  reference uuid,
  note text not null default '' check (length(note) <= 500),
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  unique (user_id,id),
  foreign key (user_id,reference) references invest_private.ledger(user_id,id)
);
create index ledger_book_timeline on invest_private.ledger(user_id,book,occurred_at,seq);
create index ledger_references on invest_private.ledger(user_id,reference) where reference is not null;

create table invest_private.imports (
  seq bigint generated always as identity primary key,
  id uuid not null,
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  asset_id text not null references invest_private.assets(id),
  source_title text not null check (length(source_title) between 2 and 120),
  source_url text not null check (length(source_url) between 10 and 500 and source_url ~ '^https://[^/@[:space:]]+(/|$|[?])'),
  basis text not null check (basis in ('raw','adjusted')),
  input_currency text not null check (input_currency in ('IRR','IRT','USD','PCT')),
  imported_at timestamptz not null default now(),
  unique (user_id,id)
);
create index imports_asset on invest_private.imports(user_id,asset_id,seq desc);

create table invest_private.bars (
  import_seq bigint not null references invest_private.imports(seq) on delete cascade,
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  day date not null,
  close numeric(24,6) not null,
  open numeric(24,6),
  low numeric(24,6),
  high numeric(24,6),
  volume numeric(24,6) check (volume >= 0),
  opened_at timestamptz,
  available_at timestamptz,
  trade_status text not null check (trade_status in ('open','halted','unknown')),
  primary key (import_seq,day),
  check (num_nonnulls(open,low,high) in (0,3)),
  check (open is null or (low <= least(open,close) and high >= greatest(open,close))),
  check (opened_at is null or available_at is null or opened_at < available_at)
);

create table invest_private.assumptions (
  user_id uuid primary key references invest_private.members(user_id) on delete cascade,
  fee_bps integer not null check (fee_bps between 0 and 1000),
  impact_bps integer not null check (impact_bps between 0 and 1000),
  allocation_bps integer not null check (allocation_bps between 1 and 10000),
  reserve_bps integer not null check (reserve_bps between 0 and 9999),
  saved_at timestamptz not null default now()
);

create table invest_private.signals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  asset_id text not null references invest_private.assets(id),
  side text not null check (side in ('buy','sell')),
  quantity numeric(24,6) not null check (quantity > 0),
  price numeric(24,6) not null check (price > 0),
  market_day date not null,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  strategy text not null,
  source_title text not null,
  source_url text not null,
  fee_bps integer not null,
  impact_bps integer not null,
  evidence jsonb not null,
  unique (user_id,asset_id,market_day,strategy),
  unique (user_id,id)
);

create table invest_private.signal_events (
  seq bigint generated always as identity primary key,
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  signal_id uuid not null,
  decision text not null check (decision in ('accepted','rejected')),
  recorded_at timestamptz not null default now(),
  foreign key (user_id,signal_id) references invest_private.signals(user_id,id) on delete cascade
);
create index signal_events_by_signal on invest_private.signal_events (user_id,signal_id,seq desc);

create table invest_private.news (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  title text not null check (length(title) between 2 and 300),
  source_title text not null check (length(source_title) between 2 and 120),
  source_url text not null check (length(source_url) between 10 and 500 and source_url ~ '^https://[^/@[:space:]]+(/|$|[?])'),
  published_at timestamptz not null,
  language text not null check (language in ('fa','en')),
  retrieved_at timestamptz not null default now(),
  unique (user_id,source_url)
);

alter table invest_private.assets enable row level security;
do $$
declare table_name text;
begin
  foreach table_name in array array['members','ledger','imports','bars','assumptions','signals','signal_events','news'] loop
    execute format('alter table invest_private.%I enable row level security', table_name);
    execute format('create policy own_rows on invest_private.%I for select to authenticated using (user_id = (select auth.uid()))', table_name);
  end loop;
end
$$;

create function invest_private.actor() returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare actor_id uuid := auth.uid();
begin
  if actor_id is null or not exists(select 1 from invest_private.members m where m.user_id = actor_id) then
    raise exception 'NOT_A_MEMBER' using errcode = '42501';
  end if;
  return actor_id;
end
$$;

create function invest_private.number(value text, scale integer, signed boolean default false) returns numeric
language plpgsql immutable set search_path = ''
as $$
begin
  if value is null then return null; end if;
  if value !~ '^-?[0-9]{1,18}(\.[0-9]{1,6})?$' or pg_catalog.scale(value::numeric) > scale or (not signed and value::numeric < 0) then
    raise exception 'INVALID_NUMBER' using errcode = '22023';
  end if;
  return value::numeric;
end
$$;

create function invest_private.portfolio(owner_id uuid, chosen_book text, with_entries boolean default true) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  event record;
  balance numeric := 0;
  pending numeric := 0;
  realized numeric := 0;
  total_fees numeric := 0;
  gross numeric;
  old_qty numeric;
  old_basis numeric;
  reduction numeric;
  positions jsonb := '{}'::jsonb;
  history jsonb := '[]'::jsonb;
  settled_sales uuid[] := '{}'::uuid[];
begin
  for event in
    select l.*, s.kind as related_kind, s.quantity as related_qty, s.price as related_price,
      s.fee as related_fee, s.settled as related_settled, s.occurred_at as related_time,
      exists(select 1 from invest_private.ledger v where v.user_id=l.user_id and v.book=chosen_book and v.kind='reversal' and v.reference=s.id) as related_void
    from invest_private.ledger l
    left join invest_private.ledger s on s.user_id=l.user_id and s.book=l.book and s.id=l.reference
    where l.user_id=owner_id and l.book=chosen_book and l.kind <> 'reversal'
      and not exists(select 1 from invest_private.ledger v where v.user_id=l.user_id and v.book=chosen_book and v.kind='reversal' and v.reference=l.id)
    order by l.occurred_at,l.seq
  loop
    if event.kind in ('deposit','withdrawal','dividend','expense') then
      balance := balance + case when event.kind in ('deposit','dividend') then event.amount else -event.amount end;
      if event.kind='expense' then realized := realized-event.amount; end if;
      if event.kind='dividend' then realized := realized+event.amount; end if;
    elsif event.kind in ('buy','sell') then
      old_qty := coalesce((positions -> event.asset_id ->> 'quantity')::numeric,0);
      old_basis := coalesce((positions -> event.asset_id ->> 'basis')::numeric,0);
      gross := round(event.price * event.quantity,2);
      total_fees := total_fees + event.fee;
      if event.kind='buy' then
        balance := balance-gross-event.fee;
        old_qty := old_qty+event.quantity;
        old_basis := old_basis+gross+event.fee;
      else
        if event.quantity > old_qty then raise exception 'INSUFFICIENT_QUANTITY'; end if;
        reduction := case when event.quantity=old_qty then old_basis else round(old_basis*event.quantity/old_qty,2) end;
        old_qty := old_qty-event.quantity;
        old_basis := old_basis-reduction;
        gross := gross-event.fee;
        if event.settled then balance := balance+gross; else pending := pending+gross; end if;
        realized := realized+gross-reduction;
      end if;
      if old_qty=0 then positions := positions-event.asset_id;
      else positions := jsonb_set(positions,array[event.asset_id],
        jsonb_build_object('quantity',old_qty::text,'basis',old_basis::text)); end if;
    elsif event.kind='settlement' then
      if event.related_kind is distinct from 'sell' or event.related_settled or event.related_void
          or event.related_time > event.occurred_at or event.reference=any(settled_sales) then
        raise exception 'INVALID_SETTLEMENT';
      end if;
      gross := round(event.related_qty*event.related_price,2)-event.related_fee;
      pending := pending-gross;
      balance := balance+gross;
      settled_sales := array_append(settled_sales,event.reference);
    end if;
    if balance<0 then raise exception 'INSUFFICIENT_CASH'; end if;
  end loop;

  if with_entries then
    select coalesce(jsonb_agg(collection.item order by collection.occurred_at desc,collection.seq desc),'[]'::jsonb)
    into history from (
      select l.occurred_at,l.seq,
        jsonb_build_object('id',l.id,'kind',l.kind,'assetId',l.asset_id,'quantity',l.quantity::text,'price',l.price::text,
          'amount',l.amount::text,'fee',l.fee::text,'settled',l.settled,'reference',l.reference,'note',l.note,
          'occurredAt',l.occurred_at,'recordedAt',l.recorded_at,'hasSettlement',l.id=any(settled_sales),
          'voided',exists(select 1 from invest_private.ledger v where v.user_id=l.user_id and v.book=l.book and v.kind='reversal' and v.reference=l.id)) as item
      from invest_private.ledger l where l.user_id=owner_id and l.book=chosen_book order by l.occurred_at desc,l.seq desc limit 200
    ) collection;
  end if;

  return jsonb_build_object('cash',balance::text,'pending',pending::text,'realized',realized::text,
    'fees',total_fees::text,'positions',positions,'entries',history);
end
$$;

create function public.invest_record(
  p_id uuid, p_book text, p_kind text, p_at timestamptz, p_asset text,
  p_quantity text, p_price text, p_amount text, p_fee text, p_settled boolean, p_reference uuid, p_note text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := invest_private.actor();
  quantity_value numeric := invest_private.number(p_quantity,6);
  price_value numeric := invest_private.number(p_price,6);
  amount_value numeric := invest_private.number(p_amount,2);
  fee_value numeric := coalesce(invest_private.number(p_fee,2),0);
  item invest_private.ledger%rowtype;
  quantity_lot numeric;
begin
  if p_id is null or p_book is null or p_book not in ('real','paper') or p_kind is null
    or p_kind not in ('deposit','withdrawal','buy','sell','dividend','expense','settlement','reversal')
    or p_at is null or p_at > now() or p_at < '1900-01-01'::timestamptz then raise exception 'INVALID_ENTRY'; end if;

  perform pg_advisory_xact_lock(hashtextextended(caller::text||':'||p_book,0));
  select * into item from invest_private.ledger where user_id=caller and id=p_id;
  if found then
    if (item.book,item.kind,item.occurred_at,item.asset_id,item.quantity,item.price,item.amount,item.fee,item.settled,item.reference,item.note)
       is distinct from (p_book,p_kind,p_at,p_asset,quantity_value,price_value,amount_value,fee_value,coalesce(p_settled,true),p_reference,coalesce(p_note,'')) then
      raise exception 'REQUEST_CONFLICT';
    end if;
    return item.id;
  end if;
  if p_kind in ('buy','sell') then
    select a.lot into quantity_lot from invest_private.assets a where a.id=p_asset and a.currency='IRR';
    if quantity_lot is null or coalesce(quantity_value,0)<=0 or mod(quantity_value,quantity_lot)<>0 or coalesce(price_value,0)<=0
        or amount_value is not null or p_reference is not null or round(quantity_value*price_value,2)<=0 then
      raise exception 'INVALID_TRADE';
    end if;
    if p_kind='sell' and fee_value>round(price_value*quantity_value,2) then raise exception 'INVALID_FEE'; end if;
  elsif p_kind in ('settlement','reversal') then
    if p_asset is not null or quantity_value is not null or price_value is not null or amount_value is not null or fee_value<>0
        or p_reference is null then raise exception 'INVALID_REFERENCE'; end if;
    select * into item from invest_private.ledger l where l.user_id=caller and l.book=p_book and l.id=p_reference;
    if not found or p_at<item.occurred_at or item.kind='reversal'
        or exists(select 1 from invest_private.ledger v where v.user_id=caller and v.book=p_book and v.kind='reversal' and v.reference=p_reference) then
      raise exception 'INVALID_REFERENCE';
    end if;
  elsif quantity_value is not null or price_value is not null or coalesce(amount_value,0)<=0 or fee_value<>0 or p_reference is not null
        or (p_asset is not null and p_kind<>'dividend') then
    raise exception 'INVALID_CASH_MOVEMENT';
  end if;

  insert into invest_private.ledger(id,user_id,book,kind,asset_id,quantity,price,amount,fee,settled,reference,note,occurred_at)
  values (p_id,caller,p_book,p_kind,p_asset,quantity_value,price_value,amount_value,fee_value,coalesce(p_settled,true),p_reference,coalesce(p_note,''),p_at);
  perform invest_private.portfolio(caller,p_book,false);
  return p_id;
end
$$;

create function public.invest_import(
  p_id uuid, p_asset text, p_title text, p_url text, p_basis text, p_currency text, p_rows jsonb
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := invest_private.actor();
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

create function invest_private.history(owner_id uuid, chosen_asset text) returns jsonb
language sql stable set search_path = ''
as $$
  with active_source as (
    select *
    from invest_private.imports
    where user_id=owner_id and asset_id=chosen_asset
    order by seq desc limit 1
  ), observations as (
    select distinct on (b.day) b.*
    from invest_private.bars b
    join invest_private.imports i on i.seq=b.import_seq and i.user_id=b.user_id
    join active_source a on i.source_url=a.source_url and i.basis=a.basis and i.input_currency=a.input_currency
    where i.user_id=owner_id and i.asset_id=chosen_asset
    order by b.day desc,b.import_seq desc
    limit 4000
  )
  select jsonb_build_object(
    'assetId',chosen_asset,'sourceTitle',a.source_title,'sourceUrl',a.source_url,'basis',a.basis,'importedAt',a.imported_at,
    'bars',(select coalesce(jsonb_agg(jsonb_build_object('day',o.day,'close',o.close::text,'open',o.open::text,
      'low',o.low::text,'high',o.high::text,'volume',o.volume::text,'openedAt',o.opened_at,'availableAt',o.available_at,
      'status',o.trade_status) order by o.day),'[]'::jsonb) from observations o))
  from active_source a
$$;

create function public.invest_series(p_asset text) returns jsonb
language sql stable security definer set search_path = ''
as $$ select invest_private.history(invest_private.actor(),p_asset) $$;

create function public.invest_save_assumptions(p_fee integer,p_impact integer,p_allocation integer,p_reserve integer) returns void
language sql security definer set search_path = ''
as $$
  insert into invest_private.assumptions(user_id,fee_bps,impact_bps,allocation_bps,reserve_bps)
  values (invest_private.actor(),p_fee,p_impact,p_allocation,p_reserve)
  on conflict (user_id) do update set fee_bps=excluded.fee_bps,impact_bps=excluded.impact_bps,
    allocation_bps=excluded.allocation_bps,reserve_bps=excluded.reserve_bps,saved_at=now()
$$;

create function public.invest_save_news(p_title text,p_source text,p_url text,p_at timestamptz,p_language text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_at is null or p_at>now() then raise exception 'INVALID_NEWS_TIME'; end if;
  insert into invest_private.news(user_id,title,source_title,source_url,published_at,language)
  values(invest_private.actor(),trim(p_title),trim(p_source),p_url,p_at,p_language)
  on conflict (user_id,source_url) do nothing;
end
$$;

create function public.invest_snapshot() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
begin
  return jsonb_build_object(
    'real',invest_private.portfolio(caller,'real'),
    'paper',invest_private.portfolio(caller,'paper'),
    'marks',(select coalesce(jsonb_agg((s.item-'bars')||jsonb_build_object('bar',s.item->'bars'->-1,'count',jsonb_array_length(s.item->'bars'))),'[]'::jsonb)
      from (select invest_private.history(caller,a.id) as item from invest_private.assets a) s where s.item is not null),
    'assumptions',(select jsonb_build_object('feeBps',a.fee_bps,'impactBps',a.impact_bps,
      'allocationBps',a.allocation_bps,'reserveBps',a.reserve_bps) from invest_private.assumptions a where a.user_id=caller),
    'signals',(select coalesce(jsonb_agg(s.item order by s.issued_at desc),'[]'::jsonb)
      from (select g.issued_at,jsonb_build_object('id',g.id,'assetId',g.asset_id,'side',g.side,'quantity',g.quantity::text,
        'price',g.price::text,'marketDay',g.market_day,'issuedAt',g.issued_at,'expiresAt',g.expires_at,'strategy',g.strategy,
        'sourceTitle',g.source_title,'sourceUrl',g.source_url,'feeBps',g.fee_bps,'impactBps',g.impact_bps,
        'decision',(select e.decision from invest_private.signal_events e where e.signal_id=g.id and e.user_id=caller order by e.seq desc limit 1)) item
        from invest_private.signals g where g.user_id=caller order by g.issued_at desc limit 200) s),
    'news',(select coalesce(jsonb_agg(n.item order by n.published_at desc),'[]'::jsonb)
      from (select a.published_at,jsonb_build_object('id',a.id,'title',a.title,'sourceTitle',a.source_title,
        'sourceUrl',a.source_url,'publishedAt',a.published_at,'language',a.language) item
        from invest_private.news a where a.user_id=caller order by a.published_at desc limit 100) n)
  );
end
$$;

revoke execute on function public.invest_snapshot(), public.invest_series(text),
  public.invest_record(uuid,text,text,timestamptz,text,text,text,text,text,boolean,uuid,text),
  public.invest_import(uuid,text,text,text,text,text,jsonb), public.invest_save_assumptions(integer,integer,integer,integer),
  public.invest_save_news(text,text,text,timestamptz,text) from public,anon,authenticated;
grant execute on function public.invest_snapshot(), public.invest_series(text),
  public.invest_record(uuid,text,text,timestamptz,text,text,text,text,text,boolean,uuid,text),
  public.invest_import(uuid,text,text,text,text,text,jsonb), public.invest_save_assumptions(integer,integer,integer,integer),
  public.invest_save_news(text,text,text,timestamptz,text) to authenticated;

commit;
