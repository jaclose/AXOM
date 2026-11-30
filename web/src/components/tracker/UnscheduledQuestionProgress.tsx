import { useMemo, useState } from "react";
import { useStore } from "../../lib/store";
import { useAccount } from "../../lib/account/accountStore";
import { ACADEMIC_REFERENCE_TYPE, readDownloadReference, type DownloadReference } from "../../lib/academicLibrary/downloadReference";
import { questionScope, scopeProgress } from "../../lib/course-engine/scope";
import { canonicalModuleKey } from "../../lib/course-engine/vocabulary";
import { launchCourseQuiz, MAX_COURSE_QUIZ_QUESTIONS } from "../../lib/course-engine/quizLaunch";
import { attemptEvents, tally } from "../../lib/learning-intelligence/attempts";
import { questionPracticeReadiness, type QuestionPracticeReadiness } from "../../lib/questionFilters";
import type { QuestionSet, SourceDocument } from "../../lib/library";
import type { QuestionRecord } from "../../lib/questions";
import type { Course, Term } from "../../lib/types";
import { GButton, GlassCard, PanelHeader } from "../ui/primitives";

function uniqueById<T extends { id: string }>(records: readonly T[]): T[] {
  const counts = new Map<string, number>();
  for (const record of records) counts.set(record.id, (counts.get(record.id) ?? 0) + 1);
  return records.filter(record => counts.get(record.id) === 1);
}

/** Question evidence belongs to its exact source course. A similarly named
 * adopted template is not authority to assign its weeks or completion. */
export function unscheduledQuestionProgress(input: {
  questions: readonly QuestionRecord[]; questionSets: readonly QuestionSet[];
  courses: readonly Course[]; terms: readonly Term[];
  documents?: readonly SourceDocument[]; accountId?: string;
}) {
  const setsById = new Map(uniqueById(input.questionSets).map(set => [set.id, set]));
  const coursesById = new Map(uniqueById(input.courses).map(course => [course.id, course]));
  const termsById = new Map(uniqueById(input.terms).map(term => [term.id, term]));
  const questions = uniqueById(input.questions);
  const references: DownloadReference[] = [];
  for (const document of input.documents ?? []) {
    if (document.fileType !== ACADEMIC_REFERENCE_TYPE) continue;
    let identity: { collectionId?: unknown; revisionId?: unknown };
    try { identity = JSON.parse(document.rawText) as typeof identity; } catch { continue; }
    if (!identity || typeof identity.collectionId !== "string" || typeof identity.revisionId !== "string") continue;
    const saved = readDownloadReference(input.documents ?? [], { id: identity.collectionId, current_revision_id: identity.revisionId }, input.accountId);
    if (saved) references.push(saved);
  }
  const groups = new Map<string, { course?: Course; module: string; term?: string; collectionId?: string; questions: QuestionRecord[] }>();
  for (const question of questions) {
    const scope = questionScope(question, setsById);
    if (!scope.module || scope.week !== undefined) continue;
    // Malformed declared weeks are review work, not evidence that no week exists.
    if (question.week != null && String(question.week).trim() !== "") continue;
    const primaryWeek = question.setId ? setsById.get(question.setId)?.scope?.week : undefined;
    if (primaryWeek != null && String(primaryWeek).trim() !== "") continue;
    const course = scope.courseId ? coursesById.get(scope.courseId) : undefined;
    if (scope.courseId && (!course || !course.modules.some(module => canonicalModuleKey(module.name) === canonicalModuleKey(scope.module!)))) continue;
    // A verified source receipt can establish term/module, never a link to a
    // same-named tracker course. Conflicting receipt identities stay unresolved.
    const sources = course ? [] : references.filter(reference => reference.questionIds.includes(question.id)
      && Boolean(question.setId && reference.setIds.includes(question.setId)));
    const source = sources.length === 1 ? sources[0] : undefined;
    if (!course && (!source?.term || !source.module || canonicalModuleKey(source.module) !== canonicalModuleKey(scope.module))) continue;
    const key = JSON.stringify(course ? ["course", course.id, canonicalModuleKey(scope.module)]
      : ["source", source!.collectionId, source!.revisionId, canonicalModuleKey(scope.module)]);
    const group = groups.get(key) ?? { course, module: scope.module,
      term: course ? termsById.get(course.termId)?.name : source!.term, collectionId: source?.collectionId, questions: [] };
    group.questions.push(question);
    groups.set(key, group);
  }
  return [...groups.entries()].flatMap(([id, group]) => {
    const progress = scopeProgress(group.questions, { courseId: group.course?.id, module: group.module }, setsById);
    const eligibleIds = new Set(progress.questionIds);
    const eligible = group.questions.filter(question => eligibleIds.has(question.id));
    if (!eligible.length) return [];
    const byId = new Map(eligible.map(question => [question.id, question]));
    const readiness = new Map<string, QuestionPracticeReadiness>(eligible.map(question => [question.id, questionPracticeReadiness(question)]));
    const answers = attemptEvents(eligible).filter(answer => Boolean(answer.answerKey)
      && Number.isFinite(Date.parse(answer.at))
      && byId.get(answer.questionId)!.options.some(option => option.key === answer.answerKey));
    const scored = tally(answers.filter(answer => readiness.get(answer.questionId) === "ready"));
    const sourceIds = [...new Set(eligible.flatMap(question => question.setId ? [question.setId] : []))];
    return [{
      id, courseId: group.course?.id, course: group.course?.name, module: group.module,
      term: group.term, collectionId: group.collectionId,
      total: eligible.length, answered: new Set(answers.map(answer => answer.questionId)).size, scored,
      sources: sourceIds.flatMap(setId => setsById.get(setId)?.title ?? []),
      setIds: sourceIds,
      readyIds: eligible.filter(question => readiness.get(question.id) === "ready").map(question => question.id),
    }];
  }).sort((a, b) => `${a.term}/${a.module}/${a.course}/${a.courseId}`.localeCompare(`${b.term}/${b.module}/${b.course}/${b.courseId}`, undefined, { numeric: true }));
}

