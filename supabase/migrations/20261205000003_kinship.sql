-- Parenté : famille proche (close_family), « quel est notre lien » (relation_between),
-- fenêtre d'arbre (get_tree_window). Seuls les liens confirmés comptent pour la parenté.

-- ---------------------------------------------------------------- index

drop index public.relationships_to_idx;
drop index public.relationships_from_idx;
create index relationships_to_kind_status_idx on public.relationships (to_person, kind, status);
create index relationships_from_kind_status_idx on public.relationships (from_person, kind, status);
create index close_family_relative_idx on public.close_family (relative_id);

alter table public.close_family add constraint close_family_kind_check check (kind in (
  'parent', 'child', 'spouse', 'sibling', 'grandparent', 'grandchild', 'uncle_aunt', 'nephew_niece', 'cousin'));

-- ---------------------------------------------------------------- famille proche

-- Famille proche de chaque personne de p_persons, de son propre point de vue. Quand un vis-à-vis
-- relève de plusieurs catégories, la plus proche l'emporte (colonne prio).
create function public.kw_close_family_of(p_persons uuid[])
returns table (person_id uuid, relative_id uuid, kind text)
language sql stable set search_path = public
as $$
  select distinct on (x.id, c.rid) x.id, c.rid, c.kind
  from unnest(p_persons) as x (id)
  cross join lateral (
    -- parents
    select r1.from_person as rid, 'parent' as kind, 1 as prio
      from relationships r1
     where r1.to_person = x.id and r1.kind = 'parent_of' and r1.status = 'confirmed'
    union all
    -- enfants
    select r1.to_person, 'child', 2
      from relationships r1
     where r1.from_person = x.id and r1.kind = 'parent_of' and r1.status = 'confirmed'
    union all
    -- conjoints
    select case when r1.from_person = x.id then r1.to_person else r1.from_person end, 'spouse', 3
      from relationships r1
     where x.id in (r1.from_person, r1.to_person) and r1.kind = 'spouse_of' and r1.status = 'confirmed'
    union all
    -- frères et sœurs (au moins un parent commun)
    select r2.to_person, 'sibling', 4
      from relationships r1
      join relationships r2 on r2.from_person = r1.from_person and r2.kind = 'parent_of' and r2.status = 'confirmed'
     where r1.to_person = x.id and r1.kind = 'parent_of' and r1.status = 'confirmed'
    union all
    -- grands-parents
    select r2.from_person, 'grandparent', 5
      from relationships r1
      join relationships r2 on r2.to_person = r1.from_person and r2.kind = 'parent_of' and r2.status = 'confirmed'
     where r1.to_person = x.id and r1.kind = 'parent_of' and r1.status = 'confirmed'
    union all
    -- petits-enfants
    select r2.to_person, 'grandchild', 6
      from relationships r1
      join relationships r2 on r2.from_person = r1.to_person and r2.kind = 'parent_of' and r2.status = 'confirmed'
     where r1.from_person = x.id and r1.kind = 'parent_of' and r1.status = 'confirmed'
    union all
    -- oncles et tantes : autres enfants des grands-parents
    select r3.to_person, 'uncle_aunt', 7
      from relationships r1
      join relationships r2 on r2.to_person = r1.from_person and r2.kind = 'parent_of' and r2.status = 'confirmed'
      join relationships r3 on r3.from_person = r2.from_person and r3.to_person <> r1.from_person
                           and r3.kind = 'parent_of' and r3.status = 'confirmed'
     where r1.to_person = x.id and r1.kind = 'parent_of' and r1.status = 'confirmed'
    union all
    -- neveux et nièces : enfants des frères et sœurs
    select r3.to_person, 'nephew_niece', 8
      from relationships r1
      join relationships r2 on r2.from_person = r1.from_person and r2.to_person <> x.id
                           and r2.kind = 'parent_of' and r2.status = 'confirmed'
      join relationships r3 on r3.from_person = r2.to_person and r3.kind = 'parent_of' and r3.status = 'confirmed'
     where r1.to_person = x.id and r1.kind = 'parent_of' and r1.status = 'confirmed'
    union all
    -- cousins germains : enfants des oncles et tantes
    select r4.to_person, 'cousin', 9
      from relationships r1
      join relationships r2 on r2.to_person = r1.from_person and r2.kind = 'parent_of' and r2.status = 'confirmed'
      join relationships r3 on r3.from_person = r2.from_person and r3.to_person <> r1.from_person
                           and r3.kind = 'parent_of' and r3.status = 'confirmed'
      join relationships r4 on r4.from_person = r3.to_person and r4.kind = 'parent_of' and r4.status = 'confirmed'
     where r1.to_person = x.id and r1.kind = 'parent_of' and r1.status = 'confirmed'
  ) c
  where c.rid <> x.id
  order by x.id, c.rid, c.prio
