-- I10 : grands-parents et petits-enfants au catalogue des relations ; fiches gardées du profil actif
-- (« Déclarer pour » : submit_declaration accepte déjà une pupille comme déclarant).

-- Comme en 20261205000002, plus grand-père / grand-mère (paternels, maternels) : parent puis parent ;
-- petit-fils / petite-fille : enfant (intermédiaire 'via' facultatif) puis enfant.
create or replace function public.kw_relation_spec(p_code text) returns jsonb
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
    when 'grandfather_paternal' then '{"sex": "M", "paths": [["father", "father"]]}'
    when 'grandmother_paternal' then '{"sex": "F", "paths": [["father", "mother"]]}'
    when 'grandfather_maternal' then '{"sex": "M", "paths": [["mother", "father"]]}'
    when 'grandmother_maternal' then '{"sex": "F", "paths": [["mother", "mother"]]}'
    when 'grandson' then '{"sex": "M", "paths": [["via", "child"]]}'
    when 'granddaughter' then '{"sex": "F", "paths": [["via", "child"]]}'
  end::jsonb
$$;

-- Fiches dont le profil actif est le gardien (kw_is_guardian : sans profil approuvé), hors fiches
-- « à compléter » : mineurs, anciens, défunts pour lesquels il peut déclarer.
create function public.my_wards()
returns table (id uuid, sex text, names jsonb, is_deceased boolean, birth_year int)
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
  select p.id, p.sex,
         (select coalesce(jsonb_agg(jsonb_build_object(
                   'script', n.script, 'given_name', n.given_name, 'family_name', n.family_name)
                   order by n.script, n.id), '[]'::jsonb)
            from person_names n where n.person_id = p.id),
         p.is_deceased, p.birth_year
    from persons p
   where p.guardian_person_id = v_me and not p.is_placeholder and kw_is_guardian(p.id, v_me)
   order by p.birth_year nulls last, p.id;
end
$$;

revoke execute on function public.kw_relation_spec(text), public.my_wards() from public, anon, authenticated;
grant execute on function public.my_wards() to authenticated;
