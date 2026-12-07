import { describe, expect, it } from "vitest";
import { buildQbankReport, QBANK_BLOCK_SIZE, wilsonLowerBound } from "./qbankReport";
import type { QuestionAttempt, QuestionRecord } from "./questions";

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

  it("reports accuracy by how sure the learner said they were", () => {
    const report = buildQbankReport([
      question("Micro", [{ status: "correct", at: ago(1), certainty: "sure" }]),
      question("Micro", [{ status: "incorrect", at: ago(1), certainty: "sure" }]),
      question("Micro", [{ status: "guessed", at: ago(1), certainty: "guess" }]),
    ], NOW);
    expect(report.calibration).toEqual([
      { certainty: "sure", answered: 2, correct: 1 },
      { certainty: "guess", answered: 1, correct: 0 },
    ]);
  });

  it("suggests unseen questions when nothing is missed or due, never more than one block", () => {
    const report = buildQbankReport(Array.from({ length: 40 }, () => question("Pharm")), NOW);
    expect(report.next).toMatchObject({ module: "Pharm", unseen: 40, size: QBANK_BLOCK_SIZE });
    expect(report.next?.reason).toMatch(/not answered yet/);
  });

  it("ignores attempts with unreadable or future times when counting recent work", () => {
    const report = buildQbankReport([
      question("Path", [{ status: "correct", at: "not a date" }]),
      question("Path", [{ status: "correct", at: ago(-3) }]),
    ], NOW);
    expect(report.unseen).toBe(1);
    expect(report.answeredLast7).toBe(0);
  });

  it("matches the known Wilson bound", () => {
    expect(wilsonLowerBound(0, 0)).toBe(0);
    expect(wilsonLowerBound(18, 20)).toBeCloseTo(0.699, 3);
    expect(wilsonLowerBound(3, 8)).toBeCloseTo(0.137, 3);
  });
});
