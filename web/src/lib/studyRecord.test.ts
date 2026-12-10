import { describe, expect, it } from "vitest";
import {
  buildStudyRecord, countedAnswerSeconds, countedAttemptEvents, groupPerformance, questionsWithOwnId, revisitBlock, revisitQueue, STUDY_BLOCK_LIMIT, studyDay,
  studyPeriod, summarizePeriod,
} from "./studyRecord";
import type { QuestionAttempt, QuestionRecord } from "./questions";

// Local wall-clock times, so the tests read the same in every time zone.
const NOW = new Date(2026, 11, 9, 15, 0, 0);
const at = (daysBack: number, hour = 10) => new Date(2026, 11, 9 - daysBack, hour, 0, 0).toISOString();
let counter = 0;
type Attempt = Partial<QuestionAttempt> & Pick<QuestionAttempt, "status" | "at">;
function question(attempts: Attempt[] = [], patch: Partial<QuestionRecord> = {}): QuestionRecord {
  counter += 1;
  return {
    id: `q-${counter}`, source: "manual", stem: "An invented stem", options: [{ key: "A", text: "x" }, { key: "B", text: "y" }],
    correctKey: "A", status: attempts.at(-1)?.status ?? "unseen", tags: [], attempts: attempts as QuestionAttempt[], module: "Cardio",
    createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z", ...patch,
  };
}

describe("study record", () => {
  it("separates ready, held and unidentified records and counts a guessed right answer as right", () => {
    const record = buildStudyRecord([
      question([{ status: "guessed", at: at(0), certainty: "guess" }]),
      question([{ status: "incorrect", at: at(0) }], { needsReview: true }),
      question([], { correctKey: undefined }),
      question([], { id: "same" }), question([], { id: "same" }), question([], { id: " " }),
    ], NOW);
    expect(record.ready).toHaveLength(1);
    expect(record.held).toBe(2);
    expect(record.unidentified).toBe(3);
    expect(record.ready[0].answers[0]).toMatchObject({ correct: true, certainty: "guess", exposure: 1 });
    // Volume still counts the held question's answer.
    expect(record.answers).toHaveLength(2);
  });

  it("keeps future answers out of every count and out of the exposure order", () => {
    const later = new Date(NOW.getTime() + 3_600_000).toISOString();
    const record = buildStudyRecord([question([{ status: "incorrect", at: later }, { status: "correct", at: at(1) }])], NOW);
    expect(record.future).toBe(1);
    expect(record.answers).toEqual([expect.objectContaining({ correct: true, exposure: 1 })]);
  });

  it("caps one answer at an hour and names the source from the bank, the set or the file", () => {
    const record = buildStudyRecord([
      question([{ status: "correct", at: at(0), timeSpentSeconds: 99_999 }], { bank: "Term 2 bank" }),
      question([], { setId: "set-1", module: undefined }),
      question([], { sourceFile: { name: "renal.pdf", type: "application/pdf", size: 1, addedAt: at(9) } }),
    ], NOW, [{ id: "set-1", title: "Renal block set", scope: { module: "Renal" } }]);
    expect(record.answers[0].seconds).toBe(3600);
    expect(record.questions.map(entry => entry.source)).toEqual(["Term 2 bank", "Renal block set", "renal.pdf"]);
    // A question with no module of its own inherits its set's module.
    expect(record.questions[1].module).toBe("Renal");
  });
});

