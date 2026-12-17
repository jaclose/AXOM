---
tags:
  - axom/feature
authority: canonical
---
# Questions: import, practice, retain

**Purpose/user loop:** Import source material, review uncertain mappings, save a set,
build a tutor/exam block, answer and retain results/source evidence.

| Responsibility | Important files under `web/src/` |
| --- | --- |
| Workspace and import UI | `pages/QuestionWorkspacePage.tsx`, `components/questions/ImportPanel.tsx` |
| Extraction/parse/review staging | `lib/questionImport.ts`, `lib/questionParse.ts` |
| Reviewed atomic finalization | `lib/questionImportFinalization.ts` (`persistReviewedImportOnce`), `lib/store.ts` (`commitReviewedImport`) |
| Practice UI | `components/questions/ExamRunner.tsx`, `ExamSimulator.tsx`, `components/exam/` |
| Exam block engine (one for every player) | `lib/exam/engine.ts`, `lib/exam/questionTime.ts`, `lib/exam/profiles.ts`; the AXOM player's own rules in `lib/exam/playerBlock.ts` |
| State | Question/document/set/session types in `lib/types.ts`; persistence/backup boundary in [data model](../architecture/data-model.md) |

Invariants: uncertainty remains visible; do not invent answer keys or silently bypass
review; source provenance and attachment references must survive save/reload/export.
A tutor answer is saved when it is checked, and leaving a block keeps what was answered;
a block's attempts and its session are one store change (`commitQuizRun`). Filing by
module and week, findings and review reasons are in
[course engine and learning intelligence](course-engine.md).
Optional AI uses the [provider boundary](../architecture/backend.md), with validated,
reviewed outputs. A specification is not proof all source formats are implemented.

Batch queue removal is not save cancellation. While single-file or batch acceptance
is pending, all queue removal is locked, including same-render event races. The lock
ends when acceptance settles; failed rows retain their source and review controls.
Removing a completed row affects only the queue, not its saved questions or source.

Missing-record recovery retains the selected collection's identity, original
membership, source references and course scope in a transient request
(`lib/questionRecovery.ts`). Only the original missing IDs appearing uniquely in
the canonical store count as present; answer readiness is reported separately.
Presence is a live workspace observation, not proof of durable save or backup;
pending writes may still roll back.
New imports remain separate and never replace IDs by title, text or position.
Deleted, changed or ambiguous collections require a fresh selection. Recovery
context survives tab navigation, but not a full reload; reopening the collection
recomputes its current gaps. Cancelling recovery does not delete imported work.

Reports, Productivity and the Dashboard read answers through one study record,
`lib/studyRecord.ts`, so every screen counts the same answers the same way. An answer is
right when it was right, guessed or not; how sure the learner was is kept apart. Volume
counts every answer, repeats included. An answer's time counts when it is a finite
number of seconds above zero, at most an hour (`countedAnswerSeconds`); any other time
is no time, and the answer itself still counts. Accuracy, weak areas and the revisit
list read practice-ready questions only. Reports opens on the **Study report**: Today, 7
days, 30 days or All time, with answered, correct (repeats included, with the change
against the period before), first try and typical time per answer. Weak areas group by
module, system, topic or source and rank by the Wilson 95% lower bound after 5 scored
answers in the period. Revisit now orders sure-but-wrong, missed, due, shaky, then
flagged. Every practice button starts at most 20 questions it names.

