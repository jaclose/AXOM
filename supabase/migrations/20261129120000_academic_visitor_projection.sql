-- Visitors can practice the questions of an offered course (decision 004, D1).
--
-- A visitor never receives the account package: catalog.json names every source
-- (private origins included), and each bank JSON carries the full extracted
-- source text and every held question. The publisher instead adds a visitor copy
-- to the same immutable revision, under the reserved path prefix "visitor/":
--   visitor/catalog.json        lists only visitor-scope sources, no original file
--   visitor/<bank path>         ready, visitor-scope questions only, no source text
--   visitor/<bank dir>/assets/  figures those questions use, byte-identical copies
-- Postgres cannot read Storage JSON, so it enforces shape, not content: what the
-- rows may be, that a figure is already part of the reviewed account package, and
-- that exactly the visitor rows of the offered revision are served. The release
-- function binds the offer to a hash of those rows.
--
-- Additive: one generated column, one table, two new reader functions, one release
-- function, and narrowed replacements of three existing functions. Apply after
-- 20261113220000. Nothing becomes readable by a visitor until a course is released,
-- and Storage stays closed to visitors until 20261129120100.

do $$
begin
  if to_regprocedure('public.academic_is_public(uuid)') is null
    or not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'academic_collections' and column_name = 'public_revision_id'
    ) then
    raise exception 'Apply 20261113220000_academic_public_catalog.sql first';
  end if;
  if exists (select 1 from storage.buckets where id = 'academic-content' and public) then
    raise exception 'The academic-content bucket must stay private';
  end if;
  if exists (select 1 from public.academic_files where lower(left(path, 8)) = 'visitor/') then
    raise exception 'The visitor/ path prefix is reserved';
  end if;
end $$;

-- Derived from the path (part of the primary key), so it can never disagree with
-- it, and no client can write it. Existing rows are all 'account'.
alter table public.academic_files add column audience text not null
  generated always as (case when left(path, 8) = 'visitor/' then 'visitors' else 'account' end) stored;

-- A visitor row is JSON or a raster figure under a bank's assets folder. Templates,
-- PDF, Word, plain text and held EMF figures can never be visitor rows, and a
-- differently cased prefix is refused rather than read as an account row.
alter table public.academic_files add constraint academic_files_visitor_shape check (
  lower(left(path, 8)) <> 'visitor/'
  or (
    left(path, 8) = 'visitor/' and (
      (mime_type = 'application/json' and path ~ '^visitor/[^/].*\.json$' and path !~ '/assets/')
      or (mime_type in ('image/png', 'image/jpeg', 'image/webp', 'image/gif') and path ~ '^visitor/(.+/)?assets/[^/]+$')
    )
  )
);
create index academic_files_visitor_rows on public.academic_files(revision_id, path) where audience = 'visitors';
create index academic_files_visitor_objects on public.academic_files(object_path) where audience = 'visitors';

-- The offered revision always belongs to the course that offers it.
alter table public.academic_revisions add constraint academic_revisions_id_collection_key unique (id, collection_id);
alter table public.academic_collections add constraint academic_public_revision_same_collection
  foreign key (public_revision_id, id) references public.academic_revisions(id, collection_id) on delete set null (public_revision_id);
create index academic_collections_public_revision on public.academic_collections(public_revision_id)
  where public_revision_id is not null;

-- What the release bound: the exact visitor rows (by hash) and how many questions
-- they offer. Written only by academic_release_to_visitors; no client role reads it.
create table public.academic_visitor_offers (
  revision_id uuid primary key,
  collection_id uuid not null,
  visitor_manifest_hash text not null check (visitor_manifest_hash ~ '^[a-f0-9]{64}$'),
  visitor_questions integer not null check (visitor_questions between 0 and 100000),
  released_by uuid references auth.users on delete set null,
  released_at timestamptz not null default now(),
  foreign key (revision_id, collection_id) references public.academic_revisions(id, collection_id) on delete cascade
);
alter table public.academic_visitor_offers enable row level security;
revoke all on public.academic_visitor_offers from public, anon, authenticated;
grant all on public.academic_visitor_offers to service_role;

