alter table public.tag_items
  add column if not exists legacy_id text;

create unique index if not exists tag_items_legacy_id_idx
  on public.tag_items (legacy_id)
  where legacy_id is not null;

alter table public.finder_reports
  add column if not exists photo_data_url text not null default '';

alter table public.tag_claim_sessions
  alter column finder_user_id drop not null,
  add column if not exists finder_token_hash text;

create table if not exists public.legacy_pending_items (
  id uuid primary key default gen_random_uuid(),
  legacy_id text not null unique,
  name text not null,
  category text not null default 'Item',
  owner_name text not null,
  is_lost boolean not null,
  created_at timestamptz not null default now()
);

create table if not exists public.legacy_pending_reports (
  id uuid primary key default gen_random_uuid(),
  legacy_item_id uuid not null references public.legacy_pending_items(id) on delete cascade,
  notes text not null check (char_length(notes) between 2 and 1000),
  coords text not null default '' check (char_length(coords) <= 64),
  photo_data_url text not null default '' check (char_length(photo_data_url) <= 600000),
  claim_session_id uuid not null unique default gen_random_uuid(),
  finder_user_id uuid references auth.users(id) on delete set null,
  finder_token_hash text not null check (char_length(finder_token_hash) = 64),
  created_at timestamptz not null default now()
);

create table if not exists public.legacy_pending_messages (
  id uuid primary key default gen_random_uuid(),
  claim_session_id uuid not null references public.legacy_pending_reports(claim_session_id) on delete cascade,
  sender_role text not null check (sender_role = 'finder'),
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);

alter table public.legacy_pending_items enable row level security;
alter table public.legacy_pending_reports enable row level security;
alter table public.legacy_pending_messages enable row level security;
revoke all on public.legacy_pending_items, public.legacy_pending_reports, public.legacy_pending_messages
  from anon, authenticated;
grant select, insert, update, delete on public.legacy_pending_items,
  public.legacy_pending_reports, public.legacy_pending_messages to service_role;

drop function if exists public.submit_finder_report(uuid, text, text, text, uuid);
drop function if exists public.submit_finder_report(uuid, text, text, text, text, uuid, text);

create or replace function public.submit_finder_report(
  p_item_id uuid,
  p_notes text,
  p_coords text,
  p_photo_data_url text,
  p_ip_hash text,
  p_finder_user_id uuid default null,
  p_finder_token_hash text default null
)
returns setof public.finder_reports
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer;
  v_claim_session_id uuid;
begin
  if p_notes is null or char_length(trim(p_notes)) < 2 or char_length(p_notes) > 1000
    or char_length(coalesce(p_coords, '')) > 64
    or p_photo_data_url is null or char_length(p_photo_data_url) > 600000
    or p_ip_hash is null or char_length(p_ip_hash) <> 64
    or p_finder_token_hash is null or char_length(p_finder_token_hash) <> 64 then
    raise exception 'invalid finder report';
  end if;

  if p_finder_user_id is not null and not exists (
    select 1 from auth.users where id = p_finder_user_id
  ) then
    raise exception 'invalid finder account';
  end if;

  delete from public.public_api_rate_limits
    where window_start < date_trunc('hour', now()) - interval '1 day';

  insert into public.public_api_rate_limits (ip_hash, window_start, report_count)
  values (p_ip_hash, date_trunc('hour', now()), 1)
  on conflict (ip_hash, window_start)
  do update set report_count = public.public_api_rate_limits.report_count + 1
  returning report_count into v_count;

  if v_count > 10 then
    raise exception 'finder report rate limit exceeded';
  end if;

  perform 1 from public.tag_items where id = p_item_id for update;
  if not found then
    raise exception 'item not found';
  end if;

  insert into public.tag_claim_sessions (item_id, finder_user_id, finder_token_hash)
  values (p_item_id, p_finder_user_id, p_finder_token_hash)
  returning id into v_claim_session_id;

  return query
    insert into public.finder_reports (
      item_id, notes, coords, photo_data_url, claim_session_id
    )
    values (
      p_item_id,
      trim(p_notes),
      coalesce(trim(p_coords), ''),
      coalesce(p_photo_data_url, ''),
      v_claim_session_id
    )
    returning *;
end;
$$;

