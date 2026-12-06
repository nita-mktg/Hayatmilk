-- C2 : accord des personnes reliées par une déclaration.
-- Une déclaration qui crée un lien touchant une personne existante autre que la cible et le
-- déclarant (par exemple l'intermédiaire « via » d'un neveu ou d'un cousin, ou le parent du
-- déclarant auquel on rattache la cible) exige l'accord de cette personne (ou de son gardien) avant
-- d'être confirmée. Exception (R7) : un parent confirmé de la cible réutilisé automatiquement (et
-- non nommé comme intermédiaire), la cible s'en porte garante.
-- Demandes d'étape 1 : vouches = demande « garante » de la cible (chaîne cible → gardien → famille
-- proche → admins : une seule acceptation suffit) ; required = acceptation obligatoire (accord).
-- Une même personne peut être les deux. La déclaration est confirmée quand un garant a accepté et
-- qu'il ne reste aucune demande requise ouverte ; tout refus la conteste comme avant.

alter table public.confirmation_requests
  add column vouches boolean not null default true,
  add column required boolean not null default false;

-- ---------------------------------------------------------------- déclaration

-- Comme en 20261205000005, plus les demandes d'accord (required) des personnes reliées.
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
  v_path_persons uuid[];
  v_path_new boolean;
  v_touched uuid[] := '{}';
  v_x uuid;
  v_consent uuid[] := '{}';
  v_named uuid[] := '{}';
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
    v_path_persons := '{}';
    v_path_new := false;
    for i in 0 .. v_n - 1 loop
      v_step := v_path -> i;
      v_kind := v_step ->> 'step';

      if i = v_n - 1 then
        v_next := v_target;
      elsif (v_step ->> 'person') is not null then
        v_next := (v_step ->> 'person')::uuid;
        if not exists (select 1 from public.persons where id = v_next) then raise exception 'KW_INVALID'; end if;
        v_named := v_named || v_next;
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

      -- lien créé (ou relancé) par cette déclaration ?
      v_path_new := v_path_new or exists (
        select 1 from public.relationships
         where declaration_id = v_decl
           and ((from_person = v_cur and to_person = v_next) or (from_person = v_next and to_person = v_cur)));
      v_path_persons := v_path_persons || v_next;
      v_cur := v_next;
    end loop;
    -- un chemin qui crée un lien relie entre elles toutes ses personnes
    if v_path_new then
      v_touched := v_touched || v_path_persons;
    end if;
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

  -- accords requis (C2) : chaque personne existante d'un chemin qui crée un lien — hors cible,
  -- déclarant, personne qui agit, fiches à compléter créées ici et parents confirmés de la cible
  -- trouvés par réutilisation (R7 : la cible s'en porte garante ; un intermédiaire nommé par le
  -- déclarant n'en profite jamais) — doit accepter : elle-même si elle a un profil approuvé,
  -- sinon son gardien (profil approuvé, ni déclarant ni personne qui agit).
  foreach v_x in array v_touched loop
    continue when v_x = v_target or v_x = any (v_excluded) or v_x = any (v_placeholders);
    continue when v_x <> all (v_named) and exists (
      select 1 from public.relationships r
       where r.kind = 'parent_of' and r.from_person = v_x and r.to_person = v_target and r.status = 'confirmed');
    if exists (select 1 from public.profiles where person_id = v_x and status = 'approved') then
      v_r := v_x;
    else
      select guardian_person_id into v_r from public.persons where id = v_x;
      continue when v_r is null or v_r = any (v_excluded) or not public.kw_is_guardian(v_x, v_r)
        or not exists (select 1 from public.profiles where person_id = v_r and status = 'approved');
    end if;
    if v_r <> all (v_consent) then
      v_consent := v_consent || v_r;
    end if;
  end loop;

  -- vouches : une seule acceptation suffit parmi ces demandes ; required : acceptation obligatoire
  foreach v_r in array coalesce(v_recipients, '{}') loop
    insert into public.confirmation_requests (declaration_id, recipient_person, step, vouches, required)
    values (v_decl, v_r, 1, true, v_r = any (v_consent))
    returning id into v_req;
    insert into public.notifications (recipient_person, kind, payload)
    values (v_r, 'confirmation_request', jsonb_build_object('declaration_id', v_decl, 'request_id', v_req));
  end loop;
  foreach v_r in array v_consent loop
    continue when v_r = any (coalesce(v_recipients, '{}'));
    insert into public.confirmation_requests (declaration_id, recipient_person, step, vouches, required)
    values (v_decl, v_r, 1, false, true)
    returning id into v_req;
    insert into public.notifications (recipient_person, kind, payload)
    values (v_r, 'confirmation_request', jsonb_build_object('declaration_id', v_decl, 'request_id', v_req));
  end loop;

  return v_decl;
end
$$;

-- ---------------------------------------------------------------- réponse

-- Comme en 20261205000007, sauf l'étape 1 : une acceptation garante dispense les autres garants
-- (pas les accords requis) ; la déclaration n'est confirmée qu'une fois tous les accords requis
-- reçus ; seules les notifications des demandes closes passent lues.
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
  v_vouches boolean;
  v_persons uuid[];
  v_dispute uuid;
begin
  select recipient_person, step, declaration_id, vouches into v_recipient, v_step, v_decl, v_vouches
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
    if p_accept then
      -- une acceptation « garante » suffit pour la cible : les autres garants sont dispensés ;
      -- les accords requis (required) restent attendus
      if v_vouches then
        update confirmation_requests set status = 'superseded'
         where declaration_id = v_decl and step = 1 and status = 'open' and vouches and not required;
      end if;
    else
      update confirmation_requests set status = 'superseded'
       where declaration_id = v_decl and step = 1 and status = 'open';
    end if;
    update notifications n set read_at = now()
     where n.kind = 'confirmation_request' and n.read_at is null and n.payload ->> 'declaration_id' = v_decl::text
       and not exists (select 1 from confirmation_requests c
                        where c.id::text = n.payload ->> 'request_id' and c.status = 'open');

    if p_accept then
      -- confirmée seulement quand un garant a accepté et qu'aucun accord requis n'est en attente
      if not exists (select 1 from confirmation_requests
                      where declaration_id = v_decl and step = 1 and status = 'open' and required)
         and exists (select 1 from confirmation_requests
                      where declaration_id = v_decl and step = 1 and status = 'confirmed' and vouches) then
        -- instantané de la famille proche avant que le trigger ne la recalcule
        v_persons := kw_declaration_persons(v_decl);
        delete from kw_close_family_snapshot where declaration_id = v_decl;
        insert into kw_close_family_snapshot (declaration_id, person_id, relative_id)
        select v_decl, person_id, relative_id from close_family where person_id = any(v_persons);

        update declarations set status = 'confirmed', resolved_at = now() where id = v_decl;
        update relationships set status = 'confirmed', confirmed_at = now()
         where declaration_id = v_decl and status = 'declared';
        perform fan_out_step2(v_decl);
      end if;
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

-- ---------------------------------------------------------------- demandes en attente

-- Comme en 20261205000009, plus consent : demande d'accord d'une personne reliée par la
-- déclaration (ni la cible ni son garant).
drop function public.my_pending_requests();

create function public.my_pending_requests()
returns table (request_id uuid, declaration_id uuid, step int, declarer jsonb, target jsonb,
               relation jsonb, created_at timestamptz, subject jsonb, relation_code text, consent boolean)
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
         d.relation_code,
         c.step = 1 and c.required and not c.vouches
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

revoke execute on function
  public.submit_declaration(uuid, uuid, text, jsonb),
  public.answer_request(uuid, bool, text),
  public.my_pending_requests()
from public, anon, authenticated;
grant execute on function
  public.submit_declaration(uuid, uuid, text, jsonb),
  public.answer_request(uuid, bool, text),
  public.my_pending_requests()
to authenticated;
