-- Visibilité et vie privée des fiches : données privées séparées (person_private), réglages par
-- champ (visibility_settings), fiche masquée selon le lecteur (person_card), modifications de fiche
-- par RPC.

-- ---------------------------------------------------------------- schéma

-- La date de naissance précise est une donnée privée : elle vit dans person_private, plus dans
-- persons (lisible par tout profil actif).
alter table public.persons drop column birth_date;

create table public.person_private (
  person_id uuid primary key references public.persons (id) on delete cascade,
  phone text,
  birth_date date,
  city text,
  country text,
  extra_photos text[] not null default '{}'
);

create table public.visibility_settings (
  person_id uuid primary key references public.persons (id) on delete cascade,
  phone text not null default 'close' check (phone in ('all', 'close', 'none')),
  birth_date text not null default 'close' check (birth_date in ('all', 'close', 'none')),
  city text not null default 'all' check (city in ('all', 'close', 'none')),
  photos text not null default 'close' check (photos in ('all', 'close', 'none'))
);

-- Jamais lues directement par le client : seulement via person_card et les RPC.
alter table public.person_private enable row level security;
alter table public.visibility_settings enable row level security;
revoke all on public.person_private, public.visibility_settings from public, anon, authenticated;

-- ---------------------------------------------------------------- audit

-- Les tables sans colonne id (clé person_id) sont tracées avec row_id = person_id.
create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
begin
  insert into public.audit_log (actor_profile_id, table_name, row_id, action, before, after)
  values (
    public.current_profile_id(),
    tg_table_name,
    coalesce(v_row ->> 'id', v_row ->> 'person_id')::uuid,
    lower(tg_op),
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) - 'pin_hash' end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) - 'pin_hash' end
  );
  return null;
end
$$;

create trigger person_names_audit after insert or update or delete on public.person_names
  for each row execute function public.audit_row();
create trigger person_private_audit after insert or update or delete on public.person_private
  for each row execute function public.audit_row();
create trigger visibility_settings_audit after insert or update or delete on public.visibility_settings
  for each row execute function public.audit_row();

-- ---------------------------------------------------------------- règles de visibilité

-- p_me est le gardien de p_ward, tant que p_ward n'a pas de profil approuvé : la pupille devenue
-- membre reprend alors le contrôle de sa fiche.
create function public.kw_is_guardian(p_ward uuid, p_me uuid)
returns boolean
language sql stable set search_path = public
as $$
  select p_me is not null
     and exists (select 1 from persons p where p.id = p_ward and p.guardian_person_id = p_me)
     and not exists (select 1 from profiles pr where pr.person_id = p_ward and pr.status = 'approved')
$$;

-- Mineur : moins de 18 ans d'après la date de naissance si connue, sinon d'après l'année.
-- Âge inconnu : pas mineur.
create function public.kw_is_minor(p_person uuid)
returns boolean
language sql stable set search_path = public
as $$
  select coalesce(
    case
      when pp.birth_date is not null then pp.birth_date > (current_date - interval '18 years')::date
      when p.birth_year is not null then extract(year from now())::int - p.birth_year < 18
    end, false)
  from persons p
  left join person_private pp on pp.person_id = p.id
  where p.id = p_person
$$;

-- Niveau effectif d'un champ (phone, birth_date, city, photos) : réglage ou défaut ; 'all' devient
-- 'close' pour un mineur.
create function public.kw_field_level(p_person uuid, p_field text)
returns text
language sql stable set search_path = public
as $$
  select case when s.level = 'all' and kw_is_minor(p_person) then 'close' else s.level end
  from (
    select coalesce(
      case p_field
        when 'phone' then v.phone
        when 'birth_date' then v.birth_date
        when 'city' then v.city
        when 'photos' then v.photos
      end,
      case p_field when 'city' then 'all' else 'close' end) as level
    from (select 1) one
    left join visibility_settings v on v.person_id = p_person
  ) s
$$;

-- p_viewer peut-il voir un champ de p_person réglé au niveau p_level ?
create function public.can_see(p_viewer uuid, p_person uuid, p_level text)
returns boolean
language sql stable set search_path = public
as $$
  select p_viewer is not null and (
    exists (select 1 from profiles pr
             where pr.person_id = p_viewer and pr.role = 'admin' and pr.status = 'approved')
    or case p_level
      when 'all' then true
      when 'close' then
        p_viewer = p_person
        or exists (select 1 from close_family cf where cf.person_id = p_person and cf.relative_id = p_viewer)
        or kw_is_guardian(p_person, p_viewer)
      when 'none' then
        p_viewer = p_person or kw_is_guardian(p_person, p_viewer)
      else false
    end)
