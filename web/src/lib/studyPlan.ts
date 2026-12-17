// ===========================================================================
// What to do next, and why. A pure reading of what the workspace already
// records: answered questions, tracker passes, question runs and focus
// sprints. Every suggestion names the recorded facts it rests on and carries
// the exact action that starts it. Nothing is estimated beyond the learner's
// own measured pace, nothing is written, and no schedule is invented.
// ===========================================================================
import type { Course, NoctyriumState, Term, TrackerItem } from "./types";
import type { QuestionRecord } from "./questions";
import { uniquePracticeQuestions } from "./exam/nextPractice";
import { questionScope, trackerPathScope } from "./course-engine/scope";
import { canonicalModuleKey } from "./course-engine/vocabulary";
import { buildModuleWeeks } from "./course-engine/weekView";
// The Course Tracker's own rule for the course a question counts toward, so the plan never disagrees with it.
import { questionsWithUnambiguousCourse } from "../components/tracker/legacyCourseQuestionScope";
import { median, type AttemptEvent } from "./learning-intelligence/attempts";
import { buildStudyRecord, countedAttemptEvents, countedTime, studyDay, type StudyRecord } from "./studyRecord";
import { localDateKey } from "./dailyRollover";
import { canonicalStudyLogs } from "./targetContributions";
import { quizPracticeLogId } from "./quizPracticeProgress";
import { activeQuizPresence, readActiveQuiz, type QuizRecoveryOwner } from "./quizRecovery";
import { getQuestionAttachmentScope } from "./questionAttachmentScope";

export type StudyActionKind = "resume-run" | "sure-and-wrong" | "retry-missed" | "continue-course" | "new-questions" | "flagged";

/** A practice launch names its exact questions; lib/exam/practiceLaunch starts and guards the run. */
export type StudyLaunch =
  | { type: "practice"; questionIds: string[] }
  | { type: "route"; route: "questions" | "tracker" };

export interface StudyAction {
  id: string;
  kind: StudyActionKind;
  title: string;
  /** One sentence: the recorded facts this suggestion rests on. */
  reason: string;
  /** Whole minutes at the learner's own measured pace; absent until enough answers are timed. */
  minutes?: number;
  launch: StudyLaunch;
  actionLabel: string;
  /** The Course Tracker rows a course step names, by id. Plan for today counts a pass on one of them, and on no other row. */
  trackerIds?: string[];
}

/** Ids held by exactly one tracker row: a pass on such a row can be placed without doubt. */
export function singleTrackerIds(tracker: readonly Pick<TrackerItem, "id">[]): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { id } of tracker) {
    if (typeof id !== "string" || !id.trim()) continue;
    (seen.has(id) ? shared : seen).add(id);
  }
  return new Set([...seen].filter((id) => !shared.has(id)));
}

/** One study day as AXOM recorded it. The Question Bank numbers are the Study report's own for that day. */
export interface ObservedDay {
  /** Every answer the study record counts on this day, repeats included. */
  answered: number;
  /** Scored answers to practice-ready questions: a held question's key is in doubt, so it is not scored. */
  scored: number;
  correct: number;
  /** Whole percent of the scored answers, or null when none was scored. */
  accuracy: number | null;
  trackerPasses: number;
  cardReviews: number;
  /** Minutes from focus sprints and question runs AXOM timed itself. */
  observedMinutes: number;
  /** Minutes the learner typed in. */
  reportedMinutes: number;
}

export interface StudyPlan {
  actions: StudyAction[];
  /** True when the workspace holds nothing a plan could be read from. */
  empty: boolean;
}

/** An unfinished Question Bank run, as the page that owns storage found it. */
export interface ActiveRun { total: number }

/**
 * This owner's unfinished run as this device holds it now: one that can be
 * read, none, or saved copies that cannot be read now.
 */
export type SavedRun = { state: "active"; run: ActiveRun } | { state: "none" } | { state: "unreadable" };
const NO_SAVED_RUN: SavedRun = { state: "none" };
const UNREADABLE_RUN: SavedRun = { state: "unreadable" };

