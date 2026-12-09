// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSeed } from "../../lib/seed";
import { useStore } from "../../lib/store";
import { localDateKey } from "../../lib/dailyRollover";
import { DAY_PLAN_KEY } from "../../lib/dayPlan";
import { takeRecommendedPractice } from "../../lib/exam/practiceLaunch";
import type { QuestionAttempt, QuestionRecord } from "../../lib/questions";
import { StudyReportPanel } from "../reports/StudyReportPanel";
import { budgetLabel, TodayPlan } from "./TodayPlan";

// Invented questions only. Local noon on a fixed day, so the study day never straddles midnight.
const NOW = new Date(2026, 11, 9, 12);
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
let counter = 0;
function question(module: string, attempts: QuestionAttempt[] = [], patch: Partial<QuestionRecord> = {}): QuestionRecord {
  counter += 1;
  return { id: `plan-q-${counter}`, source: "imported", stem: "An invented stem", options: [{ key: "A", text: "x" }, { key: "B", text: "y" }],
    correctKey: "A", status: attempts.at(-1)?.status ?? "unseen", tags: [], attempts, module, createdAt: ago(40), updatedAt: ago(40), ...patch };
}
const wrong = (days: number, patch: Partial<QuestionAttempt> = {}): QuestionAttempt => ({ at: ago(days), status: "incorrect", answerKey: "B", ...patch });
const right = (days: number): QuestionAttempt => ({ at: ago(days), status: "correct", answerKey: "A" });
const many = (count: number, make: () => QuestionRecord) => Array.from({ length: count }, make);

let sure: QuestionRecord[];
function seedRecord() {
  sure = many(3, () => question("Invented Renal", [wrong(1, { certainty: "sure" })]));
  const questions = [
    ...sure,
    ...many(4, () => question("Invented Cardio", [wrong(2)])),
    ...many(2, () => question("Invented Neuro", [right(10)], { reviewDueAt: ago(1) })),
    ...many(20, () => question("Invented Renal")),
  ];
  useStore.setState({ questions });
}
/** Answers given now, after the plan was made. */
function answerNow(ids: readonly string[]) {
  useStore.setState({ questions: useStore.getState().questions.map((entry) => ids.includes(entry.id)
    ? { ...entry, status: "correct", attempts: [...entry.attempts, { at: NOW.toISOString(), status: "correct", answerKey: "A" }] }
    : entry) });
}
const blocks = () => within(screen.getByRole("region", { name: "Plan for today" })).getAllByRole("listitem");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  localStorage.clear();
  sessionStorage.clear();
  useStore.setState({ ...makeSeed(), questions: [], tracker: [], logs: [], quizSessions: [], cardReviews: [], questionSets: [], activeDayKey: localDateKey(NOW) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = "";
});

