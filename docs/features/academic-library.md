---
tags:
  - axom/feature
authority: canonical
---
# Academic course collection

The Course Library is a full-page collection with inline weekly previews. Course
availability does not enroll the learner. Loading selected weeks uses the existing
tracker reconciliation and preserves completed work, notes, personal labels and IDs.
Quiz navigation passes an exact set of canonical local question IDs to the existing
question workspace. An empty scope cannot expand into all questions.

### Learner entry and observed practice

Question Bank opens the course/shared-set browser before import administration.
Source review mounts on first expansion and retains in-progress work when collapsed.
Productivity and QBank use one selector: due questions, then latest recorded errors,
then unseen questions. Starting passes those exact IDs to the existing tutor. Saved
runs take precedence; account transitions and replaced records invalidate the handoff.
Attempts and automatic quiz logs use the existing commit path; Course Tracker derives
question evidence from the same academic scope. Recommendations describe evidence,
not mastery.

Prepared imports bind reviews to source checksum plus bank identity. Exact legacy
reviews remain intact; sibling banks receive distinct review records. Per-bank counts
use original question membership, and ambiguous legacy mappings require reimport.
Reimport preserves reviewer decisions, question IDs, attempts and source bytes.
Closed source coverage does not parse bank rows or probe original files. Backlog
validation caches only counts and source identity per unchanged document object;
content edits invalidate the cache and current duplicate selection is recalculated.

### Download and practice a term

Signed-in learners can download a term from its Course Library section. The action
reads every 24-course catalog page with an empty search, then downloads courses one
at a time through the single-course installer and durable account reference. Complete
on-device courses are skipped. Stop finishes the current course; another run resumes
from saved receipts. Each failed course retains its reason and can be retried without
repeating successful downloads. No weeks are enrolled and no tracker rows are loaded.

Practice Term selects the union of the account's downloaded question receipts for
that term, including courses beyond the visible catalog page. It includes only current
answer-ready questions on the device and uses the existing quiz handoff, active-quiz
guard and 2,000-question limit. New receipts retain term and module for offline practice;
older receipts use exact hosted-course ownership or a complete metadata catalog lookup.
An incomplete legacy lookup blocks practice with a retry, rather than shortening the
question pool. Account changes stop pending work. No workspace schema change is needed.

QBank discovery uses this same paginated account catalog and opens this same weekly
plan. The permission-checked `academic_course` lookup resolves an exact deep link
independently of the first 24 catalog rows. A refresh failure preserves visible
same-account metadata; failed or unauthorized lookups never replace local content.
The earlier `cloudLibrary` publisher/reader remains preserved compatibility code,
with no active product entry point. Do not activate two competing academic stores.

Templates distinguish academic term, cohort, source revision and calendar dates.
Explicit week policy leaves unresolved activities unassigned. Reviewed complete plans
take precedence over inferred legacy lists; older source versions remain available.

## Backend boundary

### Visitors without an account

A signed-out visitor sees the courses a reviewer has offered to everyone, in Question
Bank > Browse the course catalog and in Course Library > Available courses. The same
cards and curriculum order serve both audiences: `useAcademicCatalog` reads the
account's permissioned collection when signed in and `academic_public_catalog` when
not, and one page never mixes the two. Opening an offered course shows a read-only
weekly plan (`PublicCoursePlan`). An activity the plan does not place in a week stays
under "No stated week", and an activity AXOM placed by ordering is marked tentative.
The preview itself saves nothing. Loading the course into the tracker and keeping
progress on every device remain account actions, one sign-in away.

A released course also offers **Practice** (`VisitorPractice`). `visitorLibrary.ts`
lists the released files, binds the list to the released hash, checks every byte and
installs the copy into the local workspace through the same installer as any course.
Answers stay on the device. A download that takes longer than five seconds says so and
leaves the page usable. It refuses to run while someone is signed in, and a file that
fails its check leaves no record of a download. Practice starts only the questions the
launch accepts (`visitorPracticeQuestions`): a question this device holds for review is
left out and named as held, and a section with none ready offers no start.

A visitor receives the course title, module, term, academic term, cohort, the count of
questions in the visitor copy, the source revision label and the plan text, and for a
released course the copy: each question's stem, choices, key, explanation, curator
teaching and the figures it uses. A visitor never receives the owner, a reviewer,
sharing or review state, held questions, questions of a private origin, source text,
originals, whole source pages, review flags, teaching excerpts or provenance notes.
Who may see a question is decided by where it came from, one line per origin in
`originScope.ts`; the narrowest signal wins.

Releasing is a decision in Course Library > a course > Sharing settings, shown only to
an academic reviewer who owns the course. A contributor's course cannot be offered,
because nothing records that contributor's consent to an audience without accounts.

- **A course with questions** is released through its copy (`VisitorRelease`,
  `visitorSuccessor.ts`): prepare it, see what each source offers and why something
  stays private, keep a source back, save the copy as a successor revision, let the
  stored result be read back and audited, then approve and offer it in one action.
  Saving makes the revision pending, so signed-in learners do not see the course until
  the release. An interrupted release resumes on the stored copy. Nothing is written
  on a backend that cannot release it.
