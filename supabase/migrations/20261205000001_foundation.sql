-- Fondations : personnes, noms, comptes, profils, audit.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;

-- ---------------------------------------------------------------- normalisation

create function public.immutable_unaccent(text) returns text
language sql immutable strict parallel safe
as $$ select extensions.unaccent('extensions.unaccent'::regdictionary, $1) $$;

create function public.normalize_name(p_name text) returns text
language sql immutable parallel safe
as $$
  select btrim(regexp_replace(
    regexp_replace(lower(public.immutable_unaccent(coalesce(p_name, ''))),
                   E'[\\u064B-\\u065F\\u0670]', '', 'g'),
    E'\\s+', ' ', 'g'))
$$;

-- ---------------------------------------------------------------- tables

create table public.persons (
  id uuid primary key default gen_random_uuid(),
  sex text check (sex in ('M', 'F')),
  birth_year int,
  birth_date date,
  death_year int,
  is_deceased boolean not null default false,
  is_placeholder boolean not null default false,
  guardian_person_id uuid references public.persons (id),
  photo_path text,
  created_by uuid references public.persons (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.person_names (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.persons (id) on delete cascade,
  script text not null check (script in ('latin', 'arabic', 'tifinagh')),
  given_name text not null,
  family_name text,
  name_normalized text generated always as (
    public.normalize_name(coalesce(given_name, '') || ' ' || coalesce(family_name, ''))
  ) stored
);
create index person_names_person_idx on public.person_names (person_id);
create index person_names_trgm_idx on public.person_names using gin (name_normalized extensions.gin_trgm_ops);

create table public.accounts (
  user_id uuid primary key references auth.users (id),
  active_profile_id uuid
);

create table public.profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id),
  person_id uuid not null unique references public.persons (id),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'suspended')),
  role text not null default 'member' check (role in ('member', 'admin')),
  locale text not null default 'fr' check (locale in ('fr', 'ar', 'tmh')),
  pin_hash text,
  consent_at timestamptz not null,
  registration jsonb not null default '{}'
);
create index profiles_user_idx on public.profiles (user_id);

alter table public.accounts
  add constraint accounts_active_profile_fk foreign key (active_profile_id) references public.profiles (id);

create table public.audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor_profile_id uuid,
  table_name text not null,
  row_id uuid,
  action text not null,
  before jsonb,
  after jsonb
);

-- ---------------------------------------------------------------- helpers de session

create function public.current_profile_id() returns uuid
language sql stable security definer set search_path = public
as $$
  select p.id
  from public.accounts a
  join public.profiles p on p.id = a.active_profile_id and p.user_id = a.user_id
  where a.user_id = auth.uid() and p.status = 'approved'
$$;

create function public.current_person_id() returns uuid
language sql stable security definer set search_path = public
as $$
  select person_id from public.profiles where id = public.current_profile_id()
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce((select role = 'admin' from public.profiles where id = public.current_profile_id()), false)
$$;

-- ---------------------------------------------------------------- audit

create function public.audit_row() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.audit_log (actor_profile_id, table_name, row_id, action, before, after)
  values (
    public.current_profile_id(),
    tg_table_name,
    coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end ->> 'id')::uuid, null),
    lower(tg_op),
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) - 'pin_hash' end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) - 'pin_hash' end
  );
  return null;
end
$$;

create trigger persons_audit after insert or update or delete on public.persons
  for each row execute function public.audit_row();
create trigger profiles_audit after insert or update or delete on public.profiles
  for each row execute function public.audit_row();

-- ---------------------------------------------------------------- RLS

alter table public.persons enable row level security;
alter table public.person_names enable row level security;
alter table public.accounts enable row level security;
alter table public.profiles enable row level security;
alter table public.audit_log enable row level security;

create policy persons_read on public.persons for select to authenticated
  using (public.current_person_id() is not null);
create policy person_names_read on public.person_names for select to authenticated
  using (public.current_person_id() is not null);
create policy accounts_read on public.accounts for select to authenticated
  using (user_id = auth.uid());
create policy profiles_read on public.profiles for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy audit_log_read on public.audit_log for select to authenticated
  using (public.is_admin());

