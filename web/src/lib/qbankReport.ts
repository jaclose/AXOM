// ===========================================================================
// What the question bank says about the learner: how much of each module is
// ready, covered and answered correctly, what is due, how fast the unseen
// questions are being worked through, and the block most worth doing next.
//
// Pure and read-only; nothing here is stored. Only practice-ready questions
// count toward coverage and accuracy, and a question held for review is
// counted once as waiting. Accuracy is each question's FIRST answer, so
// drilling the same question again cannot raise it. A module with only a few
// answers is shown, but never ranked as weak or strong.
//
// Everything is as of `now`: an answer dated later (a wrong clock or an
// imported record) stays in the question's history but is not counted until
// its time comes. The 14 bars are local calendar days; the 7, 14, 28 and
// 30 day figures are rolling windows of 24-hour days.
// ===========================================================================
import { isoDate } from "./scoring";
import { questionPracticeReadiness } from "./questionFilters";
import type { AnswerCertainty, QuestionAttempt, QuestionRecord } from "./questions";

/** Fewer first answers than this and a module is not ranked. */
export const QBANK_MIN_RANKED_ANSWERS = 5;
/** The block size the report suggests. */
export const QBANK_BLOCK_SIZE = 20;
const DAY = 86_400_000;
const UNFILED = "Unfiled";

const answered = (attempt: QuestionAttempt) => attempt.status === "correct" || attempt.status === "incorrect" || attempt.status === "guessed";
const correct = (attempt: QuestionAttempt) => attempt.status === "correct";

export interface QbankTally { answered: number; correct: number }

export interface QbankModuleRow {
  module: string;
  /** Practice-ready questions. */
  ready: number;
  /** Questions in this module waiting for an answer or source review. */
  held: number;
  /** Ready questions answered at least once. */
  seen: number;
  unseen: number;
  /** Each ready question's first answer. */
  first: QbankTally;
  /** First-answer accuracy, 0–1, when there is at least one first answer. */
  accuracy?: number;
  /** Wilson 95% lower bound of first-answer accuracy; only when ranked. */
  lowerBound?: number;
  /** Every answer in the last 14 days, and in the 14 days before. */
  recent: QbankTally;
  previous: QbankTally;
  /** Spaced review due now. */
  due: number;
  /** Ready questions whose latest answer was wrong. */
  missed: number;
  /** Each ready question counted once for the next block: missed, else due, else unseen. */
  queue: { missed: number; due: number; unseen: number };
  lastPracticedAt?: string;
}

export interface QbankDay { dayKey: string; answered: number; correct: number; minutes: number }

export interface QbankNextBlock {
  module: string;
  /** What the block holds, each question once: missed first, then due, then unseen. */
  missed: number;
  due: number;
  unseen: number;
  /** missed + due + unseen, never more than one block. */
  size: number;
  reason: string;
}

export interface QbankReport {
  ready: number;
  held: number;
  seen: number;
  unseen: number;
  due: number;
  missed: number;
  first: QbankTally;
  accuracy?: number;
  /** Answers dated later than `now`: kept, but not counted anywhere yet. */
  futureAnswers: number;
  /** Answers given, including repeats. */
  answeredLast7: number;
  answeredLast30: number;
  activeDaysLast7: number;
  minutesLast7: number;
  /** New questions answered per day over the last 7 days. */
  pacePerDay: number;
  /** Days to answer every unseen ready question at that pace. */
  daysToCover?: number;
  /** Accuracy by how sure the learner said they were before checking. */
  calibration: Array<{ certainty: AnswerCertainty } & QbankTally>;
  /** Ranked weakest first, then the rest by size. */
  modules: QbankModuleRow[];
  /** The last 14 calendar days, oldest first. */
  days: QbankDay[];
  next?: QbankNextBlock;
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

/** Answers with a readable time no later than `nowMs`, oldest first. */
function attemptsAsOf(question: QuestionRecord, nowMs: number): QuestionAttempt[] {
  return (question.attempts ?? []).filter(attempt => {
    const time = Date.parse(attempt.at);
    return answered(attempt) && Number.isFinite(time) && time <= nowMs;
  }).sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
}

/**
 * The last `count` local calendar days ending on `now`'s date, oldest first.
 * It steps the calendar date at local noon instead of subtracting 24 hours,
 * so a daylight saving change never skips or repeats a day.
 */
export function lastCalendarDays(now: Date, count: number): string[] {
  return Array.from({ length: count }, (_, index) =>
    isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (count - 1 - index), 12)));
}