describe("one reading for every screen", () => {
  it("reads answers only from records whose ID is their own and not blank", () => {
    const own = question([{ status: "correct", at: at(0) }]);
    const shared = [question([], { id: "same" }), question([], { id: "same" })];
    expect(questionsWithOwnId([own, ...shared, question([], { id: "" }), question([], { id: "  " })])).toEqual([own]);
  });

  it("gives readers that work from events exactly the answers the record counts, in the same order", () => {
    const later = new Date(NOW.getTime() + 3_600_000).toISOString();
    // Two answers an hour apart, the earlier written at +02:00: its text sorts later, its time does not.
    const noon = new Date(2026, 11, 9, 12, 0, 0);
    const plusTwo = new Date(noon.getTime() + 3_600_000).toISOString().replace("Z", "+02:00");
    const questions = [
      question([{ status: "incorrect", at: at(0, 9) }, { status: "correct", at: later }]),
      question([{ status: "correct", at: at(0, 8) }], { needsReview: true }),
      question([{ status: "incorrect", at: "not-a-date" }, { status: "correct", at: at(1) }]),
      question([{ status: "correct", at: at(0, 7) }], { id: "same" }),
      question([{ status: "incorrect", at: at(0, 7) }], { id: "same" }),
      question([{ status: "correct", at: at(0, 6) }], { id: " " }),
      question([{ status: "incorrect", at: plusTwo }]),
      question([{ status: "correct", at: noon.toISOString() }]),
    ];
    const record = buildStudyRecord(questions, NOW);
    // One counted answer each from the five records with their own ID; later-dated, unreadable, shared and blank are left out.
    expect(record.answers).toHaveLength(5);
    expect(countedAttemptEvents(questions, NOW).map(event => [event.questionId, Date.parse(event.at), event.correct, event.exposure]))
      .toEqual(record.answers.map(answer => [answer.questionId, answer.at, answer.correct, answer.exposure]));
  });

  it("numbers and orders each question's answers as the record does, whatever the text of their times", () => {
    const hour = 3_600_000;
    /** The same instant, written with another offset. */
    const writtenAt = (time: number, offsetHours: number) => {
      const sign = offsetHours < 0 ? "-" : "+";
      const size = String(Math.abs(offsetHours)).padStart(2, "0");
      return new Date(time + offsetHours * hour).toISOString().replace("Z", `${sign}${size}:00`);
    };
    const nine = new Date(2026, 11, 9, 9, 0, 0).getTime();
    // Text that sorts first but is later than now, or cannot be read at all.
    const futureFirst = writtenAt(NOW.getTime() + 2 * hour, -12);
    const records = [
      // The earlier answer is written at +02:00, so its text sorts after the later one.
      question([{ status: "correct", at: writtenAt(nine, 2) }, { status: "incorrect", at: new Date(nine + hour / 2).toISOString() }]),
      question([{ status: "correct", at: futureFirst }, { status: "incorrect", at: "0000-not-a-date" }, { status: "incorrect", at: at(0, 9) }, { status: "correct", at: at(0, 11) }]),
      // A flag without an answer is no exposure; a flag with one is.
      question([{ status: "flagged", at: at(0, 8) }, { status: "flagged", answerKey: "B", at: at(0, 9) }, { status: "correct", at: at(0, 10) }]),
    ];
    // Two records answered at the same instant, the first written at +02:00 so its text sorts after the second's.
    const tieA = question([{ status: "incorrect", at: writtenAt(nine, 2) }, { status: "correct", at: at(0, 12) }]);
    const tieB = question([{ status: "correct", at: new Date(nine).toISOString() }, { status: "correct", at: at(0, 12) }]);
    for (const questions of [[...records, tieA, tieB], [tieB, tieA, ...[...records].reverse()]]) {
      const record = buildStudyRecord(questions, NOW);
      const events = countedAttemptEvents(questions, NOW);
      expect(events.map(event => [event.questionId, Date.parse(event.at), event.exposure]))
        .toEqual(record.answers.map(answer => [answer.questionId, answer.at, answer.exposure]));
      expect(new Set(record.answers.map(answer => answer.exposure))).toEqual(new Set([1, 2]));
    }
  });

  it("reads every answer's time one way for Reports and the next step, and leaves stored times as they were", () => {
    const stray: unknown[] = [60, 0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -60, "90", true, null, undefined, 99_999, 3600, 30.5];
    const questions = stray.map((seconds, index) => question([{ status: index % 2 ? "correct" : "incorrect", at: at(0, 8), timeSpentSeconds: seconds as number }]));
    // A held question's answer counts for time too; a later-dated answer, a shared ID and a blank ID count for nothing.
    questions.push(
      question([{ status: "incorrect", at: at(0, 9), timeSpentSeconds: 45 }], { needsReview: true }),
      question([{ status: "correct", at: new Date(NOW.getTime() + 3_600_000).toISOString(), timeSpentSeconds: 50 }]),
      question([{ status: "correct", at: at(0, 9), timeSpentSeconds: 55 }], { id: "shared" }),
      question([{ status: "correct", at: at(0, 9), timeSpentSeconds: 55 }], { id: "shared" }),
      question([{ status: "correct", at: at(0, 9), timeSpentSeconds: 65 }], { id: " " }),
    );
    const before = structuredClone(questions);
    const record = buildStudyRecord(questions, NOW);
    const events = countedAttemptEvents(questions, NOW);
    // A finite number of seconds above zero, at most an hour; anything else is no time.
    const expected = [60, ...Array<undefined>(9).fill(undefined), 3600, 3600, 30.5, 45];
    expect(record.answers.map(answer => answer.seconds)).toEqual(expected);
    expect(events.map(event => event.seconds)).toEqual(expected);
    expect(countedAnswerSeconds(Number.MIN_VALUE)).toBe(Number.MIN_VALUE);
    // Every answer still counts, scored and numbered as before, and nothing stored changed.
    expect(events.map(event => [event.questionId, event.correct, event.exposure]))
      .toEqual(record.answers.map(answer => [answer.questionId, answer.correct, answer.exposure]));
    expect(record.answers).toHaveLength(14);
    expect(questions).toEqual(before);
  });

  it("reads one day exactly as the period summary does", () => {
    const record = buildStudyRecord([
      question([{ status: "correct", at: at(0, 9) }, { status: "incorrect", at: at(0, 11) }]),
      question([{ status: "incorrect", at: at(0, 10) }], { needsReview: true }),
      question([{ status: "correct", at: at(1) }]),
    ], NOW);
    const today = summarizePeriod(record, studyPeriod("today", NOW));
    const day = studyDay(record, today.period.days![0]);
    expect(day).toEqual(today.byDay![0]);
    expect(day).toMatchObject({ answers: today.answers, scored: today.overall.scored, correct: today.overall.correct });
    expect(day).toMatchObject({ answers: 3, scored: 2, correct: 1, accuracy: 0.5 });
  });
});

