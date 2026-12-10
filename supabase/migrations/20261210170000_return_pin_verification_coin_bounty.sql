alter table public.tag_items
  add column if not exists owner_user_id uuid references auth.users(id) on delete set null,
  add column if not exists coin_bounty integer not null default 0,
  add column if not exists bounty_escrowed boolean not null default false,
  add column if not exists bounty_paid_at timestamptz,
  add column if not exists return_pin_hash text,
  add column if not exists return_pin_expires_at timestamptz,
  add column if not exists return_verified_at timestamptz;

alter table public.legacy_pending_items
  add column if not exists owner_user_id uuid references auth.users(id) on delete set null,
  add column if not exists coin_bounty integer not null default 0,
  add column if not exists return_pin_hash text,
  add column if not exists return_pin_expires_at timestamptz,
  add column if not exists return_verified_at timestamptz;

alter table public.tag_claim_sessions
  alter column finder_user_id drop not null,
  add column if not exists finder_token_hash text;

alter table public.tag_handoff_challenges
  add column if not exists finder_claim_session_id uuid
    references public.tag_claim_sessions(id) on delete set null;

alter table public.tag_handoff_audit
  add column if not exists finder_claim_session_id uuid
    references public.tag_claim_sessions(id) on delete set null,
  add column if not exists coin_bounty_awarded integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.tag_items'::regclass
      and conname = 'tag_items_coin_bounty_check'
  ) then
    alter table public.tag_items
      add constraint tag_items_coin_bounty_check check (coin_bounty >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.legacy_pending_items'::regclass
      and conname = 'legacy_pending_items_coin_bounty_check'
  ) then
    alter table public.legacy_pending_items
      add constraint legacy_pending_items_coin_bounty_check check (coin_bounty >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.tag_handoff_audit'::regclass
      and conname = 'tag_handoff_audit_coin_bounty_awarded_check'
  ) then
    alter table public.tag_handoff_audit
      add constraint tag_handoff_audit_coin_bounty_awarded_check
      check (coin_bounty_awarded >= 0);
  end if;
end;
$$;

