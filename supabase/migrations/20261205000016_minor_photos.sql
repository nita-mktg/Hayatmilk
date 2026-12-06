-- I9 : photo de profil d'un mineur. La photo de profil reste visible de tout membre actif, sauf
-- pour un mineur (kw_is_minor) : règle « famille proche » (famille proche, gardien, admins), dans
-- person_card comme pour le fichier du bucket photos.

-- Le profil actif peut-il voir la photo de profil de p_person ?
create function public.kw_viewer_sees_profile_photo(p_person uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select current_person_id() is not null
     and (not kw_is_minor(p_person) or can_see(current_person_id(), p_person, 'close'))
$$;

-- Comme en 20261205000005, sauf la photo de profil d'un mineur (kw_viewer_sees_profile_photo).
create or replace function public.kw_can_read_photo(p_object_name text)
returns boolean
language sql stable security definer set search_path = public
as $$
  -- case : le nom n'est converti en uuid qu'après validation
  select case
    when current_person_id() is null
         or coalesce(p_object_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.', true)
      then false
    else (exists (select 1 from persons p
                   where p.id = split_part(p_object_name, '/', 1)::uuid and p.photo_path = p_object_name)
          and kw_viewer_sees_profile_photo(split_part(p_object_name, '/', 1)::uuid))
         or kw_viewer_sees(split_part(p_object_name, '/', 1)::uuid, 'photos')
  end
$$;

-- Comme en 20261205000005, sauf photo_path (kw_viewer_sees_profile_photo).
create or replace view public.person_card with (security_invoker = false, security_barrier = true) as
select
  p.id,
  p.sex,
  (select coalesce(jsonb_agg(jsonb_build_object(
            'script', n.script, 'given_name', n.given_name, 'family_name', n.family_name)
            order by n.script, n.id), '[]'::jsonb)
     from person_names n where n.person_id = p.id) as names,
  p.is_deceased,
  p.is_placeholder,
  case when public.kw_viewer_sees_profile_photo(p.id) then p.photo_path end as photo_path,
  p.birth_year,
  case when public.kw_viewer_sees(p.id, 'phone') then pp.phone end as phone,
  case when public.kw_viewer_sees(p.id, 'birth_date') then pp.birth_date end as birth_date,
  case when public.kw_viewer_sees(p.id, 'city') then pp.city end as city,
  case when public.kw_viewer_sees(p.id, 'city') then pp.country end as country,
  case when public.kw_viewer_sees(p.id, 'photos') then coalesce(pp.extra_photos, '{}') end as extra_photos
from public.persons p
left join public.person_private pp on pp.person_id = p.id
where public.current_person_id() is not null;

-- Les fonctions appelées par la vue sont contrôlées avec les droits du lecteur (voir 20261205000005).
revoke execute on function public.kw_viewer_sees_profile_photo(uuid) from public, anon, authenticated;
grant execute on function public.kw_viewer_sees_profile_photo(uuid) to anon, authenticated;
