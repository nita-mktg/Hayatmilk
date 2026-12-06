-- Console d'administration : recherche de profils (pour suspendre, nommer, rattacher) et
-- marquage « lu » d'une notification par son destinataire.

-- Profils dont un nom ou le numéro de téléphone contient p_q (au plus 30), réservé aux admins.
create function public.admin_find_profiles(p_q text)
returns table (profile_id uuid, person_id uuid, display_name text, status text, role text, phone text)
language plpgsql stable security definer set search_path = public
as $$
#variable_conflict use_column
declare
  v_q text := normalize_name(coalesce(p_q, ''));
  v_digits text := regexp_replace(coalesce(p_q, ''), '[^0-9]', '', 'g');
begin
  perform kw_require_admin();
  if v_q = '' then
    raise exception 'KW_INVALID';
  end if;
  return query
  select p.id, p.person_id,
         (select btrim(n.given_name || ' ' || coalesce(n.family_name, ''))
            from person_names n
           where n.person_id = p.person_id
           order by case n.script when 'latin' then 1 when 'arabic' then 2 else 3 end, n.id
           limit 1),
         p.status, p.role, u.phone
    from profiles p
    left join auth.users u on u.id = p.user_id
   where exists (select 1 from person_names n
                  where n.person_id = p.person_id and n.name_normalized like '%' || v_q || '%')
      or (length(v_digits) >= 3 and regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') like '%' || v_digits || '%')
   order by p.created_at, p.id
   limit 30;
end
$$;

-- Marque lue une notification du profil actif (aucun droit d'écriture direct sur notifications).
create function public.mark_notification_read(p_id uuid)
returns void
language plpgsql volatile security definer set search_path = public
as $$
declare
  v_me uuid := current_person_id();
begin
  if v_me is null or not exists (select 1 from notifications where id = p_id and recipient_person = v_me) then
    raise exception 'KW_FORBIDDEN';
  end if;
  update notifications set read_at = now() where id = p_id and read_at is null;
end
$$;

revoke execute on function public.admin_find_profiles(text), public.mark_notification_read(uuid)
  from public, anon, authenticated;
grant execute on function public.admin_find_profiles(text), public.mark_notification_read(uuid)
  to authenticated;
