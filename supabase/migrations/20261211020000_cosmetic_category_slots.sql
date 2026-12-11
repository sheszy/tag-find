update public.tag_profiles as profile
set customizations =
  (
    profile.customizations
      - array['wallpaper', 'card_style', 'qr_frame', 'qr_palette', 'qr_corner', 'qr_badge']::text[]
  )
  || case
    when coalesce(profile.customizations ->> 'card_style', profile.customizations ->> 'wallpaper') is not null
      then jsonb_build_object(
        'dashboard_style',
        coalesce(profile.customizations ->> 'card_style', profile.customizations ->> 'wallpaper')
      )
    else '{}'::jsonb
  end
  || case
    when coalesce(
      profile.customizations ->> 'qr_frame',
      profile.customizations ->> 'qr_palette',
      profile.customizations ->> 'qr_corner',
      profile.customizations ->> 'qr_badge'
    ) is not null
      then jsonb_build_object(
        'qr_design',
        coalesce(
          profile.customizations ->> 'qr_frame',
          profile.customizations ->> 'qr_palette',
          profile.customizations ->> 'qr_corner',
          profile.customizations ->> 'qr_badge'
        )
      )
    else '{}'::jsonb
  end
where profile.customizations ?| array[
  'wallpaper', 'card_style', 'qr_frame', 'qr_palette', 'qr_corner', 'qr_badge'
];

create or replace function public.equip_tag_cosmetic(p_user_id uuid, p_cosmetic_id text)
returns table(equipped boolean, customizations jsonb)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_category text;
  v_slot text;
  v_value text;
  v_legacy_keys text[] := array[]::text[];
  v_customizations jsonb;
begin
  select catalog.category, catalog.value
    into v_category, v_value
    from public.tag_cosmetic_catalog as catalog
    where catalog.id = p_cosmetic_id;
  if not found then
    raise exception 'unknown cosmetic';
  end if;

  if v_category = 'theme' then
    v_slot := 'theme';
  elsif v_category in ('wallpaper', 'card_style') then
    v_slot := 'dashboard_style';
    v_legacy_keys := array['wallpaper', 'card_style'];
  elsif v_category in ('qr_frame', 'qr_palette', 'qr_corner', 'qr_badge') then
    v_slot := 'qr_design';
    v_legacy_keys := array['qr_frame', 'qr_palette', 'qr_corner', 'qr_badge'];
  else
    raise exception 'unsupported cosmetic category';
  end if;

  update public.tag_profiles as profile
    set customizations =
          (profile.customizations - v_legacy_keys)
          || jsonb_build_object(v_slot, v_value),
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
  v_slot text;
  v_value text;
  v_legacy_keys text[] := array[]::text[];
  v_customizations jsonb;
begin
  select catalog.category, catalog.value
    into v_category, v_value
    from public.tag_cosmetic_catalog as catalog
    where catalog.id = p_cosmetic_id;
  if not found then
    raise exception 'unknown cosmetic';
  end if;

  if v_category = 'theme' then
    v_slot := 'theme';
  elsif v_category in ('wallpaper', 'card_style') then
    v_slot := 'dashboard_style';
    v_legacy_keys := array['wallpaper', 'card_style'];
  elsif v_category in ('qr_frame', 'qr_palette', 'qr_corner', 'qr_badge') then
    v_slot := 'qr_design';
    v_legacy_keys := array['qr_frame', 'qr_palette', 'qr_corner', 'qr_badge'];
  else
    raise exception 'unsupported cosmetic category';
  end if;

  update public.tag_profiles as profile
    set customizations =
          (profile.customizations - v_slot - v_legacy_keys),
        updated_at = now()
    where profile.user_id = p_user_id
      and profile.unlocked_items ? p_cosmetic_id
      and profile.customizations ->> v_slot = v_value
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

create or replace function public.reset_tag_cosmetic_category(p_user_id uuid, p_category text)
returns table(customizations jsonb)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_legacy_keys text[] := array[]::text[];
  v_customizations jsonb;
begin
  if p_category = 'theme' then
    v_legacy_keys := array[]::text[];
  elsif p_category = 'dashboard_style' then
    v_legacy_keys := array['wallpaper', 'card_style'];
  elsif p_category = 'qr_design' then
    v_legacy_keys := array['qr_frame', 'qr_palette', 'qr_corner', 'qr_badge'];
  else
    raise exception 'unsupported cosmetic category';
  end if;

  update public.tag_profiles as profile
    set customizations = profile.customizations - p_category - v_legacy_keys,
        updated_at = now()
    where profile.user_id = p_user_id
    returning profile.customizations into v_customizations;
  if not found then
    raise exception 'profile not found';
  end if;

  return query select v_customizations;
end;
$$;

revoke all on function public.equip_tag_cosmetic(uuid, text)
  from public, anon, authenticated;
grant execute on function public.equip_tag_cosmetic(uuid, text) to service_role;
revoke all on function public.unequip_tag_cosmetic(uuid, text)
  from public, anon, authenticated;
grant execute on function public.unequip_tag_cosmetic(uuid, text) to service_role;
revoke all on function public.reset_tag_cosmetic_category(uuid, text)
  from public, anon, authenticated;
grant execute on function public.reset_tag_cosmetic_category(uuid, text) to service_role;

notify pgrst, 'reload schema';
