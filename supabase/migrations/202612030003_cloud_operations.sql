begin;

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table if not exists invest_private.cloud_endpoint (
  singleton boolean primary key default true check (singleton),
  url text not null check (url ~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/iran-invest-sync$')
);

create table if not exists invest_private.cloud_settings (
  user_id uuid primary key references invest_private.members(user_id) on delete cascade,
  automatic boolean not null default false,
  auto_paper boolean not null default false,
  paused boolean not null default false,
  telegram boolean not null default false,
  next_run_at timestamptz not null default now(),
  changed_at timestamptz not null default now()
);

create table if not exists invest_private.sync_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  status text not null check (status in ('queued','running','ok','partial','timed_out')),
  queued_at timestamptz not null default now(),
  claimed_at timestamptz,
  finished_at timestamptz,
  valid_until timestamptz not null default now()+interval '3 minutes',
  results jsonb not null default '{}'::jsonb
);
create index if not exists sync_runs_owner on invest_private.sync_runs(user_id,queued_at desc);
create index if not exists sync_runs_active on invest_private.sync_runs(valid_until) where status in ('queued','running');

create table if not exists invest_private.source_state (
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  source text not null check (source in ('brent','dgs10','mehr','irna','eia_news')),
  checked_at timestamptz not null,
  last_success timestamptz,
  data_at timestamptz,
  status text not null check (status in ('ok','unavailable','invalid','store_error')),
  reported_rows integer not null check (reported_rows >= 0),
  changed_rows integer not null check (changed_rows >= 0),
  failures integer not null check (failures >= 0),
  next_check timestamptz not null,
  primary key(user_id,source)
);

create index if not exists import_source_history on invest_private.imports(user_id,asset_id,source_url,basis,input_currency,seq desc);

create table if not exists invest_private.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  kind text not null check (kind in ('test','signal','source_failure','source_recovered')),
  subject text not null check (length(subject) between 2 and 120),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (user_id,id)
);
create index if not exists notifications_owner on invest_private.notifications(user_id,created_at desc);

create table if not exists invest_private.push_keys (
  singleton boolean primary key default true check (singleton),
  public_key text not null check (public_key ~ '^B[A-Za-z0-9_-]{86}$'),
  private_key jsonb not null
);

create table if not exists invest_private.push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  endpoint text not null unique,
  active boolean not null default true,
  changed_at timestamptz not null default now(),
  unique (user_id,id)
);

create table if not exists invest_private.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references invest_private.members(user_id) on delete cascade,
  notification_id uuid not null,
  device_id uuid,
  channel text not null check (channel in ('push','telegram')),
  status text not null default 'pending' check (status in ('pending','sending','sent','retry','failed','expired','disabled','not_configured','uncertain')),
  attempts integer not null default 0,
  changed_at timestamptz not null default now(),
  next_attempt timestamptz not null default now(),
  run_id uuid,
  foreign key (user_id,notification_id) references invest_private.notifications(user_id,id) on delete cascade,
  foreign key (user_id,device_id) references invest_private.push_devices(user_id,id) on delete cascade,
  check ((channel='push') = (device_id is not null))
);
create index if not exists deliveries_due on invest_private.notification_deliveries(user_id,next_attempt) where status in ('pending','retry');

do $$
declare table_name text;
begin
  foreach table_name in array array['cloud_endpoint','cloud_settings','sync_runs','source_state','notifications',
      'push_keys','push_devices','notification_deliveries'] loop
    execute format('alter table invest_private.%I enable row level security',table_name);
    execute format('revoke all on invest_private.%I from public,anon,authenticated,service_role',table_name);
  end loop;
end
$$;

create or replace function invest_private.enqueue_notifications() returns trigger
language plpgsql set search_path = ''
as $$
begin
  insert into invest_private.notification_deliveries(user_id,notification_id,channel,device_id)
    select new.user_id,new.id,'push',d.id from invest_private.push_devices d where d.user_id=new.user_id and d.active;
  insert into invest_private.notification_deliveries(user_id,notification_id,channel)
    select new.user_id,new.id,'telegram' where exists(
      select 1 from invest_private.cloud_settings c where c.user_id=new.user_id and c.telegram
    );
  return new;
end
$$;
drop trigger if exists notifications_enqueue on invest_private.notifications;
create trigger notifications_enqueue after insert on invest_private.notifications
  for each row execute function invest_private.enqueue_notifications();