describe("study periods", () => {
  it("covers whole local calendar days and compares with the same span just before", () => {
    const today = studyPeriod("today", NOW);
    expect(today.start).toBe(new Date(2026, 11, 9).getTime());
    expect(today.previous).toMatchObject({ start: new Date(2026, 11, 8).getTime(), end: new Date(2026, 11, 9).getTime(), label: "yesterday" });
    const week = studyPeriod("week", NOW);
    expect(week.days).toHaveLength(7);
    expect(week.days?.[0]).toBe("2026-12-03");
    expect(week.days?.[6]).toBe("2026-12-09");
    expect(week.previous?.start).toBe(new Date(2026, 10, 26).getTime());
    expect(studyPeriod("month", NOW).days).toHaveLength(30);
    expect(studyPeriod("all", NOW)).toMatchObject({ kind: "all", label: "All time" });
    expect(studyPeriod("all", NOW).previous).toBeUndefined();
  });
});

describe("period summary", () => {
  it("counts repeats as answers but scores first tries apart, so drilling cannot raise them", () => {
    const record = buildStudyRecord([
      question([{ status: "incorrect", at: at(0, 9), timeSpentSeconds: 60 }, { status: "correct", at: at(0, 10), timeSpentSeconds: 30 }, { status: "correct", at: at(0, 11), timeSpentSeconds: 30 }]),
      question([{ status: "correct", at: at(0, 9), certainty: "sure", timeSpentSeconds: 90 }]),
      question([{ status: "incorrect", at: at(3), certainty: "sure" }, { status: "correct", at: at(0, 12) }]),
      question([{ status: "correct", at: at(1) }]),
    ], NOW);
    const summary = summarizePeriod(record, studyPeriod("today", NOW));
    expect(summary).toMatchObject({ answers: 5, distinct: 3, firstAnswers: 2, activeDays: 1, medianSeconds: 45, minutes: 4 });
    expect(summary.overall).toMatchObject({ scored: 5, correct: 4 });
    expect(summary.firstTry).toMatchObject({ scored: 2, correct: 1, accuracy: 0.5 });
    expect(summary.previous).toMatchObject({ answers: 1, overall: { scored: 1, correct: 1 } });
    expect(summary.certainty).toEqual([{ certainty: "sure", scored: 1, correct: 1, accuracy: 1 }]);
    expect(summary).toMatchObject({ ready: 4, covered: 4 });
    expect(summarizePeriod(record, studyPeriod("week", NOW)).byDay?.map(day => day.answers)).toEqual([0, 0, 0, 1, 0, 1, 5]);
  });

  it("is honest when nothing was answered in the period", () => {
    const record = buildStudyRecord([question([{ status: "correct", at: at(10) }])], NOW);
    const summary = summarizePeriod(record, studyPeriod("today", NOW));
    expect(summary).toMatchObject({ answers: 0, distinct: 0, minutes: 0, activeDays: 0 });
    expect(summary.overall.accuracy).toBeUndefined();
    expect(summary.medianSeconds).toBeUndefined();
    expect(summary.lastAnswerAt).toBe(Date.parse(at(10)));
  });
});

