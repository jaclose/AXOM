---
tags:
  - axom/decision
authority: canonical
---
# 005: Visitors practice from a released copy inside the approved revision

**Status:** decided 2026-11-29 on branch `claude/learner-experience-20261116`. Built and
tested locally. Not applied to the hosted database and not released.

**Context:** Decisions 1 and 10 of
[decision 004](004-owner-decisions-for-the-question-bank-release.md) let anyone practice a
published course, with the share scope set per origin. A stored revision cannot simply be
opened. Its bank files carry the full source text and the held questions, its catalog lists
every source including private ones, and one private Storage object serves several revisions.

**Decision:** The visitor copy is a second set of files in the same immutable revision, under
the reserved path `visitor/`. `visitorProjection.ts` derives it from the account files: ready
questions whose every origin signal allows visitors, the figures they use, and nothing else.
Postgres derives each file's `audience` from its path, accepts only JSON and figures there,
and requires every figure to be the account's own object. `academic_release_to_visitors`
recomputes a hash over the copy's rows, approves the revision if it is still pending and binds
the offer to that hash in one transaction. The anonymous role lists and reads exactly the
copy's objects of the revision offered at that moment.

An approved revision has no copy and cannot gain one, so the owner's screen creates a
successor: the approved files as they are plus the copy. The stored result is read back and
checked by an audit that does not trust the projection, before the release is possible.

**Reason:** The rule that decides what a stranger may read is a property of stored rows and is
checked by the database, not by code that runs at read time. The owner can look at the exact
copy before releasing it, and a changed copy is a different hash. Rejected: an Edge Function
that signs or filters files (a second service holding a key that can read everything), a
read-time projection (no reviewable artifact), and a second public bucket (two places to
withdraw from).

**Consequences:**

- Deploy the client first, then apply `20261113220000`, `20261129120000` and
  `20261129120100` in that order. Signed-in downloads already ignore `visitor/` files.
- Visitor completion checks the prepared base under the collection lock. A revision
  changed during preparation or upload cannot be replaced by that stale copy.
- Each question course needs one release by its owner. Saving the copy makes the revision
  pending, so signed-in learners do not see that course until the release, usually minutes.
  An interrupted release resumes on the stored copy.
- Origins are recognized by name (`originScope.ts`, one line per origin). The narrowest
  signal wins. A private figure with a neutral name cannot be recognized; the owner's list of
  what each source offers, and the option to keep a source back, is the second check.
- Changing the rules changes their fingerprint, so a copy made under older rules fails its
  audit and is prepared again.
- Ending an offer stops new reads at once. A signed link a visitor created while the course
  was offered works until it expires, and copies already downloaded stay on their devices.
- Superseded in [decision 003](003-visitor-catalog-on-the-academic-collection.md): questions
  and figures of a released copy no longer need an account. Its other rules stand.
