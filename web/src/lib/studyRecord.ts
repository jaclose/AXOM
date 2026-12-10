// ===========================================================================
// The study record: one reading of the learner's Question Bank answers that
// Reports, Productivity and the Dashboard share, so every screen counts the
// same answers the same way.
//
// - Practice-ready means what the practice launcher accepts: a unique,
//   non-blank ID and a trusted key (`uniquePracticeQuestions`). Every
//   question a report offers to practise can therefore be started.
// - An answer is right when it was right, guessed or not. "Guessed" is only
//   ever saved for a right answer the learner was unsure of; how sure they
//   were is kept apart as `certainty` (the same reading as
//   `learning-intelligence/attempts.ts`).
// - Volume (answers, questions, time, days) counts every answer to a question
//   with its own ID. Accuracy, coverage, weak areas and the revisit list read
//   practice-ready questions only, because a held question's key is in doubt.
// - Answers dated after `now` stay in the history but are not counted.
// - Days are local calendar days, stepped by date, never by 24-hour blocks.
//
// Pure and read-only: nothing here is stored.
// ===========================================================================
import { attemptEvents, median, type AttemptEvent } from "./learning-intelligence/attempts";
import { uniquePracticeQuestions } from "./exam/nextPractice";
import { questionScope } from "./course-engine/scope";
import { isoDate } from "./scoring";
import type { ID } from "./types";
import type { QuestionSet } from "./library";
import type { AnswerCertainty, QuestionRecord } from "./questions";

/** Fewer scored answers than this and a group is shown but never ranked. */
export const STUDY_MIN_RANKED = 5;
/** The practice runner takes at most this many questions in one block. */
export const STUDY_BLOCK_LIMIT = 20;
/** One answer never counts for more than an hour of time. */
const MAX_ANSWER_SECONDS = 60 * 60;

/**
 * An answer's recorded time as every study screen reads it: a finite number
 * of seconds above zero, at most an hour. Anything else (zero, negative, not
 * a number, infinite, text, true or false) is no time at all; the answer
 * itself still counts. Stored attempts are not changed.
 */
export function countedAnswerSeconds(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(value, MAX_ANSWER_SECONDS) : undefined;
}
export const UNFILED_GROUP = "Unfiled";

export interface StudyAnswer {
  questionId: ID;
  at: number;
  /** Local calendar day of the answer. */
  day: string;
  /** 1 the first time the learner answered this question, 2 the second, and so on. */
  exposure: number;
  /** Undefined when the answer could not be scored. */
  correct?: boolean;
  certainty?: AnswerCertainty;
  seconds?: number;
}

export interface StudyQuestion {
  id: ID;
  question: QuestionRecord;
  /** Practice-ready: the launcher accepts it and its key is trusted. */
  ready: boolean;
  module: string;
  system?: string;
  topic?: string;
  source?: string;
  /** When a spaced review falls due. */
  dueAt?: number;
  marked: boolean;
  /** Answers given by now, oldest first. */
  answers: StudyAnswer[];
}

export interface StudyRecord {
  now: number;
  /** Every question with its own non-blank ID, ready or held. */
  questions: StudyQuestion[];
  /** The practice-ready subset. */
  ready: StudyQuestion[];
  byId: ReadonlyMap<ID, StudyQuestion>;
  /** Every counted answer, oldest first. */
  answers: StudyAnswer[];
  /** Questions with their own ID that are not practice-ready yet. */
  held: number;
  /** Records that cannot be started because their ID is blank or shared. */
  unidentified: number;
  /** Answers dated after `now`: kept, not counted. */
  future: number;
}

const trimmed = (value: string | undefined): string | undefined => value?.trim() || undefined;

/** Where a question came from, in words the learner would recognise. */
function sourceLabel(question: QuestionRecord, setTitle: string | undefined): string | undefined {
  return trimmed(question.bank) ?? trimmed(setTitle) ?? trimmed(question.sourceFile?.name);
}

/**
 * The records any screen reads answers from: a non-blank ID that no other
 * record shares. A blank or shared ID cannot be started or told apart, so its
 * answers are counted nowhere.
 */
export function questionsWithOwnId(questions: readonly QuestionRecord[]): QuestionRecord[] {
  const counts = new Map<string, number>();
  for (const question of questions) counts.set(question.id, (counts.get(question.id) ?? 0) + 1);
  return questions.filter(question => question.id.trim() && counts.get(question.id) === 1);
}