/**
 * Build the report from the learner's questions. `now` decides what is due
 * and which days are recent; days are local calendar days.
 */
export function buildQbankReport(questions: readonly QuestionRecord[], now: Date = new Date()): QbankReport {
  const nowMs = now.getTime();
  const rows = new Map<string, QbankModuleRow>();
  const row = (module: string): QbankModuleRow => {
    let entry = rows.get(module);
    if (!entry) {
      entry = { module, ready: 0, held: 0, seen: 0, unseen: 0, first: { answered: 0, correct: 0 }, recent: { answered: 0, correct: 0 }, previous: { answered: 0, correct: 0 }, due: 0, missed: 0, queue: { missed: 0, due: 0, unseen: 0 } };
      rows.set(module, entry);
    }
    return entry;
  };
  const dayKeys = lastCalendarDays(now, 14);
  const days = new Map<string, QbankDay>(dayKeys.map(dayKey => [dayKey, { dayKey, answered: 0, correct: 0, minutes: 0 }]));
  const calibration = new Map<AnswerCertainty, QbankTally>();
  const activeDays = new Set<string>();
  let answeredLast7 = 0, answeredLast30 = 0, secondsLast7 = 0, newLast7 = 0, futureAnswers = 0;

  for (const question of questions) {
    const module = question.module?.trim() || UNFILED;
    const entry = row(module);
    if (questionPracticeReadiness(question) !== "ready" || question.needsReview) {
      entry.held += 1;
      continue;
    }
    entry.ready += 1;
    futureAnswers += (question.attempts ?? []).filter(attempt => answered(attempt) && Date.parse(attempt.at) > nowMs).length;
    const dueAt = question.reviewDueAt ? Date.parse(question.reviewDueAt) : Number.NaN;
    const due = Number.isFinite(dueAt) && dueAt <= nowMs;
    if (due) entry.due += 1;
    const attempts = attemptsAsOf(question, nowMs);
    if (!attempts.length) {
      entry.unseen += 1;
      if (due) entry.queue.due += 1; else entry.queue.unseen += 1;
      continue;
    }
    entry.seen += 1;
    const [first] = attempts;
    const latest = attempts[attempts.length - 1];
    entry.first.answered += 1;
    if (correct(first)) entry.first.correct += 1;
    if (!correct(latest)) { entry.missed += 1; entry.queue.missed += 1; }
    else if (due) entry.queue.due += 1;
    if (!entry.lastPracticedAt || latest.at > entry.lastPracticedAt) entry.lastPracticedAt = latest.at;
    const firstAge = nowMs - Date.parse(first.at);
    if (firstAge >= 0 && firstAge < 7 * DAY) newLast7 += 1;
    for (const attempt of attempts) {
      const age = nowMs - Date.parse(attempt.at);
      if (age < 14 * DAY) { entry.recent.answered += 1; if (correct(attempt)) entry.recent.correct += 1; }
      else if (age < 28 * DAY) { entry.previous.answered += 1; if (correct(attempt)) entry.previous.correct += 1; }
      if (age < 30 * DAY) answeredLast30 += 1;
      if (age < 7 * DAY) {
        answeredLast7 += 1;
        secondsLast7 += Math.max(0, Math.min(attempt.timeSpentSeconds ?? 0, 60 * 60));
        activeDays.add(isoDate(new Date(attempt.at)));
      }
      const day = days.get(isoDate(new Date(attempt.at)));
      if (day) {
        day.answered += 1;
        if (correct(attempt)) day.correct += 1;
        day.minutes += Math.max(0, Math.min(attempt.timeSpentSeconds ?? 0, 60 * 60)) / 60;
      }
      if (attempt.certainty) {
        const tally = calibration.get(attempt.certainty) ?? { answered: 0, correct: 0 };
        tally.answered += 1;
        if (correct(attempt)) tally.correct += 1;
        calibration.set(attempt.certainty, tally);
      }
    }
  }

  const modules = [...rows.values()].map(entry => {
    if (entry.first.answered) entry.accuracy = entry.first.correct / entry.first.answered;
    if (entry.first.answered >= QBANK_MIN_RANKED_ANSWERS) entry.lowerBound = wilsonLowerBound(entry.first.correct, entry.first.answered);
    return entry;
  }).sort((left, right) => {
    const ranked = Number(right.lowerBound !== undefined) - Number(left.lowerBound !== undefined);
    if (ranked) return ranked;
    if (left.lowerBound !== undefined && right.lowerBound !== undefined && left.lowerBound !== right.lowerBound) return left.lowerBound - right.lowerBound;
    return right.ready - left.ready || left.module.localeCompare(right.module);
  });

  const sum = (pick: (entry: QbankModuleRow) => number) => modules.reduce((total, entry) => total + pick(entry), 0);
  const first = { answered: sum(entry => entry.first.answered), correct: sum(entry => entry.first.correct) };
  const unseen = sum(entry => entry.unseen);
  const pacePerDay = newLast7 / 7;
  return {
    ready: sum(entry => entry.ready),
    held: sum(entry => entry.held),
    seen: sum(entry => entry.seen),
    unseen,
    due: sum(entry => entry.due),
    missed: sum(entry => entry.missed),
    first,
    ...(first.answered ? { accuracy: first.correct / first.answered } : {}),
    futureAnswers,
    answeredLast7,
    answeredLast30,
    activeDaysLast7: activeDays.size,
    minutesLast7: Math.round(secondsLast7 / 60),
    pacePerDay,
    ...(pacePerDay > 0 && unseen > 0 ? { daysToCover: Math.ceil(unseen / pacePerDay) } : {}),
    calibration: (["sure", "unsure", "guess"] as const).flatMap(certainty => {
      const tally = calibration.get(certainty);
      return tally ? [{ certainty, ...tally }] : [];
    }),
    modules,
    days: dayKeys.map(dayKey => {
      const day = days.get(dayKey)!;
      return { ...day, minutes: Math.round(day.minutes) };
    }),
    ...nextBlock(modules),
  };
}

