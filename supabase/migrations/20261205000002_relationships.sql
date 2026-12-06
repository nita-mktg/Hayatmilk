-- Liens de base (parent_of, spouse_of), déclarations, demandes de confirmation,
-- contestations et notifications.

-- Les fonctions créées à partir d'ici ne sont plus exécutables par PUBLIC par défaut.
alter default privileges in schema public revoke execute on functions from public;

-- ---------------------------------------------------------------- tables

create table public.declarations (
  id uuid primary key default gen_random_uuid(),
  declarer_person uuid not null references public.persons (id),
  target_person uuid not null references public.persons (id),
  relation_code text not null,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'disputed', 'rejected')),
  created_placeholders uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index declarations_declarer_idx on public.declarations (declarer_person);
create index declarations_target_idx on public.declarations (target_person);

create table public.relationships (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('parent_of', 'spouse_of')),
  -- parent_of : from_person est le parent ; spouse_of : from_person < to_person
  from_person uuid not null references public.persons (id),
  to_person uuid not null references public.persons (id),
  status text not null default 'declared' check (status in ('declared', 'confirmed', 'disputed', 'rejected')),
  declaration_id uuid references public.declarations (id),
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  unique (kind, from_person, to_person),
  check (from_person <> to_person),
  check (kind <> 'spouse_of' or from_person < to_person)
);
create index relationships_to_idx on public.relationships (to_person, kind);
create index relationships_from_idx on public.relationships (from_person, kind);
create index relationships_declaration_idx on public.relationships (declaration_id);

create table public.confirmation_requests (
  id uuid primary key default gen_random_uuid(),
  declaration_id uuid not null references public.declarations (id),
  recipient_person uuid not null references public.persons (id),
  step int not null check (step in (1, 2)),
  status text not null default 'open' check (status in ('open', 'confirmed', 'refused', 'superseded')),
  answered_at timestamptz
);
create index confirmation_requests_declaration_idx on public.confirmation_requests (declaration_id);
create index confirmation_requests_recipient_idx on public.confirmation_requests (recipient_person);

create table public.disputes (
  id uuid primary key default gen_random_uuid(),
  declaration_id uuid not null references public.declarations (id),
  opened_by uuid not null references public.persons (id),
  reason text,
  status text not null default 'open' check (status in ('open', 'upheld', 'rejected')),
  resolved_by uuid references public.persons (id),
  resolved_at timestamptz
);
create index disputes_declaration_idx on public.disputes (declaration_id);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_person uuid not null references public.persons (id),
  kind text not null,
  payload jsonb not null default '{}',
  read_at timestamptz,
  created_at timestamptz not null default now(),
  pushed_at timestamptz
);
create index notifications_recipient_idx on public.notifications (recipient_person, created_at);

-- Famille proche confirmée, calculée côté serveur (alimentée par la Task 4).
create table public.close_family (
  person_id uuid not null references public.persons (id),
  relative_id uuid not null references public.persons (id),
  kind text not null,
  primary key (person_id, relative_id)
);

-- ---------------------------------------------------------------- audit

create trigger relationships_audit after insert or update or delete on public.relationships
  for each row execute function public.audit_row();
create trigger declarations_audit after insert or update or delete on public.declarations
  for each row execute function public.audit_row();

-- ---------------------------------------------------------------- RLS (lecture seule, écritures via RPC)

alter table public.declarations enable row level security;
alter table public.relationships enable row level security;
alter table public.confirmation_requests enable row level security;
alter table public.disputes enable row level security;
alter table public.notifications enable row level security;
alter table public.close_family enable row level security;

create policy relationships_read on public.relationships for select to authenticated
  using (public.current_person_id() in (from_person, to_person) or public.is_admin());
create policy confirmation_requests_read on public.confirmation_requests for select to authenticated
  using (recipient_person = public.current_person_id() or public.is_admin());
create policy declarations_read on public.declarations for select to authenticated
  using (
    public.current_person_id() in (declarer_person, target_person)
    or public.is_admin()
    or exists (select 1 from public.confirmation_requests c
                where c.declaration_id = declarations.id and c.recipient_person = public.current_person_id())
  );