- **A course without questions** keeps the one-call offer of its exact approved,
  shared revision.
- **Many courses at once** (`VisitorReleaseBatch` in Your published courses): one check
  prepares and audits every copy without writing, one attestation and one click then
  save, check and release each course back to back. One failure stops none.

The owner or any reviewer can end an offer. It also ends by itself when the course is
withdrawn, stops being shared, loses its approval or gets a new current revision, and
it does not come back when that state is restored: a reviewer must offer the course
again. Every decision is appended to `academic_public_offer_log`, which no client role
can read.

Migration `20261113220000_academic_public_catalog.sql` adds the offer pointer, log,
guard and public catalog functions. `20261129120000_academic_visitor_projection.sql`
adds the copy's shape rules, its hash binding and the release, and
`20261129120100_academic_visitor_storage_read.sql` lets the anonymous role read exactly
the objects of the copy offered at that moment. `publicCatalog.pglite.test.ts` and
`visitorProjection.pglite.test.ts` replay the migrations and prove the rules as the
anonymous, learner, contributor, reviewer and owner roles; `visitorInstall.test.ts`
proves the real projection, reader and installer end to end. Until the migrations are
applied, the client reads the missing functions as an empty catalog and offers no
control, so the code is released first. The reasoning is in
[decision 003](../decisions/003-visitor-catalog-on-the-academic-collection.md) and
[decision 005](../decisions/005-visitors-practice-from-a-released-copy.md). This is
local evidence only: no migration is applied to the hosted project and no course has
been offered.

### Submitted course review

Course Library and the verified owner's Host dashboard share the same appointed
academic-reviewer queue. Host's Community submission counts remain explicitly
separate from ordinary shared-course approvals. Owner access to Host never replaces
the queue's independent server-side reviewer check.

Ready question counts describe import eligibility, not academic approval or a
completed source review. Connected previews show the current revision's approved,
pending or returned status separately. Pending revisions explicitly say that
ready counts do not verify answers or explanations; held questions remain excluded
from practice. Downloaded counts also do not establish approval. These labels do
not change owner access, reviewer permissions, question gates or server decisions.

The queue shows appointed academic reviewers a paged list of
ordinary shared, pending courses from all owners. The list contains bounded
metadata and an owner display name, never email, owner ID, question bodies or
learner progress. Community submissions stay in their separate exact-revision
review flow. A reviewer opens the current plan, explicitly downloads that
revision's hash-checked review copy to this device, then inspects answers,
images and available source documents in Question Bank. A missing original
must be obtained from its owner before the reviewer can truthfully attest to
source quality. The local explanation check establishes presence only; the
reviewer must inspect the rationale and source before checking the attestation.
For curator teaching, [decision 004](../decisions/004-owner-decisions-for-the-question-bank-release.md) replaces this per-question attestation
with one release-scope owner approval.
Approval stays disabled until the download, explanation check and explicit
attestation succeed. A failed or partial download cannot enable approval.

Forward migration `20261102170000_academic_review_queue.sql` adds reviewer-only
metadata and preview RPCs plus a three-argument `academic_review` overload.
It locks the collection, compares the exact previewed revision, then invokes
the existing two-argument decision, which still requires the revision-bound
explanation attestation. An upload that replaces the revision forces a fresh
preview. The queue migration follows `20261101180000` and the frontier Host
migrations; it remains local release preparation until applied and accepted
against AXOM Production.

Forward migration `20261102171000_reviewer_attestation_identity.sql` follows
the queue. It requires the approving reviewer to be the same account that
attested to the current revision, for both ordinary and Community decisions.
Apply both migrations in order and verify the two-reviewer denial case before
calling the review flow live.

### Tracker-only approval

Forward migration `20261122002007_academic_tracker_review.sql` adds a separate
review path for ordinary shared, pending tracker revisions with zero ready and
zero held questions. It accepts only a catalog and one to 24 plain-text template
files. The existing question and Community approval functions remain unchanged.

The reviewer checks the exact stored catalog and every template through the
authenticated, size- and SHA-256-verified reader. The catalog must contain no
question sources, and its joined templates must match the revision's preview.
Module, term, readable activities and explicitly stated weeks are checked. Source
uncertainty stays visible; approval does not infer missing weeks or certify a
calendar. This inspection does not import a workspace or create practice records.

An explicit plan-review confirmation precedes the approval RPC. It derives the
reviewer identity from the authenticated session, locks the collection and revision,
rechecks pending visibility, hashes, manifest and activity observations, then records
the review and approval atomically. Account changes, changed revisions and stale
receipts require a fresh inspection. The audit keeps revision hashes and time if a
reviewer's account is deleted. SQL validates metadata and stored plan structure;
the trusted reviewer client checks private Storage bytes and source notes.

### Question downloads and original PDFs

The ordinary Download questions action uses the existing canonical installer with
original-file caching disabled. Required bank data, verified question and explanation
images, durable workspace saves and safety backups remain mandatory. A partial save
cannot produce a complete download receipt. Private imports, reviewer copies and
other full-course callers retain their original-file caching default.

Failed source receipts retain the source position, last preparation phase and a bounded error-type fallback when the message is empty; figure-write failures also identify the filename and write position without changing installation, integrity or durability gates.

