-- Administration : file des inscriptions, rattachement de fiches, file des conflits et décision,
-- suspension et rôle des profils. Tout est réservé à is_admin() (sinon KW_FORBIDDEN).

-- ---------------------------------------------------------------- schéma

alter table public.profiles add column created_at timestamptz not null default now();
grant select (created_at) on public.profiles to authenticated;
alter table public.disputes
  add column created_at timestamptz not null default now(),
  add column resolution_note text;

-- ---------------------------------------------------------------- helpers internes

create function public.kw_require_admin()
returns void
language plpgsql stable security definer set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'KW_FORBIDDEN';
  end if;
end
$$;

-- Instantané de la famille proche des personnes d'une déclaration, à prendre juste avant de
-- confirmer ses liens ; lu puis vidé par fan_out_step2 (même instantané que answer_request).
create function public.kw_snapshot_close_family(p_declaration uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_persons uuid[] := kw_declaration_persons(p_declaration);
begin
  delete from kw_close_family_snapshot where declaration_id = p_declaration;
  insert into kw_close_family_snapshot (declaration_id, person_id, relative_id)
  select p_declaration, person_id, relative_id from close_family where person_id = any(v_persons);
end
$$;

-- Déclaration tranchée : ses demandes encore ouvertes sont closes (superseded), leurs notifications
-- lues ; dans une kin_digest non lue, les éléments de ces demandes sont retirés (lue si vide).
create function public.kw_supersede_requests(p_declaration uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_ids text[];
begin
  with s as (
    update confirmation_requests set status = 'superseded'
     where declaration_id = p_declaration and status = 'open'
    returning id
  )
  select coalesce(array_agg(id::text), '{}') into v_ids from s;

  update notifications set read_at = now()
   where kind = 'confirmation_request' and read_at is null and payload ->> 'declaration_id' = p_declaration::text;

  if cardinality(v_ids) > 0 then
    update notifications n
       set payload = jsonb_set(n.payload, '{items}', f.items),
           read_at = case when jsonb_array_length(f.items) = 0 then now() end
      from (select n2.id,
                   coalesce((select jsonb_agg(i) from jsonb_array_elements(n2.payload -> 'items') i
                              where (i ->> 'request_id') <> all (v_ids)), '[]'::jsonb) as items
              from notifications n2
             where n2.kind = 'kin_digest' and n2.read_at is null
               and exists (select 1 from jsonb_array_elements(n2.payload -> 'items') i
                            where (i ->> 'request_id') = any (v_ids))) f
     where n.id = f.id;
  end if;
end
$$;

-- Noms d'une fiche au format attendu par find_similar_persons.
create function public.kw_person_names_json(p_person uuid)
returns jsonb
language sql stable set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('script', script, 'given_name', given_name, 'family_name', family_name)
                            order by script, id), '[]'::jsonb)
  from person_names where person_id = p_person
$$;

-- ---------------------------------------------------------------- inscriptions

-- Profils en attente : fiche, formulaire d'inscription, numéro du compte, nombre d'autres profils
-- sur ce numéro, fiches existantes ressemblantes (find_similar_persons, sans la fiche elle-même).
create function public.admin_pending_profiles()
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
         (select coalesce(jsonb_agg(jsonb_build_object('person', f.person, 'score', f.score)
                                    order by f.score desc), '[]'::jsonb)
            from find_similar_persons(
                   kw_person_names_json(pr.person_id),
                   p.sex,
                   array(select r.from_person from relationships r
                          where r.kind = 'parent_of' and r.to_person = pr.person_id and r.status <> 'rejected')) f
           where (f.person ->> 'id')::uuid <> pr.person_id),
         pr.created_at
    from profiles pr
    join persons p on p.id = pr.person_id
    left join auth.users u on u.id = pr.user_id
   where pr.status = 'pending'
   order by pr.created_at, pr.id;
end
$$;