/**
 * The only reader of browser storage here; buildStudyPlan itself stays pure.
 * It reads this owner's unfinished run the way the Question Bank resumes it,
 * so another owner's run, or a copy no owner claims, is never mentioned.
 * Whether a run is saved at all is the check that stops a new quiz from
 * starting (activeQuizPresence), so a copy that cannot be read, a refused
 * read or an owner this account cannot read for is "unreadable", never
 * "none": a run is not taken as finished while it may still be saved. An
 * unreadable run is the Question Bank's to recover, so a new plan does not
 * offer it. Nothing is written.
 */
export function readSavedRun(owner: QuizRecoveryOwner | undefined): SavedRun {
  if (!owner || owner.accountOwner !== getQuestionAttachmentScope().owner) return UNREADABLE_RUN;
  let presence: ReturnType<typeof activeQuizPresence>;
  try { presence = activeQuizPresence(owner); } catch { return UNREADABLE_RUN; }
  if (presence === "none") return NO_SAVED_RUN;
  // A run that was there a moment ago but cannot be read now stays unreadable until the next reading.
  const run = presence === "active" ? readActiveQuiz(owner) : undefined;
  return run ? { state: "active", run: { total: run.poolIds.length } } : UNREADABLE_RUN;
}

export interface StudyPlanOptions {
  /** Keep only these kinds, in the plan's own order. Other kinds still claim their questions first. */
  kinds?: readonly StudyActionKind[];
  /** How many actions to return; four by default. */
  limit?: number;
  /** Offer a retry for every module with misses, largest first, instead of only the largest. */
  everyMissedModule?: boolean;
}

const QUIZ_CAP = 20;
const RECENT_DAYS = 14;
const DAY_MS = 86_400_000;
/** The same floor review.ts uses before a pace means anything. */
const MIN_TIMED_ANSWERS = 6;
const MAX_ACTIONS = 4;
const UNFILED = "Unfiled questions";

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** courseId: the course the Course Tracker counts the question toward, if any. */
interface Scoped { question: QuestionRecord; module: string; moduleKey: string; courseId?: string; last?: AttemptEvent }

type Catalog = { terms: readonly Term[]; courses: readonly Course[] };
const pathSegments = (path: string): string[] => path.split("/").map((segment) => segment.trim()).filter(Boolean);
const weekSegmentIndex = (segments: readonly string[]): number => segments.findIndex((segment) => /^(?:week|wk)\s*\d{1,2}$/i.test(segment));

/** The newest recorded touch of a tracker row: a pass event or its last update, by the study record's time rule. */
function lastTouched(item: TrackerItem, nowMs: number): number {
  const times = [...(item.passEvents ?? []).map((event) => event.at), ...(item.passes > 0 || item.ankiPasses > 0 ? [item.updated] : [])]
    .flatMap((at) => { const time = countedTime(at, nowMs); return time === undefined ? [] : [time]; });
  return times.length ? Math.max(...times) : -Infinity;
}

/**
 * The course a tracker row is filed in: the folders before its module, in
 * any letter case, and the module's canonical name. A module of the same name
 * in another term or course is another course, and rows filed under the
 * module alone are never joined with rows filed under a term or course. A
 * row without a week, or whose module has no name, is in no course here.
 */
function trackerCourse(path: string): string | undefined {
  const segments = pathSegments(path);
  const weekIndex = weekSegmentIndex(segments);
  const scope = trackerPathScope(path);
  const module = canonicalModuleKey(scope.module ?? "");
  if (weekIndex < 1 || !scope.week || !module) return undefined;
  return JSON.stringify([...segments.slice(0, weekIndex - 1).map((segment) => segment.toLowerCase()), module]);
}

/**
 * The catalog course a tracker row's questions count toward, as the Course
 * Tracker's week view decides it (buildModuleWeeks): the one course in the
 * row's term that teaches its module, with the row's course code when it
 * names one. Only rows filed Term/Module/Week or Term/Course/Module/Week are
 * read, up to the week, so an activity folder after the week changes nothing.
 * None when no course or several fit, or when the catalog holds the term's
 * name, the term's id or the course's id twice: then no course is proven.
 */