$$;

-- Réciproque d'une catégorie de famille proche.
create function public.kw_inverse_kin(p_kind text)
returns text
language sql immutable
as $$
  select case p_kind
    when 'parent' then 'child' when 'child' then 'parent'
    when 'grandparent' then 'grandchild' when 'grandchild' then 'grandparent'
    when 'uncle_aunt' then 'nephew_niece' when 'nephew_niece' then 'uncle_aunt'
    else p_kind
  end
$$;

-- Recalcule close_family pour ces personnes et leurs vis-à-vis : toutes les lignes où elles
-- apparaissent, dans les deux sens (le sens retour d'un vis-à-vis hors de p_persons est la
-- réciproque).
create function public.refresh_close_family(p_persons uuid[])
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if p_persons is null or cardinality(p_persons) = 0 then
    return;
  end if;
  delete from close_family where person_id = any(p_persons) or relative_id = any(p_persons);
  with f as materialized (
    select * from kw_close_family_of(p_persons)
  )
  insert into close_family (person_id, relative_id, kind)
  select f.person_id, f.relative_id, f.kind from f
  union all
  select f.relative_id, f.person_id, kw_inverse_kin(f.kind) from f where f.relative_id <> all(p_persons)
  on conflict (person_id, relative_id) do update set kind = excluded.kind;
end
$$;

-- Personnes à 4 sauts ou moins (liens confirmés, sans orientation) de p_a ou de p_b.
-- Couvre toute paire dont la famille proche (cousin germain = 4 sauts) peut dépendre d'un lien p_a–p_b.
create function public.affected_persons(p_a uuid, p_b uuid)
returns uuid[]
language plpgsql stable security definer set search_path = public
as $$
declare
  v_seen uuid[] := array(select distinct u from unnest(array[p_a, p_b]) u where u is not null);
  v_front uuid[] := v_seen;
begin
  for i in 1..4 loop
    select coalesce(array_agg(distinct s.n), '{}') into v_front
    from (
      select r.to_person as n from relationships r
       where r.from_person = any(v_front) and r.status = 'confirmed'
      union
      select r.from_person from relationships r
       where r.to_person = any(v_front) and r.status = 'confirmed'
    ) s
    where s.n <> all(v_seen);
    exit when cardinality(v_front) = 0;
    v_seen := v_seen || v_front;
  end loop;
  return v_seen;
end
$$;

-- Trigger : un lien entre dans l'état confirmé ou en sort.
-- Ensemble « avant » (OLD) et « après » (NEW) unis. Le trigger s'exécute après la modification :
-- l'ensemble OLD est calculé sur le graphe à jour, ce qui revient au même puisqu'on part des deux
-- extrémités du lien (tout chemin passant par le lien supprimé atteint l'autre extrémité en un saut
-- de moins). Ligne par ligne, chaque recalcul voit l'état final de l'instruction : sûr pour les mises
-- à jour multi-lignes.
-- Concurrence : un verrou consultatif de transaction sérialise les transactions qui modifient la
-- parenté. La seconde attend la validation de la première ; la fonction étant volatile, chaque
-- instruction suivante (READ COMMITTED) prend un nouvel instantané, que les fonctions STABLE
-- appelées (affected_persons, kw_close_family_of) partagent : elles voient le lien validé par l'autre.
create function public.kw_relationships_kinship()
returns trigger
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_persons uuid[] := '{}';
begin
  perform pg_advisory_xact_lock(hashtext('kelewey.kinship'));
  if tg_op in ('UPDATE', 'DELETE') and old.status = 'confirmed' then
    v_persons := v_persons || affected_persons(old.from_person, old.to_person);
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.status = 'confirmed' then
    v_persons := v_persons || affected_persons(new.from_person, new.to_person);
  end if;
  perform refresh_close_family(array(select distinct u from unnest(v_persons) u));
  return null;
