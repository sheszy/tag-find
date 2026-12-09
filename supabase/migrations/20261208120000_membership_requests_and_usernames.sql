alter table public.tag_profiles
  add column if not exists username text
    check (username is null or username ~ '^[A-Za-z0-9._-]{3,32}$');

create table if not exists public.tag_membership_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  payment_method text not null check (payment_method in ('gcash', 'stripe', 'paymongo', 'other')),
  reference_code text not null check (char_length(reference_code) between 4 and 128),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create unique index if not exists tag_membership_requests_method_reference_idx
  on public.tag_membership_requests (payment_method, lower(reference_code));
create index if not exists tag_membership_requests_pending_idx
  on public.tag_membership_requests (submitted_at)
  where status = 'pending';

alter table public.tag_membership_requests enable row level security;
revoke all on public.tag_membership_requests from anon, authenticated;
grant select, insert, update, delete on public.tag_membership_requests to service_role;
