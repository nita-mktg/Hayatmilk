-- Recherche de fiches par nom, détection de doublons, fusion de deux fiches.
-- L'index trigramme sur person_names.name_normalized existe depuis 20261205000001
-- (person_names_trgm_idx, extensions.gin_trgm_ops) : il sert aux opérateurs % et <% ci-dessous.

-- Charge la bibliothèque pg_trgm dans cette session : sur Supabase, le rôle postgres n'est pas
-- superutilisateur et ne peut pas poser les réglages pg_trgm.* (clauses SET ci-dessous) tant qu'ils
-- ne sont que des paramètres fictifs, avant chargement de l'extension.
select extensions.similarity('', '');

-- ---------------------------------------------------------------- recherche

-- Fiches (person_card, champs masqués selon le lecteur) dont un nom, toutes écritures confondues,
-- ressemble à p_q : score = la meilleure similarité trigramme entre normalize_name(p_q) et un nom
-- complet, ou un mot de ce nom (word_similarity : « Moussa » trouve « Moussa Ag Ibrahim ») ;
-- seuil 0.3 ; tri par score décroissant.
create function public.search_persons(p_q text, p_limit int default 20)
returns setof public.person_card
language plpgsql stable security definer
set search_path = public, extensions
set pg_trgm.similarity_threshold = 0.3
set pg_trgm.word_similarity_threshold = 0.3
as $$
declare
  v_q text := normalize_name(p_q);
begin
  if current_person_id() is null then
    raise exception 'KW_FORBIDDEN';
  end if;
  if v_q = '' or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'KW_INVALID';
  end if;
  return query
  select c.*
    from (select n.person_id,
                 max(greatest(similarity(n.name_normalized, v_q), word_similarity(v_q, n.name_normalized))) as score
            from person_names n
           where n.name_normalized % v_q or v_q <% n.name_normalized
           group by n.person_id) s
    join person_card c on c.id = s.person_id
   where s.score >= 0.3
   order by s.score desc, c.id
   limit p_limit;
end
$$;

-- ---------------------------------------------------------------- doublons

-- Fiches qui pourraient être la personne décrite : même sexe (si p_sex est donné), un nom de
-- similarité trigramme >= 0.4 avec l'un des noms p_names ; score = meilleure similarité + 0.3 par
-- parent commun avec p_parent_ids (liens non rejetés) ; 10 résultats au plus.
create function public.find_similar_persons(p_names jsonb, p_sex text, p_parent_ids uuid[])
returns table (person jsonb, score real)
language plpgsql stable security definer
set search_path = public, extensions
set pg_trgm.similarity_threshold = 0.4
as $$
#variable_conflict use_column
begin
  if current_person_id() is null then
    raise exception 'KW_FORBIDDEN';
  end if;
  if p_names is null or jsonb_typeof(p_names) <> 'array' or jsonb_array_length(p_names) < 1
     or exists (select 1 from jsonb_array_elements(p_names) n
                 where jsonb_typeof(n) <> 'object' or btrim(coalesce(n ->> 'given_name', '')) = '')
     or (p_sex is not null and p_sex not in ('M', 'F')) then
    raise exception 'KW_INVALID';
  end if;
  return query
  with q as (
    select distinct normalize_name(coalesce(n ->> 'given_name', '') || ' ' || coalesce(n ->> 'family_name', '')) as name
      from jsonb_array_elements(p_names) n
  ), m as (
    select pn.person_id, max(similarity(pn.name_normalized, q.name)) as sim
      from person_names pn
      join q on pn.name_normalized % q.name
     group by pn.person_id
  ), s as (
    select m.person_id,
           m.sim + 0.3 * (select count(*) from relationships r
                           where r.kind = 'parent_of' and r.to_person = m.person_id and r.status <> 'rejected'
                             and r.from_person = any(coalesce(p_parent_ids, '{}'))) as score
      from m
      join persons p on p.id = m.person_id
     where m.sim >= 0.4 and (p_sex is null or p.sex = p_sex)
  )
  select to_jsonb(c), s.score::real
    from s
    join person_card c on c.id = s.person_id
   order by s.score desc, c.id
   limit 10;
end
$$;

-- ---------------------------------------------------------------- fusion

-- Force d'un statut de lien, pour garder le plus fort quand deux liens fusionnent.
create function public.kw_link_status_rank(p_status text)
returns int
language sql immutable
as $$
  select case p_status when 'confirmed' then 4 when 'declared' then 3 when 'disputed' then 2 else 1 end
$$;