describe("weak areas", () => {
  it("ranks only groups with enough answers, weakest first, and leaves ungrouped questions out", () => {
    const answered = (right: boolean, extra: Partial<QuestionRecord>) => question([{ status: right ? "correct" : "incorrect", at: at(1) }], extra);
    const record = buildStudyRecord([
      ...[true, true, true, true, false].map(right => answered(right, { system: "Renal" })),
      ...[true, false, false, false, false].map(right => answered(right, { system: "Cardiac" })),
      answered(false, { system: "Endocrine" }),
      answered(false, {}),
    ], NOW);
    const rows = groupPerformance(record, studyPeriod("week", NOW), "system");
    expect(rows.map(row => row.label)).toEqual(["Cardiac", "Renal", "Endocrine"]);
    expect(rows[0].lowerBound).toBeLessThan(rows[1].lowerBound!);
    expect(rows[2].lowerBound).toBeUndefined();
    expect(rows[0]).toMatchObject({ ready: 5, covered: 5, missed: 4, period: { scored: 5, correct: 1 } });
  });

  it("scores each question's first answer within the period and fills one block: missed, then due, then unseen", () => {
    const missedOld = question([{ status: "incorrect", at: at(5) }]);
    const missedNew = question([{ status: "incorrect", at: at(1) }]);
    const due = question([{ status: "correct", at: at(20) }], { reviewDueAt: at(1) });
    const unseen = Array.from({ length: 25 }, () => question());
    const drilled = question([{ status: "incorrect", at: at(2) }, { status: "correct", at: at(1) }, { status: "correct", at: at(0) }]);
    const record = buildStudyRecord([missedOld, missedNew, due, ...unseen, drilled], NOW);
    const [row] = groupPerformance(record, studyPeriod("week", NOW), "module");
    expect(row.period).toMatchObject({ scored: 3, correct: 0 });
    expect(row.practiceIds).toHaveLength(STUDY_BLOCK_LIMIT);
    expect(row.practiceIds.slice(0, 3)).toEqual([missedNew.id, missedOld.id, due.id]);
  });
});

describe("revisit queue", () => {
  it("lists each question once under its most pressing reason", () => {
    const sureWrong = question([{ status: "incorrect", at: at(1), certainty: "sure" }], { marked: true });
    const missed = question([{ status: "incorrect", at: at(2) }], { reviewDueAt: at(3) });
    const due = question([{ status: "correct", at: at(9) }], { reviewDueAt: at(1) });
    const shaky = question([{ status: "guessed", at: at(1) }]);
    const flagged = question([], { marked: true });
    const fine = question([{ status: "correct", at: at(1), certainty: "sure" }]);
    const held = question([{ status: "incorrect", at: at(1) }], { needsReview: true });
    const queue = revisitQueue(buildStudyRecord([fine, flagged, shaky, due, missed, sureWrong, held], NOW));
    expect(queue.items.map(item => [item.id, item.reason])).toEqual([
      [sureWrong.id, "sure-wrong"], [missed.id, "missed"], [due.id, "due"], [shaky.id, "shaky"], [flagged.id, "flagged"],
    ]);
    expect(queue.counts).toEqual({ "sure-wrong": 1, missed: 1, due: 1, shaky: 1, flagged: 1 });
    expect(revisitBlock(queue, "due")).toEqual([due.id]);
  });

  it("never offers more than one block", () => {
    const queue = revisitQueue(buildStudyRecord(Array.from({ length: 30 }, (_, index) => question([{ status: "incorrect", at: at(1, index % 20) }])), NOW));
    expect(queue.counts.missed).toBe(30);
    expect(revisitBlock(queue)).toHaveLength(STUDY_BLOCK_LIMIT);
  });
});
