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

-- Définit, change ou retire (p_new_pin null ou vide) le PIN d'un profil du compte appelant.
create function public.set_pin(p_profile uuid, p_current_pin text, p_new_pin text)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_user uuid := auth.uid();
  v_hash text;
  v_owner uuid;
begin
  if v_user is null then raise exception 'KW_FORBIDDEN'; end if;
  select user_id, pin_hash into v_owner, v_hash from profiles where id = p_profile;
  if v_owner is distinct from v_user then raise exception 'KW_FORBIDDEN'; end if;
  if v_hash is not null and (p_current_pin is null or crypt(p_current_pin, v_hash) <> v_hash) then
    raise exception 'KW_BAD_PIN';
  end if;
  if p_new_pin is null or p_new_pin = '' then
    update profiles set pin_hash = null where id = p_profile;
  else
    if p_new_pin !~ '^[0-9]{4,8}$' then raise exception 'KW_INVALID'; end if;
    update profiles set pin_hash = crypt(p_new_pin, gen_salt('bf')) where id = p_profile;
  end if;
end
$$;

create function public.set_locale(p_locale text)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_profile uuid := current_profile_id();
begin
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
  public.set_locale(text)
from public, anon, authenticated;
grant execute on function
  public.save_push_subscription(jsonb),
  public.delete_push_subscription(text),
  public.my_settings(uuid),
  public.set_pin(uuid, text, text),
  public.set_locale(text)
to authenticated;
