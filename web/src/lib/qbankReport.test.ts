import { describe, expect, it } from "vitest";
import { buildQbankReport, lastCalendarDays, QBANK_BLOCK_SIZE, wilsonLowerBound } from "./qbankReport";
import type { QuestionAttempt, QuestionRecord } from "./questions";
import { buildStudyRecord, studyPeriod, summarizePeriod } from "./studyRecord";

const NOW = new Date("2026-12-07T12:00:00.000Z");
const ago = (days: number, hours = 0) => new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000).toISOString();
let counter = 0;
function question(module: string | undefined, attempts: Array<Partial<QuestionAttempt> & Pick<QuestionAttempt, "status" | "at">> = [], patch: Partial<QuestionRecord> = {}): QuestionRecord {
  counter += 1;
  return {
    id: `q-${counter}`, source: "manual", stem: "An invented stem", options: [{ key: "A", text: "x" }, { key: "B", text: "y" }],
    correctKey: "A", status: attempts.at(-1)?.status ?? "unseen", tags: [], attempts: attempts as QuestionAttempt[], module,
    createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z", ...patch,
  };
}

describe("question bank report", () => {
  it("is empty and honest with no questions", () => {
    const report = buildQbankReport([], NOW);
    expect(report).toMatchObject({ ready: 0, held: 0, seen: 0, unseen: 0, due: 0, pacePerDay: 0, modules: [], calibration: [] });
    expect(report.accuracy).toBeUndefined();
    expect(report.daysToCover).toBeUndefined();
    expect(report.next).toBeUndefined();
    expect(report.days).toHaveLength(14);
  });

  it("counts held questions once and keeps them out of coverage and accuracy", () => {
    const report = buildQbankReport([
      question("Cardio", [{ status: "incorrect", at: ago(1) }], { needsReview: true }),
      question("Cardio", [], { correctKey: undefined }),
      question("Cardio", [{ status: "correct", at: ago(1) }]),
    ], NOW);
    expect(report).toMatchObject({ ready: 1, held: 2, seen: 1, first: { answered: 1, correct: 1 }, accuracy: 1 });
  });

  it("scores each question by its first answer, so drilling cannot raise accuracy", () => {
    const drilled = question("Renal", [
      { status: "incorrect", at: ago(5) }, { status: "correct", at: ago(4) }, { status: "correct", at: ago(3) },
    ]);
    const report = buildQbankReport([drilled], NOW);
    expect(report.first).toEqual({ answered: 1, correct: 0 });
    expect(report.accuracy).toBe(0);
    expect(report.missed).toBe(0);
    expect(report.answeredLast7).toBe(3);
  });

  it("reads coverage and the first try exactly as the study report on the same screen does", () => {
    const later = new Date(NOW.getTime() + 86_400_000).toISOString();
    const cases: Array<[string, Array<Partial<QuestionAttempt> & Pick<QuestionAttempt, "status" | "at">>, [number, number, number, number]]> = [
      // [seen, first answered, first correct, unseen]
      ["never answered", [], [0, 0, 0, 1]],
      ["right the first time", [{ status: "correct", answerKey: "A", at: ago(2) }], [1, 1, 1, 0]],
      ["wrong, then right", [{ status: "incorrect", answerKey: "B", at: ago(2) }, { status: "correct", answerKey: "A", at: ago(1) }], [1, 1, 0, 0]],
      // A flag with no answer never met the answer, so the right answer after it is the first try.
      ["flagged without an answer, then right", [{ status: "flagged", at: ago(2) }, { status: "correct", answerKey: "A", at: ago(1) }], [1, 1, 1, 0]],
      // An answer that could not be scored met the question: it is covered, and there is no first try to score.
      ["flagged with an answer only", [{ status: "flagged", answerKey: "B", at: ago(2) }], [1, 0, 0, 0]],
      ["flagged with an answer, then right", [{ status: "flagged", answerKey: "B", at: ago(2) }, { status: "correct", answerKey: "A", at: ago(1) }], [1, 0, 0, 0]],
      ["unfinished, then right", [{ status: "in-progress", answerKey: "B", at: ago(2) }, { status: "correct", answerKey: "A", at: ago(1) }], [1, 0, 0, 0]],
      ["held for review, then wrong", [{ status: "needs-review", answerKey: "A", at: ago(2) }, { status: "incorrect", answerKey: "B", at: ago(1) }], [1, 0, 0, 0]],
      ["answered only later than now", [{ status: "correct", answerKey: "A", at: later }], [0, 0, 0, 1]],
      ["guessed right", [{ status: "guessed", answerKey: "A", at: ago(2) }], [1, 1, 1, 0]],
    ];
    for (const [name, attempts, expected] of cases) {
      const questions = [question("Renal", attempts)];
      const report = buildQbankReport(questions, NOW);
      const summary = summarizePeriod(buildStudyRecord(questions, NOW), studyPeriod("all", NOW));
      expect([report.seen, report.first.answered, report.first.correct, report.unseen], name).toEqual(expected);
      expect([summary.covered, summary.firstTry.scored, summary.firstTry.correct, summary.ready - summary.covered], name).toEqual(expected);
      expect(report.modules[0].first, name).toEqual({ answered: expected[1], correct: expected[2] });
    }
  });

  it("keeps a question answered only without a score out of the new questions, until its review falls due", () => {
    const flagged = question("Renal", [{ status: "flagged", answerKey: "B", at: ago(1) }], { reviewDueAt: new Date(NOW.getTime() + 3 * 86_400_000).toISOString() });
    const fresh = question("Renal");
    expect(buildQbankReport([flagged, fresh], NOW).next?.ids).toEqual([fresh.id]);
    const due = { ...flagged, reviewDueAt: ago(0, 1) };
    expect(buildQbankReport([due, fresh], NOW).next?.ids).toEqual([due.id, fresh.id]);
  });

  it("ranks only modules with enough answers, weakest first by a fair lower bound", () => {
    const answers = (module: string, right: number, wrong: number) => [
      ...Array.from({ length: right }, (_, index) => question(module, [{ status: "correct", at: ago(2, index) }])),
      ...Array.from({ length: wrong }, (_, index) => question(module, [{ status: "incorrect", at: ago(2, index) }])),
    ];
    const report = buildQbankReport([
      ...answers("Strong", 18, 2), ...answers("Weak", 3, 5), ...answers("Tiny", 0, 2), question("Tiny"),
    ], NOW);
    expect(report.modules.map(entry => entry.module)).toEqual(["Weak", "Strong", "Tiny"]);
    expect(report.modules[2].lowerBound).toBeUndefined();
    expect(report.modules[2].accuracy).toBe(0);
    expect(report.next).toMatchObject({ module: "Weak", missed: 5, size: 5 });
    expect(report.next?.reason).toMatch(/weakest ranked module/);
  });

  it("works out pace from new questions this week and the days left to cover the rest", () => {
    const report = buildQbankReport([
      ...Array.from({ length: 14 }, (_, index) => question("Neuro", [{ status: "correct", at: ago(index % 7, 1), timeSpentSeconds: 90 }])),
      ...Array.from({ length: 30 }, () => question("Neuro")),
      question("Neuro", [{ status: "correct", at: ago(20) }]),
    ], NOW);
    expect(report.pacePerDay).toBe(2);
    expect(report.daysToCover).toBe(15);
    expect(report.activeDaysLast7).toBe(7);
    expect(report.minutesLast7).toBe(21);
    expect(report.answeredLast30).toBe(15);
    expect(report.days.reduce((total, day) => total + day.answered, 0)).toBe(14);
  });

  it("compares the last two weeks with the two before, and counts due reviews", () => {
    const report = buildQbankReport([
      question("Endo", [{ status: "incorrect", at: ago(20) }, { status: "correct", at: ago(3) }], { reviewDueAt: ago(0, 1) }),
      question("Endo", [{ status: "correct", at: ago(16) }], { reviewDueAt: ago(-2) }),
    ], NOW);
    const [endo] = report.modules;
    expect(endo.recent).toEqual({ answered: 1, correct: 1 });
    expect(endo.previous).toEqual({ answered: 2, correct: 1 });
    expect(report.due).toBe(1);
  });

  it("reports accuracy by how sure the learner said they were; a guessed right answer is right", () => {
    const report = buildQbankReport([
      question("Micro", [{ status: "correct", at: ago(1), certainty: "sure" }]),
      question("Micro", [{ status: "incorrect", at: ago(1), certainty: "sure" }]),
      question("Micro", [{ status: "guessed", at: ago(1), certainty: "guess" }]),
      question("Micro", [{ status: "incorrect", at: ago(1), certainty: "guess" }]),
    ], NOW);
    expect(report.calibration).toEqual([
      { certainty: "sure", answered: 2, correct: 1 },
      { certainty: "guess", answered: 2, correct: 1 },
    ]);
    expect(report.first).toEqual({ answered: 4, correct: 2 });
  });

  it("leaves out records whose ID is blank or shared, so every block it suggests can start", () => {
    const report = buildQbankReport([
      question("Renal", [{ status: "incorrect", at: ago(1) }], { id: "shared" }),
      question("Renal", [], { id: "shared" }),
      question("Renal", [{ status: "incorrect", at: ago(2) }], { id: "  " }),
      question("Renal", [{ status: "correct", at: ago(1) }]),
    ], NOW);
    expect(report).toMatchObject({ ready: 1, held: 0, unidentified: 3, seen: 1, missed: 0 });
    expect(report.next).toBeUndefined();
  });

  it("suggests unseen questions when nothing is missed or due, never more than one block", () => {
    const report = buildQbankReport(Array.from({ length: 40 }, () => question("Pharm")), NOW);
    expect(report.next).toMatchObject({ module: "Pharm", missed: 0, due: 0, unseen: QBANK_BLOCK_SIZE, size: QBANK_BLOCK_SIZE });
    expect(report.modules[0]).toMatchObject({ unseen: 40, queue: { missed: 0, due: 0, unseen: 40 } });
    expect(report.next?.reason).toMatch(/not answered yet/);
  });

  it("counts answers as of now: a future-dated answer is kept but not counted anywhere", () => {
    const unreadable = question("Path", [{ status: "correct", at: "not a date" }]);
    const futureOnly = question("Path", [{ status: "correct", at: ago(-3) }]);
    const report = buildQbankReport([unreadable, futureOnly], NOW);
    expect(report).toMatchObject({ seen: 0, unseen: 2, first: { answered: 0, correct: 0 }, missed: 0, answeredLast7: 0, futureAnswers: 1 });
    expect(report.modules[0].lastPracticedAt).toBeUndefined();
    expect(report.days.reduce((total, day) => total + day.answered, 0)).toBe(0);
    expect(futureOnly.attempts).toHaveLength(1);
  });

  it("scores the first and latest answers given by now when past and future answers mix", () => {
    const report = buildQbankReport([
      question("Path", [{ status: "incorrect", at: ago(2) }, { status: "correct", at: ago(-1) }]),
    ], NOW);
    expect(report).toMatchObject({ seen: 1, first: { answered: 1, correct: 0 }, missed: 1, futureAnswers: 1 });
    expect(report.modules[0].lastPracticedAt).toBe(ago(2));
  });

  it("puts each question in the next block once: missed, then due, then unseen", () => {
    const due = { reviewDueAt: ago(1) };
    const wrongAndDue = buildQbankReport([question("Renal", [{ status: "incorrect", at: ago(3) }], due)], NOW);
    expect(wrongAndDue.next).toMatchObject({ missed: 1, due: 0, unseen: 0, size: 1 });
    expect(wrongAndDue.modules[0]).toMatchObject({ missed: 1, due: 1 });
    const unseenAndDue = buildQbankReport([question("Renal", [], due)], NOW);
    expect(unseenAndDue.next).toMatchObject({ missed: 0, due: 1, unseen: 0, size: 1 });
    const wrongNotDue = buildQbankReport([question("Renal", [{ status: "incorrect", at: ago(3) }])], NOW);
    expect(wrongNotDue.next).toMatchObject({ missed: 1, due: 0, unseen: 0, size: 1 });
    expect(wrongNotDue.next?.reason).toMatch(/missed or that are due/);
  });

  it("fills one block in priority order and never counts past its size", () => {
    const report = buildQbankReport([
      ...Array.from({ length: 15 }, () => question("Cardio", [{ status: "incorrect", at: ago(4) }], { reviewDueAt: ago(1) })),
      ...Array.from({ length: 10 }, () => question("Cardio", [{ status: "correct", at: ago(4) }], { reviewDueAt: ago(1) })),
      ...Array.from({ length: 10 }, () => question("Cardio")),
    ], NOW);
    expect(report.modules[0].queue).toEqual({ missed: 15, due: 10, unseen: 10 });
    expect(report.next).toMatchObject({ module: "Cardio", missed: 15, due: 5, unseen: 0, size: QBANK_BLOCK_SIZE });
    expect(report.next?.reason).toContain("Start with the 25 questions");
    expect(report.next?.ids).toHaveLength(QBANK_BLOCK_SIZE);
    expect(new Set(report.next?.ids).size).toBe(QBANK_BLOCK_SIZE);
  });

  it("names the block's questions in order: newest miss first, then the longest overdue, then unseen", () => {
    const olderMiss = question("Renal", [{ status: "incorrect", at: ago(6) }]);
    const newerMiss = question("Renal", [{ status: "incorrect", at: ago(2) }]);
    const lateDue = question("Renal", [{ status: "correct", at: ago(9) }], { reviewDueAt: ago(1) });
    const earlyDue = question("Renal", [{ status: "correct", at: ago(9) }], { reviewDueAt: ago(3) });
    const unseen = question("Renal");
    const report = buildQbankReport([olderMiss, unseen, lateDue, newerMiss, earlyDue], NOW);
    expect(report.next?.ids).toEqual([newerMiss.id, olderMiss.id, earlyDue.id, lateDue.id, unseen.id]);
  });

  it("files a question under its set's module when the question names none", () => {
    const filed = question(undefined, [], { setId: "set-1" });
    const report = buildQbankReport([filed], NOW, [{ id: "set-1", title: "Invented set", scope: { module: "Neuro" } }]);
    expect(report.modules.map(row => row.module)).toEqual(["Neuro"]);
    expect(report.next).toMatchObject({ module: "Neuro", ids: [filed.id] });
  });

  it("compares due times as instants, not as text", () => {
    const report = buildQbankReport([
      question("Neuro", [], { reviewDueAt: "2026-12-07T08:00:00-05:00" }),
      question("Neuro", [], { reviewDueAt: "2026-12-07T06:00:00-05:00" }),
      question("Neuro", [], { reviewDueAt: "not a date" }),
    ], NOW);
    expect(report.due).toBe(1);
  });

  it("labels fourteen distinct calendar days across daylight saving changes", () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = "America/New_York";
      const spring = lastCalendarDays(new Date(2026, 2, 9, 0, 30), 14);
      expect(spring[0]).toBe("2026-02-24");
      expect(spring).toContain("2026-03-08");
      expect(spring.at(-1)).toBe("2026-03-09");
      const fall = lastCalendarDays(new Date(2026, 10, 1, 23, 30), 14);
      expect(fall[0]).toBe("2026-10-19");
      expect(fall.at(-1)).toBe("2026-11-01");
      for (const days of [spring, fall]) {
        expect(new Set(days).size).toBe(14);
        for (let index = 1; index < days.length; index += 1) {
          expect(Date.parse(`${days[index]}T00:00:00Z`) - Date.parse(`${days[index - 1]}T00:00:00Z`)).toBe(86_400_000);
        }
      }
      const report = buildQbankReport([
        question("Path", [{ status: "correct", at: new Date(2026, 2, 8, 12).toISOString() }]),
      ], new Date(2026, 2, 9, 0, 30));
      expect(report.days.map(day => day.dayKey)).toEqual(spring);
      expect(report.days.find(day => day.dayKey === "2026-03-08")?.answered).toBe(1);
    } finally {
      if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    }
  });

  it("matches the known Wilson bound", () => {
    expect(wilsonLowerBound(0, 0)).toBe(0);
    expect(wilsonLowerBound(18, 20)).toBeCloseTo(0.699, 3);
    expect(wilsonLowerBound(3, 8)).toBeCloseTo(0.137, 3);
  });
});