Original PDFs appear separately in the course preview. Opening the preview makes
no catalog or PDF request. Show original PDFs explicitly reads the exact revision's
verified catalog and manifest; each requested PDF passes the existing
permission, byte-size and checksum checks before a browser download starts. Opening
the list does not download PDFs, enroll weeks or write source binaries into the local
cache. Missing originals remain explicitly unavailable. Account or revision changes
invalidate pending reads and downloads.

Academic reviewers can explicitly export stored review files without installing a
collection. The evidence ZIP contains the exact hash-checked catalog and its declared
question-bank JSONs under `stored-revision/`, plus the complete revision file manifest
and an omission notice. It excludes binary images, original PDFs, tracker templates,
learner data and credentials. Account or current-revision changes discard a pending
export. This is review evidence rather than a complete course package or an approval receipt; source images
and PDFs still require their ordinary review, and all approval gates remain intact.

Download full source package is a separate, explicit reviewer action. It retrieves
every file in the exact current revision, including images, original files and any
templates, using the same authenticated size and checksum checks. Files retain their
relative paths under `stored-revision/`; the README and sanitized revision manifest
sit outside that folder, so the existing ZIP reader selects only the stored package.
The stored catalog identity is unchanged. Export does not install, cache or modify
learner data, and does not approve the material. Account or revision changes discard
the pending result. Only one review or source export runs at a time, with sequential
file reads and the existing 1,500-file, 50 MiB-per-file and 512 MiB-total bounds.
ZIP construction retains input and output in memory, so large packages require
available browser memory; it is not a streaming download to disk. Later publication
still requires the ordinary target-identity, source, image and approval checks.

Downloading a newer hosted revision reconciles matching source questions only after
the signed-in account can read the exact current collection revision and its verified
files. Account-scoped download receipts locate prior immutable server banks; the
editable local review document is never treated as an untouched source baseline.
Unchanged source-owned text receives the new explanations and source holds. Existing
question IDs, attempts, notes, annotations, bookmarks, filing and set membership remain.
The saved answer key is not automatically changed. A proposed different key, a changed
exhibit, a local source edit or an unavailable baseline preserves the saved work and
adds a visible review hold; those records are excluded from graded practice. Existing
learner review holds also remain. Removed questions without an explicit bank ID are
retracted only when the prior verified bank and account receipt identify the exact
local record; unrelated records sharing a source checksum stay untouched.
Unchanged images retain the canonical integrity and
repair path. A durable compare-and-swap protects concurrent edits; failed writes restore
each whole source projection, or preserve and hold a concurrently changed projection.
A partial update cannot create a complete download receipt. Local ZIP imports retain
their existing conservative review merge. This reconciliation runs when the learner
downloads the current revision; it is not a background rewrite of offline copies.

For a source-only publication, a uniform week explicitly declared by the source can
survive its reviewed course filing only when the filing evidence is `source-metadata`
and every question agrees on module, term and week. Cumulative, undeclared, mixed and
human-reviewed unassigned sources stay unassigned. A partial-download retry may repair
absent or compatible source-week filing through the canonical durable refile operation;
conflicting learner filing stops the repair. Existing notes, attempts, identities and
set membership are preserved. A complete receipt is not silently migrated.

The additive `20261011190000_academic_library.sql` migration defines collections,
immutable revisions, file manifests, reviewer/group access and personal enrollments.
Catalog pages contain at most 24 metadata records. Preview retrieves template text;
an explicit download passes hash-verified course files through the canonical private
library installer. File indexes paginate independently of the REST row limit.

`academic-content` is a private bucket. Uploads default to private. Owners may request
group/shared visibility; another account can read only approved revisions. Reviewer
membership and group membership require administrative authorization. Withdrawal
revokes metadata and media access together. Previously approved revisions remain
readable during review of a replacement while the collection remains shared.

The additive `20261013220000_content_storage_boundaries.sql` migration also uses
restrictive Storage policies. PostgreSQL combines ordinary policies with OR, so an
unrelated broad object policy must not open academic or private recovery files.
Academic reads still require a visible file manifest; uploads require an owned,
registered revision in progress. Academic objects are immutable to learners.
`workspace-content` and `workspace-media` remain restricted to the authenticated
owner's UUID/hash path, with updates forbidden. The regression suite deliberately
adds a permissive all-object policy and verifies that these boundaries still hold,
including anonymous access and another account's reads and writes.

The legacy catalog's Storage policy names are distinct from the academic-content
policies, so both preserved migration histories replay without collisions. Legacy
catalog data is not copied into, or silently adopted by, the active collection.

Upload identities are stable per account and prepared collection. A retry verifies
existing object bytes before accepting a lost response, and requires server
acknowledgement before reporting success. Late acknowledgements never roll the current
revision backward. Enrollment adds selected weeks within the same revision.

The forward migration `20261017233759_enforce_academic_collection_classification.sql`
binds that stable collection identity to its term, module, academic term and cohort.
The revision RPC compares all four fields under the existing owner row lock, treating
nulls explicitly, before reserving source checksums or returning a matching content
hash. A mismatch fails without creating a revision or changing reservations; it does
not silently reclassify the collection. Matching classification still permits a new
source revision or an idempotent retry. A read-only 2026-11-02 check confirmed
AXOM Production's migration ledger includes this migration; the ledger alone does
not establish a successful learner upload.

