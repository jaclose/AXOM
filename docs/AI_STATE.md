---
tags:
  - axom/state
authority: current-state
---
# AXOM current AI state

## Study pages, reports and visitor practice · 2026-12-17

Same PR. Study page tables read as Chromium does: spans, merged cells, 10³ (Maintenance,
FORGE R597 to R599). Doubtful tables, unshown formulas or drawings and unreadable key fields
hold their question ([intake](../web/src/lib/privateLibrary/INPUT_COMPATIBILITY.md); APEX R601,
FORGE R602). Converter `@7`. A repeat install changes nothing saved; correcting earlier preview
installs is for JD; JD's page counts are unchanged. Practice by module reads first tries as the
Study report does; visitor Practice starts only questions this device can start and names the
held ones (FORGE R603). 6,732 unit tests (37 skipped) pass.

## Study report, plan for today and scale · 2026-12-09

Same branch and PR. JD asked for Productivity and Reports rehauls, more autonomous
development and full verification of a 30k+ question study page.

- One study record (`lib/studyRecord.ts`) feeds Reports, Productivity and the Dashboard
  ([questions](features/questions.md)). Reports opens on the Study report; Productivity
  opens on Plan for today (`lib/dayPlan.ts`), which replaces the study plan panel;
  module blocks start their exact questions from Reports and the Dashboard.