/**
 * Missed and due questions in the weakest ranked module first; otherwise the
 * module with the most of them, then the one with the most unseen. Each
 * question counts once, and the block fills missed, then due, then unseen.
 */
function nextBlock(modules: readonly QbankModuleRow[]): { next?: QbankNextBlock } {
  const pending = (entry: QbankModuleRow) => entry.queue.missed + entry.queue.due;
  const work = (entry: QbankModuleRow) => pending(entry) + entry.queue.unseen;
  const weakest = modules.find(entry => entry.lowerBound !== undefined && pending(entry) > 0);
  const choice = weakest ?? [...modules].filter(entry => entry.ready > 0 && work(entry) > 0)
    .sort((left, right) => pending(right) - pending(left) || right.queue.unseen - left.queue.unseen)[0];
  if (!choice) return {};
  const missed = Math.min(QBANK_BLOCK_SIZE, choice.queue.missed);
  const due = Math.min(QBANK_BLOCK_SIZE - missed, choice.queue.due);
  const unseen = Math.min(QBANK_BLOCK_SIZE - missed - due, choice.queue.unseen);
  const accuracy = choice.accuracy === undefined ? "" : ` First-answer accuracy is ${Math.round(choice.accuracy * 100)}%.`;
  const waiting = pending(choice);
  const reason = weakest
    ? `Your weakest ranked module.${accuracy} Start with the ${waiting} ${waiting === 1 ? "question" : "questions"} you missed or that ${waiting === 1 ? "is" : "are"} due.`
    : waiting
      ? `It holds the most questions you missed or that are due for review.${accuracy}`
      : "It has the most questions you have not answered yet.";
  return { next: { module: choice.module, missed, due, unseen, size: missed + due + unseen, reason } };
}