$$;

-- Le profil actif peut-il voir ce champ de p_person ? (utilisé par person_card)
create function public.kw_viewer_sees(p_person uuid, p_field text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select can_see(current_person_id(), p_person, kw_field_level(p_person, p_field))
$$;

-- p_me est p_person ou son gardien (voir kw_is_guardian).
create function public.kw_is_self_or_guardian(p_person uuid, p_me uuid)
returns boolean
language sql stable set search_path = public
as $$
  select p_me is not null and (p_person = p_me or kw_is_guardian(p_person, p_me))
$$;

-- Le profil actif peut-il modifier la fiche p_person (update_person, photos du bucket) ?
create function public.kw_can_edit_person(p_person uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select current_person_id() is not null
     and (kw_is_self_or_guardian(p_person, current_person_id()) or is_admin())
$$;

-- Le profil actif peut-il lire l'objet p_object_name du bucket photos (rangé sous <person_id>/…) ?
-- Oui pour la photo de profil de la fiche (persons.photo_path, visible de tout membre actif), sinon
-- selon le réglage photos de la fiche.
create function public.kw_can_read_photo(p_object_name text)
returns boolean
language sql stable security definer set search_path = public
as $$
  -- case : le nom n'est converti en uuid qu'après validation
  select case
    when current_person_id() is null
         or coalesce(p_object_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.', true)
      then false
    else exists (select 1 from persons p
                  where p.id = split_part(p_object_name, '/', 1)::uuid and p.photo_path = p_object_name)
         or kw_viewer_sees(split_part(p_object_name, '/', 1)::uuid, 'photos')
  end
$$;

-- ---------------------------------------------------------------- fiche

-- Fiche vue par le profil actif. Vue définie par son propriétaire (security_invoker = false) : elle
-- lit person_private, que le client ne peut pas lire ; security_barrier fait passer son filtre
-- avant tout prédicat du client.
create view public.person_card with (security_invoker = false, security_barrier = true) as
select
  p.id,
  p.sex,
  (select coalesce(jsonb_agg(jsonb_build_object(
            'script', n.script, 'given_name', n.given_name, 'family_name', n.family_name)
            order by n.script, n.id), '[]'::jsonb)
     from person_names n where n.person_id = p.id) as names,
  p.is_deceased,
  p.is_placeholder,
  p.photo_path,
  p.birth_year,
  case when public.kw_viewer_sees(p.id, 'phone') then pp.phone end as phone,
  case when public.kw_viewer_sees(p.id, 'birth_date') then pp.birth_date end as birth_date,
  case when public.kw_viewer_sees(p.id, 'city') then pp.city end as city,
  case when public.kw_viewer_sees(p.id, 'city') then pp.country end as country,
  case when public.kw_viewer_sees(p.id, 'photos') then coalesce(pp.extra_photos, '{}') end as extra_photos
from public.persons p
left join public.person_private pp on pp.person_id = p.id
where public.current_person_id() is not null;

-- ---------------------------------------------------------------- RPC

create function public.update_visibility(p_person uuid, p_settings jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_key text;
  v_value jsonb;
begin
  if not kw_is_self_or_guardian(p_person, current_person_id()) then
    raise exception 'KW_FORBIDDEN';
  end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'KW_INVALID';
  end if;
  for v_key, v_value in select * from jsonb_each(p_settings) loop
    if v_key not in ('phone', 'birth_date', 'city', 'photos')
       or jsonb_typeof(v_value) <> 'string' or (v_value #>> '{}') not in ('all', 'close', 'none') then
      raise exception 'KW_INVALID';
    end if;
  end loop;

  insert into visibility_settings as v (person_id, phone, birth_date, city, photos)
  values (p_person, coalesce(p_settings ->> 'phone', 'close'), coalesce(p_settings ->> 'birth_date', 'close'),
          coalesce(p_settings ->> 'city', 'all'), coalesce(p_settings ->> 'photos', 'close'))
  on conflict (person_id) do update set
    phone = coalesce(p_settings ->> 'phone', v.phone),
    birth_date = coalesce(p_settings ->> 'birth_date', v.birth_date),
    city = coalesce(p_settings ->> 'city', v.city),
    photos = coalesce(p_settings ->> 'photos', v.photos);
end
$$;

-- p_fields : phone, birth_date ('YYYY-MM-DD'), city, country (texte ou null pour effacer),
-- extra_photos (tableau de chemins).
create function public.update_private(p_person uuid, p_fields jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_key text;
  v_value jsonb;
  v_birth date;
begin
  if not kw_is_self_or_guardian(p_person, current_person_id()) then
    raise exception 'KW_FORBIDDEN';
  end if;
  if p_fields is null or jsonb_typeof(p_fields) <> 'object' then
    raise exception 'KW_INVALID';
  end if;
  for v_key, v_value in select * from jsonb_each(p_fields) loop
    if v_key in ('phone', 'city', 'country', 'birth_date') then
      if jsonb_typeof(v_value) not in ('string', 'null') then
        raise exception 'KW_INVALID';
      end if;
    elsif v_key = 'extra_photos' then
      if jsonb_typeof(v_value) <> 'array'
         or exists (select 1 from jsonb_array_elements(v_value) e where jsonb_typeof(e) <> 'string') then
        raise exception 'KW_INVALID';
      end if;
    else
      raise exception 'KW_INVALID';
    end if;
  end loop;
  if jsonb_typeof(p_fields -> 'birth_date') = 'string' then
    if (p_fields ->> 'birth_date') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'KW_INVALID';
    end if;
    begin
      v_birth := (p_fields ->> 'birth_date')::date;
    exception when others then
      raise exception 'KW_INVALID';
    end;
    if v_birth > current_date then
      raise exception 'KW_INVALID';
    end if;
  end if;

  insert into person_private as pp (person_id, phone, birth_date, city, country, extra_photos)
  values (p_person,
          nullif(btrim(p_fields ->> 'phone'), ''),
          v_birth,
          nullif(btrim(p_fields ->> 'city'), ''),
          nullif(btrim(p_fields ->> 'country'), ''),
          array(select jsonb_array_elements_text(coalesce(p_fields -> 'extra_photos', '[]'))))
  on conflict (person_id) do update set
    phone = case when p_fields ? 'phone' then excluded.phone else pp.phone end,
    birth_date = case when p_fields ? 'birth_date' then excluded.birth_date else pp.birth_date end,
    city = case when p_fields ? 'city' then excluded.city else pp.city end,
    country = case when p_fields ? 'country' then excluded.country else pp.country end,
    extra_photos = case when p_fields ? 'extra_photos' then excluded.extra_photos else pp.extra_photos end;
end
$$;

-- p_fields : names (remplace tous les noms, au moins un), sex, birth_year, death_year, is_deceased,
-- photo_path. Changer le sexe d'un parent confirmé est réservé à un admin.
create function public.update_person(p_person uuid, p_fields jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_key text;
  v_value jsonb;
  v_name jsonb;
  v_sex text;
begin
  if not kw_can_edit_person(p_person) then
    raise exception 'KW_FORBIDDEN';
  end if;
  if p_fields is null or jsonb_typeof(p_fields) <> 'object' then
    raise exception 'KW_INVALID';
  end if;
  for v_key, v_value in select * from jsonb_each(p_fields) loop
    if v_key = 'names' then
      if jsonb_typeof(v_value) <> 'array' or jsonb_array_length(v_value) < 1 then
        raise exception 'KW_INVALID';
      end if;
      for v_name in select * from jsonb_array_elements(v_value) loop
        if jsonb_typeof(v_name) <> 'object'
           or (v_name ->> 'script') is null or (v_name ->> 'script') not in ('latin', 'arabic', 'tifinagh')
           or btrim(coalesce(v_name ->> 'given_name', '')) = ''
           or jsonb_typeof(coalesce(v_name -> 'family_name', 'null')) not in ('string', 'null') then
          raise exception 'KW_INVALID';
        end if;
      end loop;
    elsif v_key = 'sex' then
      if jsonb_typeof(v_value) <> 'string' or (v_value #>> '{}') not in ('M', 'F') then
        raise exception 'KW_INVALID';
      end if;
    elsif v_key in ('birth_year', 'death_year') then
      if jsonb_typeof(v_value) not in ('number', 'null')
         or (jsonb_typeof(v_value) = 'number' and (v_value #>> '{}') !~ '^\d{1,4}$') then
        raise exception 'KW_INVALID';
      end if;
    elsif v_key = 'is_deceased' then
      if jsonb_typeof(v_value) <> 'boolean' then
        raise exception 'KW_INVALID';
      end if;
    elsif v_key = 'photo_path' then
      if jsonb_typeof(v_value) not in ('string', 'null') then
        raise exception 'KW_INVALID';
      end if;
    else
      raise exception 'KW_INVALID';
    end if;
  end loop;

  select sex into v_sex from persons where id = p_person for update;
  if p_fields ? 'sex' and (p_fields ->> 'sex') is distinct from v_sex and not is_admin()
     and exists (select 1 from relationships r
                  where r.from_person = p_person and r.kind = 'parent_of' and r.status = 'confirmed') then
    raise exception 'KW_FORBIDDEN';
  end if;

  update persons set
    sex = case when p_fields ? 'sex' then p_fields ->> 'sex' else sex end,
    birth_year = case when p_fields ? 'birth_year' then (p_fields ->> 'birth_year')::int else birth_year end,
    death_year = case when p_fields ? 'death_year' then (p_fields ->> 'death_year')::int else death_year end,
    is_deceased = case when p_fields ? 'is_deceased' then (p_fields ->> 'is_deceased')::boolean else is_deceased end,
    photo_path = case when p_fields ? 'photo_path' then p_fields ->> 'photo_path' else photo_path end,
    updated_at = now()
  where id = p_person;

  if p_fields ? 'names' then
    delete from person_names where person_id = p_person;
    insert into person_names (person_id, script, given_name, family_name)
    select p_person, n ->> 'script', btrim(n ->> 'given_name'), nullif(btrim(coalesce(n ->> 'family_name', '')), '')
    from jsonb_array_elements(p_fields -> 'names') n;
  end if;
end
$$;

-- ---------------------------------------------------------------- fenêtre d'arbre

-- Comme en 20261205000003, mais les fiches sont celles de person_card (champs masqués compris).
create or replace function public.get_tree_window(p_center uuid, p_up int default 2, p_down int default 2)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_me uuid := current_person_id();
  v_admin boolean := is_admin();
  v_line uuid[];
  v_front uuid[];
  v_all uuid[];
begin
  if v_me is null then
    raise exception 'KW_FORBIDDEN';
  end if;
  if p_center is null or p_up is null or p_down is null
     or p_up not between 0 and 8 or p_down not between 0 and 8 then
    raise exception 'KW_INVALID';
  end if;

  v_line := array[p_center];
  v_front := v_line;
  for i in 1..p_up loop
    select coalesce(array_agg(distinct r.from_person), '{}') into v_front
      from relationships r
     where r.to_person = any(v_front) and r.kind = 'parent_of'
       and kw_link_visible(r.status, r.from_person, r.to_person, r.declaration_id, v_me, v_admin);
    exit when cardinality(v_front) = 0;
    v_line := v_line || v_front;
  end loop;
  v_front := array[p_center];
  for i in 1..p_down loop
    select coalesce(array_agg(distinct r.to_person), '{}') into v_front
      from relationships r
     where r.from_person = any(v_front) and r.kind = 'parent_of'
       and kw_link_visible(r.status, r.from_person, r.to_person, r.declaration_id, v_me, v_admin);
    exit when cardinality(v_front) = 0;
    v_line := v_line || v_front;
  end loop;

  select array_agg(distinct s.id) into v_all
  from (
    select unnest(v_line) as id
    -- frères et sœurs
    union
    select r2.to_person
      from relationships r1
      join relationships r2 on r2.from_person = r1.from_person and r2.kind = 'parent_of'
     where r1.to_person = any(v_line) and r1.kind = 'parent_of'
       and kw_link_visible(r1.status, r1.from_person, r1.to_person, r1.declaration_id, v_me, v_admin)
       and kw_link_visible(r2.status, r2.from_person, r2.to_person, r2.declaration_id, v_me, v_admin)
    -- conjoints
    union
    select case when r.from_person = any(v_line) then r.to_person else r.from_person end
      from relationships r
     where (r.from_person = any(v_line) or r.to_person = any(v_line)) and r.kind = 'spouse_of'
       and kw_link_visible(r.status, r.from_person, r.to_person, r.declaration_id, v_me, v_admin)
  ) s;

  return jsonb_build_object(
    'persons', (
      select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]'::jsonb)
        from person_card c where c.id = any(v_all)),
    'links', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', r.id, 'kind', r.kind, 'from_person', r.from_person, 'to_person', r.to_person,
               'status', r.status) order by r.id), '[]'::jsonb)
        from relationships r
       where r.from_person = any(v_all) and r.to_person = any(v_all)
         and kw_link_visible(r.status, r.from_person, r.to_person, r.declaration_id, v_me, v_admin)));
end
$$;

-- ---------------------------------------------------------------- déclarations

-- Comme en 20261205000002, sauf l'autorisation : un gardien ne déclare plus pour une pupille qui a
-- son propre profil approuvé (kw_is_guardian).
create or replace function public.submit_declaration(p_declarer uuid, p_target uuid, p_relation_code text, p_paths jsonb)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_me uuid := public.current_person_id();
  v_creator uuid;
  v_spec jsonb := public.kw_relation_spec(p_relation_code);
  v_target uuid := p_target;
  v_decl uuid;
  v_path jsonb;
  v_tpl jsonb;
  v_step jsonb;
  v_token text;
  v_kind text;
  v_n int;
  v_cur uuid;
  v_next uuid;
  v_ahead uuid;
  v_ahead_step jsonb;
  v_key text;
  v_memo jsonb := '{}';
  v_vias jsonb := '{}';
  v_placeholders uuid[] := '{}';
  v_sex text;
  v_other_sex text;
  v_guardian uuid;
  v_excluded uuid[];
  v_recipients uuid[];
  v_req uuid;
  v_r uuid;
begin
  -- autorisation
  if not (public.is_admin()
          or (v_me is not null and (p_declarer = v_me or public.kw_is_guardian(p_declarer, v_me)))) then
    raise exception 'KW_FORBIDDEN';
  end if;
  v_creator := coalesce(v_me, p_declarer);
  v_excluded := array[p_declarer, coalesce(v_me, p_declarer)];

  -- validation : les chemins doivent suivre exactement le gabarit de la relation
  if p_declarer is null or not exists (select 1 from public.persons where id = p_declarer)
     or v_spec is null
     or p_paths is null or jsonb_typeof(p_paths) <> 'array'
     or jsonb_array_length(p_paths) <> jsonb_array_length(v_spec -> 'paths')
     or (p_target is not null and not exists (select 1 from public.persons where id = p_target)) then
    raise exception 'KW_INVALID';
  end if;
  for j in 0 .. jsonb_array_length(p_paths) - 1 loop
    v_path := p_paths -> j;
    v_tpl := v_spec -> 'paths' -> j;
    if jsonb_typeof(v_path) <> 'array' or jsonb_array_length(v_path) <> jsonb_array_length(v_tpl) then
      raise exception 'KW_INVALID';
    end if;
    v_n := jsonb_array_length(v_path);
    for i in 0 .. v_n - 1 loop
      v_step := v_path -> i;
      v_token := v_tpl ->> i;
      if jsonb_typeof(v_step) <> 'object'
         or (v_step ->> 'step') is distinct from (case v_token when 'via' then 'child' else v_token end) then
        raise exception 'KW_INVALID';
      end if;
      if i < v_n - 1 then
        -- étape intermédiaire : jamais de nouvelle fiche ; une personne seulement sur 'via'
        if jsonb_typeof(v_step -> 'new_person') = 'object'
           or (v_token <> 'via' and (v_step ->> 'person') is not null) then
          raise exception 'KW_INVALID';
        end if;
        if v_token = 'via' then
          -- le même intermédiaire dans tous les chemins
          if v_vias ? i::text and (v_vias ->> i::text) is distinct from coalesce(v_step ->> 'person', '') then
            raise exception 'KW_INVALID';
          end if;
          v_vias := v_vias || jsonb_build_object(i::text, coalesce(v_step ->> 'person', ''));
        end if;
      elsif p_target is not null then
        if (v_step ->> 'person') is distinct from p_target::text or jsonb_typeof(v_step -> 'new_person') = 'object' then
          raise exception 'KW_INVALID';
        end if;
      elsif (v_step ->> 'person') is not null or jsonb_typeof(v_step -> 'new_person') is distinct from 'object' then
        raise exception 'KW_INVALID';
      end if;
    end loop;
  end loop;

  -- nouvelle fiche cible : créée une seule fois, partagée par tous les chemins
  if v_target is null then
    v_target := public.kw_create_person(p_paths -> 0 -> -1 -> 'new_person', v_creator, null);
  end if;
  if v_target = p_declarer then raise exception 'KW_INVALID'; end if;
  if (v_spec ->> 'sex') is not null
     and (select sex from public.persons where id = v_target) is distinct from (v_spec ->> 'sex') then
    raise exception 'KW_INVALID';
  end if;

  insert into public.declarations (declarer_person, target_person, relation_code)
  values (p_declarer, v_target, p_relation_code)
  returning id into v_decl;

  for v_path in select * from jsonb_array_elements(p_paths) loop
    v_n := jsonb_array_length(v_path);
    v_cur := p_declarer;
    for i in 0 .. v_n - 1 loop
      v_step := v_path -> i;
      v_kind := v_step ->> 'step';

      if i = v_n - 1 then
        v_next := v_target;
      elsif (v_step ->> 'person') is not null then
        v_next := (v_step ->> 'person')::uuid;
        if not exists (select 1 from public.persons where id = v_next) then raise exception 'KW_INVALID'; end if;
      else
        -- Personne déjà connue à l'étape suivante (cible ou intermédiaire précisé), sinon null.
        v_ahead_step := v_path -> (i + 1);
        v_ahead := case when i + 1 = v_n - 1 then v_target else (v_ahead_step ->> 'person')::uuid end;

        -- Une même fiche intermédiaire est partagée entre chemins : les montées par leur
        -- préfixe depuis le déclarant, les descentes par leur suffixe jusqu'à la cible.
        v_key := case when v_kind = 'child'
                      then 'down:' || jsonb_path_query_array(v_path, format('$[%s to last]', i)::jsonpath)::text
                      else 'up:' || jsonb_path_query_array(v_path, format('$[0 to %s]', i)::jsonpath)::text
                 end;
        v_next := (v_memo ->> v_key)::uuid;

        if v_next is null and v_kind in ('father', 'mother') then
          v_sex := case v_kind when 'father' then 'M' else 'F' end;
          -- 1. le parent de ce sexe de la personne courante
          select r.from_person into v_next
            from public.relationships r join public.persons p on p.id = r.from_person
           where r.kind = 'parent_of' and r.to_person = v_cur and r.status in ('declared', 'confirmed')
             and p.sex = v_sex
           limit 1;
          -- 2. sinon celui de la personne suivante, si on redescend vers elle
          if v_next is null and v_ahead is not null and (v_ahead_step ->> 'step') = 'child' then
            select r.from_person into v_next
              from public.relationships r join public.persons p on p.id = r.from_person
             where r.kind = 'parent_of' and r.to_person = v_ahead and r.status in ('declared', 'confirmed')
               and p.sex = v_sex
             limit 1;
          end if;
          -- 3. sinon une fiche à compléter
          if v_next is null then
            v_next := public.kw_create_person(null, v_creator, v_sex);
            v_placeholders := v_placeholders || v_next;
          end if;
        elsif v_next is null and v_kind = 'child' then
          if v_ahead is not null then
            -- un parent de la personne suivante qui est déjà enfant de la personne courante
            select r.from_person into v_next
              from public.relationships r
             where r.kind = 'parent_of' and r.to_person = v_ahead and r.status <> 'rejected'
               and exists (select 1 from public.relationships r2
                            where r2.kind = 'parent_of' and r2.from_person = v_cur
                              and r2.to_person = r.from_person and r2.status <> 'rejected')
             limit 1;
            if v_next is null then
              if (select count(*) from public.relationships
                   where kind = 'parent_of' and to_person = v_ahead and status <> 'rejected') >= 2 then
                raise exception 'KW_PARENT_EXISTS';
              end if;
              select case p.sex when 'M' then 'F' when 'F' then 'M' end into v_other_sex
                from public.relationships r join public.persons p on p.id = r.from_person
               where r.kind = 'parent_of' and r.to_person = v_ahead and r.status <> 'rejected'
               limit 1;
              v_next := public.kw_create_person(null, v_creator, v_other_sex);
              v_placeholders := v_placeholders || v_next;
            end if;
          else
            v_next := public.kw_create_person(null, v_creator, null);
            v_placeholders := v_placeholders || v_next;
          end if;
        end if;
        v_memo := v_memo || jsonb_build_object(v_key, v_next);
      end if;

      select sex into v_sex from public.persons where id = v_next;
      if (v_kind = 'father' and v_sex is distinct from 'M') or (v_kind = 'mother' and v_sex is distinct from 'F') then
        raise exception 'KW_INVALID';
      end if;

      if v_kind in ('father', 'mother') then
        perform public.kw_link_parent(v_next, v_cur, v_decl);
      elsif v_kind = 'child' then
        perform public.kw_link_parent(v_cur, v_next, v_decl);
      else
        if v_cur = v_next then raise exception 'KW_INVALID'; end if;
        insert into public.relationships (kind, from_person, to_person, declaration_id)
        values ('spouse_of', least(v_cur, v_next), greatest(v_cur, v_next), v_decl)
        on conflict (kind, from_person, to_person) do update
          set status = 'declared', declaration_id = excluded.declaration_id, confirmed_at = null
          where relationships.status = 'rejected';
      end if;

      v_cur := v_next;
    end loop;
  end loop;

  if cardinality(v_placeholders) > 0 then
    update public.declarations set created_placeholders = v_placeholders where id = v_decl;
  end if;

  -- confirmateurs éligibles de l'étape 1, par priorité ; ni le déclarant ni la personne
  -- qui agit ne peuvent confirmer leur propre déclaration
  if v_target <> all (v_excluded)
     and exists (select 1 from public.profiles where person_id = v_target and status = 'approved') then
    v_recipients := array[v_target];
  else
    select guardian_person_id into v_guardian from public.persons where id = v_target;
    if v_guardian is not null and v_guardian <> all (v_excluded)
       and exists (select 1 from public.profiles where person_id = v_guardian and status = 'approved') then
      v_recipients := array[v_guardian];
    else
      select array_agg(cf.relative_id order by cf.relative_id) into v_recipients
        from public.close_family cf
        join public.profiles pr on pr.person_id = cf.relative_id and pr.status = 'approved'
       where cf.person_id = p_declarer and cf.relative_id <> v_target and cf.relative_id <> all (v_excluded);
      if v_recipients is null then
        select array_agg(person_id order by person_id) into v_recipients
          from public.profiles
         where role = 'admin' and status = 'approved' and person_id <> all (v_excluded);
      end if;
    end if;
  end if;

  foreach v_r in array coalesce(v_recipients, '{}') loop
    insert into public.confirmation_requests (declaration_id, recipient_person, step)
    values (v_decl, v_r, 1)
    returning id into v_req;
    insert into public.notifications (recipient_person, kind, payload)
    values (v_r, 'confirmation_request', jsonb_build_object('declaration_id', v_decl, 'request_id', v_req));
  end loop;

  return v_decl;
end
$$;

-- ---------------------------------------------------------------- droits

revoke execute on function
  public.kw_is_minor(uuid),
  public.kw_field_level(uuid, text),
  public.can_see(uuid, uuid, text),
  public.kw_viewer_sees(uuid, text),
  public.kw_is_self_or_guardian(uuid, uuid),
  public.kw_can_edit_person(uuid),
  public.kw_is_guardian(uuid, uuid),
  public.kw_can_read_photo(text),
  public.update_visibility(uuid, jsonb),
  public.update_private(uuid, jsonb),
  public.update_person(uuid, jsonb)
from public, anon, authenticated;

-- Les fonctions appelées par une vue sont contrôlées avec les droits du lecteur : person_card
-- reste lisible (vide) pour anon.
grant select on public.person_card to anon, authenticated;
grant execute on function public.current_person_id(), public.kw_viewer_sees(uuid, text) to anon;
grant execute on function
  public.kw_viewer_sees(uuid, text),
  public.kw_can_edit_person(uuid),
  public.kw_can_read_photo(text),
  public.update_visibility(uuid, jsonb),
  public.update_private(uuid, jsonb),
  public.update_person(uuid, jsonb)
to authenticated;