describe("plan for today", () => {
  it("builds the day from the record, most pressing first, with one clear next step", () => {
    seedRecord();
    render(<TodayPlan />);
    const items = blocks();
    expect(items.map((item) => item.querySelector("h3")?.textContent)).toEqual([
      "Recheck 3 answers you were sure of", "Retry 4 missed questions in Invented Cardio", "Review 2 due questions", "Meet 20 new questions in Invented Renal",
    ]);
    expect(items[0].getAttribute("aria-current")).toBe("step");
    expect(within(items[0]).getByText("Next")).toBeTruthy();
    expect(within(items[0]).getByRole("button", { name: /^Start recheck/ }).className).toContain("primary");
    expect(within(items[1]).getByRole("button", { name: /^Start retry/ }).className).not.toContain("primary");
    expect(screen.getByText(/0 of 4 blocks done · about 44 min left of your 1 hour\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 hour" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/Times assume 90 seconds a question until AXOM has timed 6 of your answers\./)).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(DAY_PLAN_KEY)!)).toMatchObject({ dayKey: "2026-12-09", budget: 60 });
  });

  it("fits the plan to less time and keeps the rest one press away", () => {
    seedRecord();
    render(<TodayPlan />);
    fireEvent.click(screen.getByRole("button", { name: "30 min" }));
    expect(blocks()).toHaveLength(3);
    expect(screen.getByText("Also ready: 1 block, about 30 min.")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(DAY_PLAN_KEY)!)).toMatchObject({ budget: 30 });
    fireEvent.click(screen.getByRole("button", { name: "Add the next block" }));
    expect(blocks()).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "Add the next block" })).toBeNull();
  });

  it("starts the next block with exactly its questions", () => {
    seedRecord();
    render(<TodayPlan />);
    fireEvent.click(within(blocks()[0]).getByRole("button", { name: /^Start recheck/ }));
    expect(window.location.hash).toBe("#questions");
    expect(takeRecommendedPractice(useStore.getState().questions)).toEqual(sure.map((entry) => entry.id));
  });

  it("moves on as questions are answered, without reshuffling the plan", () => {
    seedRecord();
    render(<TodayPlan />);
    act(() => answerNow([sure[0].id, sure[1].id]));
    let items = blocks();
    expect(items[0].textContent).toContain("2 of 3 answered");
    expect(within(items[0]).getByRole("button", { name: /^Continue/ })).toBeTruthy();
    fireEvent.click(within(items[0]).getByRole("button", { name: /^Continue/ }));
    expect(takeRecommendedPractice(useStore.getState().questions)).toEqual([sure[2].id]);
    act(() => answerNow([sure[2].id]));
    items = blocks();
    expect(items[0].className).toContain("done");
    expect(items[0].textContent).toContain("Done · 3 of 3 answered");
    expect(items[1].getAttribute("aria-current")).toBe("step");
    expect(screen.getByText(/1 of 4 blocks done/)).toBeTruthy();
  });

  it("skips a block for today and puts it back", () => {
    seedRecord();
    render(<TodayPlan />);
    fireEvent.click(screen.getByRole("button", { name: "Skip for today: Recheck 3 answers you were sure of" }));
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect(blocks()[1].getAttribute("aria-current")).toBe("step");
    expect(screen.getByText(/0 of 3 blocks done/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Put back: Recheck 3 answers you were sure of" }));
    expect(blocks()[0].getAttribute("aria-current")).toBe("step");
  });

  it("keeps the plan through the day and starts a fresh one the next day", () => {
    seedRecord();
    const first = render(<TodayPlan />);
    fireEvent.click(screen.getByRole("button", { name: "Skip for today: Recheck 3 answers you were sure of" }));
    first.unmount();
    render(<TodayPlan />);
    expect(blocks()[0].textContent).toContain("Skipped for today");
    cleanup();
    // The store's setState returns the save promise, so the callback has a block body and act stays synchronous.
    act(() => { useStore.setState({ activeDayKey: "2026-12-10" }); });
    render(<TodayPlan />);
    expect(blocks()[0].getAttribute("aria-current")).toBe("step");
    expect(JSON.parse(localStorage.getItem(DAY_PLAN_KEY)!)).toMatchObject({ dayKey: "2026-12-10", skipped: [] });
  });

  it("hands over to the general next step when the record holds nothing to plan", () => {
    render(<TodayPlan fallback={<p>Invented fallback</p>} />);
    expect(screen.getByText("Invented fallback")).toBeTruthy();
    expect(screen.getByText(/AXOM plans your day from what you do in it/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Plan for today" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Plan for today" })).toBeNull();
    expect(localStorage.getItem(DAY_PLAN_KEY)).toBeNull();
  });

  it("offers a question missed in its block again as a retry", () => {
    // New questions come from the module answered most recently, so one earlier answer sets it.
    const earlier = question("Invented Renal", [right(3)]);
    const only = question("Invented Renal");
    useStore.setState({ questions: [earlier, only] });
    render(<TodayPlan />);
    expect(blocks().map((item) => item.querySelector("h3")?.textContent)).toEqual(["Meet 1 new question in Invented Renal"]);
    act(() => { useStore.setState({ questions: useStore.getState().questions.map((entry) => entry.id === only.id ? { ...entry, status: "incorrect",
      attempts: [...entry.attempts, { at: NOW.toISOString(), status: "incorrect", answerKey: "B" }] } : entry) }); });
    expect(screen.getByText(/Done for today: 1 block finished\./)).toBeTruthy();
    expect(screen.getByText("More is ready: 1 block, about 2 min.")).toBeTruthy();
    vi.setSystemTime(NOW.getTime() + 60_000);
    fireEvent.click(screen.getByRole("button", { name: "Add the next block" }));
    expect(blocks().map((item) => item.querySelector("h3")?.textContent)).toEqual(["Meet 1 new question in Invented Renal", "Retry 1 missed question in Invented Renal"]);
    expect(blocks()[1].getAttribute("aria-current")).toBe("step");
    expect(screen.queryByText(/Nothing else is waiting/)).toBeNull();
  });

  it("says when the day is done and nothing else is waiting", () => {
    const only = question("Invented Renal", [wrong(1)]);
    useStore.setState({ questions: [only] });
    render(<TodayPlan />);
    act(() => answerNow([only.id]));
    expect(screen.getByText(/Done for today: 1 block finished\./)).toBeTruthy();
    expect(screen.getByText(/Nothing else is waiting in your record/)).toBeTruthy();
  });
});

describe("recorded today", () => {
  it("shows the Study report's own numbers for today, with held keys and shared IDs read the same way", () => {
    const earlierToday = (status: "correct" | "incorrect"): QuestionAttempt => ({ at: new Date(NOW.getTime() - 3_600_000).toISOString(), status, answerKey: status === "correct" ? "A" : "B" });
    useStore.setState({ questions: [
      question("Invented Renal", [earlierToday("correct")]),
      // Volume counts a held question's answer; accuracy does not, because its key is in doubt.
      question("Invented Renal", [earlierToday("incorrect")], { needsReview: true }),
      // A shared ID cannot be told apart, so neither screen reads these answers at all.
      question("Invented Renal", [earlierToday("incorrect")], { id: "shared" }),
      question("Invented Renal", [earlierToday("correct")], { id: "shared" }),
      question("Invented Renal"),
    ] });
    render(<><TodayPlan /><StudyReportPanel /></>);
    expect(screen.getByLabelText("Recorded today").textContent).toContain("2 answers, 1 scored, 100% correct");
    fireEvent.click(within(screen.getByRole("group", { name: "Period" })).getByRole("button", { name: "Today" }));
    const tile = (label: string) => screen.getByText(label).closest(".study-tile")!;
    expect(tile("Answered").querySelector("b")?.textContent).toBe("2");
    expect(tile("Correct").querySelector("b")?.textContent).toBe("100%");
    expect(tile("Correct").textContent).toContain("1 of 1 scored");
  });
});

describe("time labels", () => {
  it("reads as minutes, then hours", () => {
    expect([30, 60, 90, 120].map(budgetLabel)).toEqual(["30 min", "1 hour", "1.5 hours", "2 hours"]);
  });
});
