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
create function public.kw_create_person(p_new jsonb, p_declarer uuid, p_placeholder_sex text)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid := gen_random_uuid();
  v_name jsonb;
begin
  if p_new is null then
    insert into public.persons (id, sex, is_placeholder, guardian_person_id, created_by)
    values (v_id, p_placeholder_sex, true, p_declarer, p_declarer);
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
          coalesce((p_new ->> 'is_deceased')::boolean, false), p_declarer, p_declarer);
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

-- ---------------------------------------------------------------- RPC

create function public.submit_declaration(p_declarer uuid, p_target uuid, p_relation_code text, p_paths jsonb)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_me uuid := public.current_person_id();
  v_target uuid := p_target;
  v_decl uuid;
  v_path jsonb;
  v_step jsonb;
  v_last jsonb;
  v_kind text;
  v_n int;
  v_cur uuid;
  v_next uuid;
  v_key text;
  v_memo jsonb := '{}';
  v_placeholders uuid[] := '{}';
  v_sex text;
  v_guardian uuid;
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

  -- validation de la forme
  if p_declarer is null or not exists (select 1 from public.persons where id = p_declarer)
     or p_relation_code is null or p_relation_code not in (
       'father', 'mother', 'son', 'daughter', 'brother', 'sister',
       'half_brother_paternal', 'half_brother_maternal', 'half_sister_paternal', 'half_sister_maternal',
       'husband', 'wife', 'uncle_paternal', 'uncle_maternal', 'aunt_paternal', 'aunt_maternal',
       'nephew', 'niece', 'cousin_paternal', 'cousin_maternal')
     or p_paths is null or jsonb_typeof(p_paths) <> 'array' or jsonb_array_length(p_paths) < 1
     or (p_target is not null and not exists (select 1 from public.persons where id = p_target)) then
    raise exception 'KW_INVALID';
  end if;
  for v_path in select * from jsonb_array_elements(p_paths) loop
    if jsonb_typeof(v_path) <> 'array' or jsonb_array_length(v_path) < 1 then raise exception 'KW_INVALID'; end if;
    for v_step in select * from jsonb_array_elements(v_path) loop
      if jsonb_typeof(v_step) <> 'object'
         or (v_step ->> 'step') is null or (v_step ->> 'step') not in ('father', 'mother', 'parent', 'child', 'spouse')
         or ((v_step ->> 'person') is not null and jsonb_typeof(v_step -> 'new_person') = 'object') then
        raise exception 'KW_INVALID';
      end if;
    end loop;
    v_last := v_path -> -1;
    if p_target is not null then
      if (v_last ->> 'person') is distinct from p_target::text then raise exception 'KW_INVALID'; end if;
    elsif jsonb_typeof(v_last -> 'new_person') is distinct from 'object' then
      raise exception 'KW_INVALID';
    end if;
  end loop;

  -- nouvelle fiche cible : créée une seule fois, partagée par tous les chemins
  if v_target is null then
    v_target := public.kw_create_person(p_paths -> 0 -> -1 -> 'new_person', p_declarer, null);
  end if;
  if v_target = p_declarer then raise exception 'KW_INVALID'; end if;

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
        -- Une même fiche intermédiaire est partagée entre chemins : les montées par leur
        -- préfixe depuis le déclarant, les descentes par leur suffixe jusqu'à la cible.
        v_key := case when v_kind = 'child'
                      then 'down:' || jsonb_path_query_array(v_path, format('$[%s to last]', i)::jsonpath)::text
                      else 'up:' || jsonb_path_query_array(v_path, format('$[0 to %s]', i)::jsonpath)::text
                 end;
        v_next := (v_memo ->> v_key)::uuid;
        if v_next is null and jsonb_typeof(v_step -> 'new_person') = 'object' then
          v_next := public.kw_create_person(v_step -> 'new_person', p_declarer, null);
        elsif v_next is null then
          if v_kind in ('father', 'mother') then
            select r.from_person into v_next
              from public.relationships r join public.persons p on p.id = r.from_person
             where r.kind = 'parent_of' and r.to_person = v_cur and r.status in ('declared', 'confirmed')
               and p.sex = case v_kind when 'father' then 'M' else 'F' end
             limit 1;
            if v_next is null then
              v_next := public.kw_create_person(null, p_declarer, case v_kind when 'father' then 'M' else 'F' end);
              v_placeholders := v_placeholders || v_next;
            end if;
          elsif v_kind = 'child' then
            v_next := public.kw_create_person(null, p_declarer, null);
            v_placeholders := v_placeholders || v_next;
          else
            -- 'parent' sans sexe ou 'spouse' : impossible de créer une fiche à compléter
            raise exception 'KW_INVALID';
          end if;
        end if;
        v_memo := v_memo || jsonb_build_object(v_key, v_next);
      end if;

      select sex into v_sex from public.persons where id = v_next;
      if (v_kind = 'father' and v_sex is distinct from 'M') or (v_kind = 'mother' and v_sex is distinct from 'F') then
        raise exception 'KW_INVALID';
      end if;

      if v_kind in ('father', 'mother', 'parent') then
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

  -- confirmateurs éligibles de l'étape 1, par priorité
  if exists (select 1 from public.profiles where person_id = v_target and status = 'approved') then
    v_recipients := array[v_target];
  else
    select guardian_person_id into v_guardian from public.persons where id = v_target;
    if v_guardian is not null and v_guardian <> p_declarer
       and exists (select 1 from public.profiles where person_id = v_guardian and status = 'approved') then
      v_recipients := array[v_guardian];
    else
      select array_agg(cf.relative_id order by cf.relative_id) into v_recipients
        from public.close_family cf
        join public.profiles pr on pr.person_id = cf.relative_id and pr.status = 'approved'
       where cf.person_id = p_declarer and cf.relative_id not in (p_declarer, v_target);
      if v_recipients is null then
        select array_agg(person_id order by person_id) into v_recipients
          from public.profiles
         where role = 'admin' and status = 'approved' and person_id <> p_declarer;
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
  public.submit_declaration(uuid, uuid, text, jsonb)
from public, anon, authenticated;
grant execute on function public.submit_declaration(uuid, uuid, text, jsonb) to authenticated;
