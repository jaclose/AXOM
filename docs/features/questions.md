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

Reports and the Dashboard read the bank through `lib/qbankReport.ts`. Only
practice-ready questions count, and a held question is counted once as waiting.
Accuracy is each question's first answer, so drilling cannot raise it. A module is
ranked, weakest first by the Wilson 95% lower bound, only after 5 first answers. Pace
is new questions answered over the last 7 days; the suggested next block holds up to
20 questions and counts each question once: missed, then due, then unseen. It is a
summary of the weakest module, not the launch selector: Up next, Productivity and the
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
