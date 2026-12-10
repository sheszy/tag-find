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

revoke all on function public.issue_tag_handoff_challenge(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.issue_tag_handoff_challenge(uuid, text, text)
  to service_role;
