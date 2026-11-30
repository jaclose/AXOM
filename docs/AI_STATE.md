---
tags:
  - axom/state
authority: current-state
---
# AXOM current AI state

## Shared learner acceptance · 2026-11-30

JD requested completion and commit on `codex/study-loop-recovery-20261116`,
then explicitly limited this run to the already published library. The SSD is
unavailable. No new content approval, hosted migration or deployment was performed.

Current production readback: **26 approved shared collections**, comprising
**472 ready questions in eight collections** and **18 tracker-only plans**.
The standalone Question Set Library has zero approved entries; published academic
collections are reached through Question Bank → Browse the course catalog.
A normal signed-in account is required by the current production read policy.

A dedicated ordinary QA account, verified not to be a reviewer or collection
owner, downloaded and completed **35 FTCM questions and two BPM502 questions**
through the actual hosted UI. Both retained answers after reload. FTCM passed
at 1440px and 390px with explanations, source identity, decoded images and
media reopened after reload; no browser console warnings/errors. A published
BPM502 course template loaded 50 activities across three weeks and survived
navigation/reload. These are QA-account results, not changes to JD's study history.
The new Tracker Question practice view reads existing attempts and exact
same-account download receipts when a source has no linked course or stated week.
It displays observed answers and opens those exact questions; it never credits a
separately adopted template. The local frontend passed this real-backend journey
at 390px in dark mode. This new Tracker view is committed code, not yet deployed.

## Integration and verification

The recovery branch integrates main `2535cd76`, retaining its source updates,
Host approval, tracker-only publication and save repairs. Bank-scoped review IDs
remain distinct for sibling banks from the same source checksum. Updates and
failed retries resolve only an exact saved bank; conflicting reviews stay held.
The Host tests exercise the actual reviewer gate and exact submitted revision.

Verified: 82 focused installer/source-update tests; all 426 tests in the broader
selected suite after correcting two stale Host test mocks/labels; typecheck,
lint, build, bundle isolation, 43 repository tests; four desktop/mobile browser
regressions for shared catalog and the incorrect-answer → Up Next loop.
The new Tracker component, weekly evidence and receipt checks pass 28/28; final
typecheck, lint and build pass. The real published BPM502 template also passed
mobile adoption/reload. Live test receipts stay in the private Nov30 folder.
The opt-in live acceptance test uses an existing QA account and real backend
responses. Credentials, source bodies and screenshots remain outside Git.

## Protected work and boundaries

- Original `/Users/jd/Developer/AXOM` checkout and owner browser remain untouched.
- Unfinished `web/src/lib/questionImportSave.ts` changes are preserved unstaged.
- Missing-SSD dependency/build symlinks were preserved in the private Nov30
  acceptance folder before using existing internal dependencies and build output.
- The anonymous-catalog migration remains unapplied; its unsigned probe returns
  PGRST202 on the current backend. Authenticated acceptance does not prove guest
  browsing. A local Dashboard communications request is also rejected by hosted
  CORS; the academic test signs in from About and tests only the requested flow.
- The SSD's four-question Biostatistics candidate remains unpublished. No private
  corpus recount or new publication-readiness claim was made in this run.
- Prior recovery/rights/media receipts remain authoritative for their exact
  revisions; do not replay approvals or treat historical missing-file counts as
  current. The complete November22 handoff is preserved at
  [main 2535cd76](https://github.com/jaclose/AXOM/blob/2535cd76/docs/AI_STATE.md).

Canonical contracts: [academic library](features/academic-library.md),
[data model](architecture/data-model.md), [update policy](UPDATE-POLICY.md),
[maintenance ownership](operations/repository-audit.md#maintenance-registry).
No unrelated cleanup, source rewriting, account restore or production rollout.
