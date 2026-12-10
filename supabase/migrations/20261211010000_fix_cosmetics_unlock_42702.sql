create or replace function public.purchase_tag_cosmetic(p_user_id uuid, p_cosmetic_id text)
returns table(purchased boolean, coins integer, unlocked_items jsonb)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cost integer;
  v_coins integer;
  v_unlocked jsonb;
begin
  select catalog.cost into v_cost
    from public.tag_cosmetic_catalog as catalog
    where catalog.id = p_cosmetic_id;
  if not found then
    raise exception 'unknown cosmetic';
  end if;

  insert into public.tag_profiles (user_id)
    values (p_user_id) on conflict (user_id) do nothing;
  select profile.coins, profile.unlocked_items
    into v_coins, v_unlocked
    from public.tag_profiles as profile
    where profile.user_id = p_user_id
    for update;

  if v_unlocked ? p_cosmetic_id then
    return query select false, v_coins, v_unlocked;
    return;
  end if;
  if v_coins < v_cost then
    return query select false, v_coins, v_unlocked;
    return;
  end if;

  update public.tag_profiles as profile
    set coins = profile.coins - v_cost,
        unlocked_items = profile.unlocked_items || jsonb_build_array(p_cosmetic_id),
        updated_at = now()
    where profile.user_id = p_user_id
    returning profile.coins, profile.unlocked_items
      into v_coins, v_unlocked;
  return query select true, v_coins, v_unlocked;
end;
$$;

create or replace function public.equip_tag_cosmetic(p_user_id uuid, p_cosmetic_id text)
returns table(equipped boolean, customizations jsonb)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_category text;
  v_value text;
  v_customizations jsonb;
begin
  select catalog.category, catalog.value into v_category, v_value
    from public.tag_cosmetic_catalog as catalog
    where catalog.id = p_cosmetic_id;
  if not found then
    raise exception 'unknown cosmetic';
  end if;

  update public.tag_profiles as profile
    set customizations = jsonb_set(
          profile.customizations,
          array[v_category],
          to_jsonb(v_value),
          true
        ),
        updated_at = now()
    where profile.user_id = p_user_id
      and profile.unlocked_items ? p_cosmetic_id
    returning profile.customizations into v_customizations;
  if not found then
    select profile.customizations into v_customizations
      from public.tag_profiles as profile
      where profile.user_id = p_user_id;
    return query select false, coalesce(v_customizations, '{}'::jsonb);
    return;
  end if;
  return query select true, v_customizations;
end;
$$;

create or replace function public.unequip_tag_cosmetic(p_user_id uuid, p_cosmetic_id text)
returns table(unequipped boolean, customizations jsonb)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_category text;
  v_value text;
  v_customizations jsonb;
begin
  select catalog.category, catalog.value into v_category, v_value
    from public.tag_cosmetic_catalog as catalog
    where catalog.id = p_cosmetic_id;
  if not found then
    raise exception 'unknown cosmetic';
  end if;

  update public.tag_profiles as profile
    set customizations = profile.customizations - v_category,
        updated_at = now()
    where profile.user_id = p_user_id
      and profile.unlocked_items ? p_cosmetic_id
      and profile.customizations ->> v_category = v_value
    returning profile.customizations into v_customizations;
  if not found then
    select profile.customizations into v_customizations
      from public.tag_profiles as profile
      where profile.user_id = p_user_id;
    return query select false, coalesce(v_customizations, '{}'::jsonb);
    return;
  end if;
  return query select true, v_customizations;
end;
$$;

revoke all on function public.purchase_tag_cosmetic(uuid, text)
  from public, anon, authenticated;
grant execute on function public.purchase_tag_cosmetic(uuid, text) to service_role;
revoke all on function public.equip_tag_cosmetic(uuid, text)
  from public, anon, authenticated;
grant execute on function public.equip_tag_cosmetic(uuid, text) to service_role;
revoke all on function public.unequip_tag_cosmetic(uuid, text)
  from public, anon, authenticated;
grant execute on function public.unequip_tag_cosmetic(uuid, text) to service_role;

notify pgrst, 'reload schema';
