begin;

create table if not exists invest_private.fundamental_reports (
  seq bigint generated always as identity primary key,
  id uuid not null,
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  asset_id text not null references invest_private.assets(id),
  market_day date not null,
  published_day date not null check (published_day >= market_day),
  eps numeric(24,6),
  book_per_share numeric(24,6),
  nav numeric(24,6) check (nav>0),
  annual_return_pct numeric(12,6) check (annual_return_pct>=-100),
  source_title text not null check (length(source_title) between 2 and 120),
  source_url text not null check (length(source_url) between 10 and 500 and source_url ~ '^https://[^/@[:space:]]+(/|$|[?])'),
  entered_at timestamptz not null default now(),
  unique(user_id,id)
);
create index if not exists fundamental_by_asset on invest_private.fundamental_reports(user_id,asset_id,market_day desc,published_day desc,seq desc);
alter table invest_private.fundamental_reports enable row level security;
revoke all on invest_private.fundamental_reports from public,anon,authenticated,service_role;

create or replace function public.invest_save_fundamental(
  p_id uuid,p_asset text,p_day date,p_published date,p_eps text,p_book text,p_nav text,p_return text,p_title text,p_url text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
        eps_value numeric := invest_private.number(p_eps,6,true);
        book_value numeric := invest_private.number(p_book,6,true);
        nav_value numeric := invest_private.number(p_nav,6);
        return_value numeric := invest_private.number(p_return,6,true);
        report invest_private.fundamental_reports%rowtype;
begin
  if p_id is null or p_day is null or p_published is null or p_day<'1900-01-01'::date
    or p_published>(now() at time zone 'Asia/Tehran')::date or p_published<p_day
    or (case
      when p_asset in ('foolad','fameli') then num_nonnulls(eps_value,book_value)>0 and num_nonnulls(nav_value,return_value)=0
      when p_asset in ('tala','ayar') then nav_value>0 and num_nonnulls(eps_value,book_value,return_value)=0
      when p_asset in ('yaghoot','kamand') then num_nonnulls(eps_value,book_value)=0 and
        (nav_value>0 or return_value is not null) and coalesce(return_value,0) between -100 and 10000
      else false end) is distinct from true then raise exception 'INVALID_FUNDAMENTAL'; end if;

  insert into invest_private.fundamental_reports(id,user_id,asset_id,market_day,published_day,eps,book_per_share,nav,
    annual_return_pct,source_title,source_url)
    values(p_id,caller,p_asset,p_day,p_published,eps_value,book_value,nav_value,return_value,trim(p_title),p_url)
    on conflict(user_id,id) do nothing;
  select * into report from invest_private.fundamental_reports f where f.id=p_id and f.user_id=caller;
  if (report.asset_id,report.market_day,report.published_day,report.eps,report.book_per_share,report.nav,
      report.annual_return_pct,report.source_title,report.source_url)
    is distinct from (p_asset,p_day,p_published,eps_value,book_value,nav_value,return_value,trim(p_title),p_url) then
    raise exception 'REQUEST_CONFLICT';
  end if;
  return p_id;
end
$$;

create or replace function public.invest_fundamentals() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'assetId',r.asset_id,'day',r.market_day,
      'publishedDay',r.published_day,'sourceTitle',r.source_title,'sourceUrl',r.source_url,
      'eps',r.eps::text,'book',r.book_per_share::text,'nav',r.nav::text,'annualReturn',r.annual_return_pct::text,
      'quote',(select jsonb_build_object('close',b.close::text,'day',b.day,'sourceTitle',i.source_title,'sourceUrl',i.source_url,
          'availableAt',b.available_at)
        from invest_private.imports i join invest_private.bars b on b.import_seq=i.seq and b.user_id=i.user_id
        where i.user_id=caller and i.asset_id=r.asset_id and i.basis='raw' and i.input_currency in ('IRR','IRT') and
          (case when r.asset_id in ('foolad','fameli') then b.day>=r.published_day else b.day=r.market_day end)
        order by b.day desc,b.import_seq desc limit 1)
    ) order by r.asset_id),'[]'::jsonb) from (
      select distinct on (f.asset_id) f.*
      from invest_private.fundamental_reports f where f.user_id=caller
      order by f.asset_id,f.market_day desc,f.published_day desc,f.seq desc
    ) r);
end
$$;

revoke execute on function public.invest_save_fundamental(uuid,text,date,date,text,text,text,text,text,text),
  public.invest_fundamentals() from public,anon,authenticated,service_role;
grant execute on function public.invest_save_fundamental(uuid,text,date,date,text,text,text,text,text,text),
  public.invest_fundamentals() to authenticated;

commit;
