// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSeed } from "../../lib/seed";
import { useStore } from "../../lib/store";
import { PRACTICE_LAUNCH_EVENT, takeRecommendedPractice } from "../../lib/exam/practiceLaunch";
import type { QuestionAttempt, QuestionRecord } from "../../lib/questions";
import { formatSeconds, StudyReportPanel } from "./StudyReportPanel";

// Invented questions only. Local noon on a fixed day, so "today" never straddles midnight.
const NOW = new Date(2026, 11, 9, 12);
const ago = (days: number, minutes = 0) => new Date(NOW.getTime() - days * 86_400_000 - minutes * 60_000).toISOString();
let counter = 0;
type Attempt = Pick<QuestionAttempt, "status" | "at"> & Partial<QuestionAttempt>;
function question(module: string, attempts: Attempt[] = [], patch: Partial<QuestionRecord> = {}): QuestionRecord {
  counter += 1;
  return {
    id: `panel-q-${counter}`, source: "manual", stem: "An invented stem", options: [{ key: "A", text: "x" }, { key: "B", text: "y" }],
    correctKey: "A", status: attempts.at(-1)?.status ?? "unseen", tags: [], attempts: attempts as QuestionAttempt[], module,
    createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z", ...patch,
  };
}
const many = (count: number, make: () => QuestionRecord) => Array.from({ length: count }, make);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  localStorage.clear();
  useStore.setState(makeSeed());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = "";
});

