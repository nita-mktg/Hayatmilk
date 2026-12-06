-- Réglages (lecture groupée, PIN, langue) et abonnements aux notifications push.
-- La table push_subscriptions n'est lisible que par la fonction Edge (clé service) ; le client passe
-- par save_push_subscription / delete_push_subscription.

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index push_subscriptions_profile_idx on public.push_subscriptions (profile_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from public, anon, authenticated;

-- L'endpoint est propre à un navigateur : s'il existait pour un autre profil (téléphone partagé),
-- il passe au profil actif.
create function public.save_push_subscription(p_sub jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_profile uuid := current_profile_id();
begin
  if v_profile is null then raise exception 'KW_FORBIDDEN'; end if;
  if p_sub is null or jsonb_typeof(p_sub) <> 'object'
     or jsonb_typeof(p_sub -> 'endpoint') is distinct from 'string'
     or coalesce(p_sub ->> 'endpoint', '') = ''
     or jsonb_typeof(p_sub #> '{keys,p256dh}') is distinct from 'string'
     or jsonb_typeof(p_sub #> '{keys,auth}') is distinct from 'string' then
    raise exception 'KW_INVALID';
  end if;
  insert into push_subscriptions (profile_id, endpoint, p256dh, auth)
  values (v_profile, p_sub ->> 'endpoint', p_sub #>> '{keys,p256dh}', p_sub #>> '{keys,auth}')
  on conflict (endpoint) do update
    set profile_id = excluded.profile_id, p256dh = excluded.p256dh, auth = excluded.auth;
end
$$;

create function public.delete_push_subscription(p_endpoint text)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_profile uuid := current_profile_id();
begin
  if v_profile is null then raise exception 'KW_FORBIDDEN'; end if;
  delete from push_subscriptions where endpoint = p_endpoint and profile_id = v_profile;
end
$$;

-- Réglages de p_person (soi-même ou pupille) en un appel : visibilité (valeurs par défaut
-- appliquées), données privées, fiche.
create function public.my_settings(p_person uuid default public.current_person_id())
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if p_person is null or not kw_is_self_or_guardian(p_person, current_person_id()) then
    raise exception 'KW_FORBIDDEN';
  end if;
  return jsonb_build_object(
    'visibility', (select jsonb_build_object(
        'phone', coalesce(v.phone, 'close'),
        'birth_date', coalesce(v.birth_date, 'close'),
        'city', coalesce(v.city, 'all'),
        'photos', coalesce(v.photos, 'close'))
      from (select 1) one left join visibility_settings v on v.person_id = p_person),
    'private', (select jsonb_build_object(
        'phone', pp.phone,
        'birth_date', pp.birth_date,
        'city', pp.city,
        'country', pp.country,
        'extra_photos', coalesce(to_jsonb(pp.extra_photos), '[]'::jsonb))
      from (select 1) one left join person_private pp on pp.person_id = p_person),
    'person', (select jsonb_build_object(
        'names', (select coalesce(jsonb_agg(jsonb_build_object(
                    'script', n.script, 'given_name', n.given_name, 'family_name', n.family_name)
                    order by n.script, n.id), '[]'::jsonb)
                  from person_names n where n.person_id = p.id),
        'sex', p.sex, 'birth_year', p.birth_year, 'photo_path', p.photo_path)
      from persons p where p.id = p_person));
end
$$;

-- Contrôle de PIN avec compteur d'échecs : 5 échecs consécutifs verrouillent le profil 15 minutes.
-- Retourne 'ok' (pas de PIN, ou PIN correct : compteur remis à zéro), 'bad_pin' ou 'locked'.
-- Les compteurs ne survivraient pas à une exception : les RPC retournent ce code au lieu de lever.
alter table public.profiles
  add column pin_failed_attempts int not null default 0,
  add column pin_locked_until timestamptz;

create function public.kw_check_pin(p_profile uuid, p_pin text)
returns text
language plpgsql volatile security definer set search_path = public, extensions
as $$
declare
  v_hash text;
  v_attempts int;
  v_locked timestamptz;
begin
  select pin_hash, pin_failed_attempts, pin_locked_until into v_hash, v_attempts, v_locked
    from profiles where id = p_profile for update;
  if v_hash is null then return 'ok'; end if;
  if v_locked is not null and v_locked > now() then return 'locked'; end if;
  if p_pin is not null and crypt(p_pin, v_hash) = v_hash then
    if v_attempts <> 0 or v_locked is not null then
      update profiles set pin_failed_attempts = 0, pin_locked_until = null where id = p_profile;
    end if;
    return 'ok';
  end if;
  v_attempts := v_attempts + 1;
  if v_attempts >= 5 then
    update profiles set pin_failed_attempts = 0, pin_locked_until = now() + interval '15 minutes' where id = p_profile;
    return 'locked';
  end if;
  update profiles set pin_failed_attempts = v_attempts, pin_locked_until = null where id = p_profile;
  return 'bad_pin';
end
$$;

-- switch_profile : même corps qu'en 20261205000001, mais le PIN est contrôlé par kw_check_pin et le
-- résultat est retourné ('ok' | 'bad_pin' | 'locked') ; seuls les accès interdits lèvent encore.
drop function public.switch_profile(uuid, text);
create function public.switch_profile(p_profile_id uuid, p_pin text default null) returns text
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_user uuid := auth.uid();
  v_owner uuid;
  v_result text;
begin
  if v_user is null then raise exception 'KW_FORBIDDEN'; end if;
  select user_id into v_owner from public.profiles where id = p_profile_id;
  if v_owner is distinct from v_user then raise exception 'KW_FORBIDDEN'; end if;
  v_result := kw_check_pin(p_profile_id, p_pin);
  if v_result <> 'ok' then return v_result; end if;
  insert into public.accounts (user_id, active_profile_id) values (v_user, p_profile_id)
  on conflict (user_id) do update set active_profile_id = excluded.active_profile_id;
  return 'ok';
end
$$;

-- Définit, change ou retire (p_new_pin null ou vide) le PIN d'un profil du compte appelant.
-- Retourne 'ok', 'bad_pin' (PIN actuel faux) ou 'locked' ; un PIN neuf invalide lève KW_INVALID.
create function public.set_pin(p_profile uuid, p_current_pin text, p_new_pin text)
returns text
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_user uuid := auth.uid();
  v_owner uuid;
  v_result text;
begin
  if v_user is null then raise exception 'KW_FORBIDDEN'; end if;
  select user_id into v_owner from profiles where id = p_profile;
  if v_owner is distinct from v_user then raise exception 'KW_FORBIDDEN'; end if;
  if p_new_pin is not null and p_new_pin <> '' and p_new_pin !~ '^[0-9]{4,8}$' then
    raise exception 'KW_INVALID';
  end if;
  v_result := kw_check_pin(p_profile, p_current_pin);
  if v_result <> 'ok' then return v_result; end if;
  if p_new_pin is null or p_new_pin = '' then
    update profiles set pin_hash = null, pin_failed_attempts = 0, pin_locked_until = null where id = p_profile;
  else
    update profiles set pin_hash = crypt(p_new_pin, gen_salt('bf')) where id = p_profile;
  end if;
  return 'ok';
end
$$;

-- my_profiles : comme en 20261205000001, avec la langue du profil en plus.
drop function public.my_profiles();
create function public.my_profiles()
returns table (profile_id uuid, person_id uuid, display_name text, status text, has_pin boolean, locale text)
language sql stable security definer set search_path = public
as $$
  select p.id, p.person_id,
    (select btrim(n.given_name || ' ' || coalesce(n.family_name, ''))
       from public.person_names n
      where n.person_id = p.person_id
      order by case n.script when 'latin' then 1 when 'arabic' then 2 else 3 end, n.id
      limit 1),
    p.status, p.pin_hash is not null, p.locale
  from public.profiles p
  where p.user_id = auth.uid()
  order by p.id
$$;

-- Réserve d'une push : au plus une par destinataire toutes les 6 heures (même règle que shouldPush,
-- supabase/functions/_shared/throttle.ts). Atomique : verrou par destinataire, puis marquage conditionnel.
-- Réservé à la clé service (fonction Edge send-push) ; true seulement si la place a été prise.
create function public.kw_claim_push_slot(p_notification uuid)
returns boolean
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_recipient uuid;
begin
  select recipient_person into v_recipient from notifications where id = p_notification;
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('kw_push:' || v_recipient::text, 0));
  update notifications set pushed_at = now()
   where id = p_notification and pushed_at is null
     and not exists (select 1 from notifications n
                      where n.recipient_person = v_recipient and n.pushed_at > now() - interval '6 hours');
  return found;
end
$$;

-- register_profile : comme en 20261205000009, plus p_locale (langue choisie au premier lancement ;
-- fr par défaut). Les appels existants (5 ou 6 arguments) restent valables.
drop function public.register_profile(jsonb, text, int, jsonb, text, text);

create function public.register_profile(
  p_names jsonb, p_sex text, p_birth_year int, p_registration jsonb, p_pin text default null,
  p_invitation text default null, p_locale text default null
) returns uuid
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_user uuid := auth.uid();
  v_person uuid;
  v_profile uuid;
  v_name jsonb;
  v_invited uuid;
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
  if p_locale is not null and p_locale not in ('fr', 'ar', 'tmh') then
    raise exception 'KW_INVALID';
  end if;
  if extract(year from now())::int - p_birth_year < 18 then
    raise exception 'KW_UNDERAGE';
  end if;

  if p_invitation is not null then
    select person_id into v_invited from public.invitations
     where token = p_invitation and used_at is null
       for update;
    if not found then raise exception 'KW_INVALID'; end if;
    update public.invitations set used_at = now() where token = p_invitation;
  end if;

  insert into public.accounts (user_id) values (v_user) on conflict do nothing;

  v_person := gen_random_uuid();
  insert into public.persons (id, sex, birth_year, created_by) values (v_person, p_sex, p_birth_year, v_person);

  insert into public.person_names (person_id, script, given_name, family_name)
  select v_person, n ->> 'script', btrim(n ->> 'given_name'), nullif(btrim(coalesce(n ->> 'family_name', '')), '')
  from jsonb_array_elements(p_names) n;

  insert into public.profiles (user_id, person_id, pin_hash, consent_at, registration, locale)
  values (v_user, v_person,
          case when p_pin is not null then crypt(p_pin, gen_salt('bf')) end,
          now(),
          (coalesce(p_registration, '{}'::jsonb) - 'invited_person_id')
            || case when v_invited is not null
                    then jsonb_build_object('invited_person_id', v_invited) else '{}'::jsonb end,
          coalesce(p_locale, 'fr'))
  returning id into v_profile;

  return v_profile;
end
$$;

-- Langue du profil actif du compte, même en attente de validation (accounts.active_profile_id, qui
-- appartient toujours au compte appelant) ; refusée pour un profil rejeté ou suspendu.
create function public.set_locale(p_locale text)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_profile uuid;
begin
  select p.id into v_profile
    from accounts a join profiles p on p.id = a.active_profile_id and p.user_id = a.user_id
   where a.user_id = auth.uid() and p.status in ('pending', 'approved');
  if v_profile is null then raise exception 'KW_FORBIDDEN'; end if;
  if p_locale is null or p_locale not in ('fr', 'ar', 'tmh') then raise exception 'KW_INVALID'; end if;
  update profiles set locale = p_locale where id = v_profile;
end
$$;

revoke execute on function
  public.save_push_subscription(jsonb),
  public.delete_push_subscription(text),
  public.my_settings(uuid),
  public.set_pin(uuid, text, text),
  public.set_locale(text),
  public.switch_profile(uuid, text),
  public.my_profiles(),
  public.register_profile(jsonb, text, int, jsonb, text, text, text),
  public.kw_check_pin(uuid, text),
  public.kw_claim_push_slot(uuid)
from public, anon, authenticated;
grant execute on function
  public.save_push_subscription(jsonb),
  public.delete_push_subscription(text),
  public.my_settings(uuid),
  public.set_pin(uuid, text, text),
  public.set_locale(text),
  public.switch_profile(uuid, text),
  public.my_profiles(),
  public.register_profile(jsonb, text, int, jsonb, text, text, text)
to authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.kw_claim_push_slot(uuid) to service_role;
  end if;
end
$$;