/** An answer's time, or undefined when it cannot be read. */
function readableTime(at: string): number | undefined {
  const time = Date.parse(at);
  return Number.isFinite(time) ? time : undefined;
}

/**
 * The time rule every screen shares for recorded events: a readable time no
 * later than now, as an instant, whatever offset it is written with.
 * Otherwise undefined, and the event is not counted.
 */
export function countedTime(at: string, nowMs: number): number | undefined {
  const time = readableTime(at);
  return time !== undefined && time <= nowMs ? time : undefined;
}

/**
 * The answers this record counts, as attempt events, for readers that work
 * from events (the next-step engine): records with their own ID, answers with
 * a readable time that is not after `now`, oldest first by time, numbered and
 * ordered exactly as the record numbers and orders its answers, with each
 * answer's time read as the record reads it (`countedAnswerSeconds`). Stored
 * attempts are not changed.
 */
export function countedAttemptEvents(questions: readonly QuestionRecord[], now: Date): AttemptEvent[] {
  const nowMs = now.getTime();
  const exposures = new Map<AttemptEvent["questionId"], number>();
  // Record by record, as the record reads them, so answers given at the same instant keep the record's order.
  return questionsWithOwnId(questions).flatMap(question => attemptEvents([question]))
    .flatMap(event => {
      const time = countedTime(event.at, nowMs);
      return time !== undefined ? [{ event, time }] : [];
    })
    .sort((left, right) => left.time - right.time)
    // Exposures count only the answers kept, in time order, so a later-dated or unreadable answer never shifts the first.
    .map(({ event }) => {
      const exposure = (exposures.get(event.questionId) ?? 0) + 1;
      exposures.set(event.questionId, exposure);
      return { ...event, exposure, seconds: countedAnswerSeconds(event.seconds) };
    });
}

export function buildStudyRecord(
  questions: readonly QuestionRecord[],
  now: Date = new Date(),
  sets: readonly Pick<QuestionSet, "id" | "title" | "scope">[] = [],
): StudyRecord {
  const nowMs = now.getTime();
  const setsById = new Map(sets.map(set => [set.id, set]));
  const readyIds = new Set(uniquePracticeQuestions(questions).map(question => question.id));
  const identified = questionsWithOwnId(questions);
  const unidentified = questions.length - identified.length;

  const studyQuestions: StudyQuestion[] = [];
  let future = 0;
  for (const question of identified) {
    const answers: StudyAnswer[] = [];
    for (const event of attemptEvents([question])) {
      const at = readableTime(event.at);
      if (at === undefined) continue;
      if (at > nowMs) { future += 1; continue; }
      const seconds = countedAnswerSeconds(event.seconds);
      answers.push({
        questionId: question.id, at, day: isoDate(new Date(at)), exposure: 0,
        ...(event.correct === undefined ? {} : { correct: event.correct }),
        ...(event.certainty ? { certainty: event.certainty } : {}),
        ...(seconds ? { seconds } : {}),
      });
    }
    // Exposure counts only answers given by now, so a future-dated answer never shifts the first.
    answers.sort((left, right) => left.at - right.at).forEach((answer, index) => { answer.exposure = index + 1; });
    const set = question.setId ? setsById.get(question.setId) : undefined;
    const dueAt = question.reviewDueAt ? Date.parse(question.reviewDueAt) : Number.NaN;
    const source = sourceLabel(question, set?.title);
    studyQuestions.push({
      id: question.id,
      question,
      ready: readyIds.has(question.id) && !question.needsReview,
      module: trimmed(questionScope(question, setsById).module) ?? UNFILED_GROUP,
      ...(trimmed(question.system) ? { system: trimmed(question.system) } : {}),
      ...(trimmed(question.topic) ? { topic: trimmed(question.topic) } : {}),
      ...(source ? { source } : {}),
      ...(Number.isFinite(dueAt) ? { dueAt } : {}),
      marked: Boolean(question.marked),
      answers,
    });
  }
  const ready = studyQuestions.filter(entry => entry.ready);
  return {
    now: nowMs,
    questions: studyQuestions,
    ready,
    byId: new Map(studyQuestions.map(entry => [entry.id, entry])),
    answers: studyQuestions.flatMap(entry => entry.answers).sort((left, right) => left.at - right.at),
    held: studyQuestions.length - ready.length,
    unidentified,
    future,
  };
}

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