create or replace function invest_private.notify_signal() returns trigger
language plpgsql set search_path = ''
as $$
begin
  insert into invest_private.notifications(user_id,kind,subject) values (new.user_id,'signal',new.asset_id);
  return new;
end
$$;
drop trigger if exists signal_notification on invest_private.signals;
create trigger signal_notification after insert on invest_private.signals
  for each row execute function invest_private.notify_signal();

create or replace function invest_private.push_endpoint_valid(endpoint text) returns boolean
language sql immutable set search_path = ''
as $$
  select length(endpoint) between 25 and 2048 and endpoint ~
    '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)?web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/[^[:space:]#]+$'
$$;

create or replace function public.invest_register_push(p_endpoint text,p_enabled boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
begin
  if not coalesce(invest_private.push_endpoint_valid(p_endpoint),false) or p_enabled is null then
    raise exception 'INVALID_PUSH_ENDPOINT';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(caller::text||':push',0));
  if not p_enabled then
    update invest_private.push_devices set active=false,changed_at=now() where user_id=caller and endpoint=p_endpoint;
    return;
  end if;
  if not exists(select 1 from invest_private.push_keys) then raise exception 'PUSH_NOT_READY'; end if;
  if (select count(*) from invest_private.push_devices where user_id=caller and active and endpoint<>p_endpoint)>=5 then
    raise exception 'TOO_MANY_DEVICES';
  end if;
  insert into invest_private.push_devices(user_id,endpoint) values(caller,p_endpoint)
  on conflict(endpoint) do update set active=true,changed_at=now() where invest_private.push_devices.user_id=caller;
  if not found then raise exception 'PUSH_ENDPOINT_IN_USE'; end if;
end
$$;

create or replace function public.invest_cloud_settings(p_automatic boolean,p_auto_paper boolean,p_paused boolean,p_telegram boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
begin
  if num_nulls(p_automatic,p_auto_paper,p_paused,p_telegram)>0 then raise exception 'INVALID_CLOUD_SETTINGS'; end if;
  perform pg_advisory_xact_lock(hashtextextended(caller::text||':invest-policy',0));
  insert into invest_private.cloud_settings(user_id,automatic,auto_paper,paused,telegram)
    values(caller,p_automatic,p_auto_paper,p_paused,p_telegram)
  on conflict(user_id) do update set automatic=excluded.automatic,auto_paper=excluded.auto_paper,
    paused=excluded.paused,telegram=excluded.telegram,changed_at=now(),
    next_run_at=case when excluded.automatic and not invest_private.cloud_settings.automatic then now()
      else invest_private.cloud_settings.next_run_at end;
end
$$;

create or replace function invest_private.dispatch(owner_id uuid) returns text
language plpgsql set search_path = ''
as $$
declare endpoint text;
        run_token uuid;
        last_run invest_private.sync_runs%rowtype;
begin
  select e.url into endpoint from invest_private.cloud_endpoint e;
  if endpoint is null then return 'endpoint_missing'; end if;
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text||':sync',0));

  update invest_private.sync_runs set status='timed_out',finished_at=now()
    where user_id=owner_id and status in ('queued','running') and valid_until<=now();
  select * into last_run from invest_private.sync_runs where user_id=owner_id order by queued_at desc limit 1;
  if found and last_run.status in ('queued','running') then return 'busy'; end if;
  if found and last_run.queued_at>now()-interval '10 minutes' then return 'cooldown'; end if;

  insert into invest_private.sync_runs(user_id,status) values(owner_id,'queued') returning id into run_token;
  perform net.http_post(
    url:=endpoint,body:=jsonb_build_object('run',run_token),
    headers:='{"Content-Type":"application/json","x-region":"eu-west-1"}'::jsonb,
    timeout_milliseconds:=110000
  );
  update invest_private.cloud_settings set next_run_at=now()+interval '1 hour' where user_id=owner_id;
  return 'queued';
end
$$;

create or replace function public.invest_request_sync(p_test_notification boolean default false) returns text
language plpgsql security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
        result text;
begin
  result := invest_private.dispatch(caller);
  if p_test_notification and result='queued' then
    insert into invest_private.notifications(user_id,kind,subject) values(caller,'test','آزمون دریافت اعلان');
  end if;
  return result;
end
$$;

