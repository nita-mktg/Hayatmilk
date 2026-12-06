-- I6 / I7 : déclarations bloquées et suppression de profil.
-- * Admins : liste des déclarations en attente sans demande d'étape 1 ouverte (personne pour les
--   confirmer : déclarant admin seul sans famille proche, destinataire parti…) et décision
--   (confirmer / rejeter) ; un admin ne décide jamais sa propre déclaration (R6).
-- * delete_my_profile : les demandes ouvertes adressées à la personne sont closes et, s'il ne reste
--   plus de garant pour la cible, réacheminées ; ses pupilles passent à un proche (profil approuvé)
--   ou sont signalées aux admins ; le dernier profil d'un compte supprime le compte (auth.users,
--   donc le numéro de téléphone).

-- ---------------------------------------------------------------- cascades (I7)

alter table public.accounts
  drop constraint accounts_user_id_fkey,
  add constraint accounts_user_id_fkey foreign key (user_id) references auth.users (id) on delete cascade,
  drop constraint accounts_active_profile_fk,
  add constraint accounts_active_profile_fk foreign key (active_profile_id)
    references public.profiles (id) on delete set null;
alter table public.profiles
  drop constraint profiles_user_id_fkey,
  add constraint profiles_user_id_fkey foreign key (user_id) references auth.users (id) on delete cascade;

-- ---------------------------------------------------------------- helpers internes

-- Garants d'étape 1 de la cible, par priorité (même chaîne que submit_declaration) : la cible
-- (profil approuvé), sinon son gardien, sinon la famille proche du déclarant, sinon les admins ;
-- jamais une personne de p_excluded.
create function public.kw_step1_vouchers(p_declarer uuid, p_target uuid, p_excluded uuid[])
returns uuid[]
language plpgsql stable security definer set search_path = public
as $$
declare
  v_guardian uuid;
  v_list uuid[];
begin
  if p_target <> all (p_excluded)
     and exists (select 1 from profiles where person_id = p_target and status = 'approved') then
    return array[p_target];
  end if;
  select guardian_person_id into v_guardian from persons where id = p_target;
  if v_guardian is not null and v_guardian <> all (p_excluded)
     and exists (select 1 from profiles where person_id = v_guardian and status = 'approved') then
    return array[v_guardian];
  end if;
  select array_agg(cf.relative_id order by cf.relative_id) into v_list
    from close_family cf
    join profiles pr on pr.person_id = cf.relative_id and pr.status = 'approved'
   where cf.person_id = p_declarer and cf.relative_id <> p_target and cf.relative_id <> all (p_excluded);
  if v_list is null then
    select array_agg(person_id order by person_id) into v_list
      from profiles
     where role = 'admin' and status = 'approved' and person_id <> all (p_excluded);
  end if;
  return coalesce(v_list, '{}');
end
$$;

