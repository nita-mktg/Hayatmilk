-- Confirmation en cascade : réponse aux demandes (étape 1 : un confirmateur éligible valide ou
-- conteste la déclaration ; étape 2 : la famille proche nouvellement reliée est sollicitée),
-- conflits, notifications regroupées.

-- ---------------------------------------------------------------- schéma

alter table public.confirmation_requests
  add column created_at timestamptz not null default now(),
  -- étape 2 : personne de la déclaration par laquelle le destinataire lui est relié
  add column subject_person uuid references public.persons (id);
create unique index confirmation_requests_unique_idx
  on public.confirmation_requests (declaration_id, recipient_person, step);

-- une seule notification kin_digest non lue par destinataire
create unique index notifications_kin_digest_unread_idx
  on public.notifications (recipient_person) where kind = 'kin_digest' and read_at is null;

-- Famille proche des personnes d'une déclaration, juste avant sa confirmation (lu par fan_out_step2,
-- vidé dans la même transaction).
create table public.kw_close_family_snapshot (
  declaration_id uuid not null references public.declarations (id),
  person_id uuid not null,
  relative_id uuid not null,
  primary key (declaration_id, person_id, relative_id)
);
alter table public.kw_close_family_snapshot enable row level security;
revoke all on public.kw_close_family_snapshot from public, anon, authenticated;

-- ---------------------------------------------------------------- helpers internes

-- Personnes reliées par une déclaration : déclarant, cible et extrémités de ses liens.
create function public.kw_declaration_persons(p_declaration uuid)
returns uuid[]
language sql stable set search_path = public
as $$
  select coalesce(array_agg(distinct u), '{}')
  from (
    select declarer_person as u from declarations where id = p_declaration
    union all
    select target_person from declarations where id = p_declaration
    union all
    select from_person from relationships where declaration_id = p_declaration
    union all
    select to_person from relationships where declaration_id = p_declaration
  ) s
$$;

-- p_me peut répondre pour p_recipient : c'est lui, ou il en est le gardien et p_recipient n'a pas
-- de profil approuvé.
create function public.kw_can_answer(p_recipient uuid, p_me uuid)
returns boolean
language sql stable set search_path = public
as $$
  select p_me is not null and (
    p_recipient = p_me
    or exists (select 1 from persons p
                where p.id = p_recipient and p.guardian_person_id = p_me
                  and not exists (select 1 from profiles pr where pr.person_id = p.id and pr.status = 'approved')))
$$;

-- Petite fiche de personne pour l'interface.
create function public.kw_person_card(p_person uuid)
returns jsonb
language sql stable set search_path = public
as $$
  select jsonb_build_object(
    'id', p.id,
    'sex', p.sex,
    'names', (select coalesce(jsonb_agg(jsonb_build_object(
                       'script', n.script, 'given_name', n.given_name, 'family_name', n.family_name)
                       order by n.script, n.id), '[]'::jsonb)
                from person_names n where n.person_id = p.id),
    'is_placeholder', p.is_placeholder)
  from persons p where p.id = p_person
$$;

-- ---------------------------------------------------------------- étape 2

-- Sollicite la famille proche nouvellement reliée par une déclaration qui vient d'être confirmée.
-- Doit suivre l'instantané kw_close_family_snapshot pris avant la confirmation (answer_request).
-- Nouvelle paire (X, Y) : X parmi les personnes de la déclaration, Y dans sa famille proche
-- actuelle, absente de l'instantané. Un destinataire Y (profil approuvé, ni le déclarant ni la
-- personne qui agit) reçoit une seule demande, rattachée au X le plus proche : le déclarant,
-- puis la cible, puis la catégorie de famille la plus proche.
create function public.fan_out_step2(p_declaration uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_me uuid := current_person_id();
  v_declarer uuid;
  v_target uuid;
  v_persons uuid[];
  v_req uuid;
  r record;
begin
  select declarer_person, target_person into v_declarer, v_target from declarations where id = p_declaration;
  if not found then
    return;
  end if;
  v_persons := kw_declaration_persons(p_declaration);

  for r in
    select distinct on (cf.relative_id)
           cf.person_id as x, cf.relative_id as y, kw_inverse_kin(cf.kind) as relation
      from close_family cf
     where cf.person_id = any(v_persons)
       and cf.relative_id <> v_declarer
       and cf.relative_id is distinct from v_me
       and exists (select 1 from profiles pr where pr.person_id = cf.relative_id and pr.status = 'approved')
       and not exists (select 1 from kw_close_family_snapshot s
                        where s.declaration_id = p_declaration
                          and s.person_id = cf.person_id and s.relative_id = cf.relative_id)
     order by cf.relative_id,
              cf.person_id = v_declarer desc,
              cf.person_id = v_target desc,
              array_position(array['parent', 'child', 'spouse', 'sibling', 'grandparent', 'grandchild',
                                   'uncle_aunt', 'nephew_niece', 'cousin'], cf.kind),
              cf.person_id
  loop
    insert into confirmation_requests (declaration_id, recipient_person, step, subject_person)
    values (p_declaration, r.y, 2, r.x)
    on conflict (declaration_id, recipient_person, step) do nothing
    returning id into v_req;
    if v_req is not null then
      insert into notifications (recipient_person, kind, payload)
      values (r.y, 'kin_digest', jsonb_build_object('items', jsonb_build_array(
                jsonb_build_object('request_id', v_req, 'person_id', r.x, 'relation', r.relation))))
      on conflict (recipient_person) where kind = 'kin_digest' and read_at is null
      do update set payload = jsonb_set(notifications.payload, '{items}',
                                        coalesce(notifications.payload -> 'items', '[]'::jsonb)
                                        || (excluded.payload -> 'items'));
    end if;
  end loop;

  delete from kw_close_family_snapshot where declaration_id = p_declaration;
end
$$;

-- ---------------------------------------------------------------- RPC

create function public.answer_request(p_request uuid, p_accept bool, p_reason text default null)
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
  -- déjà traitée (double clic, autre confirmateur) : rien à faire
  if v_status <> 'open' or (v_step = 1 and v_decl_status <> 'pending') then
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

-- Demandes ouvertes du profil actif et des personnes sans profil dont il est le gardien.
-- relation : lien entre le profil actif et le déclarant (étape 1) ou la personne de la
-- déclaration par laquelle le destinataire est relié (étape 2).
create function public.my_pending_requests()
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
  public.kw_declaration_persons(uuid),
  public.kw_can_answer(uuid, uuid),
  public.kw_person_card(uuid),
  public.fan_out_step2(uuid),
  public.answer_request(uuid, bool, text),
  public.my_pending_requests()
from public, anon, authenticated;
grant execute on function
  public.answer_request(uuid, bool, text),
  public.my_pending_requests()
to authenticated;