revoke all on function public.submit_finder_report(uuid, text, text, text, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.submit_finder_report(uuid, text, text, text, text, uuid, text)
  to service_role;

create or replace function public.submit_pending_legacy_finder_report(
  p_legacy_id text,
  p_name text,
  p_category text,
  p_owner_name text,
  p_is_lost boolean,
  p_notes text,
  p_coords text,
  p_photo_data_url text,
  p_ip_hash text,
  p_finder_user_id uuid,
  p_finder_token_hash text
)
returns table (
  id uuid,
  item_id uuid,
  notes text,
  coords text,
  photo_data_url text,
  claim_session_id uuid,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item_id uuid;
  v_count integer;
begin
  if p_legacy_id is null or p_legacy_id !~ '^[a-zA-Z0-9._-]{1,120}$'
    or p_name is null or char_length(trim(p_name)) not between 1 and 120
    or p_category is null or char_length(p_category) > 60
    or p_owner_name is null or char_length(trim(p_owner_name)) not between 1 and 120
    or p_notes is null or char_length(trim(p_notes)) not between 2 and 1000
    or char_length(coalesce(p_coords, '')) > 64
    or p_photo_data_url is null or char_length(p_photo_data_url) > 600000
    or p_ip_hash is null or char_length(p_ip_hash) <> 64
    or p_finder_token_hash is null or char_length(p_finder_token_hash) <> 64 then
    raise exception 'invalid legacy finder report';
  end if;

  if p_finder_user_id is not null and not exists (
    select 1 from auth.users where auth.users.id = p_finder_user_id
  ) then
    raise exception 'invalid finder account';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_legacy_id, 0));
  select tag_items.id into v_item_id
    from public.tag_items
    where tag_items.legacy_id = p_legacy_id
    for update;
  if found then
    return query
      select report.id, report.item_id, report.notes, report.coords,
        report.photo_data_url, report.claim_session_id, report.created_at
      from public.submit_finder_report(
        v_item_id, p_notes, p_coords, p_photo_data_url, p_ip_hash,
        p_finder_user_id, p_finder_token_hash
      ) as report;
    return;
  end if;

  delete from public.public_api_rate_limits
    where window_start < date_trunc('hour', now()) - interval '1 day';
  insert into public.public_api_rate_limits (ip_hash, window_start, report_count)
  values (p_ip_hash, date_trunc('hour', now()), 1)
  on conflict (ip_hash, window_start)
  do update set report_count = public.public_api_rate_limits.report_count + 1
  returning report_count into v_count;
  if v_count > 10 then
    raise exception 'finder report rate limit exceeded';
  end if;

  insert into public.legacy_pending_items (legacy_id, name, category, owner_name, is_lost)
  values (p_legacy_id, trim(p_name), p_category, trim(p_owner_name), p_is_lost)
  on conflict (legacy_id) do update
    set name = excluded.name, category = excluded.category,
        owner_name = excluded.owner_name, is_lost = excluded.is_lost
  returning legacy_pending_items.id into v_item_id;

  return query
    insert into public.legacy_pending_reports (
      legacy_item_id, notes, coords, photo_data_url, finder_user_id, finder_token_hash
    )
    values (
      v_item_id, trim(p_notes), coalesce(trim(p_coords), ''),
      p_photo_data_url, p_finder_user_id, p_finder_token_hash
    )
    returning legacy_pending_reports.id, legacy_pending_reports.legacy_item_id,
      legacy_pending_reports.notes, legacy_pending_reports.coords,
      legacy_pending_reports.photo_data_url, legacy_pending_reports.claim_session_id,
      legacy_pending_reports.created_at;
end;
$$;

revoke all on function public.submit_pending_legacy_finder_report(text, text, text, text, boolean, text, text, text, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.submit_pending_legacy_finder_report(text, text, text, text, boolean, text, text, text, text, uuid, text)
  to service_role;

create or replace function public.register_legacy_tag(
  p_legacy_id text,
  p_owner_token_hash text,
  p_name text,
  p_category text,
  p_owner_name text,
  p_contact text,
  p_reward text,
  p_message text,
  p_offline_instructions text,
  p_is_lost boolean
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
    or char_length(coalesce(p_contact, '')) > 240 or char_length(coalesce(p_reward, '')) > 120
    or char_length(coalesce(p_message, '')) > 500
    or char_length(coalesce(p_offline_instructions, '')) > 240 then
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
      offline_instructions = p_offline_instructions, is_lost = p_is_lost
      where id = v_item_id;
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
    reward, message, offline_instructions, is_lost
  )
  values (
    v_item_id, p_legacy_id, p_owner_token_hash, trim(p_name), p_category,
    trim(p_owner_name), p_contact, p_reward, p_message, p_offline_instructions, p_is_lost
  );

  for v_pending_report in
    select * from public.legacy_pending_reports
    where legacy_item_id = v_item_id
    order by created_at
  loop
    insert into public.tag_claim_sessions (id, item_id, finder_user_id, finder_token_hash)
    values (
      v_pending_report.claim_session_id, v_item_id,
      v_pending_report.finder_user_id, v_pending_report.finder_token_hash
    );
    insert into public.finder_reports (
      id, item_id, notes, coords, photo_data_url, claim_session_id, created_at
    )
    values (
      v_pending_report.id, v_item_id, v_pending_report.notes, v_pending_report.coords,
      v_pending_report.photo_data_url, v_pending_report.claim_session_id,
      v_pending_report.created_at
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

revoke all on function public.register_legacy_tag(text, text, text, text, text, text, text, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.register_legacy_tag(text, text, text, text, text, text, text, text, text, boolean)
  to service_role;

create or replace function public.send_tag_message(
  p_item_id uuid,
  p_claim_session_id uuid,
  p_sender_role text,
  p_sender_user_id uuid,
  p_body text
)
returns setof public.messages
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claim public.tag_claim_sessions%rowtype;
begin
  if p_sender_role not in ('owner', 'finder')
    or char_length(trim(p_body)) not between 1 and 4000 then
    raise exception 'invalid message';
  end if;

  perform 1 from public.tag_items where id = p_item_id for update;
  if not found then
    raise exception 'item not found';
  end if;

  select * into v_claim
    from public.tag_claim_sessions
    where id = p_claim_session_id and item_id = p_item_id
    for update;
  if not found or v_claim.closed_at is not null then
    raise exception 'claim is closed';
  end if;

  if (p_sender_role = 'finder' and p_sender_user_id is distinct from v_claim.finder_user_id)
    or (p_sender_role = 'owner' and p_sender_user_id is not null) then
    raise exception 'message sender does not belong to this claim';
  end if;

  return query
    insert into public.messages (claim_session_id, sender_user_id, sender_role, body)
    values (p_claim_session_id, p_sender_user_id, p_sender_role, trim(p_body))
    returning *;
end;
$$;

revoke all on function public.send_tag_message(uuid, uuid, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.send_tag_message(uuid, uuid, text, uuid, text)
  to service_role;
