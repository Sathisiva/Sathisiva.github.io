alter table public.profiles
add column username text;

with existing_profiles as (
  select
    user_id,
    lower(split_part(email, '@', 1)) as email_username,
    row_number() over (partition by lower(split_part(email, '@', 1)) order by user_id) as username_position
  from public.profiles
)
update public.profiles as profile
set username = case
  when existing_profiles.username_position = 1
    and existing_profiles.email_username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'
    then existing_profiles.email_username
  else 'user_' || left(replace(profile.user_id::text, '-', ''), 12)
end
from existing_profiles
where profile.user_id = existing_profiles.user_id
  and profile.username is null;

alter table public.profiles
alter column username set not null;

alter table public.profiles
add constraint profiles_username_valid check (
  username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'
);

create unique index profiles_username_lower_unique
on public.profiles (lower(username));
