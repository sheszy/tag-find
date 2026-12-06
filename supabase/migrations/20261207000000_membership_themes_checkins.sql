alter table public.tag_profiles
  add column if not exists theme_palette text not null default 'blue'
    check (theme_palette in ('blue', 'green', 'red', 'yellow', 'purple', 'teal')),
  add column if not exists is_member boolean not null default false,
  add column if not exists membership_tier text,
  add column if not exists membership_expires_at timestamptz,
  add column if not exists last_checkin_date date,
  add column if not exists last_checkin_at timestamptz,
  add column if not exists checkin_streak integer not null default 0
    check (checkin_streak >= 0);

insert into public.tag_cosmetic_catalog (id, category, cost, value) values
  ('theme-neon', 'theme', 120, 'neon'),
  ('theme-sunset', 'theme', 120, 'sunset')
on conflict (id) do nothing;

create table if not exists public.tag_daily_checkins (
  user_id uuid not null references auth.users(id) on delete cascade,
  checkin_date date not null,
  coins_awarded integer not null check (coins_awarded > 0),
  created_at timestamptz not null default now(),
  primary key (user_id, checkin_date)
);

create table if not exists public.tag_membership_events (
  event_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider_subscription_id text not null,
  status text not null check (status in ('active', 'inactive')),
  provider_created_at timestamptz not null,
  processed_at timestamptz not null default now()
);

alter table public.tag_daily_checkins enable row level security;
alter table public.tag_membership_events enable row level security;
revoke all on public.tag_daily_checkins, public.tag_membership_events
  from anon, authenticated;
grant select, insert, update, delete on public.tag_daily_checkins,
  public.tag_membership_events to service_role;

create or replace function public.claim_tag_daily_checkin(p_user_id uuid)
returns table(
  claimed boolean,
  coins integer,
  coins_awarded integer,
  checkin_streak integer,
  next_checkin_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_profile public.tag_profiles%rowtype;
  v_today date := (now() at time zone 'UTC')::date;
  v_now timestamptz := now();
  v_reward integer := 25;
  v_next_checkin_at timestamptz;
  v_streak integer;
  v_balance integer;
begin
  insert into public.tag_profiles (user_id)
    values (p_user_id) on conflict (user_id) do nothing;
  select * into v_profile
    from public.tag_profiles where user_id = p_user_id for update;

  if not v_profile.is_member
    or (v_profile.membership_expires_at is not null and v_profile.membership_expires_at <= v_now) then
    return query select false, v_profile.coins, 0, v_profile.checkin_streak, null::timestamptz;
    return;
  end if;

  v_next_checkin_at := v_profile.last_checkin_at + interval '24 hours';
  if v_profile.last_checkin_at is not null and v_profile.last_checkin_at > v_now - interval '24 hours' then
    return query select false, v_profile.coins, 0, v_profile.checkin_streak, v_next_checkin_at;
    return;
  end if;
  if exists (
    select 1 from public.tag_daily_checkins
    where user_id = p_user_id and checkin_date = v_today
  ) then
    return query select false, v_profile.coins, 0, v_profile.checkin_streak, v_next_checkin_at;
    return;
  end if;

  v_streak := case
    when v_profile.last_checkin_date = v_today - 1 then v_profile.checkin_streak + 1
    else 1
  end;
  insert into public.tag_daily_checkins (user_id, checkin_date, coins_awarded)
    values (p_user_id, v_today, v_reward);
  update public.tag_profiles
    set coins = coins + v_reward,
        last_checkin_date = v_today,
        last_checkin_at = v_now,
        checkin_streak = v_streak,
        updated_at = v_now
    where user_id = p_user_id
    returning tag_profiles.coins into v_balance;
  return query select true, v_balance, v_reward, v_streak, v_now + interval '24 hours';
end;
$$;

revoke all on function public.claim_tag_daily_checkin(uuid)
  from public, anon, authenticated;
grant execute on function public.claim_tag_daily_checkin(uuid) to service_role;

create or replace function public.process_tag_membership_event(
  p_event_id text,
  p_user_id uuid,
  p_provider_subscription_id text,
  p_status text,
  p_expires_at timestamptz,
  p_provider_created_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_status not in ('active', 'inactive') or char_length(p_event_id) not between 1 and 255
    or p_provider_subscription_id is null or p_user_id is null or p_provider_created_at is null then
    raise exception 'invalid membership event';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_provider_subscription_id, 0));

  insert into public.tag_membership_events (event_id, user_id, provider_subscription_id, status)
    values (p_event_id, p_user_id, p_provider_subscription_id, p_status, p_provider_created_at)
    on conflict (event_id) do nothing;
  if not found then return false; end if;

  if exists (
    select 1 from public.tag_membership_events
    where provider_subscription_id = p_provider_subscription_id
      and event_id <> p_event_id
      and provider_created_at > p_provider_created_at
  ) then
    return true;
  end if;

  insert into public.tag_profiles (user_id)
    values (p_user_id) on conflict (user_id) do nothing;
  update public.tag_profiles
    set is_member = p_status = 'active',
        membership_tier = case when p_status = 'active' then 'subscription' else null end,
        membership_expires_at = case
          when p_status = 'active' then coalesce(p_expires_at, tag_profiles.membership_expires_at)
          else null
        end,
        updated_at = now()
    where user_id = p_user_id;
  return true;
end;
$$;

revoke all on function public.process_tag_membership_event(text, uuid, text, text, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.process_tag_membership_event(text, uuid, text, text, timestamptz, timestamptz)
  to service_role;
