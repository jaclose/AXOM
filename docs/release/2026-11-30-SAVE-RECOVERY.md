# Save protection and recovery candidate · 2026-11-30

**State: local candidate for release-owner review. Not pushed, merged to main or deployed.** JD requested integration of existing
save/recovery fixes, a working Quick closeout, and full-flow testing before release.

Branch: `codex/save-recovery-release-20261130`. Baseline:
`2535cd76790e2a3a150848d8bb3004498e53ea03`. Version: `0.0.4-prebeta`, prepared through
`release:version`. Frozen runtime checkpoint:
`c7705f78e4c977bd865010af8024165ad4525b60`. Subsequent candidate-record edits do not
change that runtime. This version is local and is not deployed.

## Integration provenance

| Source | Included scope | Local checkpoint |
| --- | --- | --- |
| [Recovery PR #1050](https://github.com/jaclose/AXOM/pull/1050), pinned at `013c3126d4de4b2d90fac97f2c2bc8916cca8267` | Complete scoped backup receipts, restore-reader admission, immutable media staging, account guards, rollback reporting | `c1abf01` |
| Learner save lane: `d08be2a6`, `a1362232`, `d12a776a`, `6b8601cf`, `5ed02460`, `0ec19405`, `94bf7052`, `e68e7247` | Five-second UI ceilings, vault stall handling, retry states and fault coverage | Scoped squash `bd8f78ee` |
| Candidate integration corrections | Quick closeout lifetime/revision guards, late quiz failure handling, complete backup admission, compressed conflict deadlines, verified legacy media sizes | `eafecb4b`; archive mock correction `0e35ddaa` |
| Final scope review corrections | Account/replacement fences, retained drafts, owned active/suspended quiz copies, exact-reader write receipts, simulator mutation guards | `c7705f78` |

Unrelated catalog, publication, account-entry and study-planning work from the
learner lane is excluded. Source branches and the original dirty checkout remain
untouched. No production content, settings or real learner workspace was modified.

## Resulting behavior

- Quiz, Journal, closeout, profile and update waits have bounded interface states.
  Pending work is distinguished from confirmed local persistence, with a retry path.
  Vault writes abort after 20 seconds and avoid the stalled store for 60 seconds.
- Quick closeout remains open after an optimistic workspace update hides its
  reminder. Old completion callbacks cannot close or confirm newer text. Save
  status and actions stay visible while the form scrolls, including on phones.
- Account switches and workspace replacements invalidate old editor mutations,
  retries and completion callbacks. Closeout and exam inputs stay available for
  explicit download; Journal separates previous drafts from restored pages.
- Active and suspended quiz copies belong to a stable authenticated account or
  local profile. Signed-in name changes preserve access. Success requires the
  normal recovery reader to select the exact new snapshot despite partial storage
  failures. Foreign, corrupt and unassigned bytes remain retained.
- An open simulator keeps unsuspended answers, notes and original question text
  after replacement. It pauses timing and guards direct flag/annotation writes.
- Complete-backup timestamps and refresh permission require fully covered,
  reader-admitted exports. Incomplete exports and raw work copies cannot unlock
  refresh. Dashboard export uses the complete Settings media-backup flow.
- JSON image size, MIME and identity are checked. Omitted legacy held-review sizes
  are resolved only from checksum-verified bytes; explicit wrong declarations or
  tampered bytes remain rejected. ZIP originals retain checksum admission.
- Compressed fallback reads share the vault deadline. Unknown starting vault state
  never becomes permission to overwrite a verified recovery copy. Restore retains
  immutable media and useful evidence when rollback durability is uncertain.

These contracts are documented in [the data model](../architecture/data-model.md).
No workspace schema, database migration or new environment variables are required.
Owner/run recovery keys are additive and existing Noctyrium identifiers remain.

## Validation

| Check | Result |
| --- | --- |
| Node/npm install and toolchain | Passed with Node 22.23.4 / npm 10.9.9; root and web `npm ci` completed |
| Web TypeScript / ESLint / API TypeScript | Passed |
| Root release tests and repository hygiene | Passed: 89 tests; hygiene clean |
| Generated Communications integrity | Passed: 28 source inputs, 7 auth files, 20 email types and 160 previews; no messages sent |
| Full frozen-source Vitest | Passed: 554 files / 6,175 tests; 23 files / 37 conditional tests skipped |
| Production build | Passed, including Daily Games bundle isolation; existing large-chunk advisory remains |
| Two-build update recovery | Passed: consent, workspace preservation, recovery snapshot, other-tab isolation and offline reopening |
| Offline reopening | Passed, including restored submitted guess |
| New scope browser checks | Passed: 22 desktop/phone cases; 16 quiz/simulator cases passed again after final visual changes |
| Full frozen-source browser suite | 231 passed, 14 skipped, 4 initial failures; all four passed unchanged on rerun. Follow-up evidence below |
| Committed filtered deployment build / privacy fixture | Exact-commit handoff receipt described below |
| Web production dependency audit | Passed: zero vulnerabilities; dependency inputs unchanged afterward |
| Remote CI and independent release-owner review | Not established |
| Authenticated live-account acceptance and native package | Not run |

The earlier broad baseline (6,113 unit and 213 browser tests) predates the final
scope fixes and is superseded by the frozen-source receipts above. All release
checks run serially in this lane with one Vitest/Chrome worker. Final logs:
`/tmp/axom-save-recovery-qualified-*.log`. Focused receipts use
`scope-targeted-final`, `scope-browser-final` and `quiz-visual-final` suffixes.

Browser fixtures use fresh synthetic contexts on local port `5198`, desktop
1440×900 and phone 390×844, with reduced motion and console assertions. Acceptance
covers stalled/failed writes, closeout retry without duplicates, exact draft-copy
downloads, account isolation, quiz/simulation reload, complete ZIP export through
Settings, fresh-browser restore/reload and exact image/original bytes. Screenshots
were inspected; faint recovery actions and small simulator targets were corrected
and rechecked with keyboard download and 44-pixel touch-target assertions.
Local screenshots live in `artifacts/save-recovery-acceptance/` and are ignored.

### Initial browser failures and follow-up

The single full run was not entirely green. Its four failures were a cumulative
60-second Communications/Pulse journey timeout, a source preview still opening
when toggled back to Slides, a phone closeout disappearing before the expected
pending-save assertion, and an audio clock that did not advance. All four passed
unchanged in `failed-cases-recheck.log`. The PDF preview, exact-transaction phone
closeout and audio cases then each passed three consecutive repeats. The original
PDF/audio and closeout disappearance causes were not conclusively established.

Two test-only changes followed, with runtime unchanged from `c7705f78`:
- Closeout injection now matches the submitted closeout in the transaction payload,
  instead of assuming the first state write is its save. Failure attachments log
  transaction identity, clicks, route/day/profile and dialog removal. All four
  account/restore desktop/phone cases passed after this change.
- The compound Communications journey now has 120 seconds for three pages,
  screenshots and three full-resolution image exports. Individual UI assertions
  and five-second save limits are unchanged. Three consecutive runs passed.

Receipts: `/tmp/axom-save-recovery-failed-cases-recheck.log`,
`repeat-check.log` (11 passed, one pre-budget-change timeout),
`closeout-identity-final.log` (4 passed) and `communications-budget-final.log`
(3 passed), all with the `/tmp/axom-save-recovery-` prefix. Initial failure artifacts
are preserved under `artifacts/save-recovery-acceptance/full-run-failures/`.
Remote CI should confirm stability; isolated reruns do not erase the initial failures.

### Exact-commit handoff gate

After committing the candidate, run the existing repository verifier without a
production deployment:

```sh
npm run verify:deployment -- --ref HEAD --with-fixture-probe --expect-privacy-failure
npm run verify:deployment -- --ref HEAD
```

The privacy probe must reject included fixtures. The clean filtered install/build
must print `PASS` with the actual candidate SHA and stamp that SHA into build
metadata. Local outputs are `/tmp/axom-save-recovery-deployment-privacy.log` and
`/tmp/axom-save-recovery-deployment-qualified.log`. The machine-readable handoff
receipt is `artifacts/save-recovery-acceptance/release-verification.json`; its SHA
must match the handed-off HEAD. These generated local receipts remain outside the
public source tree. A missing or failed receipt does not qualify the candidate.

## Compatibility and release boundary

Legacy quiz copies without a recorded owner, and earlier local-profile copies,
remain available as exact raw downloads. This release does not automatically adopt
or import them; manual recovery may be needed. Retained draft/exam copies exclude
binary attachments and are not complete workspace backups. Journal's superseded
in-tab cache does not survive closing the tab; download it before closing if needed.

Passing local checks does not establish hosted-account sync or recovery of JD's
live workspace. JD owns push, main integration and production deployment under
[the release procedure](../operations/deployment.md). Remote CI and the release
owner's integration review remain required. Production rollback was not exercised;
retain the prior build and verified backups before deploying. Never clear storage
or restore a forensic/NOT_RESTORE archive as a release test.

The [baseline state record](https://github.com/jaclose/AXOM/blob/2535cd76790e2a3a150848d8bb3004498e53ea03/docs/AI_STATE.md)
preserves prior production-content evidence and authority. Incomplete CPR2
installation, unpublished RHPS content and ordinary-account acceptance gaps are
separate dated findings, not resolved by this local candidate.