function trackerCourseOwner(item: TrackerItem, catalog: Catalog): string | undefined {
  const segments = pathSegments(item.path);
  const weekIndex = weekSegmentIndex(segments);
  if (weekIndex !== 2 && weekIndex !== 3) return undefined;
  const termName = segments[0].toLowerCase();
  const named = catalog.terms.filter((term) => term.name.trim().toLowerCase() === termName);
  if (named.length !== 1 || catalog.terms.filter((term) => term.id === named[0].id).length !== 1) return undefined;
  const owner = buildModuleWeeks([{ ...item, path: segments.slice(0, weekIndex + 1).join("/") }], [], undefined, catalog)[0]?.courseId;
  return owner && catalog.courses.filter((course) => course.id === owner).length === 1 ? owner : undefined;
}

const practice = (questions: readonly QuestionRecord[]): StudyLaunch => ({ type: "practice", questionIds: questions.map((question) => question.id) });

/**
 * Up to four next actions, most pressing first, read from the answers the
 * study record counts (`countedAttemptEvents`), so the plan never acts on an
 * answer Reports leaves out. What AXOM saw on a day is `observedDay`.
 * The order is fixed and readable: finish what is open, recheck what you were
 * sure of and got wrong, retry your misses, continue the course you are in,
 * meet new questions there (or, when none of that course's own are new, in
 * the module answered most recently), then clear your flags. A question
 * appears in one suggestion only.
 */