create policy disputes_read on public.disputes for select to authenticated
  using (
    opened_by = public.current_person_id()
    or public.is_admin()
    or exists (select 1 from public.declarations d
                where d.id = disputes.declaration_id
                  and public.current_person_id() in (d.declarer_person, d.target_person))
  );
create policy notifications_read on public.notifications for select to authenticated
  using (recipient_person = public.current_person_id() or public.is_admin());

revoke all on public.declarations, public.relationships, public.confirmation_requests,
  public.disputes, public.notifications, public.close_family
  from public, anon, authenticated;
grant select on public.declarations, public.relationships, public.confirmation_requests,
  public.disputes, public.notifications
  to authenticated;

-- ---------------------------------------------------------------- helpers internes (non exposés)

-- Crée une fiche. p_new = {names, sex, birth_year?, is_deceased?} ; null pour une fiche à compléter.
create function public.kw_create_person(p_new jsonb, p_creator uuid, p_placeholder_sex text)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid := gen_random_uuid();
  v_name jsonb;
begin
  if p_new is null then
    insert into public.persons (id, sex, is_placeholder, guardian_person_id, created_by)
    values (v_id, p_placeholder_sex, true, p_creator, p_creator);
    return v_id;
  end if;

  if jsonb_typeof(p_new) <> 'object'
     or jsonb_typeof(p_new -> 'names') is distinct from 'array' or jsonb_array_length(p_new -> 'names') < 1
     or (p_new ->> 'sex') is null or (p_new ->> 'sex') not in ('M', 'F')
     or jsonb_typeof(coalesce(p_new -> 'birth_year', 'null')) not in ('number', 'null')
     or jsonb_typeof(coalesce(p_new -> 'is_deceased', 'null')) not in ('boolean', 'null') then
    raise exception 'KW_INVALID';
  end if;
  for v_name in select * from jsonb_array_elements(p_new -> 'names') loop
    if jsonb_typeof(v_name) <> 'object'
       or (v_name ->> 'script') is null or (v_name ->> 'script') not in ('latin', 'arabic', 'tifinagh')
       or btrim(coalesce(v_name ->> 'given_name', '')) = '' then
      raise exception 'KW_INVALID';
    end if;
  end loop;

  insert into public.persons (id, sex, birth_year, is_deceased, guardian_person_id, created_by)
  values (v_id, p_new ->> 'sex', (p_new ->> 'birth_year')::int,
          coalesce((p_new ->> 'is_deceased')::boolean, false), p_creator, p_creator);
  insert into public.person_names (person_id, script, given_name, family_name)
  select v_id, n ->> 'script', btrim(n ->> 'given_name'), nullif(btrim(coalesce(n ->> 'family_name', '')), '')
  from jsonb_array_elements(p_new -> 'names') n;
  return v_id;
end
$$;