-- Approuve ou refuse un profil en attente. Avec p_merge_into, la fiche du profil est fusionnée
-- dans cette fiche existante (la personne était déjà dans l'arbre comme fiche sans compte), qui
-- n'a alors plus de gardien.
create function public.admin_decide_profile(p_profile uuid, p_approve bool, p_merge_into uuid default null)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_person uuid;
  v_status text;
begin
  perform kw_require_admin();
  if p_merge_into is not null then
    perform pg_advisory_xact_lock(hashtext('kelewey.kinship'));
  end if;
  select person_id, status into v_person, v_status from profiles where id = p_profile for update;
  if not found or v_status <> 'pending' or p_approve is null or (not p_approve and p_merge_into is not null) then
    raise exception 'KW_INVALID';
  end if;

  if p_merge_into is not null then
    perform merge_persons(p_merge_into, v_person);
  end if;
  update profiles set status = case when p_approve then 'approved' else 'rejected' end where id = p_profile;
end
$$;

-- Rattache une fiche sans compte (mineur devenu majeur, ancien) à un profil approuvé : la fiche du
-- profil est fusionnée dans p_person, qui n'a plus de gardien.
create function public.admin_attach_person(p_person uuid, p_profile uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_person uuid;
begin
  perform kw_require_admin();
  perform pg_advisory_xact_lock(hashtext('kelewey.kinship'));
  select person_id into v_person from profiles where id = p_profile and status = 'approved' for update;
  if not found then
    raise exception 'KW_INVALID';
  end if;
  perform merge_persons(p_person, v_person);
end
$$;

-- ---------------------------------------------------------------- conflits

-- Conflits ouverts : la déclaration (avec ses liens) et les versions en présence — ce que dit le
-- déclarant (la relation déclarée), ce que dit celui qui refuse (sa raison).
create function public.admin_open_disputes()
returns table (dispute_id uuid, declaration jsonb, versions jsonb, created_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$
#variable_conflict use_column
begin
  perform kw_require_admin();
  return query
  select ds.id,
         jsonb_build_object(
           'id', d.id,
           'relation_code', d.relation_code,
           'status', d.status,
           'declarer', kw_person_card(d.declarer_person),
           'target', kw_person_card(d.target_person),
           'created_at', d.created_at,
           'links', (select coalesce(jsonb_agg(jsonb_build_object(
                              'id', r.id, 'kind', r.kind, 'from_person', r.from_person, 'to_person', r.to_person,
                              'status', r.status) order by r.id), '[]'::jsonb)
                       from relationships r where r.declaration_id = d.id)),
         jsonb_build_object(
           'declarer', jsonb_build_object('person', kw_person_card(d.declarer_person), 'relation_code', d.relation_code),
           'refuser', jsonb_build_object('person', kw_person_card(ds.opened_by), 'reason', ds.reason)),
         ds.created_at
    from disputes ds
    join declarations d on d.id = ds.declaration_id
   where ds.status = 'open'
   order by ds.created_at, ds.id;
end
$$;

-- Tranche un conflit, et avec lui tous les conflits ouverts de la même déclaration.
-- p_uphold : la déclaration est maintenue (conflits 'upheld') ; si elle n'était pas encore
-- confirmée, elle et ses liens le deviennent et l'étape 2 est lancée ; déjà confirmée (refus
-- d'étape 2), seul le conflit est clos.
-- Sinon (conflits 'rejected') : les liens de la déclaration sont supprimés, elle passe 'rejected',
-- ses fiches à compléter qui ne sont plus reliées à rien sont supprimées.
-- Les deux parties (déclarant, auteur du refus) reçoivent une notification dispute_resolved.
create function public.admin_resolve_dispute(p_dispute uuid, p_uphold bool, p_note text)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_decl uuid;
  v_status text;
  v_decl_status text;
  v_declarer uuid;
  v_placeholders uuid[];
  v_closed record;
begin
  perform kw_require_admin();
  if p_uphold is null then
    raise exception 'KW_INVALID';
  end if;
  -- même ordre de verrouillage que le trigger de parenté : verrou consultatif d'abord
  perform pg_advisory_xact_lock(hashtext('kelewey.kinship'));

  select declaration_id into v_decl from disputes where id = p_dispute;
  if not found then
    raise exception 'KW_INVALID';
  end if;
  select status, declarer_person, created_placeholders into v_decl_status, v_declarer, v_placeholders
    from declarations where id = v_decl for update;
  select status into v_status from disputes where id = p_dispute for update;
  -- déjà tranché (double clic, autre admin) : rien à faire
  if v_status <> 'open' then
    return;
  end if;

  for v_closed in
    update disputes
       set status = case when p_uphold then 'upheld' else 'rejected' end,
           resolved_by = current_person_id(), resolved_at = now(), resolution_note = p_note
     where declaration_id = v_decl and status = 'open'
    returning id, opened_by
  loop
    insert into notifications (recipient_person, kind, payload)
    select distinct u, 'dispute_resolved',
           jsonb_build_object('dispute_id', v_closed.id, 'declaration_id', v_decl, 'upheld', p_uphold)
      from unnest(array[v_declarer, v_closed.opened_by]) u;
  end loop;

  if p_uphold then
    if v_decl_status <> 'confirmed' then
      perform kw_supersede_requests(v_decl);
      perform kw_snapshot_close_family(v_decl);
      update declarations set status = 'confirmed', resolved_at = now() where id = v_decl;
      update relationships set status = 'confirmed', confirmed_at = now()
       where declaration_id = v_decl and status in ('declared', 'disputed');
      perform fan_out_step2(v_decl);
    end if;
  else
    perform kw_supersede_requests(v_decl);
    -- le trigger de parenté recalcule la famille proche pour les liens confirmés supprimés
    delete from relationships where declaration_id = v_decl;
    update declarations set status = 'rejected', resolved_at = now() where id = v_decl;
    -- fiches à compléter devenues orphelines : plus aucun lien, aucun profil, ni pupille ni
    -- personne d'une autre déclaration
    update confirmation_requests set subject_person = null
     where declaration_id = v_decl and subject_person = any(v_placeholders);
    delete from persons p
     where p.id = any(v_placeholders)
       and not exists (select 1 from relationships r where p.id in (r.from_person, r.to_person))
       and not exists (select 1 from profiles pr where pr.person_id = p.id)
       and not exists (select 1 from persons w where w.guardian_person_id = p.id or w.created_by = p.id)
       and not exists (select 1 from declarations d
                        where d.id <> v_decl and p.id in (d.declarer_person, d.target_person))
       and not exists (select 1 from confirmation_requests c where p.id in (c.recipient_person, c.subject_person))
       and not exists (select 1 from disputes ds where p.id in (ds.opened_by, ds.resolved_by))
       and not exists (select 1 from notifications n where n.recipient_person = p.id);
  end if;
end
$$;

-- ---------------------------------------------------------------- comptes

-- Suspend un profil approuvé, ou réactive un profil suspendu. Un admin ne se suspend pas lui-même.
create function public.admin_set_suspended(p_profile uuid, p_suspended bool)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_status text;
begin
  perform kw_require_admin();
  select status into v_status from profiles where id = p_profile for update;
  if not found or p_suspended is null or v_status not in ('approved', 'suspended')
     or p_profile = current_profile_id() then
    raise exception 'KW_INVALID';
  end if;
  update profiles set status = case when p_suspended then 'suspended' else 'approved' end
   where id = p_profile and status is distinct from case when p_suspended then 'suspended' else 'approved' end;
end
$$;

-- Change le rôle d'un profil (member, admin). Un admin ne se retire pas lui-même ses droits.
create function public.admin_set_role(p_profile uuid, p_role text)
returns void
language plpgsql volatile security definer set search_path = public
as $$
begin
  perform kw_require_admin();
  if p_role is null or p_role not in ('member', 'admin')
     or not exists (select 1 from profiles where id = p_profile)
     or (p_profile = current_profile_id() and p_role <> 'admin') then
    raise exception 'KW_INVALID';
  end if;
  update profiles set role = p_role where id = p_profile and role <> p_role;
end
$$;

-- ---------------------------------------------------------------- confirmation (R12)

-- Comme en 20261205000004, sauf : une réponse d'étape 2 sur une déclaration qui n'est plus
-- confirmée (rejetée par un admin) est sans effet.
create or replace function public.answer_request(p_request uuid, p_accept bool, p_reason text default null)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_me uuid := current_person_id();
  v_recipient uuid;
  v_step int;
  v_decl uuid;
  v_decl_status text;
  v_status text;
  v_persons uuid[];
  v_dispute uuid;
begin
  select recipient_person, step, declaration_id into v_recipient, v_step, v_decl
    from confirmation_requests where id = p_request;
  if not found or not kw_can_answer(v_recipient, v_me) then
    raise exception 'KW_FORBIDDEN';
  end if;
  if p_accept is null then
    raise exception 'KW_INVALID';
  end if;

  -- même ordre de verrouillage que le trigger de parenté : verrou consultatif d'abord
  perform pg_advisory_xact_lock(hashtext('kelewey.kinship'));
  select status into v_decl_status from declarations where id = v_decl for update;
  select status into v_status from confirmation_requests where id = p_request for update;
  -- déjà traitée (double clic, autre confirmateur, déclaration tranchée) : rien à faire
  if v_status <> 'open' or (v_step = 1 and v_decl_status <> 'pending')
     or (v_step = 2 and v_decl_status <> 'confirmed') then
    return;
  end if;

  update confirmation_requests
     set status = case when p_accept then 'confirmed' else 'refused' end, answered_at = now()
   where id = p_request;

  if v_step = 1 then
    update confirmation_requests set status = 'superseded'
     where declaration_id = v_decl and step = 1 and status = 'open';
    update notifications set read_at = now()
     where kind = 'confirmation_request' and read_at is null and payload ->> 'declaration_id' = v_decl::text;

    if p_accept then
      -- instantané de la famille proche avant que le trigger ne la recalcule
      v_persons := kw_declaration_persons(v_decl);
      delete from kw_close_family_snapshot where declaration_id = v_decl;
      insert into kw_close_family_snapshot (declaration_id, person_id, relative_id)
      select v_decl, person_id, relative_id from close_family where person_id = any(v_persons);

      update declarations set status = 'confirmed', resolved_at = now() where id = v_decl;
      update relationships set status = 'confirmed', confirmed_at = now()
       where declaration_id = v_decl and status = 'declared';
      perform fan_out_step2(v_decl);
    else
      update declarations set status = 'disputed' where id = v_decl;
      update relationships set status = 'disputed' where declaration_id = v_decl and status = 'declared';
      insert into disputes (declaration_id, opened_by, reason) values (v_decl, v_recipient, p_reason);
      insert into notifications (recipient_person, kind, payload)
      select declarer_person, 'declaration_disputed', jsonb_build_object('declaration_id', v_decl)
        from declarations where id = v_decl;
    end if;
  elsif not p_accept then
    -- étape 2 refusée : la déclaration reste confirmée jusqu'à la décision d'un admin
    insert into disputes (declaration_id, opened_by, reason)
    values (v_decl, v_recipient, p_reason)
    returning id into v_dispute;
    insert into notifications (recipient_person, kind, payload)
    select person_id, 'dispute_opened', jsonb_build_object('dispute_id', v_dispute, 'declaration_id', v_decl)
      from profiles where role = 'admin' and status = 'approved';
  end if;
end
$$;

-- Comme en 20261205000004, sauf : seulement les demandes d'étape 1 d'une déclaration en attente et
-- les demandes d'étape 2 d'une déclaration confirmée.
create or replace function public.my_pending_requests()
returns table (request_id uuid, declaration_id uuid, step int, declarer jsonb, target jsonb,
               relation jsonb, created_at timestamptz)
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
         c.created_at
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
  public.kw_require_admin(),
  public.kw_snapshot_close_family(uuid),
  public.kw_supersede_requests(uuid),
  public.kw_person_names_json(uuid),
  public.admin_pending_profiles(),
  public.admin_decide_profile(uuid, bool, uuid),
  public.admin_attach_person(uuid, uuid),
  public.admin_open_disputes(),
  public.admin_resolve_dispute(uuid, bool, text),
  public.admin_set_suspended(uuid, bool),
  public.admin_set_role(uuid, text)
from public, anon, authenticated;
grant execute on function
  public.admin_pending_profiles(),
  public.admin_decide_profile(uuid, bool, uuid),
  public.admin_attach_person(uuid, uuid),
  public.admin_open_disputes(),
  public.admin_resolve_dispute(uuid, bool, text),
  public.admin_set_suspended(uuid, bool),
  public.admin_set_role(uuid, text)
to authenticated;