create or replace function public.configure_tag_bounty(
  p_item_id uuid,
  p_owner_user_id uuid,
  p_coin_bounty integer
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item public.tag_items%rowtype;
  v_balance integer;
begin
  if p_coin_bounty is null or p_coin_bounty < 0 then
    raise exception 'coin bounty must be zero or greater';
  end if;
  if p_coin_bounty > 0 and p_owner_user_id is null then
    raise exception 'sign in to fund a coin bounty';
  end if;
  if p_owner_user_id is not null and not exists (
    select 1 from auth.users where id = p_owner_user_id
  ) then
    raise exception 'invalid owner account';
  end if;

  select * into v_item
    from public.tag_items
    where id = p_item_id
    for update;
  if not found then
    raise exception 'item not found';
  end if;

  if v_item.bounty_paid_at is not null then
    if v_item.coin_bounty <> p_coin_bounty
      or v_item.owner_user_id is distinct from p_owner_user_id then
      raise exception 'a paid return bounty cannot be changed';
    end if;
    select coins into v_balance
      from public.tag_profiles
      where user_id = p_owner_user_id;
    return v_balance;
  end if;

  if v_item.coin_bounty = p_coin_bounty
    and v_item.owner_user_id is not distinct from p_owner_user_id then
    if v_item.bounty_escrowed or p_coin_bounty = 0 then
      select coins into v_balance
        from public.tag_profiles
        where user_id = p_owner_user_id;
      return v_balance;
    end if;
  end if;

  if v_item.bounty_escrowed and v_item.coin_bounty > 0 then
    if v_item.owner_user_id is null then
      raise exception 'the existing bounty cannot be changed after its owner account was removed';
    end if;
    update public.tag_profiles
      set coins = coins + v_item.coin_bounty, updated_at = now()
      where user_id = v_item.owner_user_id;
  end if;

  if p_owner_user_id is not null then
    insert into public.tag_profiles (user_id)
      values (p_owner_user_id)
      on conflict (user_id) do nothing;
  end if;

  if p_coin_bounty > 0 then
    select coins into v_balance
      from public.tag_profiles
      where user_id = p_owner_user_id
      for update;
    if coalesce(v_balance, 0) < p_coin_bounty then
      raise exception 'coin bounty exceeds the available balance';
    end if;
    update public.tag_profiles
      set coins = coins - p_coin_bounty, updated_at = now()
      where user_id = p_owner_user_id
      returning coins into v_balance;
  elsif p_owner_user_id is not null then
    select coins into v_balance
      from public.tag_profiles
      where user_id = p_owner_user_id;
  end if;

  update public.tag_items
    set owner_user_id = p_owner_user_id,
        coin_bounty = p_coin_bounty,
        bounty_escrowed = p_coin_bounty > 0
    where id = p_item_id;

  return v_balance;
end;
$$;

create or replace function public.create_tag_item_with_bounty(
  p_item_id uuid,
  p_legacy_id text,
  p_owner_token_hash text,
  p_name text,
  p_category text,
  p_owner_name text,
  p_contact text,
  p_reward text,
  p_message text,
  p_offline_instructions text,
  p_is_lost boolean,
  p_owner_user_id uuid,
  p_coin_bounty integer
)
returns table(item_id uuid, coins_balance integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_balance integer;
begin
  if p_item_id is null
    or p_owner_token_hash is null or p_owner_token_hash !~ '^[a-f0-9]{64}$'
    or p_name is null or char_length(trim(p_name)) not between 1 and 120
    or p_category is null or char_length(p_category) > 60
    or p_owner_name is null or char_length(trim(p_owner_name)) not between 1 and 120
    or char_length(coalesce(p_contact, '')) > 240
    or char_length(coalesce(p_reward, '')) > 120
    or char_length(coalesce(p_message, '')) > 500
    or char_length(coalesce(p_offline_instructions, '')) > 240
    or p_is_lost is null
    or p_coin_bounty is null or p_coin_bounty < 0 then
    raise exception 'invalid tag item';
  end if;
  if p_legacy_id is not null and p_legacy_id !~ '^[a-zA-Z0-9._-]{1,120}$' then
    raise exception 'invalid legacy tag ID';
  end if;

  insert into public.tag_items (
    id, legacy_id, owner_token_hash, name, category, owner_name, contact,
    reward, message, offline_instructions, is_lost, lost_at, owner_user_id
  ) values (
    p_item_id, p_legacy_id, p_owner_token_hash, trim(p_name), p_category,
    trim(p_owner_name), p_contact, p_reward, p_message,
    p_offline_instructions, p_is_lost, case when p_is_lost then now() else null end, p_owner_user_id
  );

  v_balance := public.configure_tag_bounty(p_item_id, p_owner_user_id, p_coin_bounty);
  return query select p_item_id, v_balance;
end;
$$;

drop function if exists public.register_legacy_tag(text, text, text, text, text, text, text, text, text, boolean);
create function public.register_legacy_tag(
  p_legacy_id text,
  p_owner_token_hash text,
  p_name text,
  p_category text,
  p_owner_name text,
  p_contact text,
  p_reward text,
  p_message text,
  p_offline_instructions text,
  p_is_lost boolean,
  p_owner_user_id uuid,
  p_coin_bounty integer
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item_id uuid;
  v_existing_hash text;
  v_pending_report public.legacy_pending_reports%rowtype;
begin
  if p_legacy_id is null or p_legacy_id !~ '^[a-zA-Z0-9._-]{1,120}$'
    or p_owner_token_hash is null or p_owner_token_hash !~ '^[a-f0-9]{64}$'
    or p_name is null or char_length(trim(p_name)) not between 1 and 120
    or p_category is null or char_length(p_category) > 60
    or p_owner_name is null or char_length(trim(p_owner_name)) not between 1 and 120
    or char_length(coalesce(p_contact, '')) > 240
    or char_length(coalesce(p_reward, '')) > 120
    or char_length(coalesce(p_message, '')) > 500
    or char_length(coalesce(p_offline_instructions, '')) > 240
    or p_coin_bounty is null or p_coin_bounty < 0 then
    raise exception 'invalid legacy tag';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_legacy_id, 0));
  select tag_items.id, tag_items.owner_token_hash
    into v_item_id, v_existing_hash
    from public.tag_items
    where tag_items.legacy_id = p_legacy_id
    for update;
  if found then
    if v_existing_hash <> p_owner_token_hash then
      raise exception 'owner authorization failed';
    end if;
    update public.tag_items set
      name = trim(p_name), category = p_category, owner_name = trim(p_owner_name),
      contact = p_contact, reward = p_reward, message = p_message,
      offline_instructions = p_offline_instructions, is_lost = p_is_lost,
      lost_at = case when p_is_lost then coalesce(lost_at, now()) else lost_at end,
      return_verified_at = case when p_is_lost then null else return_verified_at end,
      return_pin_hash = case when p_is_lost then null else return_pin_hash end,
      return_pin_expires_at = case when p_is_lost then null else return_pin_expires_at end
      where id = v_item_id;
    perform public.configure_tag_bounty(v_item_id, p_owner_user_id, p_coin_bounty);
    return v_item_id;
  end if;

  select legacy_pending_items.id into v_item_id
    from public.legacy_pending_items
    where legacy_pending_items.legacy_id = p_legacy_id
    for update;
  if not found then
    v_item_id := gen_random_uuid();
  end if;

  insert into public.tag_items (
    id, legacy_id, owner_token_hash, name, category, owner_name, contact,
    reward, message, offline_instructions, is_lost, lost_at, owner_user_id
  ) values (
    v_item_id, p_legacy_id, p_owner_token_hash, trim(p_name), p_category,
    trim(p_owner_name), p_contact, p_reward, p_message,
    p_offline_instructions, p_is_lost, case when p_is_lost then now() else null end, p_owner_user_id
  );
  perform public.configure_tag_bounty(v_item_id, p_owner_user_id, p_coin_bounty);

  for v_pending_report in
    select * from public.legacy_pending_reports
    where legacy_item_id = v_item_id
    order by created_at
  loop
    insert into public.tag_claim_sessions (
      id, item_id, finder_user_id, finder_token_hash
    ) values (
      v_pending_report.claim_session_id, v_item_id,
      v_pending_report.finder_user_id, v_pending_report.finder_token_hash
    );
    insert into public.finder_reports (
      id, item_id, note, coords, photo_data_url, claim_session_id,
      created_at, ping_count, last_pinged_at
    ) values (
      v_pending_report.id, v_item_id, v_pending_report.notes, v_pending_report.coords,
      v_pending_report.photo_data_url, v_pending_report.claim_session_id,
      v_pending_report.created_at, v_pending_report.ping_count, v_pending_report.last_pinged_at
    );
    insert into public.messages (id, claim_session_id, sender_user_id, sender_role, body, created_at)
    select pending_message.id, pending_message.claim_session_id, null,
      pending_message.sender_role, pending_message.body, pending_message.created_at
      from public.legacy_pending_messages as pending_message
      where pending_message.claim_session_id = v_pending_report.claim_session_id;
  end loop;

  delete from public.legacy_pending_items where id = v_item_id;
  return v_item_id;
end;
$$;

create or replace function public.issue_tag_handoff_challenge(
  p_item_id uuid,
  p_owner_token_hash text,
  p_pin_hash text
)
returns table(expires_at timestamptz)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_expires_at timestamptz := now() + interval '60 seconds';
begin
  if p_owner_token_hash is null or p_owner_token_hash !~ '^[a-f0-9]{64}$'
    or p_pin_hash is null or p_pin_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid handoff challenge';
  end if;

  perform 1 from public.tag_items
    where id = p_item_id and owner_token_hash = p_owner_token_hash
      and is_lost and lost_at is not null
    for update;
  if not found then
    raise exception 'owner authorization failed or item is not lost';
  end if;

  update public.tag_items
    set return_pin_hash = p_pin_hash, return_pin_expires_at = v_expires_at
    where id = p_item_id;
  insert into public.tag_handoff_challenges (
    item_id, pin_hash, expires_at, failed_attempts, used_at,
    finder_user_id, finder_claim_session_id
  ) values (
    p_item_id, p_pin_hash, v_expires_at, 0, null, null, null
  )
  on conflict (item_id) do update
    set pin_hash = excluded.pin_hash,
        expires_at = excluded.expires_at,
        failed_attempts = 0,
        used_at = null,
        finder_user_id = null,
        finder_claim_session_id = null,
        created_at = now();

  return query select v_expires_at;
end;
$$;

drop function if exists public.complete_tag_handoff(uuid, text, uuid);
create function public.complete_tag_handoff(
  p_item_id uuid,
  p_pin_hash text,
  p_finder_user_id uuid,
  p_claim_session_id uuid,
  p_finder_token_hash text
)
returns table(
  verified boolean,
  coins_awarded integer,
  coins_balance integer,
  coin_bounty_awarded integer,
  return_verified_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item public.tag_items%rowtype;
  v_challenge public.tag_handoff_challenges%rowtype;
  v_claim public.tag_claim_sessions%rowtype;
  v_finder_user_id uuid;
  v_balance integer;
  v_coins_awarded integer := 0;
  v_bounty_awarded integer := 0;
  v_verified_at timestamptz;
  v_owner_balance integer;
begin
  if p_pin_hash is null or p_pin_hash !~ '^[a-f0-9]{64}$'
    or (p_finder_user_id is null and p_claim_session_id is null) then
    return query select false, 0, null::integer, 0, null::timestamptz;
    return;
  end if;

  if p_finder_user_id is not null and not exists (
    select 1 from auth.users where id = p_finder_user_id
  ) then
    return query select false, 0, null::integer, 0, null::timestamptz;
    return;
  end if;

  select * into v_item
    from public.tag_items
    where id = p_item_id
    for update;
  if not found or not v_item.is_lost then
    return query select false, 0, null::integer, 0, null::timestamptz;
    return;
  end if;

  if p_claim_session_id is not null then
    select * into v_claim
      from public.tag_claim_sessions
      where id = p_claim_session_id and item_id = p_item_id
      for share;
    if not found
      or (v_claim.finder_user_id is not null
          and p_finder_user_id is not null
          and v_claim.finder_user_id <> p_finder_user_id)
      or (v_claim.finder_token_hash is not null
          and ((p_finder_token_hash is not null
                and v_claim.finder_token_hash <> p_finder_token_hash)
            or (p_finder_token_hash is null
                and v_claim.finder_user_id is distinct from p_finder_user_id)))
      or (v_claim.finder_user_id is null and v_claim.finder_token_hash is null) then
      return query select false, 0, null::integer, 0, null::timestamptz;
      return;
    end if;
    v_finder_user_id := coalesce(v_claim.finder_user_id, p_finder_user_id);
  else
    v_finder_user_id := p_finder_user_id;
  end if;

  select * into v_challenge
    from public.tag_handoff_challenges
    where item_id = p_item_id
    for update;
  if not found or v_challenge.used_at is not null
    or v_challenge.expires_at <= now() or v_challenge.failed_attempts >= 5
    or v_item.return_pin_expires_at is null
    or v_item.return_pin_expires_at <= now()
    or v_item.return_pin_hash is null
    or v_item.return_pin_hash <> p_pin_hash then
    if found and v_challenge.used_at is null and v_challenge.failed_attempts < 5
      and v_challenge.expires_at > now() and v_challenge.pin_hash <> p_pin_hash then
      update public.tag_handoff_challenges
        set failed_attempts = failed_attempts + 1
        where item_id = p_item_id;
    end if;
    insert into public.tag_handoff_audit (
      item_id, event_type, finder_user_id, finder_claim_session_id
    ) values (p_item_id, 'verification_failed', v_finder_user_id, p_claim_session_id);
    return query select false, 0, null::integer, 0, null::timestamptz;
    return;
  end if;

  if v_challenge.pin_hash <> p_pin_hash then
    update public.tag_handoff_challenges
      set failed_attempts = failed_attempts + 1
      where item_id = p_item_id;
    insert into public.tag_handoff_audit (
      item_id, event_type, finder_user_id, finder_claim_session_id
    ) values (p_item_id, 'verification_failed', v_finder_user_id, p_claim_session_id);
    return query select false, 0, null::integer, 0, null::timestamptz;
    return;
  end if;

  v_verified_at := now();
  update public.tag_handoff_challenges
    set used_at = v_verified_at,
        finder_user_id = v_finder_user_id,
        finder_claim_session_id = p_claim_session_id
    where item_id = p_item_id;
  update public.tag_items
    set is_lost = false,
        return_verified_at = v_verified_at,
        return_pin_hash = null,
        return_pin_expires_at = null
    where id = p_item_id;

  if v_finder_user_id is not null then
    insert into public.tag_profiles (user_id)
      values (v_finder_user_id)
      on conflict (user_id) do nothing;
    update public.tag_profiles
      set coins = coins + 100, updated_at = v_verified_at
      where user_id = v_finder_user_id
      returning coins into v_balance;
    v_coins_awarded := 100;

    if v_item.coin_bounty > 0 and v_item.bounty_paid_at is null then
      if v_item.bounty_escrowed then
        update public.tag_profiles
          set coins = coins + v_item.coin_bounty, updated_at = v_verified_at
          where user_id = v_finder_user_id
          returning coins into v_balance;
        v_bounty_awarded := v_item.coin_bounty;
      elsif v_item.owner_user_id is not null then
        insert into public.tag_profiles (user_id)
          values (v_item.owner_user_id)
          on conflict (user_id) do nothing;
        perform tag_profiles.user_id
          from public.tag_profiles
          where tag_profiles.user_id in (v_item.owner_user_id, v_finder_user_id)
          order by tag_profiles.user_id
          for update;
        select coins into v_owner_balance
          from public.tag_profiles
          where user_id = v_item.owner_user_id;
        if coalesce(v_owner_balance, 0) >= v_item.coin_bounty then
          update public.tag_profiles
            set coins = coins - v_item.coin_bounty, updated_at = v_verified_at
            where user_id = v_item.owner_user_id;
          update public.tag_profiles
            set coins = coins + v_item.coin_bounty, updated_at = v_verified_at
            where user_id = v_finder_user_id
            returning coins into v_balance;
          v_bounty_awarded := v_item.coin_bounty;
        end if;
      end if;
      if v_bounty_awarded > 0 then
        update public.tag_items
          set bounty_escrowed = false, bounty_paid_at = v_verified_at
          where id = p_item_id;
        v_coins_awarded := v_coins_awarded + v_bounty_awarded;
      end if;
    end if;
  elsif v_item.coin_bounty > 0 and v_item.bounty_escrowed
    and v_item.owner_user_id is not null then
    update public.tag_profiles
      set coins = coins + v_item.coin_bounty, updated_at = v_verified_at
      where user_id = v_item.owner_user_id;
    update public.tag_items set bounty_escrowed = false where id = p_item_id;
  end if;

  insert into public.tag_handoff_audit (
    item_id, event_type, finder_user_id, finder_claim_session_id, coin_bounty_awarded
  ) values (
    p_item_id, 'verified_return', v_finder_user_id, p_claim_session_id, v_bounty_awarded
  );

  return query select true, v_coins_awarded, v_balance, v_bounty_awarded, v_verified_at;
end;
$$;

create or replace function public.complete_tag_handoff(
  p_item_id uuid,
  p_pin_hash text,
  p_finder_user_id uuid
)
returns table(verified boolean, coins_awarded integer, coins_balance integer)
language sql
security definer
set search_path = public, pg_temp
as $$
  select result.verified, result.coins_awarded, result.coins_balance
  from public.complete_tag_handoff(p_item_id, p_pin_hash, p_finder_user_id, null, null) as result;
$$;

revoke all on function public.configure_tag_bounty(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.configure_tag_bounty(uuid, uuid, integer) to service_role;
revoke all on function public.create_tag_item_with_bounty(uuid, text, text, text, text, text, text, text, text, text, boolean, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.create_tag_item_with_bounty(uuid, text, text, text, text, text, text, text, text, text, boolean, uuid, integer)
  to service_role;
revoke all on function public.register_legacy_tag(text, text, text, text, text, text, text, text, text, boolean, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.register_legacy_tag(text, text, text, text, text, text, text, text, text, boolean, uuid, integer)
  to service_role;
revoke all on function public.issue_tag_handoff_challenge(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.issue_tag_handoff_challenge(uuid, text, text) to service_role;
revoke all on function public.complete_tag_handoff(uuid, text, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.complete_tag_handoff(uuid, text, uuid, uuid, text) to service_role;
revoke all on function public.complete_tag_handoff(uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.complete_tag_handoff(uuid, text, uuid) to service_role;
