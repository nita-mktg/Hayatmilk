-- Bucket Storage « photos » : objets rangés sous <person_id>/… ; lecture selon kw_can_read_photo
-- (photo de profil pour tout membre actif, autres fichiers selon le réglage photos), écriture
-- seulement par qui peut modifier la fiche (kw_can_edit_person). Helpers : migration 20261205000005.
-- Ignoré quand le schéma storage n'existe pas (banc d'essai Postgres sans Supabase) ; idempotente.
-- Version entièrement numérique (la CLI Supabase ignore les fichiers hors ^[0-9]+_.*\.sql$).
-- Images seulement (JPEG, WebP, PNG), 2 Mio au plus : le client envoie du WebP 512 px.

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('photos', 'photos', false, 2097152, array['image/jpeg', 'image/webp', 'image/png'])
    on conflict (id) do update
      set public = false,
          file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;

    drop policy if exists photos_read on storage.objects;
    drop policy if exists photos_insert on storage.objects;
    drop policy if exists photos_update on storage.objects;
    drop policy if exists photos_delete on storage.objects;

    create policy photos_read on storage.objects for select to authenticated
      using (bucket_id = 'photos' and public.kw_can_read_photo(name));

    create policy photos_insert on storage.objects for insert to authenticated
      with check (
        bucket_id = 'photos'
        and case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 then public.kw_can_edit_person(((storage.foldername(name))[1])::uuid)
                 else false end);

    create policy photos_update on storage.objects for update to authenticated
      using (
        bucket_id = 'photos'
        and case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 then public.kw_can_edit_person(((storage.foldername(name))[1])::uuid)
                 else false end)
      with check (
        bucket_id = 'photos'
        and case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 then public.kw_can_edit_person(((storage.foldername(name))[1])::uuid)
                 else false end);

    create policy photos_delete on storage.objects for delete to authenticated
      using (
        bucket_id = 'photos'
        and case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 then public.kw_can_edit_person(((storage.foldername(name))[1])::uuid)
                 else false end);
  end if;
end
$$;