export type StudyPeriodKind = "today" | "week" | "month" | "all";

export const STUDY_PERIODS: ReadonlyArray<{ kind: StudyPeriodKind; label: string; short: string }> = [
  { kind: "today", label: "Today", short: "Today" },
  { kind: "week", label: "Last 7 days", short: "7 days" },
  { kind: "month", label: "Last 30 days", short: "30 days" },
  { kind: "all", label: "All time", short: "All" },
];

export interface StudyWindow { start: number; end: number; label: string }

export interface StudyPeriod {
  kind: StudyPeriodKind;
  label: string;
  /** Inclusive start; absent for all time. */
  start?: number;
  /** Exclusive end: just after `now`. */
  end: number;
  /** The same number of calendar days just before, for comparison. */
  previous?: StudyWindow;
  /** Local calendar days covered, oldest first; absent for all time. */
  days?: string[];
}

const PERIOD_DAYS: Record<Exclude<StudyPeriodKind, "all">, number> = { today: 1, week: 7, month: 30 };

/** Local midnight `back` calendar days before `now`'s date. */
function localMidnight(now: Date, back: number): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime();
}

export function studyPeriod(kind: StudyPeriodKind, now: Date = new Date()): StudyPeriod {
  const end = now.getTime() + 1;
  const label = STUDY_PERIODS.find(period => period.kind === kind)?.label ?? kind;
  if (kind === "all") return { kind, label, end };
  const span = PERIOD_DAYS[kind];
  const start = localMidnight(now, span - 1);
  return {
    kind, label, start, end,
    previous: { start: localMidnight(now, 2 * span - 1), end: start, label: kind === "today" ? "yesterday" : `the ${span} days before` },
    days: Array.from({ length: span }, (_, index) => isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (span - 1 - index), 12))),
  };
}

const within = (at: number, window: { start?: number; end: number }) => (window.start === undefined || at >= window.start) && at < window.end;

// ---------------------------------------------------------------------------
// Summary of a period
// ---------------------------------------------------------------------------

export interface StudyTally { scored: number; correct: number; accuracy?: number }

const tallyOf = (answers: readonly StudyAnswer[]): StudyTally => {
  const scored = answers.filter(answer => answer.correct !== undefined);
  const correct = scored.filter(answer => answer.correct).length;
  return { scored: scored.length, correct, ...(scored.length ? { accuracy: correct / scored.length } : {}) };
};

/** One local day: every answer, repeats included, and the scored answers to practice-ready questions. */
export interface StudyDay extends StudyTally { day: string; answers: number }

function tallyDay(record: StudyRecord, answers: readonly StudyAnswer[], day: string): StudyDay {
  const onDay = answers.filter(answer => answer.day === day);
  return { day, answers: onDay.length, ...tallyOf(onDay.filter(answer => record.byId.get(answer.questionId)?.ready)) };
}

/** One local day exactly as the Study report reads it, for screens that show a single day. */
export function studyDay(record: StudyRecord, day: string): StudyDay {
  return tallyDay(record, record.answers, day);
}

export interface PeriodSummary {
  period: StudyPeriod;
  /** Every answer in the period, repeats included. */
  answers: number;
  /** Questions answered in the period, each once. */
  distinct: number;
  /** Questions answered for the first time ever in the period. */
  firstAnswers: number;
  /** Every scored answer to a practice-ready question in the period. */
  overall: StudyTally;
  /** First answers to practice-ready questions in the period: repeats cannot raise it. */
  firstTry: StudyTally;
  /** The same reading for the comparison window. */
  previous?: { answers: number; overall: StudyTally; firstTry: StudyTally };
  /** Median seconds per timed answer. */
  medianSeconds?: number;
  minutes: number;
  activeDays: number;
  /** How often the learner was right by how sure they said they were. */
  certainty: Array<{ certainty: AnswerCertainty } & StudyTally>;
  /** Answers per local day, oldest first; absent for all time. */
  byDay?: StudyDay[];
  /** Practice-ready questions, and how many have ever been answered by now. */
  ready: number;
  covered: number;
  lastAnswerAt?: number;
}