export function UnscheduledQuestionProgress() {
  const { questions, questionSets, courses, terms, documents } = useStore();
  const accountId = useAccount(state => state.user?.id);
  const groups = useMemo(() => unscheduledQuestionProgress({ questions, questionSets, courses, terms, documents, accountId }), [questions, questionSets, courses, terms, documents, accountId]);
  const [error, setError] = useState("");
  if (!groups.length) return null;
  return <GlassCard className="tracker-question-links" role="region" aria-label="Question practice without assigned weeks">
    <PanelHeader title="Question practice" sub="Answers from question collections without a stated week. Scheduled activity progress stays separate." />
    <ul className="week-list">
      {groups.map(group => <li className="tracker-resource-row" key={group.id} data-course-id={group.courseId} data-collection-id={group.collectionId}>
        <span>
          <b>{group.term ?? "Term unassigned"} · {group.module}</b>
          {group.course && group.course !== group.module && <small>{group.course}</small>}
          {!group.courseId && <small>Not linked to a course plan</small>}
          <small>Week unassigned · {group.answered} of {group.total} questions answered</small>
          {group.scored.attempts > 0 && <small>{group.scored.correct} of {group.scored.attempts} scored answers correct</small>}
          {group.sources.length > 0 && <small>Question collections: {group.sources.join(" · ")}</small>}
        </span>
        {group.term && group.readyIds.length > 0 && (group.readyIds.length <= MAX_COURSE_QUIZ_QUESTIONS && group.setIds.length <= MAX_COURSE_QUIZ_QUESTIONS ? <GButton onClick={() => {
          setError("");
          try { launchCourseQuiz({ term: group.term!, module: group.module, ...(group.courseId ? { courseId: group.courseId } : {}), questionIds: group.readyIds, setIds: group.setIds }); }
          catch (cause) { setError(cause instanceof Error ? cause.message : "Practice could not start."); }
        }}>Practice</GButton> : <a href="#questions">Choose questions</a>)}
      </li>)}
    </ul>
    {error && <p role="alert">{error}</p>}
  </GlassCard>;
}
