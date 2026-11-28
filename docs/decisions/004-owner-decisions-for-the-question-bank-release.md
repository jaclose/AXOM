---
tags:
  - axom/decision
authority: canonical
---
# 004: Owner decisions for the question bank release

**Status:** decided by the owner on 2026-11-27 in the release contract (v1.1).
Recorded on 2026-11-28. Where earlier documents differ, these decisions win; the
superseded passages are listed at the end.

**Decisions:**

1. **Visitors.** Anyone without an account can browse and practice every published
   course. The visitor catalog of [decision 003](003-visitor-catalog-on-the-academic-collection.md)
   is the entry point. The owner's one release action approves a course and offers
   it to visitors. Who sees which source is set per origin (decision 10).
2. **Every published question has an explanation.** The source's own explanation
   comes first. Where the source has none, the curator writes one into `teaching`.
   `explanation` stays source-only.
3. **Keys.** No agent creates or changes an answer key. Keys come from the source or
   the owner, and `answerChanged` stays false. A question with no key anywhere waits
   for the owner and stays unpublished.
4. **Curator teaching** is publishable once an independent check passes and the owner
   approves that release once. That approval is the release-scope human approval;
   learners see the label "AXOM explanation". There is no per-question attestation.
5. **A missing week never blocks a question.** The week comes from the source label,
   then the lecture-to-week map, then the primary concept's home. Otherwise the
   question is filed at module level and marked unassigned, never invented.
6. **Evidence stays in the machine.** Receipts, hashes and confidence are stored and
   tested. People see outcomes; details stay behind a technical-details control
   that is closed by default.
7. **Load order** follows origin rank, then module urgency. Duplicates collapse to
   the best-formed copy, ties go to the higher rank, and the others stay as "Also in".
8. **Releases.** A content release is an approved `academic_revisions` row
   (collection, revision, `content_hash`). A code release is `version.json` and its
   build identity, shipped by the release gatekeeper. The dormant catalog
   (`academic_catalog_*` tables, `CloudAcademicLibrary.tsx`, `lib/cloudLibrary/*`)
   stays off.
9. **The release gatekeeper** owns code approval, deploys, migrations and rollback.
   Agents never apply migrations or write to production.
10. **Share scope per origin** defaults to visitors. Material from commercial review
    books, question banks and diagram sets, and clinical-skills material, default to
    private. Changing an origin's scope is a one-line configuration edit.
11. **Recovered figures** may be copied from a sibling staging folder into a new
    package version when the bytes and the question mapping verify. Originals and
    earlier versions stay untouched.
12. **Proof over activity.** Every phase ends with something visible on the deployed
    app. There is one integration candidate per release.
13. **Saving never blocks studying.** No storage or network wait in the interface
    goes without a ceiling of five seconds. Work stays in memory and in a recovery
    copy, is retried in the background, and is labelled "Saved", "Saving" or
    "Not saved yet · Retry". Next, Previous and Exit always work.
14. **Storage first.** No bulk copying until disk space is freed; organizing within
    one volume uses copy-on-write clones.

**Consequences:**

- Decision 003 gives visitors catalog metadata and plan text only; questions,
  images and source files stay behind accounts. Decision 1 needs visitors to
  practice, so the offered revision's questions and figures need a visitor read
  path bound to that exact revision and to decision 10. It is not built yet, and it
  is the next server change for the release.
- Decision 13 is implemented with a vault stall budget and interface ceilings. In
  the Journal, a page turn whose save is not confirmed in time stays on the page
  with "Not saved yet · Retry", so the page keeps its unload warning; leaving the
  Journal always works. Whether page turns should also go ahead is open for the
  owner.
- Decision 4 replaces the per-question reviewer attestation for curator teaching.
  The reviewer controls stay for community submissions.

**Superseded passages:**
[import engine §18](../UNIVERSAL-QUESTION-IMPORT-ENGINE.md#18-field-confidence-runnable-policy-and-review-queue)
(per-question owner review: decisions 4 to 6),
[import engine §21](../UNIVERSAL-QUESTION-IMPORT-ENGINE.md#21-semantic-consistency-and-medical-inference-guardrails)
(no machine-written explanations: decisions 2 and 4), the owner publication and
attestation passage of the [academic collection](../features/academic-library.md)
(decision 4), and the anonymous-access statement in [AI state](../AI_STATE.md)
(decision 1).