export function buildStudyPlan(state: NoctyriumState, now: Date = new Date(), activeRun: ActiveRun | null = null, options: StudyPlanOptions = {}): StudyPlan {
  // A workspace restored from an older copy can lack whole collections; an absent one is an empty one.
  const questions = state.questions ?? [];
  const tracker = state.tracker ?? [];
  const setsById = new Map((state.questionSets ?? []).map((set) => [set.id, set]));
  const events = countedAttemptEvents(questions, now);
  const lastScored = new Map<string, AttemptEvent>();
  for (const event of events) if (event.correct !== undefined) lastScored.set(event.questionId, event);
  const answeredIds = new Set(events.map((event) => event.questionId));
  const timed = events.filter((event) => event.seconds && event.seconds > 0).map((event) => event.seconds!);
  const pace = timed.length >= MIN_TIMED_ANSWERS ? median(timed) : undefined;
  const minutesFor = (count: number): number | undefined => pace ? Math.max(1, Math.round((count * pace) / 60)) : undefined;

  // Ready, and one record per identity: the same rule the Up Next recommendation uses. A question
  // counts toward its own or its collection's course, else toward the one catalog course that
  // teaches its module, exactly as the Course Tracker counts it.
  const catalog: Catalog = { terms: state.terms ?? [], courses: state.courses ?? [] };
  const readyQuestions = uniquePracticeQuestions(questions);
  const credited = questionsWithUnambiguousCourse(readyQuestions, catalog.courses, setsById);
  const ready: Scoped[] = readyQuestions.map((question, index) => {
    const scope = questionScope(credited[index], setsById);
    const module = scope.module?.trim() || UNFILED;
    return { question, module, moduleKey: module === UNFILED ? "" : canonicalModuleKey(module), courseId: scope.courseId || undefined, last: lastScored.get(question.id) };
  });
  const used = new Set<string>();
  const take = (pool: readonly Scoped[]): Scoped[] => {
    const chosen = pool.filter((entry) => !used.has(entry.question.id)).slice(0, QUIZ_CAP);
    for (const entry of chosen) used.add(entry.question.id);
    return chosen;
  };
  // By time, not by text, so the same moment written with another offset sorts where it belongs.
  const answeredAt = (entry: Scoped): number => entry.last ? Date.parse(entry.last.at) : 0;
  const newestAnswerFirst = (left: Scoped, right: Scoped) => answeredAt(right) - answeredAt(left);
  /** Modules by how many entries they hold; ties go to the one missed most recently. */
  const byModule = (pool: readonly Scoped[]): Scoped[][] => {
    const groups = new Map<string, Scoped[]>();
    for (const entry of pool) groups.set(entry.moduleKey, [...(groups.get(entry.moduleKey) ?? []), entry]);
    return [...groups.values()].sort((left, right) => right.length - left.length
      || answeredAt(right[0]) - answeredAt(left[0]));
  };
  const actions: StudyAction[] = [];

  if (activeRun && activeRun.total > 0) {
    actions.push({ id: "resume-run", kind: "resume-run", title: "Finish the block you started",
      reason: `An unfinished Question Bank block of ${plural(activeRun.total, "question", "questions")} is saved on this device.`,
      launch: { type: "route", route: "questions" }, actionLabel: "Resume" });
  }

  const missed = ready.filter((entry) => entry.last?.correct === false).sort(newestAnswerFirst);
  const since = now.getTime() - RECENT_DAYS * DAY_MS;
  const sure = take(missed.filter((entry) => entry.last!.certainty === "sure" && Date.parse(entry.last!.at) >= since));
  if (sure.length) {
    actions.push({ id: "sure-and-wrong", kind: "sure-and-wrong",
      title: `Recheck ${plural(sure.length, "answer", "answers")} you were sure of`,
      reason: `You marked ${sure.length === 1 ? "this" : "these"} as sure and the answer was wrong, within the last ${RECENT_DAYS} days. A confident miss returns unless it is met again.`,
      minutes: minutesFor(sure.length),
      launch: practice(sure.map((entry) => entry.question)),
      actionLabel: "Start recheck" });
  }

  const remainingMisses = missed.filter((entry) => !used.has(entry.question.id));
  for (const missGroup of byModule(remainingMisses).slice(0, options.everyMissedModule ? 3 : 1)) {
    const total = missGroup.length;
    const chosen = take(missGroup);
    const oldest = Math.max(0, Math.floor((now.getTime() - Math.min(...missGroup.map((entry) => Date.parse(entry.last!.at)))) / DAY_MS));
    actions.push({ id: `retry-missed:${missGroup[0].moduleKey}`, kind: "retry-missed",
      title: `Retry ${plural(chosen.length, "missed question", "missed questions")} in ${missGroup[0].module}`,
      reason: `Your latest answer to ${total === 1 ? "this question" : `each of ${total} questions here`} was wrong${total > chosen.length ? `; this block takes the ${chosen.length} most recent` : ""}. The oldest miss is ${oldest === 0 ? "from today" : `${plural(oldest, "day", "days")} old`}.`,
      minutes: minutesFor(chosen.length),
      launch: practice(chosen.map((entry) => entry.question)),
      actionLabel: "Start retry" });
  }

  // The course the learner is in is the one they last recorded work on. AXOM never guesses a schedule.
  const open = tracker.filter((item) => !item.archivedAt);
  const touched = new Map(open.map((item) => [item, lastTouched(item, now.getTime())]));
  const latest = [...open].sort((left, right) => touched.get(right)! - touched.get(left)!)[0];
  const worked = latest && Number.isFinite(touched.get(latest)!) ? latest : undefined;
  const current = worked ? trackerPathScope(worked.path) : {};
  const currentKey = current.module ? canonicalModuleKey(current.module) : "";
  // Only rows of that same course: its term and course folders as well as its module.
  const currentCourse = worked ? trackerCourse(worked.path) : undefined;
  if (current.module && currentCourse !== undefined) {
    const untouched = open.filter((item) => item.passes === 0 && item.ankiPasses === 0
      && (!item.recommendationSnoozedUntil || Date.parse(item.recommendationSnoozedUntil) <= now.getTime())
      && trackerCourse(item.path) === currentCourse);
    const weeks = untouched.map((item) => trackerPathScope(item.path).week).filter((week): week is number => week !== undefined);
    const week = weeks.length ? Math.min(...weeks) : undefined;
    const inWeek = week === undefined ? untouched : untouched.filter((item) => trackerPathScope(item.path).week === week);
    if (inWeek.length) {
      // The step names these rows, so only a pass on one of them finishes it. A row whose id another row shares is left out.
      const single = singleTrackerIds(tracker);
      const trackerIds = inWeek.map((item) => item.id).filter((id) => single.has(id));
      actions.push({ id: `continue-course:${currentKey}:${week ?? "all"}`, kind: "continue-course",
        title: `Continue ${current.module}${week ? `, Week ${week}` : ""}`,
        reason: `${plural(inWeek.length, "activity is", "activities are")} not started${week ? " in the earliest unfinished week" : ""}: ${inWeek.slice(0, 2).map((item) => item.label).join("; ")}${inWeek.length > 2 ? "; and more" : ""}. This is the course you last recorded work in.`,
        launch: { type: "route", route: "tracker" }, actionLabel: "Open Course Tracker",
        ...(trackerIds.length ? { trackerIds } : {}) });
    }
  }

  // New questions come from the course in progress only when the catalog proves which course that
  // is, and only that course's own. Otherwise they come from the module answered most recently,
  // within the course that answer counts toward (or none), and claim no course.
  const unanswered = ready.filter((entry) => entry.moduleKey && !answeredIds.has(entry.question.id));
  const owner = worked && currentKey ? trackerCourseOwner(worked, catalog) : undefined;
  const inCourse = owner ? unanswered.filter((entry) => entry.moduleKey === currentKey && entry.courseId === owner) : [];
  const recent = [...ready].filter((entry) => entry.last && entry.moduleKey).sort(newestAnswerFirst)[0];
  const pool = inCourse.length ? inCourse
    : recent ? unanswered.filter((entry) => entry.moduleKey === recent.moduleKey && entry.courseId === recent.courseId) : [];
  const unseen = take(pool);
  if (unseen.length) {
    const total = pool.length;
    actions.push({ id: `new-questions:${unseen[0].moduleKey}`, kind: "new-questions",
      title: `Meet ${plural(unseen.length, "new question", "new questions")} in ${unseen[0].module}`,
      reason: `${plural(total, "answer-ready question", "answer-ready questions")} in ${unseen[0].module} ${total === 1 ? "has" : "have"} never been answered. ${inCourse.length ? "It is the course you are working in." : "It is the module you practised most recently."}`,
      minutes: minutesFor(unseen.length),
      launch: practice(unseen.map((entry) => entry.question)),
      actionLabel: "Start questions" });
  }

  const flagged = take(ready.filter((entry) => entry.question.marked));
  if (flagged.length) {
    actions.push({ id: "flagged", kind: "flagged", title: `Clear ${plural(flagged.length, "flagged question", "flagged questions")}`,
      reason: `You flagged ${flagged.length === 1 ? "this" : "these"} for another look.`,
      minutes: minutesFor(flagged.length),
      launch: practice(flagged.map((entry) => entry.question)),
      actionLabel: "Start flagged" });
  }

  const kept = options.kinds ? actions.filter((action) => options.kinds!.includes(action.kind)) : actions;
  return {
    actions: kept.slice(0, options.limit ?? MAX_ACTIONS),
    empty: questions.length === 0 && tracker.length === 0,
  };
}

