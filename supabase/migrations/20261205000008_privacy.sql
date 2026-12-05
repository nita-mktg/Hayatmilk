-- Confidentialité : export des données d'une personne, suppression de son profil (la fiche reste
-- dans l'arbre comme fiche sans compte, l'historique est anonymisé).

-- Données de p_person : fiche, noms, données privées et réglages, profil (sans pin_hash), liens,
-- déclarations (comme déclarant ou cible), notifications. Appelant : la personne ou son gardien.
create function public.export_my_data(p_person uuid default public.current_person_id())
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if p_person is null or not kw_is_self_or_guardian(p_person, current_person_id()) then
    raise exception 'KW_FORBIDDEN';
  end if;
  return jsonb_build_object(
    'person', (select to_jsonb(p) from persons p where p.id = p_person),
    'names', (select coalesce(jsonb_agg(to_jsonb(n) order by n.script, n.id), '[]'::jsonb)
                from person_names n where n.person_id = p_person),
    'private', (select to_jsonb(pp) from person_private pp where pp.person_id = p_person),
    'visibility', (select to_jsonb(v) from visibility_settings v where v.person_id = p_person),
    'profile', (select to_jsonb(pr) - 'pin_hash' from profiles pr where pr.person_id = p_person),
    'links', (select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at, r.id), '[]'::jsonb)
                from relationships r where p_person in (r.from_person, r.to_person)),
    'declarations', (select coalesce(jsonb_agg(to_jsonb(d) order by d.created_at, d.id), '[]'::jsonb)
                       from declarations d where p_person in (d.declarer_person, d.target_person)),
    'notifications', (select coalesce(jsonb_agg(to_jsonb(n) order by n.created_at, n.id), '[]'::jsonb)
                        from notifications n where n.recipient_person = p_person));
end
$$;

-- Supprime un profil du compte appelant : le profil sélectionné, ou un autre profil du compte sans
-- PIN (switch_profile le sélectionnerait sans contrôle). Supprime données privées, réglages,
-- notifications et profil ; la fiche reste dans l'arbre comme fiche sans compte (noms et liens
-- conservés, photo retirée, sans gardien). Dans audit_log, before/after des lignes de cette
-- personne et des fiches fusionnées en elle (fiche, noms, données privées, réglages, profil) deviennent
-- {"anonymized": true}.
-- Les fichiers du bucket photos sont à supprimer par le client (API Storage).
create function public.delete_my_profile(p_profile uuid)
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
  select active_profile_id into v_active from accounts where user_id = v_user for update;
  if v_active is distinct from p_profile and v_pin is not null then
    raise exception 'KW_FORBIDDEN';
  end if;

  delete from person_private where person_id = v_person;
  delete from visibility_settings where person_id = v_person;
  delete from notifications where recipient_person = v_person;
  if v_active = p_profile then
    update accounts set active_profile_id = null where user_id = v_user;
  end if;
  delete from profiles where id = p_profile;
  update persons set photo_path = null, guardian_person_id = null, updated_at = now() where id = v_person;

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
end
$$;

revoke execute on function
  public.export_my_data(uuid),
  public.delete_my_profile(uuid)
from public, anon, authenticated;
grant execute on function
  public.export_my_data(uuid),
  public.delete_my_profile(uuid)
to authenticated;