-- Rejette une déclaration (comme admin_resolve_dispute) : liens supprimés, déclaration rejected,
-- fiches à compléter devenues orphelines supprimées. Appelant : verrou de parenté déjà pris,
-- demandes déjà closes.
create function public.kw_reject_declaration(p_declaration uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_placeholders uuid[];
begin
  select created_placeholders into v_placeholders from declarations where id = p_declaration;
  -- le trigger de parenté recalcule la famille proche pour les liens confirmés supprimés
  delete from relationships where declaration_id = p_declaration;
  update declarations set status = 'rejected', resolved_at = now() where id = p_declaration;
  -- fiches à compléter devenues orphelines : plus aucun lien, aucun profil, ni pupille ni
  -- personne d'une autre déclaration
  update confirmation_requests set subject_person = null
   where declaration_id = p_declaration and subject_person = any(v_placeholders);
  delete from persons p
   where p.id = any(v_placeholders)
     and not exists (select 1 from relationships r where p.id in (r.from_person, r.to_person))
     and not exists (select 1 from profiles pr where pr.person_id = p.id)
     and not exists (select 1 from persons w where w.guardian_person_id = p.id or w.created_by = p.id)
     and not exists (select 1 from declarations d
                      where d.id <> p_declaration and p.id in (d.declarer_person, d.target_person))
     and not exists (select 1 from confirmation_requests c where p.id in (c.recipient_person, c.subject_person))
     and not exists (select 1 from disputes ds where p.id in (ds.opened_by, ds.resolved_by))
     and not exists (select 1 from notifications n where n.recipient_person = p.id);
end
$$;

-- Pupilles de p_person (sans profil approuvé) : la garde passe au plus proche parent qui a un
-- profil approuvé (parent, conjoint, enfant, frère/sœur, grand-parent…), prévenu par une
-- notification guardianship_transferred ; sans proche, plus de gardien et une notification
-- wards_without_guardian (liste des fiches) à chaque admin.
create function public.kw_transfer_wards(p_person uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_ward uuid;
  v_new uuid;
  v_orphans uuid[] := '{}';
begin
  for v_ward in
    select p.id from persons p
     where p.guardian_person_id = p_person
       and not exists (select 1 from profiles pr where pr.person_id = p.id and pr.status = 'approved')
     order by p.id
  loop
    select cf.relative_id into v_new
      from close_family cf
      join profiles pr on pr.person_id = cf.relative_id and pr.status = 'approved'
     where cf.person_id = v_ward and cf.relative_id <> p_person
     order by array_position(array['parent', 'spouse', 'child', 'sibling', 'grandparent', 'grandchild',
                                   'uncle_aunt', 'nephew_niece', 'cousin'], cf.kind),
              cf.relative_id
     limit 1;
    update persons set guardian_person_id = v_new, updated_at = now() where id = v_ward;
    if v_new is not null then
      insert into notifications (recipient_person, kind, payload)
      values (v_new, 'guardianship_transferred', jsonb_build_object('person_id', v_ward));
    else
      v_orphans := v_orphans || v_ward;
    end if;
  end loop;
  if cardinality(v_orphans) > 0 then
    insert into notifications (recipient_person, kind, payload)
    select person_id, 'wards_without_guardian', jsonb_build_object('persons', to_jsonb(v_orphans))
      from profiles where role = 'admin' and status = 'approved';
  end if;
end
$$;

-- Demandes ouvertes adressées à p_person (qui n'a plus de profil) : closes (superseded). Une
-- déclaration en attente qui perd ainsi son dernier garant d'étape 1 (aucun garant ouvert ni
-- accepté) reçoit de nouveaux garants (kw_step1_vouchers, sans le déclarant ni p_person) ; sinon,
-- sans demande ouverte, elle rejoint la liste des déclarations bloquées (admin_stuck_declarations).
create function public.kw_reroute_requests(p_person uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  r record;
  v_x uuid;
  v_req uuid;
begin
  for r in
    select c.id, c.declaration_id, c.step, c.vouches, d.status as decl_status, d.declarer_person, d.target_person
      from confirmation_requests c join declarations d on d.id = c.declaration_id
     where c.recipient_person = p_person and c.status = 'open'
     order by c.created_at, c.id
  loop
    update confirmation_requests set status = 'superseded' where id = r.id;
    if r.step = 1 and r.vouches and r.decl_status = 'pending'
       and not exists (select 1 from confirmation_requests
                        where declaration_id = r.declaration_id and step = 1 and vouches
                          and status in ('open', 'confirmed')) then
      foreach v_x in array kw_step1_vouchers(r.declarer_person, r.target_person, array[r.declarer_person, p_person]) loop
        v_req := null;
        insert into confirmation_requests (declaration_id, recipient_person, step, vouches, required)
        values (r.declaration_id, v_x, 1, true, false)
        on conflict (declaration_id, recipient_person, step) do update set vouches = true
          where confirmation_requests.status = 'open'
        returning id into v_req;
        if v_req is not null then
          insert into notifications (recipient_person, kind, payload)
          select v_x, 'confirmation_request', jsonb_build_object('declaration_id', r.declaration_id, 'request_id', v_req)
           where not exists (select 1 from notifications n
                              where n.recipient_person = v_x and n.kind = 'confirmation_request'
                                and n.payload ->> 'request_id' = v_req::text);
        end if;
      end loop;
    end if;
  end loop;
end
$$;

-- ---------------------------------------------------------------- déclarations bloquées (I6)

-- Déclarations en attente sans aucune demande d'étape 1 ouverte. can_decide : faux pour la
-- déclaration de l'admin lui-même (ou de sa pupille).
create function public.admin_stuck_declarations()
returns table (declaration jsonb, can_decide boolean, created_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$
#variable_conflict use_column
declare
  v_me uuid := current_person_id();
begin
  perform kw_require_admin();
  return query
  select jsonb_build_object(
           'id', d.id,
           'relation_code', d.relation_code,
           'status', d.status,
           'declarer', kw_person_card(d.declarer_person),
           'target', kw_person_card(d.target_person),
           'created_at', d.created_at,
           'links', (select coalesce(jsonb_agg(jsonb_build_object(
                              'id', r.id, 'kind', r.kind, 'from_person', r.from_person, 'to_person', r.to_person,
                              'status', r.status) order by r.id), '[]'::jsonb)
                       from relationships r where r.declaration_id = d.id),
           'accepted_by', (select coalesce(jsonb_agg(kw_person_card(c.recipient_person) order by c.answered_at), '[]'::jsonb)
                             from confirmation_requests c
                            where c.declaration_id = d.id and c.step = 1 and c.status = 'confirmed')),
         not (d.declarer_person = v_me or kw_is_guardian(d.declarer_person, v_me)),
         d.created_at
    from declarations d
   where d.status = 'pending'
     and not exists (select 1 from confirmation_requests c
                      where c.declaration_id = d.id and c.step = 1 and c.status = 'open')
   order by d.created_at, d.id;
end
$$;

-- Confirme (p_confirm) ou rejette une déclaration bloquée. KW_FORBIDDEN pour sa propre
-- déclaration (ou celle de sa pupille) ; KW_INVALID si une demande d'étape 1 est encore ouverte.
-- Déjà tranchée (double clic, autre admin) : sans effet. Le déclarant reçoit declaration_decided.
create function public.admin_decide_declaration(p_declaration uuid, p_confirm bool, p_note text default null)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_me uuid := current_person_id();
  v_status text;
  v_declarer uuid;
begin
  perform kw_require_admin();
  if p_confirm is null then
    raise exception 'KW_INVALID';
  end if;
  -- même ordre de verrouillage que le trigger de parenté : verrou consultatif d'abord
  perform pg_advisory_xact_lock(hashtext('kelewey.kinship'));
  select status, declarer_person into v_status, v_declarer from declarations where id = p_declaration for update;
  if not found then
    raise exception 'KW_INVALID';
  end if;
  if v_declarer = v_me or kw_is_guardian(v_declarer, v_me) then
    raise exception 'KW_FORBIDDEN';
  end if;
  if v_status <> 'pending' then
    return;
  end if;
  if exists (select 1 from confirmation_requests
              where declaration_id = p_declaration and step = 1 and status = 'open') then
    raise exception 'KW_INVALID';
  end if;

  perform kw_supersede_requests(p_declaration);
  if p_confirm then
    perform kw_snapshot_close_family(p_declaration);
    update declarations set status = 'confirmed', resolved_at = now() where id = p_declaration;
    update relationships set status = 'confirmed', confirmed_at = now()
     where declaration_id = p_declaration and status = 'declared';
    perform fan_out_step2(p_declaration);
  else
    perform kw_reject_declaration(p_declaration);
  end if;
  insert into notifications (recipient_person, kind, payload)
  values (v_declarer, 'declaration_decided',
          jsonb_build_object('declaration_id', p_declaration, 'confirmed', p_confirm, 'note', p_note));
end
$$;

-- ---------------------------------------------------------------- conflits

-- Comme en 20261205000007 ; le rejet passe par kw_reject_declaration.
create or replace function public.admin_resolve_dispute(p_dispute uuid, p_uphold bool, p_note text)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_decl uuid;
  v_status text;
  v_decl_status text;
  v_declarer uuid;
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
  select status, declarer_person into v_decl_status, v_declarer from declarations where id = v_decl for update;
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
    perform kw_reject_declaration(v_decl);
  end if;
end
$$;

-- ---------------------------------------------------------------- suppression de profil

-- Comme en 20261205000014, plus : pupilles transmises (kw_transfer_wards), demandes ouvertes
-- adressées à la personne closes ou réacheminées (kw_reroute_requests) ; si le compte n'a plus
-- aucun profil, il est supprimé (auth.users, avec son numéro ; accounts et sessions en cascade).
create or replace function public.delete_my_profile(p_profile uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_person uuid;
  v_pin text;
  v_active uuid;
  v_persons uuid[];
begin
  select person_id, pin_hash into v_person, v_pin from profiles where id = p_profile and user_id = v_user;
  if v_user is null or not found then
    raise exception 'KW_FORBIDDEN';
  end if;
  perform 1 from accounts where user_id = v_user for update;
  v_active := kw_selected_profile_id();
  if v_active is distinct from p_profile and v_pin is not null then
    raise exception 'KW_FORBIDDEN';
  end if;

  delete from person_private where person_id = v_person;
  delete from visibility_settings where person_id = v_person;
  delete from notifications where recipient_person = v_person;
  delete from profiles where id = p_profile;
  update persons set photo_path = null, guardian_person_id = null, updated_at = now() where id = v_person;

  perform kw_transfer_wards(v_person);
  perform kw_reroute_requests(v_person);

  -- la personne et les fiches fusionnées en elle (récursivement, d'après les lignes 'merge')
  with recursive m (id) as (
    select v_person
    union
    select (a.after ->> 'dropped')::uuid
      from audit_log a join m on a.row_id = m.id
     where a.table_name = 'persons' and a.action = 'merge' and a.after ? 'dropped'
  )
  select array_agg(id) into v_persons from m;

  update audit_log
     set before = case when before is not null then '{"anonymized": true}'::jsonb end,
         after = case when after is not null then '{"anonymized": true}'::jsonb end
   where (table_name in ('persons', 'person_private', 'visibility_settings') and row_id = any(v_persons))
      or (table_name = 'profiles' and row_id = p_profile)
      or (table_name in ('person_names', 'profiles')
          and ((before ->> 'person_id')::uuid = any(v_persons) or (after ->> 'person_id')::uuid = any(v_persons)));

  if not exists (select 1 from profiles where user_id = v_user) then
    delete from auth.users where id = v_user;
  end if;
end
$$;

revoke execute on function
  public.kw_step1_vouchers(uuid, uuid, uuid[]),
  public.kw_reject_declaration(uuid),
  public.kw_transfer_wards(uuid),
  public.kw_reroute_requests(uuid),
  public.admin_stuck_declarations(),
  public.admin_decide_declaration(uuid, bool, text)
from public, anon, authenticated;
grant execute on function
  public.admin_stuck_declarations(),
  public.admin_decide_declaration(uuid, bool, text)
to authenticated;