Productivity opens on **Plan for today** (`lib/dayPlan.ts`, `TodayPlan.tsx`). It fits
the next-step engine's blocks and the due reviews to 30, 60, 90 or 120 minutes in
priority order, at the learner's median timed answer (never less than a second), or 90
seconds a question (said on screen) until 6 answers are timed. The plan is a snapshot
for the study day, kept on the device in its own browser database (`axom-day-plan`,
`lib/dayPlanStore.ts`), one copy per workspace owner and study day
(`axom.dayPlan.v2:owner:` and the day, `storedPlanKey`; the owner identity saved quiz
copies use), and read back only by that owner; question IDs never decide whose plan it
is. While a signed-in account's workspace has not opened, the panel waits and neither
shows nor saves a plan; a change made after the account or workspace changed is not
saved. The chosen time is a separate device preference (`axom.dayBudget.v1`). Answers
after a block was added move it forward without reshuffling. A practice block is done
only once every question in it was answered after it joined, and an answer given there
counts even if the question is held later. A question not answered yet that is held
for review, or no longer in the bank, keeps its block open and is named on it; Start
offers only ready questions, and a block with none is passed over for the next step
(`blockProgress`, `canStartBlock`). A question waits in one
block at a time and comes back the same day only as a retry after a miss in the newest
block holding it (`releasedQuestions`), so each miss offers one retry; blocks can be
skipped and put back, and more waits behind "Add the next block". Each press that makes
blocks (a fresh plan, a replan, a new time or the next block) takes a random token, and
each block it makes is named by that token and its place in the list the press read
(`newDayPlanOperationId`). No two blocks share an id, even when two tabs press in the same
millisecond or the browser rounds its clock, so a skip from a tab that missed a replan
never lands on the replan's new blocks; the press made again on a newer copy names its
blocks the same way. Blocks saved earlier keep the ids they were saved with (the
candidate and the time), and two of those that share one are left as they are. A day keeps at most 24
blocks (`MAX_SAVED_DAY_BLOCKS`), the reader's own limit: adding and replanning stop
there, finished and skipped blocks are never dropped to make room, and the panel says
the plan is full. Opening the plan and every change are each one database transaction
that reads the newest copy saved for the owner and day, makes the change on it (on this
page's plan when that copy does not fit this workspace) and writes the result
(`openDayPlan`, `changeDayPlan`). Browsers run these transactions one at a time, in
order, across tabs, so two tabs changing the plan at the same moment both keep their
change and two tabs opening it at once keep one plan. Other tabs hear of a save on the
`axom.dayPlan` broadcast channel, which carries only the key. A page still on an earlier
day, such as a tab left open overnight, reads and writes only that day's plan, so it
never changes a later day's. Each owner's plans for the newest seven study days that have
one are kept; opening a day removes older ones, but never the day being opened, so a page
opening a day older than all seven keeps that day as an eighth. Only saved plans count: a
day opened with nothing to plan takes no place. A change never removes a plan, so a day
whose plan a change saves after its opening could not is counted at the next opening.
A fresh plan never replaces a saved copy that fits, and a copy
from another tab that does not fit this day or workspace is left alone until the learner
changes something here, so two tabs never take turns replacing each other. A plan the
reader would refuse is never written. When a save fails, the panel keeps the change on
screen, says it lasts only while the page is open and offers "Try saving again". A save
also fails when the database does not open, or a transaction does not end, within 20
seconds (`DAY_PLAN_STALL_MS`, the local vault's stall limit): the transaction is ended
first, so it writes nothing, a connection that opens later is closed at once, and one the
browser is already committing is waited for, never called failed. Until a
save works the page keeps every change it could not save, also when another tab saves or
clears the plan, and makes them again in order on the newest saved copy
(`replayChanges`) when the learner tries again or changes something, so they are never
written over another tab's newer copy. When the database holds no copy of the day that
fits, the day's plan comes from the single copy per owner an earlier build of this
database kept, when it is that day's and fits, or else from local storage, where earlier
versions kept it and which is never changed. That single copy is removed only in the
transaction that saves its plan as its day's copy; one for another day, one that does not
fit and one whose day already has a copy that fits are kept as they are. When that save
fails, the page keeps showing the plan it was carrying over, and trying again or the next
change reads the copy again and carries it over, with any change made meanwhile, in one
transaction (`changeDayPlan`). A page that has
moved on to another owner or day changes nothing, not even the removal of old days, also
when it moves on while its opening lists the saved days; a plan it saved before that stays
saved. When
the site's local storage cannot be reached at all, the plan still opens and saves, and
the chosen time is simply not remembered. Exports, complete backups and local safety backups
never hold this database; a safety backup copies local storage as it is, so it can hold a
plan an earlier version left there, and a restore puts back only the workspace
([data model](../architecture/data-model.md)). A lost plan is drawn again from the study record.
"Finish the block you started" reads only this owner's unfinished run, and is done only
once no run is saved. Whether one is saved is the check that stops a new quiz from
starting (`activeQuizPresence`, read by `readSavedRun`), so while a saved copy cannot be
read (damaged, refused, or another owner's record in this owner's place) the block stays
open with nothing to start and says it is not marked done; reading writes nothing, and a
new plan does not offer the run. With nothing to plan (nothing answered and no course in
progress) it hands over to Up next. The
next-step engine (`lib/studyPlan.ts`) reads answers through the study record
(`countedAttemptEvents`): only records with their own ID, never an answer dated later
than now or unreadable, ordered by time whatever offset the time is written with,
numbered by exposure as the record numbers them, answers at the same instant in the
record's order, and timed by the record's rule, so the pace of the next step and of the
day never reads a time Reports leaves out. Course passes and card reviews follow the
same time rule (`countedTime`) wherever the plan reads them: today's counts, the course
in progress and whether a course block is done. The course step offers only rows of the
course last worked in: the same term and course folders before the module, in any letter
case, and the same module however it is spelled (`trackerCourse`). A module of the same
name elsewhere is another course, rows filed under the module alone are never joined
with filed ones, and a row with no week is in no course. A course block names the rows it
offers by ID (`trackerIds`, leaving out an ID two rows share), and only a pass on one of
them after the block joined finishes it; a block saved without them stays open and asks
for a replan. New questions come from that
course only when the catalog proves which course it is (`trackerCourseOwner`: one course
of the row's term teaches the module, as in the Course Tracker's week view), and only
questions the Course Tracker counts toward it: their own or their collection's course, else
the one catalog course teaching their module. Otherwise they come from the module answered
most recently, within the course that answer counts toward, and claim no course.
"Recorded by AXOM today" is the Study report's own day (`studyDay`): every answer, then accuracy over scored answers to
practice-ready questions, so held keys and shared IDs read the same on both screens.
Tests: `studyRecord.test.ts`, `studyPlan.test.ts`, `dayPlan.test.ts`,
`dayPlanStore.test.ts`, `StudyReportPanel.test.tsx`, `TodayPlan.test.tsx`,
`e2e/productivity-plan-tabs.spec.ts`.

**Practice by module** and the Dashboard widget read the bank through
`lib/qbankReport.ts`. Only
practice-ready questions count, and a held question is counted once as waiting.
Accuracy is each question's first answer, so drilling cannot raise it, read as the
Study report reads its first try: a first answer that could not be scored has no first
try, and the answer after it is a repeat. A question is covered once answered at all,
scored or not, and it is not offered as unseen again. A module is
ranked, weakest first by the Wilson 95% lower bound, only after 5 first answers. Pace
is new questions answered over the last 7 days; the suggested next block holds up to
20 questions and counts each question once: missed (newest first), then due (longest
overdue first), then unseen, and its Start button runs exactly those questions. It is
the weakest module's own block, not the shared selector: Up next and the
Question Bank start practice from the
[shared selector](academic-library.md#learner-entry-and-observed-practice) (due, then
latest errors, then unseen), so the two can name different questions until an owner
decides on one order. Everything
is as of now: an answer dated later stays in the history but is not counted, and the
report says how many. The 14 bars are local calendar days, stepped by date so a daylight
saving change never skips or repeats one; Productivity's Question Bank record uses the
same cutoff. Tests: `qbankReport.test.ts` and
`components/reports/QbankReportSection.test.tsx`.

Content made of ordered blocks (tables, images and equations in place), the import
package and the DOCX template: [question content](question-content.md).

Canonical scope: [import engine specification](../UNIVERSAL-QUESTION-IMPORT-ENGINE.md).
Known supported formats/limitations must be checked against current import adapters
and [evaluation harness](../QUESTION-IMPORT-EVALUATION-HARNESS.md).

Tests: `questionImportEvaluation.test.ts`, `questionImportAtomic.test.ts`,
`components/questions/ImportPanel.persistence.test.tsx`; E2E
`web/e2e/question-bank-persistence.spec.ts` and related mapped-import/practice specs.
Exact-ID recovery is covered by `questionRecovery.test.ts`, the collection/page
tests and `web/e2e/question-missing-recovery.spec.ts`.
Start with the relevant stage, not the entire parser or all question tests.
