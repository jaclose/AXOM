// ===========================================================================
// Release many owned courses to visitors with one decision (decision 004, D1
// and D4). Everything that can be known before a write is checked first: the
// stored explanations, the derived copy and its audit. Each course is then
// saved, checked and released back to back, so signed-in learners lose sight
// of it only while its own copy is being stored. One failure stops none, and
// stopping never leaves a course between its save and its release.
// ===========================================================================
import type { AcademicCourse } from "./client";
import { inspectStoredRevisionExplanations } from "./explanationReview";
import { offerCoursePublicly, publicOfferState } from "./publicCatalog";
import { checkVisitorSuccessor, prepareVisitorSuccessor, releaseVisitorSuccessor, uploadVisitorSuccessor, type VisitorSuccessor } from "./visitorSuccessor";

export interface VisitorBatchEntry {
  course: AcademicCourse;
  /** The prepared copy. Absent for a course without questions, which needs none. */
  successor?: VisitorSuccessor;
  /** Why this course cannot be released now. */
  reason?: string;
}
export interface VisitorBatch {
  /** False on a backend without the visitor catalog: nothing can be offered there. */
  enabled: boolean;
  offered: number;
  entries: VisitorBatchEntry[];
}
export interface VisitorBatchOutcome { collectionId: string; released: boolean; visitors: number; error?: string }
export interface VisitorBatchOptions { assertCurrent: () => void; signal: AbortSignal; onProgress: (message: string) => void }

const messageOf = (cause: unknown, fallback: string) => (cause instanceof Error ? cause.message : fallback);
const labelOf = (course: AcademicCourse) => `${course.term} ${course.module}`;

/** Courses a release may cover: shared with everyone, and either approved or a pending course with questions. */
export const visitorCandidates = (courses: readonly AcademicCourse[]): AcademicCourse[] => courses.filter((course) =>
  course.visibility === "shared" && (course.review_status === "approved" || (course.review_status === "pending" && course.ready_questions > 0)));

/** Look at every course and prepare its copy. Reads only. */
export async function checkVisitorBatch(courses: readonly AcademicCourse[], accountId: string, forbidden: readonly string[], options: VisitorBatchOptions): Promise<VisitorBatch> {
  const batch: VisitorBatch = { enabled: true, offered: 0, entries: [] };
  for (const [index, course] of visitorCandidates(courses).entries()) {
    if (options.signal.aborted) break;
    options.assertCurrent();
    options.onProgress(`Checking ${labelOf(course)} · ${index + 1} of ${visitorCandidates(courses).length}`);
    const state = await publicOfferState(course.id, accountId);
    if (state === "unavailable" && !index) return { enabled: false, offered: 0, entries: [] };
    if (state === "offered") { batch.offered += 1; continue; }
    if (state === "unavailable") { batch.entries.push({ course, reason: "Its visitor state could not be read. Check again." }); continue; }
    if (!course.ready_questions) { batch.entries.push({ course }); continue; }
    try {
      const coverage = await inspectStoredRevisionExplanations(course.id, course.current_revision_id, accountId);
      batch.entries.push(coverage.missingExplanations
        ? { course, reason: `${coverage.missingExplanations} ready ${coverage.missingExplanations === 1 ? "question has" : "questions have"} no explanation.` }
        : { course, successor: await prepareVisitorSuccessor(course, accountId, [], forbidden) });
    } catch (cause) {
      batch.entries.push({ course, reason: messageOf(cause, "This course could not be checked.") });
    }
  }
  return batch;
}

/** Release every checked course in turn. Entries with a reason are never touched. */
export async function releaseVisitorBatch(
  entries: readonly VisitorBatchEntry[], accountId: string, rationaleReviewed: boolean, forbidden: readonly string[], options: VisitorBatchOptions,
): Promise<VisitorBatchOutcome[]> {
  const outcomes: VisitorBatchOutcome[] = [];
  const targets = entries.filter((entry) => !entry.reason);
  for (const [index, { course, successor }] of targets.entries()) {
    if (options.signal.aborted) break;
    options.assertCurrent();
    const label = `${labelOf(course)} · ${index + 1} of ${targets.length}`;
    let saved = false;
    try {
      if (!successor) {
        options.onProgress(`Offering ${label}`);
        await offerCoursePublicly(course, true, accountId);
        outcomes.push({ collectionId: course.id, released: true, visitors: 0 });
        continue;
      }
      options.onProgress(`Saving the visitor copy of ${label}`);
      const revision = await uploadVisitorSuccessor(successor, accountId, (message) => options.onProgress(`${label}: ${message}`));
      saved = !successor.stored;
      const check = await checkVisitorSuccessor(course, revision, successor, accountId, forbidden);
      await releaseVisitorSuccessor(course, check, accountId, rationaleReviewed);
      outcomes.push({ collectionId: course.id, released: true, visitors: check.visitorQuestions });
    } catch (cause) {
      const message = messageOf(cause, "The release could not be saved.");
      outcomes.push({ collectionId: course.id, released: false, visitors: 0,
        error: saved ? `${message} Its copy is saved, so signed-in learners cannot see this course until you finish: check and release it again.` : message });
    }
  }
  return outcomes;
}
