// ===========================================================================
// What the question bank says about the learner: how much of each module is
// ready, covered and answered correctly, what is due, how fast the unseen
// questions are being worked through, and the block most worth doing next.
//
// Pure and read-only; nothing here is stored. It reads the shared study record
// (`studyRecord.ts`): only practice-ready questions with their own ID count
// toward coverage and accuracy, a question held for review is counted once as
// waiting, and a right answer the learner guessed is still a right answer.
// Accuracy is each question's FIRST answer, so drilling the same question
// again cannot raise it. A module with only a few answers is shown, but never
// ranked as weak or strong.
//
// Everything is as of `now`: an answer dated later (a wrong clock or an
// imported record) stays in the question's history but is not counted until
// its time comes. The 14 bars are local calendar days; the 7, 14, 28 and
// 30 day figures are rolling windows of 24-hour days.
// ===========================================================================
import { isoDate } from "./scoring";
import { buildStudyRecord, wilsonLowerBound, type StudyAnswer, type StudyQuestion } from "./studyRecord";
import type { AnswerCertainty, QuestionRecord } from "./questions";
import type { QuestionSet } from "./library";
import type { ID } from "./types";

export { wilsonLowerBound };

/** Fewer first answers than this and a module is not ranked. */
export const QBANK_MIN_RANKED_ANSWERS = 5;
/** The block size the report suggests. */
export const QBANK_BLOCK_SIZE = 20;
const DAY = 86_400_000;

export interface QbankTally { answered: number; correct: number }

export interface QbankModuleRow {
  module: string;
  /** Practice-ready questions. */
  ready: number;
  /** Questions in this module waiting for an answer or source review. */
  held: number;
  /** Ready questions answered at least once. */
  /** Ready questions answered at least once by now, scored or not, as the study record counts them covered. */
  seen: number;
  unseen: number;
  /** Each ready question's first answer, when it could be scored. */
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
  /** The questions in block order, so a screen can start exactly this block. */
  ids: ID[];
  reason: string;
}

export interface QbankReport {
  ready: number;
  held: number;
  /** Records left out because their ID is blank or shared with another record. */
  unidentified: number;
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

/** Answers given by now that could be scored, oldest first. */
const scoredAnswers = (entry: StudyQuestion): StudyAnswer[] => entry.answers.filter(answer => answer.correct !== undefined);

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
 * and which days are recent; days are local calendar days. It reads the
 * shared study record, so it counts the same questions and answers as every
 * other screen.
 */
export function buildQbankReport(
  questions: readonly QuestionRecord[],
  now: Date = new Date(),
  sets: readonly Pick<QuestionSet, "id" | "title" | "scope">[] = [],
): QbankReport {
  const nowMs = now.getTime();
  const record = buildStudyRecord(questions, now, sets);
  const queues = new Map<string, BlockQueue>();
  const queue = (module: string): BlockQueue => {
    let entry = queues.get(module);
    if (!entry) { entry = { missed: [], due: [], unseen: [] }; queues.set(module, entry); }
    return entry;
  };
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
    const entry = record.byId.get(question.id);
    if (entry?.ready && entry.question === question) futureAnswers += (question.attempts ?? []).filter(attempt => Date.parse(attempt.at) > nowMs
      && (attempt.status === "correct" || attempt.status === "incorrect" || attempt.status === "guessed")).length;
  }

  for (const entry of record.questions) {
    const module = row(entry.module);
    if (!entry.ready) {
      module.held += 1;
      continue;
    }
    module.ready += 1;
    const due = entry.dueAt !== undefined && entry.dueAt <= nowMs;
    if (due) module.due += 1;
    const answers = scoredAnswers(entry);
    // Seen once answered at all, as the study record reads coverage: an answer that could not be scored still met the question.
    if (!entry.answers.length) {
      module.unseen += 1;
      if (due) { module.queue.due += 1; queue(entry.module).due.push({ id: entry.id, at: entry.dueAt! }); }
      else { module.queue.unseen += 1; queue(entry.module).unseen.push({ id: entry.id, at: 0 }); }
      continue;
    }
    module.seen += 1;
    // The first try is the first answer, as the study record and the analysis read it, and counts only when it
    // could be scored: a later answer is a repeat, so it never stands in for an unscored first one.
    const [first] = entry.answers;
    const latest = answers.at(-1);
    if (first.correct !== undefined) {
      module.first.answered += 1;
      if (first.correct) module.first.correct += 1;
    }
    if (latest && !latest.correct) { module.missed += 1; module.queue.missed += 1; queue(entry.module).missed.push({ id: entry.id, at: latest.at }); }
    else if (due) { module.queue.due += 1; queue(entry.module).due.push({ id: entry.id, at: entry.dueAt! }); }
    const latestAt = new Date(entry.answers[entry.answers.length - 1].at).toISOString();
    if (!module.lastPracticedAt || latestAt > module.lastPracticedAt) module.lastPracticedAt = latestAt;
    const firstAge = nowMs - first.at;
    if (firstAge >= 0 && firstAge < 7 * DAY) newLast7 += 1;
    for (const answer of answers) {
      const age = nowMs - answer.at;
      if (age < 14 * DAY) { module.recent.answered += 1; if (answer.correct) module.recent.correct += 1; }
      else if (age < 28 * DAY) { module.previous.answered += 1; if (answer.correct) module.previous.correct += 1; }
      if (age < 30 * DAY) answeredLast30 += 1;
      if (age < 7 * DAY) {
        answeredLast7 += 1;
        secondsLast7 += answer.seconds ?? 0;
        activeDays.add(answer.day);
      }
      const day = days.get(answer.day);
      if (day) {
        day.answered += 1;
        if (answer.correct) day.correct += 1;
        day.minutes += (answer.seconds ?? 0) / 60;
      }
      if (answer.certainty) {
        const tally = calibration.get(answer.certainty) ?? { answered: 0, correct: 0 };
        tally.answered += 1;
        if (answer.correct) tally.correct += 1;
        calibration.set(answer.certainty, tally);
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
    unidentified: record.unidentified,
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
    ...nextBlock(modules, queues),
  };
}

/** The questions behind a module's queue counts: missed newest first, due oldest first, unseen in import order. */
interface BlockQueue { missed: Array<{ id: ID; at: number }>; due: Array<{ id: ID; at: number }>; unseen: Array<{ id: ID; at: number }> }

/**
 * Missed and due questions in the weakest ranked module first; otherwise the
 * module with the most of them, then the one with the most unseen. Each
 * question counts once, and the block fills missed, then due, then unseen.
 */
function nextBlock(modules: readonly QbankModuleRow[], queues: ReadonlyMap<string, BlockQueue>): { next?: QbankNextBlock } {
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
  const held = queues.get(choice.module) ?? { missed: [], due: [], unseen: [] };
  const ids = [
    ...[...held.missed].sort((left, right) => right.at - left.at).slice(0, missed),
    ...[...held.due].sort((left, right) => left.at - right.at).slice(0, due),
    ...held.unseen.slice(0, unseen),
  ].map(item => item.id);
  return { next: { module: choice.module, missed, due, unseen, size: missed + due + unseen, ids, reason } };
}