The current upload control accepts one prepared course with its reviewed plan sections or
an explicitly confirmed term and module for unscheduled content, at most 1,500 files /
512 MiB total and **50 MiB per uploaded file**. Files through 6 MiB use the immutable
Storage uploader; larger files use authenticated tus transport in 6 MiB chunks and can
resume an eligible partial transfer. Every stored object is downloaded and SHA-256
verified before revision activation. Original binaries above 50 MiB remain local-only
with an explicit catalog receipt, while their reviewed question packages may still
upload. Unreferenced ZIP entries and learner backup fields are not uploaded. Local paths
in catalog entries are replaced by source filenames. Sharing controls now live under the
owned course preview. Private, shared and membership-backed group choices call the
existing permissioned RPC. Same-scope refresh preserves the open plan; account/query
changes still discard prior metadata immediately. Reviewers approve or withdraw a
course's current revision from its preview. The local cross-owner review queue
above is a separate current-revision path.

The forward migration `20261027120000_academic_curriculum_catalog.sql` pages
`academic_catalog` by term number, module and title instead of collection UUID, with the
unchanged `after_id` cursor resolved to its sort key on the server. A vanished cursor
returns an empty page rather than restarting. Course Library sorts each term's courses
by the SGU outline's module order and QBank's Study by course groups them by term
(`catalogOrder.ts`). The same migration adds `academic_is_reviewer()`, a self-check the
app asks once per account and session before offering review controls; reviewer
membership stays a service-role decision and `academic_review()` still enforces it.
A read-only 2026-11-02 check confirmed AXOM Production's migration ledger includes
this migration. The term download controls in this release still need hosted
learner acceptance after deployment.

## One course per module and the library publisher

A collection holds every reviewed plan section of one module. `coursePlan.ts` checks
that the sections agree on module, any stated term, academic term and cohort, and that
no two share a title; the latest declared source revision is recorded. The revision's
`template_text` joins each section's exact text with the line
`@@ AXOM course plan section @@`, which no valid section can contain because unknown
`@` lines are parse problems. One section stays byte-identical to its file, so existing
single-plan uploads keep their content hash, and each section keeps the
content-addressed template identity the installer gives it. Older clients refuse a
multi-section preview with an error rather than misreading it.

When no section states its term, a reviewer confirms it (the publisher and the
single-package uploader both ask) and the upload records
`planTermEvidence: "human-reviewed"` in provenance, which the content hash covers. A
stated term always wins; a confirmation that contradicts it is refused. Hosted previews
bind several sections to one course owner, letting an unstated section take the
collection's term. A collection without a plan opens as a question collection: it
downloads on request, records the same account reference, enrolls no weeks, and
practices exactly its downloaded answer-ready questions.

Course Library > Manage sources > Publish a prepared library reads the folder (or a ZIP up
to 1 GB) written by `web/scripts/prepare-private-library.ts`. Folder reading is lazy and
allows up to 32 GiB in total and 512 MiB per file because each course is prepared and
uploaded on its own. `publication.ts` plans one course per term and module:

