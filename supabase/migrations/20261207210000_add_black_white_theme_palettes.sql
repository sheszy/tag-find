alter table public.tag_profiles
  drop constraint if exists tag_profiles_theme_palette_check;

alter table public.tag_profiles
  add constraint tag_profiles_theme_palette_check
  check (theme_palette in ('blue', 'green', 'red', 'yellow', 'purple', 'teal', 'black', 'white'));
