---
tags:
  - axom/state
authority: current-state
---
# AXOM current AI state

## Study pages, practice reports and packaging · 2026-12-07

Cloud session, branch `jd-claude/cool-euler-emeue4` from main `630b6d8`, which now
holds the save-recovery candidate below; its deployment was not checked. JD asked for
an offline study page's question bank to work in AXOM for every user, upgraded
Productivity, Reports and Dashboard, and a packaged app.

- The Question Bank library and the library publisher read an offline study page,
  alone or with its folder ([intake rules](../web/src/lib/privateLibrary/INPUT_COMPATIBILITY.md)).
  A dry run of JD's page, kept out of Git, gave 200 ready and 2,456 held from the page
  alone, and 2,506 ready and 150 held when every picture it names was present
  (placeholder images; the real folder was not supplied). Term 1-4 banks can become
  courses; sharing still needs the owner's rights confirmation and academic review.
  Cumulative banks stay local.
- Reports gains Practice by module, the Dashboard Question Bank widget gains first-try
  accuracy, coverage and the next block (defaults revision 3), and Productivity shows
  Question Bank answers as a separate record ([questions](features/questions.md)).
- Review findings on #1065 are fixed with regression tests: key evidence fails closed
  on doubtful, negated or unrecognised wording and ambiguous fields; report counts are
  as of now; the next block counts each question once; day bars step by calendar date.
- A Linux `.deb` built through `release.mjs` and launched under a virtual display.
  macOS packaging needs JD's Mac: `npm run release` there.

Passed: typecheck, lint, 6,211 unit tests (37 skipped), repository and deployment
tests, production build, browser checks of the changed screens, 13 of 15 affected
Playwright specs. The two publisher specs at 390px also time out on untouched main: the
page stops responding after the folder is chosen. Cause not established; the publisher
is in ACTIVE `components/tracker/`. Not established: installing the page with its real
folder, publication, hosted deploy, macOS/Windows packages.

## Save protection and recovery candidate · 2026-11-30

JD requested integrating existing save/recovery fixes, fixing Quick closeout and
testing the full flow for release. Work is isolated in
`/Users/jd/Developer/AXOM-save-recovery-20261130`, branch
`codex/save-recovery-release-20261130`, based on main
`2535cd76790e2a3a150848d8bb3004498e53ea03`.

**Prepared as a local candidate for release-owner review; it has since reached main
(`630b6d8`, seen 2026-12-07). Production deployment was not checked.** Version
`0.0.4-prebeta` was prepared through `release:version`. Runtime checkpoint:
`c7705f78e4c977bd865010af8024165ad4525b60`. The
[candidate record](release/2026-11-30-SAVE-RECOVERY.md) owns provenance, validation
receipts and remaining release gates.

The candidate integrates recovery PR #1050 and the scoped learner save lane.
It bounds stalled save waits, retains Quick closeout and quiz retry states,
requires complete reader-admitted backup receipts, and preserves immutable media
and rollback evidence. Account and workspace-replacement guards prevent late
callbacks and old drafts from changing a replacement workspace. New quiz recovery
copies have explicit owners; unassigned legacy copies remain download-only.
The [data contract](architecture/data-model.md) documents these boundaries.

Final frozen-source checks passed: 6,175 unit tests (37 conditional skips), 89
release tests, repository hygiene, API/web types, lint, generated Communications,
production build, update recovery and offline reopening. All 22 new desktop/phone
scope checks passed, including exact draft downloads and account isolation;
16 quiz/simulator checks passed again after screenshot-driven control fixes.
The full browser run had 231 passes, 14 conditional skips and four initial
failures. All four passed unchanged on rerun. Repeated checks then passed for
Closeout, PDF preview and audio; the long Communications journey passed three
runs after receiving a 120-second total artifact budget. Closeout fault injection
now identifies the exact submitted transaction and all four scope cases pass.
These results are not a claim that the first full run was green. The final
committed deployment gate is recorded in the local handoff receipt described in
the candidate record.

## Protected work and verification limits

Original dirty checkout and source worktrees remain untouched. Tests use fresh
synthetic local browser contexts. No real learner data, backups or live tabs are
test fixtures. Authenticated live-account acceptance, native packaging and remote
CI are not established. No workspace schema or database migration is introduced;
quiz ownership uses additive browser recovery keys. Push, main integration and
production deployment require the release owner under the
[deployment procedure](operations/deployment.md).

The complete [November 22–24 state at the baseline](https://github.com/jaclose/AXOM/blob/2535cd76790e2a3a150848d8bb3004498e53ea03/docs/AI_STATE.md)
preserves prior content receipts, provenance and uncertainty. Its incomplete CPR2
installation, missing-media diagnosis, unpublished RHPS candidate and ordinary-account
acceptance gap are not resolved by this local work. Preserve all backups and
forensic/NOT_RESTORE boundaries. Unrelated ownership remains in the
[maintenance registry](operations/repository-audit.md#maintenance-registry).

Next: JD confirms the candidate's deployment and remote CI against its handoff
receipt and owns release deployment. Retain the initial browser
failure evidence; the original intermittent causes were not fully established.