end
$$;

create trigger relationships_kinship_insert after insert on public.relationships
  for each row when (new.status = 'confirmed')
  execute function public.kw_relationships_kinship();
create trigger relationships_kinship_update after update on public.relationships
  for each row when (
    (old.status = 'confirmed' or new.status = 'confirmed')
    and (old.status is distinct from new.status
         or old.kind is distinct from new.kind
         or old.from_person is distinct from new.from_person
         or old.to_person is distinct from new.to_person))
  execute function public.kw_relationships_kinship();
create trigger relationships_kinship_delete after delete on public.relationships
  for each row when (old.status = 'confirmed')
  execute function public.kw_relationships_kinship();

-- ---------------------------------------------------------------- relation entre deux personnes

-- Gabarit du JSON de relation_between.
create function public.kw_relation_json(p_kind text)
returns jsonb
language sql immutable
as $$
  select jsonb_build_object(
    'kind', p_kind, 'up', 0, 'down', 0, 'half', false, 'ancestors', '[]'::jsonb,
    'via_a', null, 'via_b', null, 'spouse_side', null,
    'a_parent', null, 'a_parent_sex', null, 'b_parent', null, 'b_parent_sex', null,
    'via_a_sex', null, 'via_b_sex', null)
$$;

-- Lien de sang entre p_a et p_b (ancêtres communs les plus proches, 8 générations au plus de
-- chaque côté), ou null. a_parent / b_parent : parent de A / de B sur le chemin vers l'ancêtre ;
-- les *_sex servent aux libellés arabes (côté paternel / maternel).
create function public.kw_blood_relation(p_a uuid, p_b uuid)
returns jsonb
language sql stable set search_path = public
as $$
  with recursive
  anc_a (id, depth, via, first) as (
    select p_a, 0, null::uuid, null::uuid
    union all
    select r.from_person, a.depth + 1, a.id, coalesce(a.first, r.from_person)
      from anc_a a
      join relationships r on r.to_person = a.id and r.kind = 'parent_of' and r.status = 'confirmed'
     where a.depth < 8
  ),
  anc_b (id, depth, via, first) as (
    select p_b, 0, null::uuid, null::uuid
    union all
    select r.from_person, b.depth + 1, b.id, coalesce(b.first, r.from_person)
      from anc_b b
      join relationships r on r.to_person = b.id and r.kind = 'parent_of' and r.status = 'confirmed'
     where b.depth < 8
  ),
  common as (
    select a.id, a.depth as up, b.depth as down, a.via as via_a, b.via as via_b,
           a.first as a_parent, b.first as b_parent
      from anc_a a join anc_b b on b.id = a.id
  ),
  best as (
    select * from common order by up + down, up, via_a, via_b, a_parent, b_parent limit 1
  ),
  level as (
    select array_agg(distinct c.id) as ids
      from common c, best
     where c.up = best.up and c.down = best.down
  )
  select jsonb_build_object(
    'kind', 'blood',
    'up', best.up,
    'down', best.down,
    'half', best.up >= 1 and best.down >= 1 and cardinality(level.ids) = 1 and (
      -- un seul ancêtre commun, et des indices d'un autre conjoint : l'ancêtre a un conjoint
      -- confirmé, ou l'une des branches a un second parent confirmé
      exists (select 1 from relationships s
               where best.id in (s.from_person, s.to_person) and s.kind = 'spouse_of' and s.status = 'confirmed')
      or exists (select 1 from relationships o
                  where o.to_person in (best.via_a, best.via_b) and o.from_person <> best.id
                    and o.kind = 'parent_of' and o.status = 'confirmed')),
    'ancestors', to_jsonb(level.ids),
    'via_a', best.via_a,
    'via_b', best.via_b,
    'spouse_side', null,
    'a_parent', best.a_parent,
    'a_parent_sex', (select sex from persons where id = best.a_parent),
    'b_parent', best.b_parent,
    'b_parent_sex', (select sex from persons where id = best.b_parent),
    'via_a_sex', (select sex from persons where id = best.via_a),
    'via_b_sex', (select sex from persons where id = best.via_b))
  from best, level