revoke all on public.persons, public.person_names, public.accounts, public.profiles, public.audit_log
  from anon, authenticated;
grant select on public.persons, public.person_names, public.accounts, public.profiles, public.audit_log
  to authenticated;
-- pin_hash ne doit jamais être lisible par le client
revoke select on public.profiles from authenticated;
grant select (id, user_id, person_id, status, role, locale, consent_at, registration)
  on public.profiles to authenticated;

-- ---------------------------------------------------------------- RPC

create function public.register_profile(
  p_names jsonb, p_sex text, p_birth_year int, p_registration jsonb, p_pin text default null
) returns uuid
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_user uuid := auth.uid();
  v_person uuid;
  v_profile uuid;
  v_name jsonb;
begin
  if v_user is null then raise exception 'KW_FORBIDDEN'; end if;
  if p_names is null or jsonb_typeof(p_names) <> 'array' or jsonb_array_length(p_names) < 1
     or p_sex is null or p_sex not in ('M', 'F')
     or p_birth_year is null
     or (p_registration is not null and jsonb_typeof(p_registration) <> 'object') then
    raise exception 'KW_INVALID';
  end if;
  for v_name in select * from jsonb_array_elements(p_names) loop
    if jsonb_typeof(v_name) <> 'object'
       or (v_name ->> 'script') is null or (v_name ->> 'script') not in ('latin', 'arabic', 'tifinagh')
       or btrim(coalesce(v_name ->> 'given_name', '')) = '' then
      raise exception 'KW_INVALID';
    end if;
  end loop;
  if extract(year from now())::int - p_birth_year < 18 then
    raise exception 'KW_UNDERAGE';
  end if;

  insert into public.accounts (user_id) values (v_user) on conflict do nothing;

  v_person := gen_random_uuid();
  insert into public.persons (id, sex, birth_year, created_by) values (v_person, p_sex, p_birth_year, v_person);

  insert into public.person_names (person_id, script, given_name, family_name)
  select v_person, n ->> 'script', btrim(n ->> 'given_name'), nullif(btrim(coalesce(n ->> 'family_name', '')), '')
  from jsonb_array_elements(p_names) n;

  insert into public.profiles (user_id, person_id, pin_hash, consent_at, registration)
  values (v_user, v_person,
          case when p_pin is not null then crypt(p_pin, gen_salt('bf')) end,
          now(), coalesce(p_registration, '{}'::jsonb))
  returning id into v_profile;

  return v_profile;
end
$$;

create function public.my_profiles()
returns table (profile_id uuid, person_id uuid, display_name text, status text, has_pin boolean)
language sql stable security definer set search_path = public
as $$
  select p.id, p.person_id,
    (select btrim(n.given_name || ' ' || coalesce(n.family_name, ''))
       from public.person_names n
      where n.person_id = p.person_id
      order by case n.script when 'latin' then 1 when 'arabic' then 2 else 3 end, n.id
      limit 1),
    p.status, p.pin_hash is not null
  from public.profiles p
  where p.user_id = auth.uid()
  order by p.id
$$;

create function public.switch_profile(p_profile_id uuid, p_pin text default null) returns void
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_user uuid := auth.uid();
  v_hash text;
  v_owner uuid;
begin
  if v_user is null then raise exception 'KW_FORBIDDEN'; end if;
  select user_id, pin_hash into v_owner, v_hash from public.profiles where id = p_profile_id;
  if v_owner is distinct from v_user then raise exception 'KW_FORBIDDEN'; end if;
  if v_hash is not null and (p_pin is null or crypt(p_pin, v_hash) <> v_hash) then
    raise exception 'KW_BAD_PIN';
  end if;
  insert into public.accounts (user_id, active_profile_id) values (v_user, p_profile_id)
  on conflict (user_id) do update set active_profile_id = excluded.active_profile_id;
end
$$;

revoke execute on all functions in schema public from public, anon;
grant execute on function
  public.normalize_name(text), public.current_profile_id(), public.current_person_id(), public.is_admin(),
  public.register_profile(jsonb, text, int, jsonb, text), public.my_profiles(),
  public.switch_profile(uuid, text)
to authenticated;
