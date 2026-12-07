// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeSeed } from "../../lib/seed";
import { useStore } from "../../lib/store";
import type { QuestionAttempt, QuestionRecord } from "../../lib/questions";
import { QbankReportSection } from "./QbankReportSection";

const ago = (days: number) => new Date(Date.now() - days * 86_400_000 - 3_600_000).toISOString();
let counter = 0;
function question(module: string, attempts: Array<Pick<QuestionAttempt, "status" | "at"> & Partial<QuestionAttempt>> = []): QuestionRecord {
  counter += 1;
  return {
    id: `report-q-${counter}`, source: "manual", stem: "An invented stem", options: [{ key: "A", text: "x" }, { key: "B", text: "y" }],
    correctKey: "A", status: attempts.at(-1)?.status ?? "unseen", tags: [], attempts: attempts as QuestionAttempt[], module,
    createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

beforeEach(() => { useStore.setState(makeSeed()); });
afterEach(cleanup);

describe("question bank report section", () => {
  it("points to the Question Bank when there is nothing to report", () => {
    useStore.setState({ questions: [] });
    render(<QbankReportSection />);
    expect(screen.getByText("No questions yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open Question Bank/ }).getAttribute("href")).toBe("#questions");
  });

  it("shows coverage, first-try accuracy, the weakest module and the next block", () => {
    useStore.setState({ questions: [
      ...Array.from({ length: 6 }, () => question("Invented Weak", [{ status: "incorrect", at: ago(2), certainty: "sure" }])),
      ...Array.from({ length: 2 }, () => question("Invented Weak", [{ status: "correct", at: ago(2), certainty: "sure" }])),
      ...Array.from({ length: 9 }, () => question("Invented Strong", [{ status: "correct", at: ago(1), certainty: "sure" }])),
      ...Array.from({ length: 3 }, () => question("Invented Strong")),
    ] });
    render(<QbankReportSection />);
    expect(screen.getByRole("heading", { name: "Practice by module" })).toBeTruthy();
    expect(screen.getByText("85%")).toBeTruthy();
    expect(screen.getByText("17 of 20 ready questions")).toBeTruthy();
    expect(screen.getByText("Next block: Invented Weak, 6 questions")).toBeTruthy();
    const rows = within(screen.getByRole("table", { name: /Modules, weakest first/ })).getAllByRole("row");
    expect(within(rows[1]).getByRole("rowheader").textContent).toContain("Invented Weak");
    expect(within(rows[1]).getByText("Weakest")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Answers for the last 14 days" })).toBeTruthy();
    expect(screen.getAllByRole("img", { name: /answers?, \d+ correct/ }).length).toBeGreaterThan(0);
    expect(screen.getByText(/Answers you felt sure about are often wrong/)).toBeTruthy();
  });

  it("lists twelve modules and expands to all of them", () => {
    useStore.setState({ questions: Array.from({ length: 14 }, (_, index) => question(`Invented ${index + 1}`)) });
    render(<QbankReportSection />);
    const table = screen.getByRole("table", { name: /Modules/ });
    const phoneList = document.querySelector<HTMLElement>(".qbank-module-list ul")!;
    expect(within(table).getAllByRole("row")).toHaveLength(13);
    expect(within(phoneList).getAllByRole("listitem")).toHaveLength(12);
    expect(within(phoneList).getAllByRole("listitem")[0].textContent).toContain("Answered");
    fireEvent.click(screen.getByRole("button", { name: "Show all 14 modules" }));
    expect(within(table).getAllByRole("row")).toHaveLength(15);
    expect(within(phoneList).getAllByRole("listitem")).toHaveLength(14);
  });
});