export function summarizePeriod(record: StudyRecord, period: StudyPeriod): PeriodSummary {
  const inPeriod = record.answers.filter(answer => within(answer.at, period));
  const scoredReady = (answers: readonly StudyAnswer[]) => answers.filter(answer => record.byId.get(answer.questionId)?.ready);
  const timed = inPeriod.flatMap(answer => answer.seconds ? [answer.seconds] : []);
  const medianSeconds = median(timed);
  const previousAnswers = period.previous ? record.answers.filter(answer => within(answer.at, period.previous!)) : undefined;
  const certainty = (["sure", "unsure", "guess"] as const).flatMap(level => {
    const tally = tallyOf(scoredReady(inPeriod).filter(answer => answer.certainty === level));
    return tally.scored ? [{ certainty: level, ...tally }] : [];
  });
  const byDay = period.days?.map(day => tallyDay(record, inPeriod, day));
  return {
    period,
    answers: inPeriod.length,
    distinct: new Set(inPeriod.map(answer => answer.questionId)).size,
    firstAnswers: inPeriod.filter(answer => answer.exposure === 1).length,
    overall: tallyOf(scoredReady(inPeriod)),
    firstTry: tallyOf(scoredReady(inPeriod).filter(answer => answer.exposure === 1)),
    ...(previousAnswers ? { previous: {
      answers: previousAnswers.length,
      overall: tallyOf(scoredReady(previousAnswers)),
      firstTry: tallyOf(scoredReady(previousAnswers).filter(answer => answer.exposure === 1)),
    } } : {}),
    ...(medianSeconds === undefined ? {} : { medianSeconds: Math.round(medianSeconds) }),
    minutes: Math.round(timed.reduce((sum, seconds) => sum + seconds, 0) / 60),
    activeDays: new Set(inPeriod.map(answer => answer.day)).size,
    certainty,
    ...(byDay ? { byDay } : {}),
    ready: record.ready.length,
    covered: record.ready.filter(entry => entry.answers.length > 0).length,
    ...(record.answers.length ? { lastAnswerAt: record.answers[record.answers.length - 1].at } : {}),
  };
}

// ---------------------------------------------------------------------------
// Groups: where the learner is weakest
// ---------------------------------------------------------------------------

export type StudyGroupBy = "module" | "system" | "topic" | "source";

export const STUDY_GROUPINGS: ReadonlyArray<{ by: StudyGroupBy; label: string }> = [
  { by: "module", label: "Module" },
  { by: "system", label: "System" },
  { by: "topic", label: "Topic" },
  { by: "source", label: "Source" },
];

export interface StudyGroupRow {
  key: string;
  label: string;
  ready: number;
  /** Ready questions answered at least once by now. */
  covered: number;
  /** Each question's first scored answer within the period. */
  period: StudyTally;
  /** Wilson 95% lower bound of `period.accuracy`; only with enough answers. */
  lowerBound?: number;
  /** Latest answer wrong, by now. */
  missed: number;
  /** Spaced review due now. */
  due: number;
  /** Up to one block, each question once: missed (newest first), then due (oldest first), then unseen. */
  practiceIds: ID[];
}

/** Wilson score interval lower bound at 95%: a fair way to rank small samples. */
export function wilsonLowerBound(successes: number, total: number, z = 1.96): number {
  if (total <= 0) return 0;
  const p = successes / total;
  const z2 = z * z;
  const centre = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return Math.max(0, (centre - margin) / (1 + z2 / total));
}

const latestScored = (entry: StudyQuestion): StudyAnswer | undefined =>
  [...entry.answers].reverse().find(answer => answer.correct !== undefined);

function groupValue(entry: StudyQuestion, by: StudyGroupBy): string | undefined {
  return by === "module" ? entry.module : entry[by];
}

