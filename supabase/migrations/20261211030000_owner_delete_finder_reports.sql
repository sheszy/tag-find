create or replace function public.delete_owner_finder_report(
  p_item_id uuid,
  p_report_id uuid,
  p_owner_token_hash text
)
returns table(deleted boolean)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item_id uuid;
  v_claim_session_id uuid;
begin
  if p_item_id is null
    or p_report_id is null
    or p_owner_token_hash is null
    or p_owner_token_hash !~ '^[a-f0-9]{64}$' then
    return query select false;
    return;
  end if;

  select item.id into v_item_id
    from public.tag_items as item
    where item.id = p_item_id
      and item.owner_token_hash = p_owner_token_hash
    for update;
  if not found then
    return query select false;
    return;
  end if;

  select report.claim_session_id into v_claim_session_id
    from public.finder_reports as report
    where report.id = p_report_id
      and report.item_id = p_item_id
    for update;
  if found then
    if v_claim_session_id is not null then
      delete from public.messages as message
        where message.claim_session_id = v_claim_session_id;
      delete from public.tag_claim_sessions as claim
        where claim.id = v_claim_session_id
          and claim.item_id = p_item_id;
    end if;
    delete from public.finder_reports as report
      where report.id = p_report_id
        and report.item_id = p_item_id;
  end if;

  select pending.claim_session_id into v_claim_session_id
    from public.legacy_pending_reports as pending
    where pending.id = p_report_id
      and pending.legacy_item_id = p_item_id
    for update;
  if found then
    delete from public.legacy_pending_messages as message
      where message.claim_session_id = v_claim_session_id;
    delete from public.legacy_pending_reports as pending
      where pending.id = p_report_id
        and pending.legacy_item_id = p_item_id;
  end if;

  return query select true;
end;
$$;

revoke all on function public.delete_owner_finder_report(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.delete_owner_finder_report(uuid, uuid, text)
  to service_role;

notify pgrst, 'reload schema';
