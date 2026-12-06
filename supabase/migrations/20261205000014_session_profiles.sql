-- I4 : profil actif propre à chaque session Supabase Auth (claim session_id du JWT), et non plus
-- partagé par tous les appareils d'un compte : sur le PC du mari (profil A), le choix du profil B
-- sur le téléphone de l'épouse ne change plus rien. Sans claim session_id (ancien jeton), repli sur
-- accounts.active_profile_id (comportement précédent, par compte).

create table public.session_profiles (
  session_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  updated_at timestamptz not null default now()
);
create index session_profiles_user_idx on public.session_profiles (user_id);
create index session_profiles_profile_idx on public.session_profiles (profile_id);
alter table public.session_profiles enable row level security;
revoke all on public.session_profiles from public, anon, authenticated;

-- Session Supabase Auth de la requête (claim session_id), null si absente ou mal formée.
create function public.kw_session_id() returns uuid
language plpgsql stable set search_path = public
as $$
declare
  v text := nullif(current_setting('request.jwt.claims', true), '')::json ->> 'session_id';
begin
  if v is null or v !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  return v::uuid;
end
$$;

-- Profil choisi (switch_profile) par cette session, quel que soit son statut ; toujours un profil
-- du compte appelant.
create function public.kw_selected_profile_id() returns uuid
language sql stable security definer set search_path = public
as $$
  select case when kw_session_id() is not null then
    (select p.id from session_profiles s join profiles p on p.id = s.profile_id and p.user_id = s.user_id
      where s.session_id = kw_session_id() and s.user_id = auth.uid())
  else
    (select p.id from accounts a join profiles p on p.id = a.active_profile_id and p.user_id = a.user_id
      where a.user_id = auth.uid())
  end
$$;

create or replace function public.current_profile_id() returns uuid
language sql stable security definer set search_path = public
as $$
  select p.id from public.profiles p where p.id = public.kw_selected_profile_id() and p.status = 'approved'
$$;

-- Comme en 20261205000011, sauf : le choix est enregistré pour la session (sinon pour le compte).
create or replace function public.switch_profile(p_profile_id uuid, p_pin text default null) returns text
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_user uuid := auth.uid();
  v_session uuid := kw_session_id();
  v_owner uuid;
  v_result text;
begin
  if v_user is null then raise exception 'KW_FORBIDDEN'; end if;
  select user_id into v_owner from public.profiles where id = p_profile_id;
  if v_owner is distinct from v_user then raise exception 'KW_FORBIDDEN'; end if;
  v_result := kw_check_pin(p_profile_id, p_pin);
  if v_result <> 'ok' then return v_result; end if;
  insert into public.accounts (user_id) values (v_user) on conflict do nothing;
  if v_session is not null then
    insert into public.session_profiles (session_id, user_id, profile_id) values (v_session, v_user, p_profile_id)
    on conflict (session_id) do update
      set profile_id = excluded.profile_id, updated_at = now()
      where session_profiles.user_id = excluded.user_id;
  else
    update public.accounts set active_profile_id = p_profile_id where user_id = v_user;
  end if;
  return 'ok';
end
$$;

-- Comme en 20261205000011 : langue du profil choisi par la session, même en attente de validation.
create or replace function public.set_locale(p_locale text)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_profile uuid;
begin
  select p.id into v_profile from profiles p
   where p.id = kw_selected_profile_id() and p.status in ('pending', 'approved');
  if v_profile is null then raise exception 'KW_FORBIDDEN'; end if;
  if p_locale is null or p_locale not in ('fr', 'ar', 'tmh') then raise exception 'KW_INVALID'; end if;
  update profiles set locale = p_locale where id = v_profile;
end
$$;

-- Comme en 20261205000008, sauf : « profil sélectionné » = celui de la session (kw_selected_profile_id).
create or replace function public.delete_my_profile(p_profile uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_person uuid;
  v_pin text;
  v_active uuid;
  v_persons uuid[];
begin
  select person_id, pin_hash into v_person, v_pin from profiles where id = p_profile and user_id = v_user;
  if v_user is null or not found then
    raise exception 'KW_FORBIDDEN';
  end if;
  perform 1 from accounts where user_id = v_user for update;
  v_active := kw_selected_profile_id();
  if v_active is distinct from p_profile and v_pin is not null then
    raise exception 'KW_FORBIDDEN';
  end if;

  delete from person_private where person_id = v_person;
  delete from visibility_settings where person_id = v_person;
  delete from notifications where recipient_person = v_person;
  update accounts set active_profile_id = null where user_id = v_user and active_profile_id = p_profile;
  delete from profiles where id = p_profile;
  update persons set photo_path = null, guardian_person_id = null, updated_at = now() where id = v_person;

  -- la personne et les fiches fusionnées en elle (récursivement, d'après les lignes 'merge')
  with recursive m (id) as (
    select v_person
    union
    select (a.after ->> 'dropped')::uuid
      from audit_log a join m on a.row_id = m.id
     where a.table_name = 'persons' and a.action = 'merge' and a.after ? 'dropped'
  )
  select array_agg(id) into v_persons from m;

  update audit_log
     set before = case when before is not null then '{"anonymized": true}'::jsonb end,
         after = case when after is not null then '{"anonymized": true}'::jsonb end
   where (table_name in ('persons', 'person_private', 'visibility_settings') and row_id = any(v_persons))
      or (table_name = 'profiles' and row_id = p_profile)
      or (table_name in ('person_names', 'profiles')
          and ((before ->> 'person_id')::uuid = any(v_persons) or (after ->> 'person_id')::uuid = any(v_persons)));
end
$$;

revoke execute on function public.kw_session_id(), public.kw_selected_profile_id()
  from public, anon, authenticated;