- Scale: with 30,000 invented questions Reports, Productivity, Dashboard and Question
  Bank each open in about 1 s (dev build). Study pages over 128 MiB were refused as
  "no study page"; the cap is now 384 MiB and an oversized page is named. A scaled
  private copy (31,872 questions, 239 MiB) reads in about 9 s. Installing its 1,224
  banks slows as the bank grows (registered for the vault lane in the
  [maintenance registry](operations/repository-audit.md#maintenance-registry)).
- JD's 30k+ page is on JD's Mac and was not supplied; the 2,656-question page's dry
  run is unchanged.
- After a miss the plan, not Up next, owns Productivity's next step, so
  `e2e/study-loop-recovery.spec.ts` now checks the retry in the plan.
- Plan for today ([questions](features/questions.md)) reads answers, passes, card
  reviews and answer times by the study record's rules (APEX, Maintenance). It is saved
  per workspace owner (`axom.dayPlan.v2:owner:`, FORGE R569) and study day in its own
  browser database (`lib/dayPlanStore.ts`; MAINTENANCE P0, MOTHERSHIP): each opening or
  change is one transaction on the newest copy, so two tabs both keep their change. A
  day keeps at most 24 blocks (FORGE R570); unsaved changes stay on screen with "Try
  saving again"; waits stop after 20 s; a page that moved on changes nothing; earlier
  copies are read, never changed, and one that could not be carried over stays on screen
  until trying again carries it over (MOTHERSHIP). The course step stays in the course last worked in,
  new questions claim it only when the catalog proves it, a course block finishes only
  on a pass on one of its own rows, a practice block only once all its questions are
  answered, and a resume block only once no run is saved, never while a saved copy cannot
  be read (APEX). Only saved plans count among the newest seven days kept (FORGE R580).
  Each press names its blocks by a random token, so no two share an id even in the same
  millisecond (MOTHERSHIP); ids saved earlier stay as saved, shared ones too (for JD).
  Exports and complete backups hold no plan; local safety backups can hold one an earlier
  build left in local storage (keeping it out is for JD and the save lane). The AEGIS
  privacy finding, the rollback contract (FORGE R575) and the retention policy itself
  (FORGE R580 to R583) stay open for JD. The 11 plan browser cases pass.

Next: JD runs the 30k+ page (zip upload
or shared folder) for a counts-only dry run; the vault lane decides the install flush.

## Study pages, visitor practice and reports · 2026-12-07

Cloud session, branch `jd-claude/cool-euler-emeue4` (draft PR #1065) from main
`630b6d8`, merged on 2026-12-07 with the R1 candidate `release/qbank-r1-20261130`
at `571e467` (draft PR #1060), so both reach main as one change. JD asked for the
Question Bank and a course tracker for every visitor without an account, fuller
Productivity, Reports and Dashboard, and a packaged app, and authorized pushes.

- Study pages: the Question Bank library and publisher read an offline study page,
  alone or with its folder ([intake rules](../web/src/lib/privateLibrary/INPUT_COMPATIBILITY.md)).
  Keys fail closed on doubtful, negated or unrecognised wording. A dry run of JD's
  page, kept out of Git, gave 200 ready / 2,456 held from the page alone and
  2,506 / 150 with placeholder pictures; the real folder was not supplied.
- Visitors practice from a released copy inside an approved revision
  ([decision 005](decisions/005-visitors-practice-from-a-released-copy.md)), and
  answers survive reload. Productivity plans next steps from recorded work.
- Reports adds Practice by module, the Dashboard widget adds first-try accuracy,
  coverage and the next block, and Productivity counts Question Bank answers on
  their own, all as of now ([questions](features/questions.md)).
- A Linux `.deb` built and launched under a virtual display. macOS needs JD's Mac.

Merge notes: save-area conflicts took main, whose `bd8f78e` already integrates
#1060's save commits except `11db86a` and `060dbe5`. `quizLaunch.ts` keeps main's
owner-scoped preflight as `assertQuizLaunchAvailable()`, shared with visitor practice.
The communications bundle was regenerated (path comment and lockfile hash only).
Late saves (JD approved on 2026-12-08): main's `clearActiveQuizIfUnchanged` compared
only the run copy, so a late exit save could delete a newer owner or legacy copy. It
now retires only copies this page wrote itself that are unchanged since the exit save
was requested ([data contract](architecture/data-model.md)), which also keeps another
tab's earlier copy (DIRECT R544). Under the old rule 9 unit and mounted cases and one
browser case fail. A cross-tab transaction for the check and removal remains a
save-protocol question for the vault lane.

Not done: deploy the client, then apply `20261113220000`, `20261129120000` and
`20261129120100` in that order; each course owner then releases its visitor copy.
Until then signed-out visitors see no hosted course.

## R1 hosted release evidence · 2026-11-30

[Decision 004](decisions/004-owner-decisions-for-the-question-bank-release.md)
reserves production for the gatekeeper: no production writes, migrations or main
merge from a candidate branch. Production then had **26 approved shared collections,
472 ready / 486 held**; RHPS515 was approved at `22d657aa-fb21-48dc-a0cf-1209d8254fc2`
(69 / 446). `academic_is_public(uuid)` was absent and both public hosts served
`2535cd76790e`. Visitor practice passed at 1440 and 390 pixels on synthetic fixtures,
with figures, persisted answers and the last section of 2,001 questions. Hosted
visitor and ordinary-account acceptance remain unverified. Evidence:
`/Users/jd/Developer/AXOM-coordination/receipts/2026-11-30-r1-release/`. The CPR2,
FTCM and RHPS515 recovery records, NOT_RESTORE archives and the 17,559-record external
corpus are in the [full #1060 state](https://github.com/jaclose/AXOM/blob/571e4673e3c5234bc90124488e551fb887a0aa97/docs/AI_STATE.md).

## Save protection and recovery · on main `630b6d8`

Prepared on 2026-11-30 as `codex/save-recovery-release-20261130`, version
`0.0.4-prebeta`, and now on main; its deployment was not checked. The
[candidate record](release/2026-11-30-SAVE-RECOVERY.md) owns provenance, receipts and
remaining gates. It bounds stalled save waits, keeps Quick closeout and quiz retry
states, requires complete reader-admitted backup receipts, guards account and
workspace replacement, and gives new quiz recovery copies explicit owners; legacy
copies stay download-only ([data contract](architecture/data-model.md)). Its first
full browser run had four failures that passed unchanged on rerun; causes not found.

## Protected work and limits

Tests use fresh synthetic browser contexts. Real learner data, backups, live tabs,
faculty questions and the real study page are never fixtures or committed. Preserve
all backups and forensic NOT_RESTORE boundaries. The incomplete CPR2 install,
missing-media diagnosis and ordinary-account acceptance gap remain open
([baseline state](https://github.com/jaclose/AXOM/blob/2535cd76790e2a3a150848d8bb3004498e53ea03/docs/AI_STATE.md)).
Publisher specs at 390px time out on untouched main too; `components/tracker/` is
ACTIVE. Unrelated ownership stays in the
[maintenance registry](operations/repository-audit.md#maintenance-registry).
Supabase project: `jofkmfwkidubxcutkwzf`.

Merge validation: typecheck, lint, 6,420 unit tests (37 skipped), 43 repository,
7 deployment and 89 release tests, repository hygiene and communications integrity
pass. The private dry run is unchanged after the merge. Browser suite results are in
the PR. With the late-save fix and its R544 follow-up (2026-12-08): typecheck, lint,
6,443 unit tests (37 skipped) and the 12 save browser tests pass.

Next: JD reviews #1065 as the combined successor of #1060, then owns deployment:
client first, the three migrations in order, course releases, then hosted visitor
and ordinary-account acceptance.
