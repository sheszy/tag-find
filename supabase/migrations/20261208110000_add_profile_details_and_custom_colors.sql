alter table public.tag_profiles
  add column if not exists background_color text not null default '#00008b'
    check (background_color ~ '^#[0-9a-fA-F]{6}$'),
  add column if not exists accent_color text not null default '#60a5fa'
    check (accent_color ~ '^#[0-9a-fA-F]{6}$'),
  add column if not exists full_name text
    check (full_name is null or char_length(full_name) <= 100),
  add column if not exists birthday date,
  add column if not exists phone text
    check (phone is null or char_length(phone) <= 40),
  add column if not exists profile_notes text
    check (profile_notes is null or char_length(profile_notes) <= 500),
  add column if not exists avatar_data_url text
    check (avatar_data_url is null or char_length(avatar_data_url) <= 550000);
