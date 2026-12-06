-- I5 : centre de notifications. Toutes les notifications du profil actif (pas seulement les
-- demandes en attente), avec la déclaration ou la fiche dont elles parlent ; marquées lues une
-- fois vues, ce qui permet à la diffusion suivante (kin_digest) de créer une nouvelle ligne, donc
-- une nouvelle push (le webhook ne réagit qu'aux insertions).

-- Les p_limit (1 à 200, défaut 50) notifications les plus récentes du profil actif.
-- declaration : {id, relation_code, status, declarer, target} quand payload.declaration_id existe ;
-- person : fiche de payload.person_id (garde transmise).
create function public.my_notifications(p_limit int default 50)
returns table (id uuid, kind text, payload jsonb, created_at timestamptz, read_at timestamptz,
               declaration jsonb, person jsonb)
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
  select n.id, n.kind, n.payload, n.created_at, n.read_at,
         (select jsonb_build_object(
                   'id', d.id, 'relation_code', d.relation_code, 'status', d.status,
                   'declarer', kw_person_card(d.declarer_person), 'target', kw_person_card(d.target_person))
            from declarations d
           where (n.payload ->> 'declaration_id') ~* '^[0-9a-f-]{36}$'
             and d.id = (n.payload ->> 'declaration_id')::uuid),
         (select kw_person_card(p.id)
            from persons p
           where (n.payload ->> 'person_id') ~* '^[0-9a-f-]{36}$'
             and p.id = (n.payload ->> 'person_id')::uuid)
    from notifications n
   where n.recipient_person = v_me
   order by n.created_at desc, n.id desc
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
end
$$;

-- Marque lues les notifications p_ids du profil actif (les autres sont ignorées).
create function public.mark_notifications_read(p_ids uuid[])
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_me uuid := current_person_id();
begin
  if v_me is null then
    raise exception 'KW_FORBIDDEN';
  end if;
  update notifications set read_at = now()
   where id = any (coalesce(p_ids, '{}')) and recipient_person = v_me and read_at is null;
end
$$;

revoke execute on function public.my_notifications(int), public.mark_notifications_read(uuid[])
  from public, anon, authenticated;
grant execute on function public.my_notifications(int), public.mark_notifications_read(uuid[])
  to authenticated;