$$;

-- « B est le/la … de A ». up = générations de A jusqu'à l'ancêtre commun, down = de l'ancêtre à B.
create function public.relation_between(p_a uuid, p_b uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_rel jsonb;
begin
  if current_person_id() is null then
    raise exception 'KW_FORBIDDEN';
  end if;
  if p_a is null or p_b is null then
    raise exception 'KW_INVALID';
  end if;
  if p_a = p_b then
    return kw_relation_json('self');
  end if;

  if exists (select 1 from relationships
              where kind = 'spouse_of' and status = 'confirmed'
                and from_person = least(p_a, p_b) and to_person = greatest(p_a, p_b)) then
    return kw_relation_json('spouse');
  end if;

  v_rel := kw_blood_relation(p_a, p_b);
  if v_rel is not null then
    return v_rel;
  end if;

  -- un seul saut conjugal, au début (conjoint de A) ou à la fin (conjoint de B)
  select rel into v_rel
  from (
    select kw_blood_relation(s.spouse, p_b) || '{"kind": "in_law", "spouse_side": "a"}' as rel
      from (select case when from_person = p_a then to_person else from_person end as spouse
              from relationships
             where p_a in (from_person, to_person) and kind = 'spouse_of' and status = 'confirmed') s
    union all
    select kw_blood_relation(p_a, s.spouse) || '{"kind": "in_law", "spouse_side": "b"}'
      from (select case when from_person = p_b then to_person else from_person end as spouse
              from relationships
             where p_b in (from_person, to_person) and kind = 'spouse_of' and status = 'confirmed') s
  ) c
  where rel is not null
  order by (rel ->> 'up')::int + (rel ->> 'down')::int, (rel ->> 'up')::int, rel ->> 'spouse_side'
  limit 1;

  return coalesce(v_rel, kw_relation_json('none'));
end
$$;

-- ---------------------------------------------------------------- fenêtre d'arbre

-- Un lien est visible s'il est confirmé ; sinon seulement pour les personnes impliquées (les deux
-- extrémités, le déclarant et la cible de la déclaration) ; les admins voient aussi les liens
-- contestés et rejetés.
create function public.kw_link_visible(p_status text, p_from uuid, p_to uuid, p_declaration uuid,
                                       p_me uuid, p_admin boolean)
returns boolean
language sql stable set search_path = public
as $$
  select p_status = 'confirmed'
      or p_me in (p_from, p_to)
      or (p_admin and p_status in ('disputed', 'rejected'))
      or exists (select 1 from declarations d
                  where d.id = p_declaration and p_me in (d.declarer_person, d.target_person))
$$;

-- Ancêtres jusqu'à p_up, descendants jusqu'à p_down, et frères/sœurs et conjoints de chaque
-- personne de cette ligne directe ; liens visibles entre ces personnes.
create function public.get_tree_window(p_center uuid, p_up int default 2, p_down int default 2)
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
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', p.id,
               'sex', p.sex,
               'names', (select coalesce(jsonb_agg(jsonb_build_object(
                                  'script', n.script, 'given_name', n.given_name, 'family_name', n.family_name)
                                  order by n.script, n.id), '[]'::jsonb)
                           from person_names n where n.person_id = p.id),
               'is_deceased', p.is_deceased,
               'is_placeholder', p.is_placeholder) order by p.id), '[]'::jsonb)
        from persons p where p.id = any(v_all)),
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
  public.kw_close_family_of(uuid[]),
  public.kw_inverse_kin(text),
  public.refresh_close_family(uuid[]),
  public.affected_persons(uuid, uuid),
  public.kw_relationships_kinship(),
  public.kw_relation_json(text),
  public.kw_blood_relation(uuid, uuid),
  public.relation_between(uuid, uuid),
  public.kw_link_visible(text, uuid, uuid, uuid, uuid, boolean),
  public.get_tree_window(uuid, int, int)
from public, anon, authenticated;
grant execute on function
  public.relation_between(uuid, uuid),
  public.get_tree_window(uuid, int, int)
to authenticated;
