# Save protection and recovery candidate · 2026-11-30

**State: local candidate; final validation pending. Not pushed, merged to main,
or deployed.** JD requested integrating the existing save/recovery fixes, fixing
Quick closeout, and testing the full flow before release. This record must receive
the final candidate SHA and complete check results before a readiness claim.

Branch: `codex/save-recovery-release-20261130`. Baseline:
`2535cd76790e2a3a150848d8bb3004498e53ea03`. Candidate version: `0.0.4-prebeta`, coordinated with `release:version` and a
changelog entry. This version is prepared locally and is not deployed.

## Integration provenance

| Source | Included scope | Local checkpoint |
| --- | --- | --- |
| [Recovery PR #1050](https://github.com/jaclose/AXOM/pull/1050), pinned at `013c3126d4de4b2d90fac97f2c2bc8916cca8267` | Complete scoped backup receipts, restore-reader admission, immutable media staging, account-generation guards, rollback reporting | Merge `c1abf01` |
| Learner save lane: `d08be2a6`, `a1362232`, `d12a776a`, `6b8601cf`, `5ed02460`, `0ec19405`, `94bf7052`, `e68e7247` | Five-second interface ceilings, vault stall handling, retry states, seeded fault coverage and matching documentation | Scoped squash `bd8f78ee` |

The learner lane's unrelated catalog, publication, account-entry and study-planning
work is excluded. Source branches remain intact. New candidate corrections are
listed below; their final commit identity is pending.

## Resulting behavior

- Quiz, Journal, closeout, profile and update waits have bounded interface states.
  A stalled save does not keep its controls indefinitely locked. Pending work is
  distinguished from confirmed local persistence, with a retry path.
- Quick closeout stays mounted after the optimistic workspace update hides its
  reminder. A completed save of an older draft cannot close or mark newer edits
  saved. Its status and actions stay visible while the form body scrolls.
- Quiz completion observes late failures and draft changes. A raw saved-work copy
  is labelled according to its recovery limits; it is not a complete media backup.
  New retakes cannot inherit an earlier run's pending or saved status.
- Backup success timestamps and emergency refresh authorization require complete
  eligible exports. JSON image declarations are checked before admission. The
  Recovery card does not unlock refresh after an incomplete export; Dashboard
  export opens the complete Settings backup flow.
- Compressed fallback conflict reads share the vault deadline, abort stalled
  transactions and close late connections. An unread starting vault remains
  unknown and cannot become a verified compressed recovery base.
- Held-review images with an omitted legacy size use checksum-verified bytes for
  JSON and ZIP export/restore. Explicit wrong sizes, MIME or identity conflicts,
  and same-size tampered bytes remain rejected.
- Restore preserves account scope, immutable image/original identities and useful
  rollback errors. Uncertain rollback does not authorize removal of staged media.

No storage schema or database migration is introduced. This task does not publish
academic content, alter production settings, or modify a real learner workspace.

## Validation checkpoint

| Check | Status at this checkpoint |
| --- | --- |
| TypeScript and ESLint | Passed |
| Root release tests | Passed, 89 tests |
| Generated Communications integrity | Passed |
| Vault and quiz regressions | Passed, 143 tests |
| Media export/restore and private-library regressions | Passed, 330 tests |
| Closeout component and Dashboard regression suites | Passed, 17 tests |
| Initial real-Chrome focused acceptance | 12/14 passed, including complete ZIP round-trip on desktop and phone; two assertions rejected expected injected boundary logs. Assertions corrected; rerun pending |
| First full Vitest | 6,103 passed, one legacy held-image failure corrected; 37 skipped. Final run pending |
| Production build | Pending |
| Update recovery and offline checks | Pending |
| Full browser suite | Pending |
| Final repository and deployment-input checks | Pending |
| Exact final candidate remote CI / independent release review | Not established |
| Authenticated live-account acceptance | Not run |

API type checking and the production dependency audit passed (zero vulnerabilities).
The final release run is serialized with one Vitest and one browser worker; no
runtime edits are planned during it. Its logs use the `*-final.log` suffix.

Browser checks use isolated synthetic contexts on local port `5198`, including
1440×900 and 390×844 layouts. They do not establish hosted-account sync or recovery
of JD's live workspace. Local logs use `/tmp/axom-save-recovery-*`; screenshots are
in `artifacts/save-recovery-acceptance/` and are not release source inputs.

## Release boundary and remaining work

1. Finish all applicable gates, address failures, and record the exact final SHA,
   results, skipped coverage and remaining limitations here.
2. Review the combined diff and source lineages once. Upstream green checks do not
   qualify the combined candidate. Existing main and unrelated held candidates
   retain their separate state.
3. Obtain the release owner's approval for push, integration and deployment through
   the [deployment procedure](../operations/deployment.md). Passing local checks
   does not grant production authority. No new environment variables or migrations
   are required by this candidate.

Rollback has not been exercised against production. The candidate is additive to
current main with unchanged storage schema; a release owner must retain the prior
build and verified backups and establish the rollback procedure before deployment.
Never clear browser storage or restore a forensic/NOT_RESTORE archive to perform it.

The [November 22–24 state record at the baseline](https://github.com/jaclose/AXOM/blob/2535cd76790e2a3a150848d8bb3004498e53ea03/docs/AI_STATE.md)
preserves prior production-content evidence and authority. Its incomplete CPR2
installation, unpublished RHPS candidate and ordinary-account acceptance gap are
dated unresolved findings, not newly tested or resolved by this local candidate.