- Sections group by module. A stated term decides; otherwise the SGU outline (or the
  module's question packages, when unanimous) proposes one, and nothing publishes until
  the reviewer confirms or chooses a term.
- A question package belongs to the course matching its own manifest and question scope,
  never its filename. Packages spanning several scopes, without Term 1-5, filed as
  `Unfiled`, whose catalog module disagrees, or whose manual filing differs from their
  source stay out with that reason. Duplicates publish once. Original-only PDF, DOCX and
  TXT files join the single course with their recorded module; other types stay local.
- A module with questions but no plan becomes an unscheduled course with
  `source-metadata` evidence. Each course's catalog lists its sources by checksum, so a
  reordered library yields the same content hash.
- Collection identity is the library ID plus term and module (`native` for generated
  native-package catalogs), so publishing a newer library version adds a revision to the
  same course. Moving a source between courses is refused by the server's source identity.

The publisher also reads an offline study page with its folder: each bank becomes one
question package with the Term 1-5 and module its page states, and cumulative banks stay
local for the existing no-term reason. The checks and review below apply unchanged.

Each course goes through `prepareAcademicUpload`, `uploadAcademicBatch` (100 courses per
run) and the owner readback; nothing bypasses their checks. If a course exceeds 512 MiB
or 1,500 files it is prepared again without its original-only files, then without any
original files; its questions and figures still publish and the course reports how many
files stay on the device, as it does for originals over 50 MiB. Check prepares every
selected course exactly as publishing does, on the device and without uploading, shows
each reason, refuses a source claimed by two courses and unselects what needs attention.
A course that cannot be prepared shows the validator's reason. After upload,
the owner may request sharing with every signed-in account after confirming the
right to share. The course stays pending: an academic reviewer must inspect the
exact stored revision and attest to its explanations before a separate approval.
Every new revision returns to review. Workspace schema stays 34; no new store
or catalog is created.

Filing decisions from the unfiled source review (`axom-private-filing-decisions`, schema 2)
file prepared sources the preparer could not place. Add the matching original review
worksheet (`axom-private-filing-proposals`, schema 1), then the decisions export in the
publisher. The dry run requires both `AXOM_PUBLISH_PROPOSALS` and
`AXOM_PUBLISH_DECISIONS`. The worksheet is proposal evidence, never an authorization to
file a source: Accept must match its proposal, and Correct needs a source-evidence note.
Each destination must be an exact current curriculum term/module pair. The catalog,
source original and bank must match the reviewed hashes; each filed bank must have one
uniform original Unfiled/term 0/week 0 scope. A virtual sibling bank adds a human-reviewed
filing envelope while leaving the manifest, question scopes, IDs and provenance intact.
Planning, Check and upload use that envelope; weeks remain unassigned. Kept-unfiled and
undecided sources stay unchanged. The library folder is never changed, and both review
files stay private with the library.

JD's confirmed Term 5 MI to NMI correction uses a separate private
`axom-private-mi-nmi-decision` file. Add it after the Unfiled decisions, or set
`AXOM_PUBLISH_MI_NMI_DECISION` for the upload-free dry run. It binds the original
catalog hash and every MI source to its original and bank hashes; an omitted or
changed source or plan is refused. All original MI question scopes must agree on
Term 5 with week unassigned. The publisher presents the sources under NMI through
a human-reviewed envelope. It derives an NMI heading for each exact reviewed MI
plan section, proving its activities, stated weeks and metadata are identical.
The original catalog, plan text, question IDs, provenance and files on disk stay
unchanged. The published course contains both the derived plan and its original
text source. The decision file stays private. Other module moves need their own
source review and cannot use this MI correction.

Every question is accounted for before anything uploads. The publisher and the dry run
count each question row the library's packages hold, unreadable rows included, and place
each in exactly one course of the plan (ready, or awaiting review, and whether its course
still needs a confirmed term) or in one stated reason it stays on the device. The totals
must reconcile: a row placed twice or nowhere shows as unaccounted, and the dry run fails.
A package whose catalog ready and held counts disagree with its own rows is named; the
uploader refuses it until it is prepared again.

Your published courses, below the publisher, reads every course the account owns from
the catalog page by page and shows its audience and review state by term. It shares all
private courses at once behind the same rights attestation and, for a reviewer who
confirms checking them, approves every course awaiting review. The server enforces both,
so an owner who published before reviewer access existed can finish in one step.

### Owner steps to publish the full library

Production writes need JD's explicit approval for each step. On the authorized Mac:

1. Apply the pending academic migrations, including `20261027120000`, through the
   approved path after checking the live migration list. Never repair or skip history.
2. Grant reviewer access once, by verified immutable `auth.users.id`, in a trusted
   service-role session. Template only, not permission to run it:
   `insert into public.academic_reviewers(user_id) values ('<verified-auth-user-uuid>');`
3. Prepare the library from the inventory, from `web/`:
   `node scripts/prepare-private-library.mjs <inventory.json> <private-output>`, with
   the output outside the repository. Optionally dry-run the whole plan and check
   without a browser: `publicationPlan.local.test.ts` (opt-in through
   `AXOM_PUBLISH_LIBRARY_ROOT`) prepares every course as publishing would, uploads
   nothing and writes a metadata-only report to `AXOM_PUBLISH_REPORT` outside Git.
   Add both `AXOM_PUBLISH_PROPOSALS=<worksheet.json>` and
   `AXOM_PUBLISH_DECISIONS=<decisions.json>` to include the unfiled source review.
4. Sign in to AXOM, open Course Library > Manage sources and custom courses > Publish a
   prepared library, choose the prepared folder, add the review worksheet and then the
   filing decisions file if the
   unfiled sources were reviewed, confirm each proposed term, review
   the plans and source files listed as staying on the device, then Check the selected
   courses and resolve or leave out what needs attention.
5. Publish. Choose sharing and, as a reviewer, approval only for material you have the
   right to share with every account. Courses published before then can be shared and
   approved together in Your published courses. Courses that fail keep their reason and stay
   selected; publishing again retries them and leaves verified courses unchanged.
6. Check from a second account that the catalog lists the courses by term, a course
   opens its weekly plan and a downloaded quiz opens its exact questions.

#### Private PDF answer-mark review

Preparation version 6 can resume a version-5 private library without reparsing its
question banks. It writes new `review/answer-marks-v2/` receipts alongside the
version-5 `review/answer-marks/` receipts, so earlier evidence remains available.
The new pass also proposes a choice when an answer page alone contains a stroked
choice-sized outline with exactly one matching label on that line. Outlines already
on the question page, decorative boxes and ambiguous marks do not suggest a key.
These hash-bound receipts are private review evidence only: no proposal changes a
bank answer, explanation, readiness or sharing decision.

Preparation version 7 also writes separate `review/inline-answers/` receipts
when an unlabeled PDF prints a question twice and the second appearance has
one explicit `Answer: <letter>` line. A receipt records the two question IDs,
source page and extracted-line positions, the printed answer position, and
source/bank/question hashes. The pass requires the complete source and bank
question order to match; ambiguous locations and pairs with figures or
uncertain choices stay held. Answer lines may cross onto the next PDF page.
The receipt contains no question text and does not alter any bank or scoring
key. A reviewer still checks the answer, explanation, filing, and sharing
rights before building an approved-only candidate.

#### Approved-only question candidate

The broad prepared library includes held questions and source originals. A source
counted as technically answer-ready is not automatically medically reviewed or
cleared for redistribution. Before sharing an approved subset, use a separate
private output outside every repository. From `web/`:

```sh
node scripts/approved-only-library-cli.mjs template <prepared-root> <private-decisions.json>
node scripts/approved-only-library-cli.mjs build <prepared-root> <private-decisions.json> <new-private-output>
```

The template contains IDs and exact catalog, bank, question, answer and explanation
hashes, but no question text. Every row starts Pending. A subject reviewer must
inspect the original source and explanation, then explicitly record approval,
clinical/source/filing/explanation checks, reviewer and time, and redistribution
evidence. Week review notes may be recorded in `weekEvidence`, but every shared
question and bank week stays unassigned in this first approved-only candidate.
Pending or held rows are excluded. The build refuses stale hashes, missing rights or
review evidence, unresolved answers, repeated question appearances, missing
explanations, local paths in shared metadata and unsafe full-page figures. Shared
bank paths use `banks/<source-sha>/bank.json` even when the private input has a
different folder name. The new output contains a `library/`
folder with only approved questions
and their checked figures, and a sibling `private-receipt.json`. Select only the
`library/` folder in AXOM or pass only that folder to the AXOM ZIP packager. Raw
source text, original PDFs, unrelated assets and course templates are absent.
Run the upload-free publication dry run on `library/` before choosing it in the
publisher; its question-only
courses have no weekly activity plan until separately reviewed templates are added.

The 17-question `axom-private-inline-rationale-decisions` export checks the original
unanswered questions and currently contains no approvals. It cannot be used as this
build's decision file. Apply any approved source answer and rationale in a separately
verified private candidate first, then create a new hash-bound review template.

Account requests reuse the recovery owner's `accountOperationClient`: requests retain
the starting token and reject a changed account. Catalog results are scoped by account
and query, including pagination. Installation and enrollment recheck ownership before
canonical store writes; interrupted work retains its local originals and retry intent.

## Community uploads and promotion

Any signed-in account can upload an immutable question course privately with the
existing academic uploader. A native AXOM course folder works without making a
ZIP; the uploader builds its course index locally and validates the package.
Its owner may explicitly submit the current ready
revision to Community Uploads after confirming sharing rights. The submission
stays labeled **Unreviewed** and is separate from the approved course catalog.
Signed-in readers can inspect its bounded plan preview and download the
hash-checked question files; anonymous visitors cannot. Direct revision
provenance remains private during community review. Community access alone
cannot enroll a course in the tracker or place it in the official QBank.
Downloaded community question IDs retain an account-scoped Unreviewed marker in
the local vault and account snapshot. The marker is saved before content download,
so an interrupted download leaves a warning. The Question Bank and every practice
interface show the warning while allowing answer-ready questions to be practised.

`20261101120000_academic_community_submissions.sql` records the exact submitted
revision and rights attestation. Replacing that revision or withdrawing the
submission immediately removes its community metadata and file access. A
service-role-appointed member of `academic_reviewers` (JD or a designated host)
can approve or reject only the exact current submission. Approval moves it into
the existing shared, reviewed catalog and enables normal course enrollment;
rejection keeps it out. The older collection-only review RPC cannot approve a
community submission. No client-side role flag can grant review access.

## Acceptance and limits

2026-10-13, Node 22.23.1, macOS, Chrome: the authorized private FTM1 pilot exercises
75 source-reviewed activities across three weeks, two explicitly unresolved activities,
selected Week 2 activation (30 rows), an exact 11-question image-rich quiz, Decode
review, 11 saved attempts and reload. Repeated loading preserves IDs. Desktop/mobile,
short windows, light/dark, reduced motion and 200% CSS zoom were checked. The template
version/export/progress journey passes at 1440px and 390px.

An actual local Supabase native stack (CLI 2.120.0, API `http://127.0.0.1:55321`)
passes a two-synthetic-account Auth/REST/Storage test: private isolation, retry identity,
review-gated sharing, independent enrollments, immutable images and withdrawal. A
separate browser test signs in through the real UI, privately uploads the pilot,
previews the backend plan, downloads Week 2, reloads and launches its exact quiz.
A two-account browser sharing journey also verifies pending review stays private,
reviewed discovery, group membership restrictions, owner-only controls, and return to
private visibility. It covers 1440px/390px/short windows, both themes, keyboard, reduced
motion and 200% CSS zoom with no captured browser errors/warnings. These are local
backend checks, not hosted staging or production acceptance.

Reproduce with `AXOM_LOCAL_SUPABASE_STATUS` pointing to the CLI's private status JSON
and `AXOM_ACADEMIC_PILOT` pointing to the authorized pilot ZIP. The opt-in
`backend.local.test.ts` and `academic-backend.local.spec.ts` refuse hosted URLs.
Credentials and source files remain outside Git; tests never delete existing users.

The local feature migrations applied for this acceptance are
`20261011173750_private_workspace_media.sql`,
`20261011175017_allow_bounded_snapshot_retention_cleanup.sql`,
`20261011190000_academic_library.sql`,
`20261013180000_incremental_workspace_transport.sql`,
`20261013200000_daily_academic_challenges.sql`,
`20261013210000_academic_course_lookup.sql`,
`20261013220000_content_storage_boundaries.sql`, and
`20261013230000_shared_account_content_references.sql`, on the existing local account
baseline. This is not a claim that hosted migrations or communications activation
have occurred. The preserved migration chain also passes role/grant/RLS replay tests.

The opt-in `backup-restore.local.spec.ts` exercises an authorized existing ZIP through
Settings in a fresh persistent Chrome profile, with hosted requests blocked. On
2026-10-13 the 516,431,732-byte archive restored 343 questions, one existing attempt,
43 tracker activities and 848 documents. Question notes, attempt fields, tracker
progress and source/set identities matched before and after reload. All 2,151 images
(467,866,781 bytes) matched the archive by SHA-256 after reopening. The measured
read/restore/reload/integrity phase took 28,178 ms; the complete browser case including
profile teardown took 47.1 seconds on this Mac with Node 22.23.1. This is a single
local recovery observation, not a cloud latency claim. Reproduce with
`AXOM_RESTORE_BACKUP` pointing to an authorized ZIP; no original file is modified.

Metadata checkpoints now restore personal progress and immutable references without
downloading source files. QBank offers individual saved-set downloads; saved course
previews offer a course download. Sources and figures are verified before the canonical
question records enter practice. Exact existing local content remains available while
remote learner notes and attempts are applied. Shared academic questions and images
reference their revision files directly; personal source edits retain private recovery.
See the [account boundary](../architecture/accounts-sync-v1.md#metadata-checkpoints-and-explicit-content-downloads).

The real local FTM1 browser acceptance measured a 100,780-byte checkpoint and a
10,899-byte completed 11-answer update (request JSON, excluding headers). Clean
second-device sign-in made zero Storage downloads and retained 25 deferred question
references. Explicit set/course downloads restored all 25 canonical IDs and 11 attempts;
offline image-rich study and reconnect preserved those attempts. All 25 question sources
and their figures referenced academic objects, with zero private course-image copies.
These are single-run local observations, not hosted latency or total account-size claims.

**Still incomplete:** paged learner history, persistent offline cache usage/removal
controls, general private-upload original-binary sync, cloud copies for academic
originals above 50 MiB, hosted reviewer-queue acceptance, publishing the remaining supplied
courses, hosted daily challenges and release/package acceptance. Legacy checkpoints
still use the compatible full-source restore path.

2026-10-27, Node 22.23.1, Linux, Chromium: `academic-library-publish.spec.ts` publishes a
synthetic prepared library through the real uploader, Storage readback and installer
against an in-memory Supabase stand-in at 1440px and 390px with no console errors:
three courses (two plan sections with a confirmed term, an unscheduled module, a stated
term), sharing and approval, the term-ordered catalog, the merged weekly plan, and a
downloaded question collection opening its exact quiz. PGlite covers the ordered
catalog, cursor and reviewer self-check, and the full migration chain replays. These are
local checks, not hosted publication or real-corpus acceptance.
Never report this checkpoint as completion of canonical 1.1 or a production deployment.

## Original files and portable recovery

Academic bindings identify original PDF, DOCX and text files only when the prepared
catalog explicitly declares their paths and their checksums match the installed source.
A course-template JSON is never treated as an original document. Explicit saved-course
and saved-set downloads verify protected original files through the existing backend
file/RLS boundary, then store them in Decode's existing checksum-verified cache.

Intentional portable exports include available original binaries in ZIP format 2,
separate from workspace JSON and question images. The manifest records source ID,
SHA-256, byte count and media type. Import validates every original's identity, bounds,
size and hash before offering workspace adoption; restore reuses the existing source
cache. Repeated restore skips verified copies, merge skips mismatched newer documents,
and older cached editions remain readable. JSON and version-1 ZIP imports still work.

The archive limits remain 2 GiB total, 30,000 entries and 128 MiB workspace JSON;
originals have a 128 MiB per-file limit and images retain their 8 MiB limit. Export
reports unavailable or oversized originals while retaining their saved text and
metadata. It never removes the only local copy. Older clients cannot open format-2
original-file ZIPs; update before restoring them. No database migration is required.
General private-upload original-file cloud sync and cache-removal controls remain open.

Local Chrome acceptance additionally exports the real FTM1 pilot through Settings and
restores it into a third empty profile. The 909,774-byte ZIP restores both original
files with verified hashes after reload, plus all 11 independent saved attempts.
The same run measures a 101,550-byte account checkpoint and 10,892-byte 11-answer delta,
with zero source GETs at clean sign-in and zero private course-image copies. The full
quality gate passes 3,131 unit/SQL tests (six declared skips), typecheck, full lint and
production build. Six affected browser cases pass, including the supplied 516,431,732-
byte legacy backup and all 2,151 image hashes (49,244 ms read/restore/reload/integrity).
These results are local-only; this extension needs no hosted migration.

### Saved-work copies when content is unavailable

Settings → Emergency recovery → Export saved work never downloads source or image
objects. It exports learner records, all deferred references and files already on the
device, using the existing JSON/ZIP recovery formats. `_backupScope: "saved-work"`
and the `axom-saved-work-` filename distinguish it from a full portable export. Counts
identify unfetched sources and missing binaries; it does not advance the full-backup
timestamp. Full export still reports a failed download rather than silently degrading.

Restore warns when the copy needs the original account/content access. Exact immutable
source matches already on the device are retained through the account adapter, while
the imported learner overlay wins. Mismatched editions are never substituted. Deferred
image references participate in restore/retention, and original manifests accept source
metadata without treating it as a study-ready question. Concurrent workspace changes
stop adoption before replacement. No new storage engine, table or migration is needed.

Focused recovery tests exercise JSON and ZIP, unavailable account/content, exact source
retention, missing images, intact originals and note recovery. The local FTM1 browser
flow exports while offline on a reference-only device, restores 11 attempts to a fresh
profile offline, and checks them after reload. No source GET occurs during sign-in or
saved-work export. Full course download and image-rich offline study remain separate
explicit operations.



## Verified daily challenges

The additive `20261013200000_daily_academic_challenges.sql` migration adds a fixed,
reviewed collection revision per UTC day. The administrative `publishDailyChallenge`
adapter reads hash-verified backend files through the existing package parser and
readiness gate. It excludes generated/uncertain questions and incomplete images.
Only the service role can publish; normal clients cannot submit pools or score totals.
No scheduled publisher or production pool has been activated yet.

Learners explicitly choose an alias and opt in for that day's module. The existing
ExamRunner supplies the exact versioned pool. Completed canonical quiz sessions are
saved locally before sending individual answer events. The server checks collection
access, participation, day, pool membership and answer key. One correct unassisted
first challenge answer earns one point; a canonical bank/question identity can earn
points only once across challenges. Assisted or incorrect first answers consume that
opportunity. Equal points share a rank. This is not a claim of first-ever practice or
exam proctoring: ordinary/offline practice is outside the competitive event stream.

Standings expose only aliases and aggregate scores, limited to 100 rows plus the
learner's own rank. Answer tables and answer-key pools have no client grants. Course
withdrawal/private visibility revokes standings access, and opt-out remains available
without deleting personal work. The UI refreshes each minute and after verification.

Starting a daily challenge first saves an account/challenge-bound reference in the
existing Local Vault. It contains the canonical quiz session ID and exact question
mapping, not another copy of answers or a client score. The existing ExamRunner accepts
that stable launch identity and retains its usual resume, mode and reveal rules.
Continue resumes the same saved quiz after reload. Verification reads the durable
canonical quiz session, checks account identity, and sends the same server event IDs.

Unconfirmed or offline answers remain personal. Reload, sign-in, catalog refresh and
reconnect never promote them automatically, including when account recovery adds a
completed session after the board mounts. A run started or explicitly continued in the
current view may submit on completion. Otherwise the learner chooses Retry verification.
A lost acknowledgement replays safely; repeats cannot farm points. The reference is
retired only after every answered event is acknowledged or excluded by the server.
New points still require participation, access and the same UTC challenge day.

Launch and retirement use the browser's [Web Locks API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API)
to prevent concurrent tabs from overwriting or clearing another pending run. A browser
without this secure-context API cannot start a shared daily run; personal practice
remains available. The small pending reference is device-local bookkeeping, outside
account snapshots and portable backups; canonical answers remain in the existing quiz
history. Hosted scheduling and native acceptance are still outstanding.

Local acceptance on 2026-10-13: two synthetic accounts each completed the same real
25-question FTM1 image-rich pool, independently saved 25 canonical attempts, received
four points and rank one, and exercised retries, repeat prevention, opt-out and reload.
Chrome desktop, 390px, short windows, both themes, reduced motion, keyboard and 200%
CSS zoom passed without captured browser errors/warnings. Individual scoring request
JSON bodies were exactly 223 bytes (25 requests, 5,575 bytes for the first learner),
excluding protocol headers. These are local-loopback measurements, not cloud latency.

Reproduce the fixture with `challengeFixture.local.test.ts` using the local backend
and pilot variables above plus `AXOM_CHALLENGE_FIXTURE` pointing outside the repo.
Then run `daily-challenge.local.spec.ts` with that fixture and `AXOM_E2E_BASE_URL`.
The fixture holds test credentials and is written with mode 0600. Never commit it.

Daily resumption acceptance, 2026-10-14 UTC: two synthetic learners use the real local
25-question FTM1 pool. The first reloads after three answers and resumes the same quiz.
The backend then accepts five scoring events before the fifth acknowledgement is
replaced with an intentional 503. Reload and Refresh send no scoring events. Explicit
retry repeats the exact event IDs and finishes all 25 canonical attempts; both learners
still receive four points and rank one. The first learner sends 30 requests of exactly
223 JSON bytes each (6,690 bytes total), including five safe replays. Tests also cover
opt-out, independent progress, keyboard, reduced motion, 390px/1440px/short windows,
both themes and 200% CSS zoom. Pending actions were inspected in actual screenshots.
The injected acknowledgement failure is deliberate; scoring remains the real backend.
