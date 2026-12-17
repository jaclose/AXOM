-- Visitors may read the bytes of the visitor copy of the course offered right now
-- (decision 004, D1), and nothing else in the academic bucket.
--
-- 20261013220000 bars anon from the bucket with one restrictive FOR ALL policy.
-- This file replaces it with four narrower restrictive policies and one permissive
-- read. Each step is created before the old boundary is dropped, so no intermediate
-- state is more open than the last: anon keeps no insert, update or delete, and the
-- restrictive read still confines anon even if another feature installs a broad
-- permissive policy. Signed-in policies are untouched.
--
-- Known limit: while a course is offered a visitor can mint a signed URL for its
-- visitor objects that outlives the offer. Only deleting the object ends it. The
-- copy holds no source text, held question, private-origin material or owner
-- identity, and figures are the reviewed account figures.

do $$
begin
  if to_regprocedure('public.academic_visitor_can_read_object(text)') is null then
    raise exception 'Apply 20261129120000_academic_visitor_projection.sql first';
  end if;
  -- A renamed or missing boundary means the live database has drifted: stop rather
  -- than open the bucket next to an unknown policy.
  if not exists(
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'academic_content_anonymous_boundary' and permissive = 'RESTRICTIVE'
  ) then
    raise exception 'academic_content_anonymous_boundary is missing; review the live Storage policies first';
  end if;
end $$;

create policy academic_content_anon_insert_boundary on storage.objects as restrictive
for insert to anon with check (bucket_id <> 'academic-content');
create policy academic_content_anon_update_boundary on storage.objects as restrictive
for update to anon using (bucket_id <> 'academic-content') with check (bucket_id <> 'academic-content');
create policy academic_content_anon_delete_boundary on storage.objects as restrictive
for delete to anon using (bucket_id <> 'academic-content');
create policy academic_content_anon_read_boundary on storage.objects as restrictive
for select to anon using (
  bucket_id <> 'academic-content' or public.academic_visitor_can_read_object(name)
);
create policy academic_content_visitor_read on storage.objects
for select to anon using (
  bucket_id = 'academic-content' and public.academic_visitor_can_read_object(name)
);
drop policy academic_content_anonymous_boundary on storage.objects;

-- To close the visitor read path again (kept here so a migration run can never
-- apply it; the release gatekeeper copies it into a new file if it is needed):
--   create policy academic_content_anonymous_boundary on storage.objects as restrictive
--   for all to anon using (bucket_id <> 'academic-content') with check (bucket_id <> 'academic-content');
--   drop policy academic_content_visitor_read on storage.objects;
--   drop policy academic_content_anon_read_boundary on storage.objects;
--   drop policy academic_content_anon_insert_boundary on storage.objects;
--   drop policy academic_content_anon_update_boundary on storage.objects;
--   drop policy academic_content_anon_delete_boundary on storage.objects;
--   revoke execute on function public.academic_public_files(uuid, uuid, text) from anon;
--   update public.academic_collections set public_revision_id = null where public_revision_id is not null;

notify pgrst, 'reload schema';