/**
 * What the app itself recorded on one study day, kept apart from what the
 * learner typed in. Question Bank answers come from the study record
 * (`studyDay`), so the answers, scored answers and accuracy are the Study
 * report's own for that day. Pass the record the screen already holds.
 */
export function observedDay(state: NoctyriumState, dayKey: string, record: StudyRecord = buildStudyRecord(state.questions ?? [], new Date(), state.questionSets ?? [])): ObservedDay {
  const answers = studyDay(record, dayKey);
  // Course passes and card reviews follow the study record's time rule: an event's latest
  // counted time (readable, not after now, compared as an instant) decides its day.
  const latestOnDay = (entries: readonly { id: string; at: string }[]): number => {
    const latest = new Map<string, number>();
    for (const entry of entries) {
      const time = countedTime(entry.at, record.now);
      if (time !== undefined && time > (latest.get(entry.id) ?? -Infinity)) latest.set(entry.id, time);
    }
    return [...latest.values()].filter((time) => localDateKey(new Date(time)) === dayKey).length;
  };
  const runLogs = new Set((state.quizSessions ?? []).map((session) => quizPracticeLogId(session.id)));
  let observedMinutes = 0;
  let reportedMinutes = 0;
  for (const log of canonicalStudyLogs(state.logs ?? [])) {
    if (log.dayKey !== dayKey || !(log.minutes > 0)) continue;
    if (log.type === "Pomodoro" || runLogs.has(log.id)) observedMinutes += log.minutes;
    else reportedMinutes += log.minutes;
  }
  return {
    answered: answers.answers, scored: answers.scored, correct: answers.correct,
    accuracy: answers.accuracy === undefined ? null : Math.round(answers.accuracy * 100),
    trackerPasses: latestOnDay((state.tracker ?? []).flatMap((item) => item.passEvents ?? [])),
    cardReviews: latestOnDay(state.cardReviews ?? []),
    observedMinutes: Math.round(observedMinutes), reportedMinutes: Math.round(reportedMinutes),
  };
}
