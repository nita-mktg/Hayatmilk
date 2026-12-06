-- M1 : PIN d'inscription contrôlé côté serveur (4 à 8 chiffres, comme set_pin).
-- M2 : le formulaire d'inscription (profiles.registration) n'est plus lisible par le client, donc
-- plus par les autres profils du même numéro ; les admins le lisent par admin_pending_profiles, la
-- personne dans export_my_data.

-- Comme en 20261205000011, plus le contrôle du PIN (vide : pas de PIN).
create or replace function public.register_profile(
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
  -- même règle que set_pin : 4 à 8 chiffres ; vide = pas de PIN
  if p_pin is not null and p_pin <> '' and p_pin !~ '^[0-9]{4,8}$' then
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
          case when nullif(p_pin, '') is not null then crypt(p_pin, gen_salt('bf')) end,
          now(),
          (coalesce(p_registration, '{}'::jsonb) - 'invited_person_id')
            || case when v_invited is not null
                    then jsonb_build_object('invited_person_id', v_invited) else '{}'::jsonb end,
          coalesce(p_locale, 'fr'))
  returning id into v_profile;

  return v_profile;
end
$$;

revoke select (registration) on public.profiles from authenticated;
