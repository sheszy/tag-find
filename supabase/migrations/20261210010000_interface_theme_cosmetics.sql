insert into public.tag_cosmetic_catalog (id, category, cost, value) values
  ('theme-forest', 'theme', 160, 'forest'),
  ('theme-aurora', 'theme', 180, 'aurora')
on conflict (id) do update
  set category = excluded.category, cost = excluded.cost, value = excluded.value;

create or replace function public.reset_tag_interface_theme(p_user_id uuid)
returns table(customizations jsonb)
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.tag_profiles as profile
    set customizations = profile.customizations - 'theme',
        updated_at = now()
    where profile.user_id = p_user_id
    returning profile.customizations;
$$;

revoke all on function public.reset_tag_interface_theme(uuid)
  from public, anon, authenticated;
grant execute on function public.reset_tag_interface_theme(uuid) to service_role;
