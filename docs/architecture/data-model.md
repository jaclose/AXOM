---
tags:
  - axom/architecture
authority: canonical
---
# Workspace data and persistence

**Purpose:** Preserve a learner's local workspace, support portable JSON export and
optional cloud protection without replacing local work on sign-in.

Governed by: [local workspace with additive account protection](../decisions/002-local-workspace-and-accounts.md).

| Responsibility | Source of truth |
| --- | --- |
| Workspace domain shape | `web/src/lib/types.ts` (`NoctyriumState`) |
| Current schema and defaults | `web/src/lib/seed.ts` (`SCHEMA_VERSION`, 34 at the migration baseline) |
| Actions, persisted selection, normalization | `web/src/lib/store.ts` (`useStore`, `partialize`, `migratePersistedState`) |
| Local Vault writes, flush and failure checks | `web/src/lib/localVault.ts` |
| Boot-time migration/recovery | `storageMigrations.ts`, `storeHydration.ts`, `storageRecovery.ts` under `web/src/lib/` |
| Portable state, attachments, import/merge | `web/src/lib/backup.ts` (`toPortableState`, `exportStateWithAttachments`, `parseImport`, `mergeStates`) |
| Local recovery and update checkpoints | `web/src/lib/localBackup.ts`, `updateCheckpoint.ts` |
| Account revision sync | [Accounts contract](accounts-sync-v1.md), `web/src/lib/sync/` |