create or replace function invest_private.cloud_tick() returns void
language plpgsql security definer set search_path = ''
as $$
declare owner_id uuid;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('iran-invest-schedule',0)) then return; end if;
  update invest_private.sync_runs set status='timed_out',finished_at=now()
    where status in ('queued','running') and valid_until<=now();
  update invest_private.notification_deliveries set status='uncertain',changed_at=now()
    where status='sending' and changed_at<now()-interval '4 minutes';
  update invest_private.notification_deliveries set status='expired',changed_at=now()
    where status in ('pending','retry') and changed_at<now()-interval '1 day';
  delete from invest_private.sync_runs where queued_at<now()-interval '30 days';
  for owner_id in select c.user_id from invest_private.cloud_settings c
    where c.automatic and c.next_run_at<=now() order by c.next_run_at,c.user_id limit 5
  loop
    perform invest_private.dispatch(owner_id);
  end loop;
end
$$;

create or replace function public.invest_worker_claim(p_run uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare owner_id uuid;
begin
  update invest_private.sync_runs set status='running',claimed_at=now(),valid_until=now()+interval '2 minutes'
    where id=p_run and status='queued' and valid_until>now() returning user_id into owner_id;
  if not found then return null; end if;
  return jsonb_build_object('sources',(
    select coalesce(jsonb_agg(f.source order by f.source),'[]'::jsonb)
    from unnest(array['brent','dgs10','mehr','irna','eia_news']) f(source)
    left join invest_private.source_state s on s.source=f.source and s.user_id=owner_id
    where s.next_check is null or s.next_check<=now()
  ),'hasPushKey',exists(select 1 from invest_private.push_keys));
end
$$;

create or replace function public.invest_worker_vapid(p_run uuid,p_public text,p_private jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from invest_private.sync_runs where id=p_run and status='running' and valid_until>now();
  if not found then raise exception 'RUN_UNAVAILABLE'; end if;
  if jsonb_typeof(p_private) is distinct from 'object' or length(p_private::text)>1000
      or p_private->>'kty' is distinct from 'EC' or p_private->>'crv' is distinct from 'P-256'
      or coalesce(p_private->>'d','') !~ '^[A-Za-z0-9_-]{43}$' then raise exception 'BAD_PUSH_KEY'; end if;
  insert into invest_private.push_keys(public_key,private_key) values(p_public,p_private)
    on conflict(singleton) do nothing;
end
$$;

create or replace function public.invest_worker_deliveries(p_run uuid,p_telegram_owner uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare owner_id uuid;
begin
  select user_id into owner_id from invest_private.sync_runs r
    where r.id=p_run and r.status in ('ok','partial') and r.valid_until>now() for update;
  if not found then raise exception 'RUN_UNAVAILABLE'; end if;
  update invest_private.notification_deliveries d set status='disabled',changed_at=now()
    where d.user_id=owner_id and d.status in ('pending','retry') and
      ((d.channel='push' and not exists(select 1 from invest_private.push_devices b where b.id=d.device_id and b.active))
        or (d.channel='telegram' and not exists(select 1 from invest_private.cloud_settings c where c.user_id=owner_id and c.telegram)));
  with due as (
      select d.id from invest_private.notification_deliveries d where d.user_id=owner_id
        and d.channel='telegram' and owner_id is distinct from p_telegram_owner and d.status in ('pending','retry')
      limit 25
  )
  update invest_private.notification_deliveries d set status='not_configured',changed_at=now() from due where d.id=due.id;
  return (
    with due as (
      select q.id from invest_private.notification_deliveries q where q.user_id=owner_id
        and q.status in ('pending','retry') and q.next_attempt<=now() and q.attempts<3
        and (q.channel='push' or owner_id=p_telegram_owner)
      order by q.next_attempt,q.id limit 6 for update skip locked
    ), picked as (
      update invest_private.notification_deliveries d set status='sending',attempts=d.attempts+1,run_id=p_run,changed_at=now()
      from due where due.id=d.id returning d.id,d.channel,d.device_id
    )
    select jsonb_build_object(
      'items',coalesce(jsonb_agg(jsonb_build_object('id',p.id,'channel',p.channel,'endpoint',device.endpoint)),'[]'::jsonb),
      'vapid',case when bool_or(p.channel='push') then
        (select jsonb_build_object('publicKey',k.public_key,'privateKey',k.private_key) from invest_private.push_keys k) end
    )
    from picked p left join invest_private.push_devices device on device.id=p.device_id
  );
end
$$;

create or replace function public.invest_worker_delivered(p_run uuid,p_results jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare result jsonb;
        device uuid;
begin
  perform 1 from invest_private.sync_runs where id=p_run and status in ('ok','partial') and valid_until>now();
  if not found or jsonb_typeof(p_results) is distinct from 'array' or jsonb_array_length(p_results)>6
    then raise exception 'RUN_UNAVAILABLE'; end if;
  for result in select value from jsonb_array_elements(p_results) loop
    if coalesce(result->>'status','') not in ('sent','retry','failed','expired','uncertain') then continue; end if;
    update invest_private.notification_deliveries as d set
      status=case when result->>'status'='retry' and d.attempts>=3 then 'failed' else result->>'status' end,
      changed_at=now(),next_attempt=now()+make_interval(mins=>15*d.attempts)
    where d.run_id=p_run and d.id=(result->>'id')::uuid and d.status='sending'
    returning d.device_id into device;
    if found and result->>'status'='expired' and device is not null then
      update invest_private.push_devices set active=false,changed_at=now() where id=device;
    end if;
  end loop;
end
$$;

create or replace function public.invest_mark_notifications(p_id uuid default null) returns void
language sql security definer set search_path = ''
as $$
  update invest_private.notifications n set read_at=now()
    where n.user_id=invest_private.actor() and n.read_at is null and (p_id is null or n.id=p_id)
$$;

create or replace function public.invest_cloud_status() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare caller uuid := invest_private.actor();
begin
  return jsonb_build_object(
    'settings',coalesce((select jsonb_build_object('automatic',c.automatic,'autoPaper',c.auto_paper,
      'paused',c.paused,'telegram',c.telegram,'nextRunAt',case when c.automatic then c.next_run_at end)
      from invest_private.cloud_settings c where c.user_id=caller),'{}'::jsonb),
    'endpointReady',exists(select 1 from invest_private.cloud_endpoint),
    'pushKey',(select public_key from invest_private.push_keys),
    'devices',(select count(*) from invest_private.push_devices where user_id=caller and active),
    'run',(select jsonb_build_object('status',case when r.status in ('queued','running') and r.valid_until<=now()
        then 'timed_out' else r.status end,'queuedAt',r.queued_at,'finishedAt',r.finished_at,'results',r.results)
      from invest_private.sync_runs r where r.user_id=caller order by r.queued_at desc limit 1),
    'sources',(select coalesce(jsonb_agg(jsonb_build_object('id',s.source,'status',s.status,'checkedAt',s.checked_at,
      'lastSuccess',s.last_success,'dataAt',s.data_at,'nextCheck',s.next_check,'reported',s.reported_rows,'changed',s.changed_rows)),'[]'::jsonb)
      from invest_private.source_state s where s.user_id=caller),
    'unread',(select count(*) from invest_private.notifications n where n.user_id=caller and n.read_at is null),
    'notifications',(select coalesce(jsonb_agg(item order by created_at desc),'[]'::jsonb) from (
      select n.created_at,jsonb_build_object('id',n.id,'kind',n.kind,'subject',n.subject,'createdAt',n.created_at,'readAt',n.read_at,
        'delivery',(select coalesce(jsonb_agg(jsonb_build_object('channel',d.channel,'status',d.status,'attempts',d.attempts)),'[]'::jsonb)
          from invest_private.notification_deliveries d where d.notification_id=n.id and d.user_id=caller)) item
      from invest_private.notifications n where n.user_id=caller order by n.created_at desc limit 50
    ) latest)
  );
end
$$;

revoke execute on function public.invest_register_push(text,boolean),
  public.invest_cloud_settings(boolean,boolean,boolean,boolean),public.invest_request_sync(boolean),
  public.invest_mark_notifications(uuid),public.invest_cloud_status() from public,anon,authenticated,service_role;
grant execute on function public.invest_register_push(text,boolean),
  public.invest_cloud_settings(boolean,boolean,boolean,boolean),public.invest_request_sync(boolean),
  public.invest_mark_notifications(uuid),public.invest_cloud_status() to authenticated;
revoke execute on function public.invest_worker_claim(uuid),public.invest_worker_vapid(uuid,text,jsonb),
  public.invest_worker_deliveries(uuid,uuid),public.invest_worker_delivered(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.invest_worker_claim(uuid),public.invest_worker_vapid(uuid,text,jsonb),
  public.invest_worker_deliveries(uuid,uuid),public.invest_worker_delivered(uuid,jsonb) to service_role;
revoke execute on all functions in schema invest_private from public,anon,authenticated,service_role;

select cron.schedule('iran-invest-cloud-sync','*/15 * * * *','select invest_private.cloud_tick()');

commit;