-- The canonical form is the one the tracker manifest uses, over visitor rows only.
-- Null when the revision has none. Called only inside definer functions.
create function public.academic_visitor_manifest_hash(revision uuid) returns text
language sql stable security definer set search_path = '' as $$
  select encode(sha256(convert_to(
    string_agg(f.path || E'\n' || f.sha256 || E'\n' || f.byte_size::text || E'\n'
      || f.mime_type || E'\n' || f.object_path || E'\n', '' order by f.path collate "C"), 'UTF8')), 'hex')
  from public.academic_files f where f.revision_id = revision and f.audience = 'visitors';
$$;
revoke all on function public.academic_visitor_manifest_hash(uuid) from public, anon, authenticated;

-- The create function keeps its body (20261017233759) and gains visitor rules for
-- the rows it has just inserted. A retry with the same content hash still returns
-- the earlier revision without writing rows.
create or replace function public.academic_create_revision(
  metadata jsonb,
  template text,
  provenance jsonb,
  files jsonb,
  content_hash text,
  collection uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cid uuid;
  rid uuid;
  file jsonb;
  total bigint;
  source_sha text;
  source_total integer;
  source_distinct integer;
  reserved_collection uuid;
  classification_matches boolean;
  ready_count integer;
begin
  if auth.uid() is null then
    raise exception 'Sign in to upload material' using errcode = '42501';
  end if;
  if jsonb_typeof(files) <> 'array' or jsonb_array_length(files) not between 1 and 1500 then
    raise exception 'Invalid file manifest';
  end if;
  select sum((f->>'byte_size')::bigint) into total from jsonb_array_elements(files) f;
  if total > 536870912 then raise exception 'Collection exceeds 512 MiB'; end if;
  if collection is null then raise exception 'A stable upload identity is required'; end if;
  if jsonb_typeof(provenance->'sourceChecksums') <> 'array' then
    raise exception 'Verified source checksums are required';
  end if;
  if exists (
    select 1
    from jsonb_array_elements_text(provenance->'sourceChecksums') as source(value)
    where source.value !~ '^[a-f0-9]{64}$'
  ) then
    raise exception 'Invalid academic source checksum';
  end if;
  select count(*), count(distinct source.value)
  into source_total, source_distinct
  from jsonb_array_elements_text(provenance->'sourceChecksums') as source(value);
  if source_total <> source_distinct then
    raise exception 'Duplicate academic source checksum';
  end if;

  if not exists(select 1 from public.academic_collections where id = collection) then
    insert into public.academic_collections(id, owner_id, title, module, term, academic_term, cohort)
    values(collection, auth.uid(), metadata->>'title', metadata->>'module', metadata->>'term', metadata->>'academic_term', metadata->>'cohort')
    returning id into cid;
  else
    select id,
      term is not distinct from (metadata->>'term')
      and module is not distinct from (metadata->>'module')
      and academic_term is not distinct from (metadata->>'academic_term')
      and cohort is not distinct from (metadata->>'cohort')
    into cid, classification_matches
    from public.academic_collections
    where id = collection and owner_id = auth.uid()
    for update;
    if cid is null then
      raise exception 'Collection unavailable' using errcode = '42501';
    end if;
    if not classification_matches then
      raise exception 'Academic collection classification does not match';
    end if;
  end if;

  for source_sha in
    select source.value
    from jsonb_array_elements_text(provenance->'sourceChecksums') as source(value)
  loop
    reserved_collection := null;
    insert into public.academic_source_identities(owner_id, source_sha256, collection_id)
    values(auth.uid(), source_sha, cid)
    on conflict (owner_id, source_sha256) do update
      set collection_id = excluded.collection_id
      where academic_source_identities.collection_id = excluded.collection_id
    returning collection_id into reserved_collection;
    if reserved_collection is null then
      raise exception 'Academic source is already registered under another collection'
        using errcode = '23505', constraint = 'academic_source_identities_pkey';
    end if;
  end loop;

  select id into rid
  from public.academic_revisions as revision
  where revision.collection_id = cid
    and revision.content_hash = academic_create_revision.content_hash;
  if rid is not null then
    return jsonb_build_object('collection_id', cid, 'revision_id', rid);
  end if;

  insert into public.academic_revisions(
    collection_id,
    content_hash,
    source_revision,
    template_text,
    provenance,
    ready_questions,
    review_questions
  ) values (
    cid,
    content_hash,
    metadata->>'source_revision',
    template,
    provenance,
    coalesce((metadata->>'ready_questions')::integer, 0),
    coalesce((metadata->>'review_questions')::integer, 0)
  ) returning id, ready_questions into rid, ready_count;

  for file in select * from jsonb_array_elements(files) loop
    insert into public.academic_files(revision_id, path, object_path, sha256, byte_size, mime_type)
    values(
      rid,
      file->>'path',
      cid::text || '/' || (file->>'sha256'),
      file->>'sha256',
      (file->>'byte_size')::bigint,
      file->>'mime_type'
    );
  end loop;
  if not exists(select 1 from public.academic_files where revision_id = rid and path = 'catalog.json') then
    raise exception 'Catalog missing';
  end if;

  if exists(select 1 from public.academic_files where revision_id = rid and audience = 'visitors') then
    -- A tracker-only revision has no questions to copy; its manifest stays exactly
    -- catalog plus templates, which is what its approval hashes.
    if ready_count = 0 then
      raise exception 'A revision without ready questions carries no visitor copy' using errcode = '22023';
    end if;
    if not exists(select 1 from public.academic_files where revision_id = rid
      and path = 'visitor/catalog.json' and mime_type = 'application/json') then
      raise exception 'The visitor copy needs its own catalog' using errcode = '22023';
    end if;
    -- Every visitor row mirrors a row of the reviewed account package at the same
    -- path. A figure is that same object, so a visitor row can never name another
    -- object of the collection, such as an original document.
    if exists(
      select 1 from public.academic_files v
      where v.revision_id = rid and v.audience = 'visitors' and not exists(
        select 1 from public.academic_files a
        where a.revision_id = rid and a.audience = 'account'
          and a.path = substr(v.path, 9) and a.mime_type = v.mime_type
          and (v.mime_type = 'application/json'
            or (a.object_path = v.object_path and a.byte_size = v.byte_size))
      )
    ) then
      raise exception 'The visitor copy must mirror the course files it was made from' using errcode = '22023';
    end if;
    -- A visitor JSON file is a projection, never a copy of an account file of this
    -- collection: an identical object would be the unfiltered bank itself.
    if exists(
      select 1 from public.academic_files v
      join public.academic_files a on a.object_path = v.object_path
      join public.academic_revisions ar on ar.id = a.revision_id
      where v.revision_id = rid and v.audience = 'visitors' and v.mime_type = 'application/json'
        and a.audience = 'account' and ar.collection_id = cid
    ) then
      raise exception 'A visitor file cannot be an unfiltered course file' using errcode = '22023';
    end if;
  end if;
  return jsonb_build_object('collection_id', cid, 'revision_id', rid);
end;
$$;

revoke all on function public.academic_create_revision(jsonb, text, jsonb, jsonb, text, uuid)
from public, anon;
grant execute on function public.academic_create_revision(jsonb, text, jsonb, jsonb, text, uuid)
to authenticated;

-- A revision with questions is visible to visitors only after its release bound a
-- visitor copy. Plan-only and tracker revisions keep their earlier rule.
create or replace function public.academic_is_public(collection uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(
    select 1
      from public.academic_collections c
      join public.academic_revisions r on r.id = c.current_revision_id and r.collection_id = c.id
     where c.id = collection
       and not c.withdrawn
       and c.visibility = 'shared'
       and c.review_status = 'approved'
       and c.public_revision_id = c.current_revision_id
       and r.status = 'ready'
       and r.approved_at is not null
       and (r.ready_questions = 0 or exists(
         select 1 from public.academic_visitor_offers o
         where o.revision_id = r.id and o.collection_id = c.id
       ))
  );
$$;
revoke all on function public.academic_is_public(uuid) from public, anon, authenticated;
grant execute on function public.academic_is_public(uuid) to anon, authenticated;

-- The one-call offer remains for a course without questions (a tracker or a plan).
-- A question collection is released through its visitor copy check below.
create or replace function public.academic_offer_publicly(collection uuid, offered boolean, expected_revision uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  target public.academic_collections%rowtype;
  current_revision public.academic_revisions%rowtype;
  reviewer boolean;
begin
  if auth.uid() is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if offered is null then raise exception 'Decision required' using errcode = '22004'; end if;
  select c.* into target from public.academic_collections c where c.id = collection for update;
  if not found then raise exception 'Collection unavailable' using errcode = '42501'; end if;
  reviewer := exists(select 1 from public.academic_reviewers where user_id = auth.uid());
  if offered then
    if not reviewer then raise exception 'Reviewer access required' using errcode = '42501'; end if;
    if target.owner_id <> auth.uid() then
      raise exception 'Only the reviewer who owns this course can offer it to visitors' using errcode = '42501';
    end if;
    if expected_revision is null or target.current_revision_id is distinct from expected_revision then
      raise exception 'The course changed. Open its current revision before offering it.' using errcode = '40001';
    end if;
    select r.* into current_revision from public.academic_revisions r
      where r.id = target.current_revision_id and r.collection_id = target.id
        and r.status = 'ready' and r.approved_at is not null;
    if target.withdrawn or target.visibility <> 'shared' or target.review_status <> 'approved'
      or current_revision.id is null then
      raise exception 'Only an approved, shared course can be offered to visitors' using errcode = '42501';
    end if;
    if current_revision.ready_questions > 0 then
      raise exception 'Release this course through its visitor copy check' using errcode = '0A000';
    end if;
    if length(btrim(current_revision.template_text)) = 0 then
      raise exception 'This course has nothing to offer' using errcode = '22023';
    end if;
    update public.academic_collections set public_revision_id = target.current_revision_id, updated_at = now()
      where id = collection;
  else
    if target.owner_id <> auth.uid() and not reviewer then
      raise exception 'Collection unavailable' using errcode = '42501';
    end if;
    update public.academic_collections set public_revision_id = null, updated_at = now()
      where id = collection;
  end if;
  insert into public.academic_public_offer_log(collection_id, revision_id, actor_id, offered)
  values (collection, case when offered then target.current_revision_id else target.public_revision_id end, auth.uid(), offered);
end;
$$;
revoke all on function public.academic_offer_publicly(uuid, boolean, uuid) from public, anon;
grant execute on function public.academic_offer_publicly(uuid, boolean, uuid) to authenticated;

-- One owner release, one transaction: the owner-reviewer re-checks the exact
-- current revision and its explanations, approves it if it is still pending, binds
-- the visitor rows by hash, and offers it. Nothing here reads question content;
-- the counts are the reviewer's authenticated readback, as academic_review uses them.
create function public.academic_release_to_visitors(
  collection uuid, expected_revision uuid, content_hash text,
  observed_ready_questions integer, observed_explained_questions integer, rationale_reviewed boolean,
  visitor_manifest_hash text, observed_visitor_questions integer
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  target public.academic_collections%rowtype;
  current_revision public.academic_revisions%rowtype;
  computed text;
begin
  if auth.uid() is null or not exists(select 1 from public.academic_reviewers where user_id = auth.uid()) then
    raise exception 'Reviewer access required' using errcode = '42501';
  end if;
  select c.* into target from public.academic_collections c where c.id = collection for update;
  if not found or target.owner_id is distinct from auth.uid() then
    raise exception 'Only the reviewer who owns this course can release it to visitors' using errcode = '42501';
  end if;
  if expected_revision is null or target.current_revision_id is distinct from expected_revision then
    raise exception 'The course changed. Open its current revision before releasing it.' using errcode = '40001';
  end if;
  if target.withdrawn or target.visibility <> 'shared' or target.review_status = 'rejected' then
    raise exception 'Only a shared course that is not rejected or withdrawn can be released' using errcode = '42501';
  end if;
  select r.* into current_revision from public.academic_revisions r
    where r.id = expected_revision and r.collection_id = collection and r.status = 'ready' for update;
  if not found or current_revision.content_hash is distinct from academic_release_to_visitors.content_hash then
    raise exception 'The current revision changed. Check it again.' using errcode = '40001';
  end if;
  if current_revision.ready_questions <= 0 then
    raise exception 'A course without ready questions is offered without a visitor copy' using errcode = '22023';
  end if;
  if exists(select 1 from public.academic_community_submissions s
    where s.collection_id = collection and s.revision_id = expected_revision) then
    raise exception 'Use exact community revision review' using errcode = '42501';
  end if;
  computed := public.academic_visitor_manifest_hash(expected_revision);
  if computed is null or computed is distinct from academic_release_to_visitors.visitor_manifest_hash then
    raise exception 'The visitor copy changed. Check it again.' using errcode = '40001';
  end if;
  if observed_visitor_questions is null or observed_visitor_questions not between 0 and current_revision.ready_questions
    or (observed_visitor_questions = 0 and length(btrim(current_revision.template_text)) = 0) then
    raise exception 'This course has nothing to offer to visitors' using errcode = '22023';
  end if;
  if target.review_status <> 'approved' or current_revision.approved_at is null then
    if rationale_reviewed is distinct from true then
      raise exception 'Reviewer rationale attestation required' using errcode = '22023';
    end if;
    if observed_ready_questions is distinct from current_revision.ready_questions
      or observed_explained_questions is distinct from current_revision.ready_questions then
      raise exception 'Every ready question needs an explanation before approval' using errcode = '22023';
    end if;
    insert into public.academic_explanation_attestations(
      revision_id, collection_id, content_hash, observed_ready_questions, observed_explained_questions, reviewer_id
    ) values (
      expected_revision, collection, current_revision.content_hash, observed_ready_questions,
      observed_explained_questions, auth.uid()
    ) on conflict (revision_id) do update set
      content_hash = excluded.content_hash,
      observed_ready_questions = excluded.observed_ready_questions,
      observed_explained_questions = excluded.observed_explained_questions,
      reviewer_id = excluded.reviewer_id,
      attested_at = now();
    update public.academic_revisions r set approved_at = now() where r.id = expected_revision;
  end if;
  insert into public.academic_visitor_offers(revision_id, collection_id, visitor_manifest_hash, visitor_questions, released_by)
  values (expected_revision, collection, computed, observed_visitor_questions, auth.uid())
  on conflict (revision_id) do update set
    visitor_manifest_hash = excluded.visitor_manifest_hash,
    visitor_questions = excluded.visitor_questions,
    released_by = excluded.released_by,
    released_at = now();
  -- The guard trigger sees the approved, current, shared state in this same update.
  update public.academic_collections
    set review_status = 'approved', public_revision_id = expected_revision, updated_at = now()
    where id = collection;
  insert into public.academic_public_offer_log(collection_id, revision_id, actor_id, offered)
  values (collection, expected_revision, auth.uid(), true);
end;
$$;
revoke all on function public.academic_release_to_visitors(uuid, uuid, text, integer, integer, boolean, text, integer) from public, anon;
grant execute on function public.academic_release_to_visitors(uuid, uuid, text, integer, integer, boolean, text, integer) to authenticated;

-- The visitor readers report what visitors may practice, never the whole revision.
create or replace function public.academic_public_catalog(search text default '', term_filter text default '', after_id uuid default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  with cursor_row as (
    select coalesce(substring(c.term from '^Term ([0-9]{1,2})$')::integer, 1000) as term_rank,
      lower(c.module) as module_key, lower(c.title) as title_key, c.id
    from public.academic_collections c
    where c.id = after_id and public.academic_is_public(c.id)
  ), page as (
    select c.id,
      coalesce(substring(c.term from '^Term ([0-9]{1,2})$')::integer, 1000) as term_rank,
      lower(c.module) as module_key, lower(c.title) as title_key,
      jsonb_build_object('id',c.id,'title',c.title,'module',c.module,'term',c.term,
        'academic_term',c.academic_term,'cohort',c.cohort,
        'current_revision_id',c.current_revision_id,
        'ready_questions',coalesce(o.visitor_questions, 0),
        'has_plan',length(btrim(r.template_text)) > 0) as item
    from public.academic_collections c
    join public.academic_revisions r on r.id = c.current_revision_id
    left join public.academic_visitor_offers o on o.revision_id = r.id and o.collection_id = c.id
    where c.public_revision_id is not null and public.academic_is_public(c.id)
      and (term_filter = '' or c.term = term_filter)
      and (search = '' or (c.title||' '||c.module) ilike '%'||left(search,120)||'%')
      and (after_id is null or (
        coalesce(substring(c.term from '^Term ([0-9]{1,2})$')::integer, 1000), lower(c.module), lower(c.title), c.id
      ) > (select term_rank, module_key, title_key, id from cursor_row))
    order by term_rank, module_key, title_key, c.id
    limit 24
  )
  select coalesce(jsonb_agg(page.item order by page.term_rank, page.module_key, page.title_key, page.id), '[]'::jsonb)
  from page;
$$;
revoke all on function public.academic_public_catalog(text, text, uuid) from public, anon, authenticated;
grant execute on function public.academic_public_catalog(text, text, uuid) to anon, authenticated;

create or replace function public.academic_public_course(collection uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id',c.id,'title',c.title,'module',c.module,'term',c.term,
    'academic_term',c.academic_term,'cohort',c.cohort,
    'current_revision_id',c.current_revision_id,
    'ready_questions',coalesce(o.visitor_questions, 0),
    'visitor_manifest_hash',o.visitor_manifest_hash,
    'source_revision',r.source_revision,
    'template_text',r.template_text)
  from public.academic_collections c
  join public.academic_revisions r on r.id = c.current_revision_id
  left join public.academic_visitor_offers o on o.revision_id = r.id and o.collection_id = c.id
  where c.id = collection and public.academic_is_public(c.id);
$$;
revoke all on function public.academic_public_course(uuid) from public, anon, authenticated;
grant execute on function public.academic_public_course(uuid) to anon, authenticated;

-- The manifest a visitor downloads: only the visitor rows of exactly the revision
-- that is offered right now, in a stable order, 500 at a time. Anything else (a
-- different revision, an unoffered course, an unknown id) is an empty list.
create function public.academic_public_files(collection uuid, revision uuid, after_path text default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('path',page.path,'object_path',page.object_path,'sha256',page.sha256,
      'byte_size',page.byte_size,'mime_type',page.mime_type) order by page.path collate "C"), '[]'::jsonb)
  from (
    select f.path, f.object_path, f.sha256, f.byte_size, f.mime_type
    from public.academic_files f
    join public.academic_collections c on c.id = collection and c.public_revision_id = f.revision_id
    where f.revision_id = revision
      and f.audience = 'visitors'
      and public.academic_is_public(c.id)
      and (after_path is null or f.path collate "C" > after_path collate "C")
    order by f.path collate "C"
    limit 500
  ) page;
$$;
revoke all on function public.academic_public_files(uuid, uuid, text) from public;
grant execute on function public.academic_public_files(uuid, uuid, text) to anon, authenticated;

-- The Storage rule of 20261129120100. It is true only for an object that a visitor
-- row of the revision offered right now names. Plain text comparison, so an odd
-- object name is simply not readable and never raises.
create function public.academic_visitor_can_read_object(object_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[a-f0-9]{64}$'
    and exists(
      select 1
      from public.academic_files f
      join public.academic_collections c on c.public_revision_id = f.revision_id
      where f.object_path = object_name
        and f.audience = 'visitors'
        and c.id::text = split_part(object_name, '/', 1)
        and public.academic_is_public(c.id)
    );
$$;
revoke all on function public.academic_visitor_can_read_object(text) from public, anon, authenticated;
-- Storage evaluates its policies as the caller, so anon must be able to execute it.
grant execute on function public.academic_visitor_can_read_object(text) to anon;

-- Preparing a copy may take minutes. Never promote it over a revision that
-- changed meanwhile; hold the same collection lock as the canonical finish.
create or replace function public.academic_finish_visitor_revision(revision uuid, expected_base uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare current_revision uuid;
begin
  select c.current_revision_id into current_revision
  from public.academic_collections c join public.academic_revisions r on r.collection_id=c.id
  where r.id=revision and c.owner_id=auth.uid() for update of c;
  if not found then raise exception 'Collection unavailable' using errcode='42501'; end if;
  if current_revision is distinct from expected_base and current_revision is distinct from revision then
    raise exception 'The course changed. Prepare its visitor copy again.' using errcode='40001';
  end if;
  perform public.academic_finish_revision(revision);
end;
$$;
revoke all on function public.academic_finish_visitor_revision(uuid,uuid) from public, anon, authenticated;
grant execute on function public.academic_finish_visitor_revision(uuid,uuid) to authenticated;

notify pgrst, 'reload schema';