IndexedDB-backed Local Vault is primary persisted workspace storage, with the existing
fallback/recovery paths. Native SQLite is used by update checkpoint support; it is not
a replacement for normal Zustand/Local Vault persistence. A save that cannot reach
IndexedDB is written to localStorage beside a marker; the next start reads that marked
copy first and moves it into the vault, so a stale IndexedDB copy never shadows it. While
a vault upgrade waits on another tab, later saves go to that fallback instead of queueing
behind it. A save that reaches neither store is reported to the learner
(`vaultActivity.ts`, `components/shell/VaultSaveWatcher.tsx`). Account sessions are outside
portable workspace data. Legacy cloud snapshots protect attachment metadata only. The
[private recovery format 2](accounts-sync-v1.md#private-recovery-format-2) adds verified,
owner-scoped source objects and question/review images without changing schema 34.
Other generated-media bytes retain their existing local-only behavior.

If both the vault write and the plain localStorage fallback fail, the active
workspace can use a separate `noctyrium-state:packed-fallback:v1` record. This
self-contained envelope binds the local profile, logical workspace fingerprint,
previous vault base and unchanged legacy fallback records. It uses bounded gzip
decoding, an expanded-byte count, SHA-256 and exact write/readback verification.
It leaves existing raw records and safety backups in place; it does not free
space by pruning them. Missing codec support, corrupt bytes, account mismatch or
a competing commit fails visibly. Compression and readback recheck concurrent
changes before acknowledging a save. Only the same captured packed record can
be retired after a successful vault promotion or explicit verified restore.
Older clients cannot read this additional record, so conflicting older-client
writes are held for recovery rather than silently selecting a stale workspace.

Captured-backup inspection and update checkpoints use the same read-only
workspace selector, including the packed record's identity and base checks.
The active-workspace envelope is independent from compressed safety snapshots;
neither changes backup retention or the required-image persistence gate. Browser
usage/quota estimates and an open IndexedDB connection do not prove a write will
fit. The visible local-save receipt and latest failure describe the actual
outcome; compression can still fail for lack of room.

The optional `deferredContent` field keeps account-bound source metadata and immutable
references outside canonical questions/documents until an explicit verified download.
It is persisted and preserved in safety snapshots, cleared by deliberate replacement,
and resolved for full portable export. It never supplies partial questions to scoring.
See [metadata checkpoints](accounts-sync-v1.md#metadata-checkpoints-and-explicit-content-downloads).

Original source binaries remain outside the workspace schema. Decode's existing
`axom-decode-originals-v1` database accepts legacy Blob values and immutable
`["version", documentId, checksum]` entries with a current-edition pointer. Portable
ZIP format 2 carries verified originals separately; JSON and format-1 ZIP remain
readable. See [original recovery](../features/academic-library.md#original-files-and-portable-recovery).
Saved-work exports keep deferred source metadata outside the scoring engine and read
only local binary caches. Restoring such a copy reuses exact source-digest retention;
the imported personal overlay wins without fetching or discarding matching local bytes.

Existing legacy binary ownership receipts are read with a read-only IndexedDB
transaction, so access does not depend on the store accepting writes. Only an
absent receipt enters a readwrite transaction, which rechecks before creating
the permanent owner or null receipt. Concurrent receipts keep precedence; a
failed read or uncommitted write never grants access from the boot-time hint.
This applies to the shared image/original-file ownership check without changing
account scope, blob hashes, cloud fallback, binary rows or required-image saves.

Daily challenge delivery keeps only a versioned, account/challenge-scoped launch
reference in the existing Local Vault. Its session ID resolves canonical `quizSessions`;
no parallel answer or progress engine exists. Web Locks serialize creation/retirement.
A resumed view requires explicit verification of already-saved answers; server event
identities survive a lost acknowledgement. The reference itself is device-only, while
canonical quiz history keeps its existing backup and account behavior. See
[daily challenges](../features/academic-library.md#verified-daily-challenges).

Plan for today is device-only and outside the workspace schema. It lives in its own
`axom-day-plan` database, one copy per workspace owner and study day (plans for the newest
seven days that have one are kept, and the day being opened even when it is older; only an
opening removes plans, and a day with nothing saved takes no place), and each opening or change is one readwrite transaction on the newest copy
of its own day. A page stops waiting after 20 seconds: a transaction it can still end
writes nothing, and one already committing is waited for. Portable exports and complete
backups never hold it. Safety snapshots never copy its database, but they copy this device's
localStorage as it is, so they hold any plan an earlier version left there; restoring a
snapshot puts back only the workspace. Plans that earlier
versions kept in localStorage are read, never changed, and the single copy per owner an
earlier build of the database kept is removed only in the transaction that carries it over
to its own day, an opening's or, when that opening could not save, a later change's; any
other such copy is kept. A page that moved on changes nothing: inside
the transaction it checks that it is still current right before it places a write, and again
once the saved days are listed, before it removes old ones. What it placed while current
commits with the transaction; nothing is undone when it moves on later. See [Plan
for today](../features/questions.md).

A later failed fallback save preserves the marker for the last successful fallback;
otherwise a reload could prefer an older vault record. Reviewed imports wait for both
image bytes and the workspace's image associations before counting an image as attached.
A failed association is reported without discarding the questions already saved.

An unresponsive vault write is abandoned after 20 seconds, with its transaction
aborted before fallback is attempted. A 60-second cooldown avoids repeatedly
waiting on the same unavailable store. UI save waits release controls after five
seconds and distinguish pending, failed and verified writes. Quiz and closeout
confirmation belongs to the exact submitted answer/draft revision: an older
completion cannot mark newer edits saved. Quick closeout stays mounted when its
optimistic record removes the reminder card.

`workspaceHydrationReceipt.ts` maintains a separate in-memory replacement generation.
Replacing a workspace or explicitly selecting ownership advances it; ordinary Journal
edits carry the hydration receipt without changing workspace identity. Closeout,
Journal and exam callbacks capture this generation and the account scope, then check
both again at mutation and completion. Replaced Closeout and exam views retain their
original inputs for explicit download. Journal preserves superseded drafts in a
private per-account, per-replacement in-tab cache, never automatically applying them
to the replacement notebook. These retained text copies exclude binary attachments
and do not establish a complete workspace backup.

`quizRecovery.ts` and `examSim.ts` bind active and suspended recovery records to the
authenticated account owner, or to the local profile for an unlinked device. A
signed-in profile rename keeps the same owner. Additive owner/run keys preserve
existing Noctyrium identifiers and legacy bytes. Write success requires the normal
reader to select the exact new snapshot, even when one browser storage tier fails.
Foreign, corrupt and unassigned records are never overwritten to claim success.
A save that lands after the learner left without a confirmed save retires only
copies that this page wrote itself and that are unchanged since that save was
requested. Another tab's copy, a copy rewritten since the request, one that cannot
be read, and one that did not exist at the request all stay. Each copy is checked
and removed in separate storage steps, not in one cross-tab transaction. Legacy records without verified ownership, and earlier local-profile copies, have
an explicit raw download path; this release does not automatically adopt or import
them. A mounted simulator also guards its direct flag, note and annotation writes,
pauses timing after replacement, and keeps the original question text for recovery.

Portable recovery verifies the raw workspace with the restore reader and checks
image declarations against exact binary size, MIME and identity. ZIP originals
retain their checksum verification. Incomplete and incompatible copies remain
downloadable, but only a fully covered, reader-admitted complete export advances
the complete-backup timestamp. A memory-only quiz copy excludes binary files and
does not promise a complete restore. The Dashboard export action opens the same
complete-media controls as Settings.

Legacy held-review images may omit a package byte size. Only the review-document
adapter can mark that omission; export and restore recover the size from bytes
whose MIME, identity and SHA-256 match the original declaration. Explicit invalid
sizes remain invalid, and exported JSON cannot supply the adapter's trusted marker.

Refresh permission is scoped to one export attempt, account generation and exact
serialized workspace. A new attempt, account switch, missing media, deferred
source, failed admission or changed workspace prevents that permission. The
receipt is checked again after update activation. Restore staging preserves
existing immutable media and retains newly staged bytes if rollback durability
is uncertain; failed recovery never reports success merely because memory was
reverted.

Automatic safety backups use a self-contained, versioned compressed localStorage
envelope when IndexedDB cannot accept the snapshot and compression reduces its size.
Restoration checks the bounded expanded size, SHA-256, wrapper identity and exact
saved readback; legacy plain snapshots remain readable. Retention and migration run
only after a new durable copy succeeds. Compression does not guarantee available
quota and never substitutes for a successful save.

Compressed workspace fallback conflict reads share the write's IndexedDB deadline.
Abandoned reads close late connections and abort pending transactions. A starting
vault state that has never been observed stays unknown; speculative permission to
create an empty record is not evidence for a verified compressed recovery copy.

Recovery from a captured backup compares its two storage tiers using the saved
newer-fallback marker. A valid marker can supersede its recorded vault base; a
different committed vault record keeps precedence. Unmarked mirrors retain the
existing vault-first behavior, while corrupt or ambiguous marked copies are refused.
Inspection is read-only and does not change the live vault's conflict policy.

Preserve Noctyrium keys/type compatibility. Coordinate schema changes first, migrate
additively, and test old imports/defaults. Do not infer an atomic cross-store guarantee
from an action name; follow write/flush/error behavior in the relevant boundary.

Focused tests: `localVault.test.ts`, `localVault.packedFallback.test.ts`,
`storeMigrations.test.ts`, `storageRecovery.test.ts`,
`backup.test.ts` and affected sync snapshot/migration tests under `web/src/lib/`.
`web/scripts/verify-app-updates.mjs` checks checkpoint/update behavior. The 2,857-line
baseline `store.ts` is a future incremental refactor candidate, not a reason to read
or split it wholesale for every feature task.
