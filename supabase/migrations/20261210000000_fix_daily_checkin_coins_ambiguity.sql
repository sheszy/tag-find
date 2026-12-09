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
  v_reward integer;
  v_next_checkin_at timestamptz;
  v_streak integer;
  v_balance integer;
begin
  insert into public.tag_profiles (user_id)
    values (p_user_id) on conflict (user_id) do nothing;
  select * into v_profile
    from public.tag_profiles where user_id = p_user_id for update;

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
    when v_profile.last_checkin_at is not null
      and v_profile.last_checkin_at >= v_now - interval '48 hours'
      then (v_profile.checkin_streak % 7) + 1
    else 1
  end;
  v_reward := case v_streak
    when 1 then 15
    when 2 then 25
    when 3 then 35
    when 4 then 45
    when 5 then 55
    when 6 then 60
    else 65
  end;

  insert into public.tag_daily_checkins (user_id, checkin_date, coins_awarded)
    values (p_user_id, v_today, v_reward);
  update public.tag_profiles
    set coins = tag_profiles.coins + v_reward,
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