describe("study report panel", () => {
  it("reads the last 7 days by default, with repeats counted and first tries kept apart", () => {
    useStore.setState({ questions: [
      question("Invented Cardio", [{ status: "incorrect", at: ago(2), timeSpentSeconds: 40 }, { status: "correct", at: ago(1), timeSpentSeconds: 20 }]),
      question("Invented Cardio", [{ status: "correct", at: ago(1), timeSpentSeconds: 60 }]),
      question("Invented Cardio", [{ status: "correct", at: ago(20), timeSpentSeconds: 30 }]),
      question("Invented Cardio"),
    ] });
    render(<StudyReportPanel />);
    const period = screen.getByRole("group", { name: "Period" });
    expect(within(period).getByRole("button", { name: "7 days" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("2 questions, 2 new")).toBeTruthy();
    expect(screen.getByText("67%")).toBeTruthy();
    expect(screen.getByText("50%")).toBeTruthy();
    expect(screen.getByText(formatSeconds(40))).toBeTruthy();
  });

  it("switches periods, says when nothing was answered, and remembers the choice on this device", () => {
    useStore.setState({ questions: [question("Invented Renal", [{ status: "correct", at: ago(3) }])] });
    render(<StudyReportPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByRole("button", { name: "Today" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByText("None yet").length).toBeGreaterThan(0);
    expect(screen.getByText("Your last answer was 3 days ago.")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("axom.studyReport.v1")!)).toMatchObject({ period: "today" });
    cleanup();
    render(<StudyReportPanel />);
    expect(screen.getByRole("button", { name: "Today" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the change against the window before only when both hold enough answers", () => {
    useStore.setState({ questions: [
      ...many(3, () => question("Invented Neuro", [{ status: "correct", at: ago(2) }])),
      ...many(3, () => question("Invented Neuro", [{ status: "incorrect", at: ago(2) }])),
      ...many(6, () => question("Invented Neuro", [{ status: "correct", at: ago(9) }])),
    ] });
    render(<StudyReportPanel />);
    expect(screen.getAllByText("-50 points vs the 7 days before")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.queryByText(/points vs/)).toBeNull();
  });

  it("ranks weak areas by a fair lower bound and practices a group's missed questions first", () => {
    const weakMissed = many(4, () => question("Invented Weak", [{ status: "incorrect", at: ago(1) }]));
    useStore.setState({ questions: [
      ...weakMissed,
      ...many(2, () => question("Invented Weak", [{ status: "correct", at: ago(1) }])),
      ...many(6, () => question("Invented Strong", [{ status: "correct", at: ago(1) }])),
      question("Invented Fresh"),
    ] });
    render(<StudyReportPanel />);
    const list = screen.getAllByRole("list")[0];
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0].textContent).toContain("Invented Weak");
    expect(within(rows[0]).getByText("Weakest in 7 days")).toBeTruthy();
    expect(rows.at(-1)!.textContent).toContain("No answers in this period");
    // Right answers that are not due stay out: the block is the four misses.
    fireEvent.click(within(rows[0]).getByRole("button", { name: "Practice 4 questions in Invented Weak" }));
    expect(window.location.hash).toBe("#questions");
    expect(takeRecommendedPractice(useStore.getState().questions)!.sort()).toEqual(weakMissed.map(entry => entry.id).sort());
  });

  it("groups by source and keeps the grouping for next time", () => {
    useStore.setState({ questions: [
      question("Invented Cardio", [{ status: "correct", at: ago(1) }], { bank: "Invented Bank One" }),
      question("Invented Cardio", [{ status: "correct", at: ago(1) }], { bank: "Invented Bank Two" }),
    ] });
    render(<StudyReportPanel />);
    fireEvent.change(screen.getByRole("combobox", { name: "Group by" }), { target: { value: "source" } });
    expect(screen.getByText("Invented Bank One")).toBeTruthy();
    expect(screen.getByText("Invented Bank Two")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("axom.studyReport.v1")!)).toMatchObject({ groupBy: "source" });
  });

  it("puts each question to revisit under its most pressing reason and starts the most pressing block", () => {
    const sureWrong = question("Invented Pharm", [{ status: "incorrect", at: ago(1), certainty: "sure" }]);
    const missed = question("Invented Pharm", [{ status: "incorrect", at: ago(2) }], { marked: true });
    const due = question("Invented Pharm", [{ status: "correct", at: ago(9) }], { reviewDueAt: ago(1) });
    const shaky = question("Invented Pharm", [{ status: "guessed", at: ago(1), certainty: "guess" }]);
    const flagged = question("Invented Pharm", [], { marked: true });
    useStore.setState({ questions: [flagged, shaky, due, missed, sureWrong] });
    let launched = 0;
    const onLaunch = () => { launched += 1; };
    window.addEventListener(PRACTICE_LAUNCH_EVENT, onLaunch);
    try {
      render(<StudyReportPanel />);
      const reasons = screen.getAllByRole("list")[1];
      expect(within(reasons).getAllByRole("listitem").map(item => item.querySelector("b")?.textContent)).toEqual([
        "Sure but wrong 1", "Missed 1", "Due for review 1", "Right but unsure 1", "Flagged 1",
      ]);
      fireEvent.click(screen.getByRole("button", { name: "Practice the 5 most pressing questions" }));
      expect(launched).toBe(1);
      expect(takeRecommendedPractice(useStore.getState().questions)).toEqual([sureWrong.id, missed.id, due.id, shaky.id, flagged.id]);
    } finally {
      window.removeEventListener(PRACTICE_LAUNCH_EVENT, onLaunch);
    }
  });

  it("says plainly when there is nothing to revisit, and names records it had to leave out", () => {
    const duplicate = question("Invented Renal");
    useStore.setState({ questions: [question("Invented Renal", [{ status: "correct", at: ago(1), certainty: "sure" }]), duplicate, { ...duplicate }] });
    render(<StudyReportPanel />);
    expect(screen.getByText(/Nothing to revisit/)).toBeTruthy();
    expect(screen.getByText(/2 questions are left out because their ID is blank or shared/)).toBeTruthy();
  });

  it("reports a block that cannot start instead of failing silently", () => {
    const missed = question("Invented Renal", [{ status: "incorrect", at: ago(1) }]);
    useStore.setState({ questions: [missed] });
    render(<StudyReportPanel />);
    // The workspace changes after the page captured it, so the block is refused.
    useStore.setState({ questions: [{ ...missed }] });
    fireEvent.click(screen.getByRole("button", { name: "Practice the 1 most pressing question" }));
    expect(screen.getByRole("alert").textContent).toMatch(/changed/);
    expect(window.location.hash).not.toBe("#questions");
  });
});

describe("time per answer", () => {
  it("reads as seconds, then minutes", () => {
    expect(formatSeconds(undefined)).toBe("No timing yet");
    expect(formatSeconds(45)).toBe("45 s");
    expect(formatSeconds(120)).toBe("2 min");
    expect(formatSeconds(135)).toBe("2 min 15 s");
  });
});