/** Practice-ready questions grouped by `by`, weakest ranked group first. Ungrouped questions are left out. */
export function groupPerformance(record: StudyRecord, period: StudyPeriod, by: StudyGroupBy): StudyGroupRow[] {
  const groups = new Map<string, { label: string; entries: StudyQuestion[] }>();
  for (const entry of record.ready) {
    const label = groupValue(entry, by);
    if (!label) continue;
    const key = label.toLocaleLowerCase();
    const group = groups.get(key) ?? { label, entries: [] };
    group.entries.push(entry);
    groups.set(key, group);
  }
  const rows = [...groups.entries()].map(([key, { label, entries }]): StudyGroupRow => {
    const firstInPeriod = entries.flatMap(entry => {
      const answer = entry.answers.find(candidate => candidate.correct !== undefined && within(candidate.at, period));
      return answer ? [answer] : [];
    });
    const tally = tallyOf(firstInPeriod);
    const missed = entries.filter(entry => latestScored(entry)?.correct === false)
      .sort((left, right) => latestScored(right)!.at - latestScored(left)!.at);
    const due = entries.filter(entry => entry.dueAt !== undefined && entry.dueAt <= record.now && latestScored(entry)?.correct !== false)
      .sort((left, right) => left.dueAt! - right.dueAt!);
    const unseen = entries.filter(entry => !entry.answers.length && !(entry.dueAt !== undefined && entry.dueAt <= record.now));
    return {
      key, label,
      ready: entries.length,
      covered: entries.filter(entry => entry.answers.length > 0).length,
      period: tally,
      ...(tally.scored >= STUDY_MIN_RANKED ? { lowerBound: wilsonLowerBound(tally.correct, tally.scored) } : {}),
      missed: missed.length,
      due: due.length,
      practiceIds: [...missed, ...due, ...unseen].slice(0, STUDY_BLOCK_LIMIT).map(entry => entry.id),
    };
  });
  return rows.sort((left, right) => {
    const ranked = Number(right.lowerBound !== undefined) - Number(left.lowerBound !== undefined);
    if (ranked) return ranked;
    if (left.lowerBound !== undefined && right.lowerBound !== undefined && left.lowerBound !== right.lowerBound) return left.lowerBound - right.lowerBound;
    return right.period.scored - left.period.scored || right.ready - left.ready || left.label.localeCompare(right.label);
  });
}

// ---------------------------------------------------------------------------
// What to revisit now
// ---------------------------------------------------------------------------

export type RevisitReason = "sure-wrong" | "missed" | "due" | "shaky" | "flagged";

export const REVISIT_REASONS: ReadonlyArray<{ reason: RevisitReason; label: string; note: string }> = [
  { reason: "sure-wrong", label: "Sure but wrong", note: "You said you were sure and the answer was wrong. These misconceptions come back unless you meet them again." },
  { reason: "missed", label: "Missed", note: "Your latest answer was wrong." },
  { reason: "due", label: "Due for review", note: "Their spaced review is due." },
  { reason: "shaky", label: "Right but unsure", note: "Right, but you guessed or were not sure." },
  { reason: "flagged", label: "Flagged", note: "You flagged these for another look." },
];

export interface RevisitItem { id: ID; reason: RevisitReason; module: string; at?: number }

export interface RevisitQueue {
  /** Each practice-ready question once, under its most pressing reason, most pressing first. */
  items: RevisitItem[];
  counts: Record<RevisitReason, number>;
}

export function revisitQueue(record: StudyRecord): RevisitQueue {
  const buckets: Record<RevisitReason, RevisitItem[]> = { "sure-wrong": [], missed: [], due: [], shaky: [], flagged: [] };
  for (const entry of record.ready) {
    const latest = latestScored(entry);
    const item = (reason: RevisitReason, at?: number) => buckets[reason].push({ id: entry.id, reason, module: entry.module, ...(at === undefined ? {} : { at }) });
    if (latest?.correct === false) item(latest.certainty === "sure" ? "sure-wrong" : "missed", latest.at);
    else if (entry.dueAt !== undefined && entry.dueAt <= record.now) item("due", entry.dueAt);
    else if (latest?.correct && (latest.certainty === "guess" || latest.certainty === "unsure")) item("shaky", latest.at);
    else if (entry.marked) item("flagged");
  }
  const newest = (left: RevisitItem, right: RevisitItem) => (right.at ?? 0) - (left.at ?? 0) || left.id.localeCompare(right.id);
  buckets["sure-wrong"].sort(newest);
  buckets.missed.sort(newest);
  buckets.due.sort((left, right) => (left.at ?? 0) - (right.at ?? 0) || left.id.localeCompare(right.id));
  buckets.shaky.sort(newest);
  buckets.flagged.sort((left, right) => left.id.localeCompare(right.id));
  return {
    items: REVISIT_REASONS.flatMap(({ reason }) => buckets[reason]),
    counts: Object.fromEntries(REVISIT_REASONS.map(({ reason }) => [reason, buckets[reason].length])) as Record<RevisitReason, number>,
  };
}

/** Up to one block of revisit questions, most pressing first; one reason only when given. */
export function revisitBlock(queue: RevisitQueue, reason?: RevisitReason): ID[] {
  return queue.items.filter(item => !reason || item.reason === reason).slice(0, STUDY_BLOCK_LIMIT).map(item => item.id);
}