-- Fusionne la fiche p_drop dans p_keep, puis supprime p_drop (admin seulement). Reporte noms (sans
-- doublon de nom normalisé dans une même écriture), données privées et réglages (ceux de p_keep
-- l'emportent), profil, liens (deux liens identiques fusionnent en gardant le statut le plus fort),
-- tutelles, auteurs, déclarations, demandes, conflits, notifications ; recalcule la famille proche.
-- Refuse deux fiches ayant chacune un profil, deux sexes différents, une fiche ayant un profil et
-- l'autre défunte (KW_INVALID), un cycle (KW_CYCLE) ou plus de deux parents / deux parents de même
-- sexe (KW_PARENT_EXISTS). La photo de p_drop n'est pas reprise (rangée sous le dossier de p_drop).
create function public.merge_persons(p_keep uuid, p_drop uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_keep persons;
  v_drop persons;
  v_drop_profile boolean;
  v_affected uuid[];
  v_from uuid;
  v_to uuid;
  v_existing relationships;
  r relationships;
begin
  if not is_admin() then
    raise exception 'KW_FORBIDDEN';
  end if;
  -- même ordre de verrouillage que le trigger de parenté : verrou consultatif d'abord
  perform pg_advisory_xact_lock(hashtext('kelewey.kinship'));

  if p_keep is null or p_drop is null or p_keep = p_drop then
    raise exception 'KW_INVALID';
  end if;
  select * into v_keep from persons where id = p_keep for update;
  if not found then
    raise exception 'KW_INVALID';
  end if;
  select * into v_drop from persons where id = p_drop for update;
  if not found then
    raise exception 'KW_INVALID';
  end if;
  v_drop_profile := exists (select 1 from profiles where person_id = p_drop);
  if (v_drop_profile and exists (select 1 from profiles where person_id = p_keep))
     or (v_keep.sex is not null and v_drop.sex is not null and v_keep.sex <> v_drop.sex)
     or (v_drop_profile and v_keep.is_deceased)
     or (exists (select 1 from profiles where person_id = p_keep) and v_drop.is_deceased) then
    raise exception 'KW_INVALID';
  end if;

  -- liens entre les deux fiches
  if exists (select 1 from relationships
              where kind = 'parent_of' and status <> 'rejected'
                and ((from_person = p_keep and to_person = p_drop) or (from_person = p_drop and to_person = p_keep))) then
    raise exception 'KW_CYCLE';
  end if;
  if exists (select 1 from relationships
              where kind = 'spouse_of' and status <> 'rejected'
                and from_person = least(p_keep, p_drop) and to_person = greatest(p_keep, p_drop)) then
    raise exception 'KW_INVALID';
  end if;

  v_affected := affected_persons(p_keep, p_drop);

  delete from relationships
   where (from_person = p_keep and to_person = p_drop) or (from_person = p_drop and to_person = p_keep);

  -- fiche conservée : champs vides complétés ; une fiche qui a un profil (quel que soit son statut)
  -- n'a pas de gardien
  update persons set
    sex = coalesce(v_keep.sex, v_drop.sex),
    birth_year = coalesce(v_keep.birth_year, v_drop.birth_year),
    death_year = coalesce(v_keep.death_year, v_drop.death_year),
    is_deceased = v_keep.is_deceased or v_drop.is_deceased,
    is_placeholder = v_keep.is_placeholder and v_drop.is_placeholder,
    guardian_person_id = case
      when v_drop_profile or exists (select 1 from profiles where person_id = p_keep)
           or v_keep.guardian_person_id = p_drop then null
      else coalesce(v_keep.guardian_person_id, nullif(v_drop.guardian_person_id, p_keep)) end,
    updated_at = now()
  where id = p_keep;

  -- liens de p_drop reportés sur p_keep
  for r in select * from relationships where p_drop in (from_person, to_person) loop
    v_from := case when r.from_person = p_drop then p_keep else r.from_person end;
    v_to := case when r.to_person = p_drop then p_keep else r.to_person end;
    if r.kind = 'spouse_of' then
      select least(v_from, v_to), greatest(v_from, v_to) into v_from, v_to;
    end if;
    select * into v_existing from relationships where kind = r.kind and from_person = v_from and to_person = v_to;
    if found then
      delete from relationships where id = r.id;
      if kw_link_status_rank(r.status) > kw_link_status_rank(v_existing.status) then
        update relationships
           set status = r.status, confirmed_at = r.confirmed_at, declaration_id = r.declaration_id
         where id = v_existing.id;
      end if;
    else
      update relationships set from_person = v_from, to_person = v_to where id = r.id;
    end if;
  end loop;

  -- contrôles de l'arbre obtenu : tout nouveau cycle passe par p_keep ; seuls p_keep et ses
  -- enfants ont pu gagner un parent
  if exists (
    with recursive d (id) as (
      select to_person from relationships where kind = 'parent_of' and from_person = p_keep and status <> 'rejected'
      union
      select r2.to_person from relationships r2 join d on r2.from_person = d.id
       where r2.kind = 'parent_of' and r2.status <> 'rejected'
    )
    select 1 from d where id = p_keep
  ) then
    raise exception 'KW_CYCLE';
  end if;
  if exists (
    select 1
      from (select p_keep as child
            union
            select to_person from relationships where kind = 'parent_of' and from_person = p_keep and status <> 'rejected') c
      join relationships rp on rp.kind = 'parent_of' and rp.to_person = c.child and rp.status <> 'rejected'
      join persons pp on pp.id = rp.from_person
     group by c.child
    having count(*) > 2 or count(pp.sex) > count(distinct pp.sex)
  ) then
    raise exception 'KW_PARENT_EXISTS';
  end if;

  -- noms
  insert into person_names (person_id, script, given_name, family_name)
  select p_keep, n.script, n.given_name, n.family_name
    from person_names n
   where n.person_id = p_drop
     and not exists (select 1 from person_names k
                      where k.person_id = p_keep and k.script = n.script and k.name_normalized = n.name_normalized);

  -- données privées et réglages : ceux de p_keep l'emportent
  update person_private set person_id = p_keep
   where person_id = p_drop and not exists (select 1 from person_private where person_id = p_keep);
  update visibility_settings set person_id = p_keep
   where person_id = p_drop and not exists (select 1 from visibility_settings where person_id = p_keep);

  -- profil, tutelles, auteurs
  update profiles set person_id = p_keep where person_id = p_drop;
  update persons set guardian_person_id = p_keep where guardian_person_id = p_drop;
  update persons set created_by = p_keep where created_by = p_drop;

  -- déclarations, demandes, conflits
  update declarations set declarer_person = p_keep where declarer_person = p_drop;
  update declarations set target_person = p_keep where target_person = p_drop;
  update declarations set created_placeholders = array_remove(created_placeholders, p_drop)
   where p_drop = any(created_placeholders);
  delete from confirmation_requests c
   where c.recipient_person = p_drop
     and exists (select 1 from confirmation_requests k
                  where k.declaration_id = c.declaration_id and k.recipient_person = p_keep and k.step = c.step);
  update confirmation_requests set recipient_person = p_keep where recipient_person = p_drop;
  update confirmation_requests set subject_person = p_keep where subject_person = p_drop;
  update disputes set opened_by = p_keep where opened_by = p_drop;
  update disputes set resolved_by = p_keep where resolved_by = p_drop;

  -- notifications : une seule kin_digest non lue par destinataire
  update notifications k
     set payload = jsonb_set(k.payload, '{items}',
                             coalesce(k.payload -> 'items', '[]'::jsonb) || coalesce(d.payload -> 'items', '[]'::jsonb))
    from notifications d
   where k.recipient_person = p_keep and k.kind = 'kin_digest' and k.read_at is null
     and d.recipient_person = p_drop and d.kind = 'kin_digest' and d.read_at is null;
  delete from notifications d
   where d.recipient_person = p_drop and d.kind = 'kin_digest' and d.read_at is null
     and exists (select 1 from notifications k
                  where k.recipient_person = p_keep and k.kind = 'kin_digest' and k.read_at is null);
  update notifications set recipient_person = p_keep where recipient_person = p_drop;

  -- famille proche recalculée sur l'ensemble touché (p_drop n'y figure plus)
  perform refresh_close_family(array(select distinct u from unnest(v_affected || affected_persons(p_keep, null)) u));

  insert into audit_log (actor_profile_id, table_name, row_id, action, before, after)
  values (current_profile_id(), 'persons', p_keep, 'merge', to_jsonb(v_drop),
          jsonb_build_object('kept', p_keep, 'dropped', p_drop));

  delete from persons where id = p_drop;
end
$$;

-- ---------------------------------------------------------------- droits

revoke execute on function
  public.search_persons(text, int),
  public.find_similar_persons(jsonb, text, uuid[]),
  public.kw_link_status_rank(text),
  public.merge_persons(uuid, uuid)
from public, anon, authenticated;
grant execute on function
  public.search_persons(text, int),
  public.find_similar_persons(jsonb, text, uuid[]),
  public.merge_persons(uuid, uuid)
to authenticated;
