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
        or exists (select 1 from persons p where p.id = p_person and p.guardian_person_id = p_viewer)
      when 'none' then
        p_viewer = p_person
        or exists (select 1 from persons p where p.id = p_person and p.guardian_person_id = p_viewer)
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

-- p_me est p_person ou son gardien.
create function public.kw_is_self_or_guardian(p_person uuid, p_me uuid)
returns boolean
language sql stable set search_path = public
as $$
  select p_me is not null and (
    p_person = p_me
    or exists (select 1 from persons p where p.id = p_person and p.guardian_person_id = p_me))
$$;

-- Le profil actif peut-il modifier la fiche p_person (update_person, photos du bucket) ?
create function public.kw_can_edit_person(p_person uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select current_person_id() is not null
     and (kw_is_self_or_guardian(p_person, current_person_id()) or is_admin())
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

-- ---------------------------------------------------------------- droits

revoke execute on function
  public.kw_is_minor(uuid),
  public.kw_field_level(uuid, text),
  public.can_see(uuid, uuid, text),
  public.kw_viewer_sees(uuid, text),
  public.kw_is_self_or_guardian(uuid, uuid),
  public.kw_can_edit_person(uuid),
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
  public.update_visibility(uuid, jsonb),
  public.update_private(uuid, jsonb),
  public.update_person(uuid, jsonb)
to authenticated;
