create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  is_admin boolean not null default false,
  permissions text[] not null default '{}',
  constraint profiles_permissions_valid check (
    permissions <@ array['trips', 'stock', 'franchises', 'rents', 'trucks']::text[]
  )
);

alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;

create or replace function public.current_user_is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where user_id = (select auth.uid())
      and is_admin
  );
$$;

create or replace function public.user_can_view_section(section_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where user_id = (select auth.uid())
      and (is_admin or section_name = any(permissions))
  );
$$;

revoke all on function public.current_user_is_admin() from public, anon;
revoke all on function public.user_can_view_section(text) from public, anon;
grant execute on function public.current_user_is_admin() to authenticated;
grant execute on function public.user_can_view_section(text) to authenticated;

create policy "Users can read their own profile and admins can read all profiles"
on public.profiles
for select
to authenticated
using ((select auth.uid()) = user_id or (select public.current_user_is_admin()));

create table public.app_sections (
  section text primary key check (section in ('trips', 'stock', 'franchises', 'rents', 'trucks')),
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.app_sections enable row level security;
revoke all on public.app_sections from anon, authenticated;
grant select, insert, update, delete on public.app_sections to authenticated;

create policy "Users can read sections they are permitted to view"
on public.app_sections
for select
to authenticated
using ((select public.user_can_view_section(section)));

create policy "Only admins can insert sections"
on public.app_sections
for insert
to authenticated
with check ((select public.current_user_is_admin()));

create policy "Only admins can update sections"
on public.app_sections
for update
to authenticated
using ((select public.current_user_is_admin()))
with check ((select public.current_user_is_admin()));

create policy "Only admins can delete sections"
on public.app_sections
for delete
to authenticated
using ((select public.current_user_is_admin()));
