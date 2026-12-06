-- Invitations à rejoindre l'arbre (lien /join/:token rattaché à une fiche sans compte),
-- inscription avec invitation, suggestion de fusion d'une fiche « à compléter », demandes de
-- confirmation portant le code de relation déclaré.

-- ---------------------------------------------------------------- invitations

-- person_id : fiche (souvent « à compléter ») à laquelle le futur membre sera proposé. Une fiche
-- fusionnée ou supprimée emporte ses invitations.
create table public.invitations (
  token text primary key,
  person_id uuid not null references public.persons (id) on delete cascade,
  created_by uuid not null references public.persons (id) on delete cascade,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index invitations_person_idx on public.invitations (person_id);

-- jamais lue par le client : seulement via create_invitation et register_profile
alter table public.invitations enable row level security;
revoke all on public.invitations from public, anon, authenticated;

-- Jeton d'invitation pour la fiche p_person, qui ne doit pas avoir de profil (KW_INVALID). Réservé
-- à son gardien, à son créateur ou à un membre de sa famille proche (KW_FORBIDDEN).
-- Jeton : 16 octets aléatoires en base64url, sans remplissage.
create function public.create_invitation(p_person uuid)
returns text
language plpgsql volatile security definer set search_path = public, extensions
as $$
declare
  v_me uuid := current_person_id();
  v_token text;
begin
  if v_me is null then
    raise exception 'KW_FORBIDDEN';
  end if;
  if p_person is null or not exists (select 1 from persons where id = p_person)
     or exists (select 1 from profiles where person_id = p_person) then
    raise exception 'KW_INVALID';
  end if;
  if not (kw_is_guardian(p_person, v_me)
          or exists (select 1 from persons where id = p_person and created_by = v_me)
          or exists (select 1 from close_family where person_id = v_me and relative_id = p_person)) then
    raise exception 'KW_FORBIDDEN';
  end if;

  v_token := translate(encode(gen_random_bytes(16), 'base64'), '+/=', '-_');
  insert into invitations (token, person_id, created_by) values (v_token, p_person, v_me);
  return v_token;
end
$$;

-- ---------------------------------------------------------------- inscription

-- Comme en 20261205000001, avec p_invitation : jeton valide et non utilisé (sinon KW_INVALID), dont
-- la fiche est notée dans registration.invited_person_id (jamais acceptée du client) ; le jeton est
-- alors marqué utilisé. Le rattachement reste une décision admin (admin_pending_profiles).
drop function public.register_profile(jsonb, text, int, jsonb, text);

create function public.register_profile(
  p_names jsonb, p_sex text, p_birth_year int, p_registration jsonb, p_pin text default null,
  p_invitation text default null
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

  insert into public.profiles (user_id, person_id, pin_hash, consent_at, registration)
  values (v_user, v_person,
          case when p_pin is not null then crypt(p_pin, gen_salt('bf')) end,
          now(),
          (coalesce(p_registration, '{}'::jsonb) - 'invited_person_id')
            || case when v_invited is not null
                    then jsonb_build_object('invited_person_id', v_invited) else '{}'::jsonb end)
  returning id into v_profile;

  return v_profile;
end
$$;

-- Comme en 20261205000007, sauf : la fiche de l'invitation (registration.invited_person_id), si
-- elle existe encore, vient en tête de `similar` (score null), sans doublon.
create or replace function public.admin_pending_profiles()
returns table (profile_id uuid, person jsonb, registration jsonb, phone text, other_profiles_on_phone int,
               similar jsonb, created_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$
#variable_conflict use_column
begin
  perform kw_require_admin();
  return query
  select pr.id,
         (select to_jsonb(c) from person_card c where c.id = pr.person_id),
         pr.registration,
         u.phone,
         (select count(*)::int from profiles o where o.user_id = pr.user_id and o.id <> pr.id),
         (select coalesce(jsonb_agg(jsonb_build_object('person', s.person, 'score', s.score)
                                    order by s.invited desc, s.score desc), '[]'::jsonb)
            from (select to_jsonb(c) as person, null::real as score, true as invited
                    from person_card c
                   where c.id = (pr.registration ->> 'invited_person_id')::uuid and c.id <> pr.person_id
                  union all
                  select f.person, f.score, false
                    from find_similar_persons(
                           kw_person_names_json(pr.person_id),
                           p.sex,
                           array(select r.from_person from relationships r
                                  where r.kind = 'parent_of' and r.to_person = pr.person_id and r.status <> 'rejected')) f
                   where (f.person ->> 'id')::uuid <> pr.person_id
                     and (f.person ->> 'id') is distinct from (pr.registration ->> 'invited_person_id')) s),
         pr.created_at
    from profiles pr
    join persons p on p.id = pr.person_id
    left join auth.users u on u.id = pr.user_id
   where pr.status = 'pending'
   order by pr.created_at, pr.id;
end
$$;

-- ---------------------------------------------------------------- suggestion de fusion

-- Un membre actif signale qu'une fiche « à compléter » est une personne existante : notification
-- merge_suggestion {placeholder, person, suggested_by} à chaque admin approuvé (la fusion reste une
-- décision admin, merge_persons).
create function public.suggest_merge(p_placeholder uuid, p_person uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_me uuid := current_person_id();
begin
  if v_me is null then
    raise exception 'KW_FORBIDDEN';
  end if;
  if p_placeholder is null or p_person is null or p_placeholder = p_person
     or not exists (select 1 from persons where id = p_placeholder and is_placeholder)
     or not exists (select 1 from persons where id = p_person) then
    raise exception 'KW_INVALID';
  end if;
  insert into notifications (recipient_person, kind, payload)
  select person_id, 'merge_suggestion',
         jsonb_build_object('placeholder', p_placeholder, 'person', p_person, 'suggested_by', v_me)
    from profiles
   where role = 'admin' and status = 'approved';
end
$$;

-- ---------------------------------------------------------------- demandes de confirmation

-- Comme en 20261205000007, plus subject (fiche de la personne dont la relation est donnée :
-- déclarant à l'étape 1, personne concernée à l'étape 2) et relation_code (relation déclarée :
-- « la cible est le/la … du déclarant »), pour libeller les demandes d'étape 1, dont la relation
-- calculée vaut encore 'none'.
drop function public.my_pending_requests();

create function public.my_pending_requests()
returns table (request_id uuid, declaration_id uuid, step int, declarer jsonb, target jsonb,
               relation jsonb, created_at timestamptz, subject jsonb, relation_code text)
language plpgsql stable security definer set search_path = public
as $$
#variable_conflict use_column
declare
  v_me uuid := current_person_id();
begin
  if v_me is null then
    raise exception 'KW_FORBIDDEN';
  end if;
  return query
  select c.id, c.declaration_id, c.step,
         kw_person_card(d.declarer_person),
         kw_person_card(d.target_person),
         relation_between(v_me, case when c.step = 1 then d.declarer_person
                                     else coalesce(c.subject_person, d.declarer_person) end),
         c.created_at,
         kw_person_card(case when c.step = 1 then d.declarer_person
                             else coalesce(c.subject_person, d.declarer_person) end),
         d.relation_code
    from confirmation_requests c
    join declarations d on d.id = c.declaration_id
   where c.status = 'open'
     and ((c.step = 1 and d.status = 'pending') or (c.step = 2 and d.status = 'confirmed'))
     and (c.recipient_person = v_me
          or c.recipient_person in (
               select p.id from persons p
                where p.guardian_person_id = v_me
                  and not exists (select 1 from profiles pr where pr.person_id = p.id and pr.status = 'approved')))
   order by c.created_at, c.id;
end
$$;

-- ---------------------------------------------------------------- droits

revoke execute on function
  public.create_invitation(uuid),
  public.register_profile(jsonb, text, int, jsonb, text, text),
  public.admin_pending_profiles(),
  public.suggest_merge(uuid, uuid),
  public.my_pending_requests()
from public, anon, authenticated;
grant execute on function
  public.create_invitation(uuid),
  public.register_profile(jsonb, text, int, jsonb, text, text),
  public.admin_pending_profiles(),
  public.suggest_merge(uuid, uuid),
  public.my_pending_requests()
to authenticated;