-- Ajoute (ou réutilise) le lien parent_of p_parent -> p_child, avec contrôles cycle / parents.
create function public.kw_link_parent(p_parent uuid, p_child uuid, p_declaration uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_sex text;
begin
  if p_parent = p_child then raise exception 'KW_CYCLE'; end if;
  -- sérialise les ajouts de parents d'un même enfant
  perform 1 from public.persons where id = p_child for update;

  if exists (select 1 from public.relationships
              where kind = 'parent_of' and from_person = p_parent and to_person = p_child
                and status <> 'rejected') then
    return;
  end if;

  -- p_parent ne doit pas être un descendant de p_child
  if exists (
    with recursive d (id) as (
      select to_person from public.relationships
       where kind = 'parent_of' and from_person = p_child and status <> 'rejected'
      union
      select r.to_person from public.relationships r join d on r.from_person = d.id
       where r.kind = 'parent_of' and r.status <> 'rejected'
    )
    select 1 from d where id = p_parent
  ) then
    raise exception 'KW_CYCLE';
  end if;

  select sex into v_sex from public.persons where id = p_parent;
  if (v_sex is not null and exists (
        select 1 from public.relationships r join public.persons p on p.id = r.from_person
         where r.kind = 'parent_of' and r.to_person = p_child and r.status <> 'rejected' and p.sex = v_sex))
     or (select count(*) from public.relationships
          where kind = 'parent_of' and to_person = p_child and status <> 'rejected') >= 2 then
    raise exception 'KW_PARENT_EXISTS';
  end if;

  -- un lien rejeté redéclaré repart au statut declared, sous la nouvelle déclaration
  insert into public.relationships (kind, from_person, to_person, declaration_id)
  values ('parent_of', p_parent, p_child, p_declaration)
  on conflict (kind, from_person, to_person) do update
    set status = 'declared', declaration_id = excluded.declaration_id, confirmed_at = null;
end
$$;

-- Gabarit d'une relation : chemins attendus (mêmes que src/lib/relations/catalog.ts) et sexe de la
-- cible. Jetons : father, mother, child, spouse ; 'via' = étape intermédiaire 'child' dont la personne
-- peut être précisée. Null si le code est inconnu.
create function public.kw_relation_spec(p_code text) returns jsonb
language sql immutable parallel safe
as $$
  select case p_code
    when 'father' then '{"sex": "M", "paths": [["father"]]}'
    when 'mother' then '{"sex": "F", "paths": [["mother"]]}'
    when 'son' then '{"sex": "M", "paths": [["child"]]}'
    when 'daughter' then '{"sex": "F", "paths": [["child"]]}'
    when 'brother' then '{"sex": "M", "paths": [["father", "child"], ["mother", "child"]]}'
    when 'sister' then '{"sex": "F", "paths": [["father", "child"], ["mother", "child"]]}'
    when 'half_brother_paternal' then '{"sex": "M", "paths": [["father", "child"]]}'
    when 'half_sister_paternal' then '{"sex": "F", "paths": [["father", "child"]]}'
    when 'half_brother_maternal' then '{"sex": "M", "paths": [["mother", "child"]]}'
    when 'half_sister_maternal' then '{"sex": "F", "paths": [["mother", "child"]]}'
    when 'husband' then '{"sex": "M", "paths": [["spouse"]]}'
    when 'wife' then '{"sex": "F", "paths": [["spouse"]]}'
    when 'uncle_paternal' then '{"sex": "M", "paths": [["father", "father", "child"], ["father", "mother", "child"]]}'
    when 'aunt_paternal' then '{"sex": "F", "paths": [["father", "father", "child"], ["father", "mother", "child"]]}'
    when 'uncle_maternal' then '{"sex": "M", "paths": [["mother", "father", "child"], ["mother", "mother", "child"]]}'
    when 'aunt_maternal' then '{"sex": "F", "paths": [["mother", "father", "child"], ["mother", "mother", "child"]]}'
    when 'nephew' then '{"sex": "M", "paths": [["father", "via", "child"], ["mother", "via", "child"]]}'
    when 'niece' then '{"sex": "F", "paths": [["father", "via", "child"], ["mother", "via", "child"]]}'
    when 'cousin_paternal' then '{"sex": null, "paths": [["father", "father", "via", "child"], ["father", "mother", "via", "child"]]}'
    when 'cousin_maternal' then '{"sex": null, "paths": [["mother", "father", "via", "child"], ["mother", "mother", "via", "child"]]}'
  end::jsonb
$$;

-- ---------------------------------------------------------------- RPC

create function public.submit_declaration(p_declarer uuid, p_target uuid, p_relation_code text, p_paths jsonb)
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
          or (v_me is not null and (p_declarer = v_me
              or exists (select 1 from public.persons where id = p_declarer and guardian_person_id = v_me)))) then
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

revoke execute on function
  public.kw_create_person(jsonb, uuid, text),
  public.kw_link_parent(uuid, uuid, uuid),
  public.kw_relation_spec(text),
  public.submit_declaration(uuid, uuid, text, jsonb)
from public, anon, authenticated;
grant execute on function public.submit_declaration(uuid, uuid, text, jsonb) to authenticated;
