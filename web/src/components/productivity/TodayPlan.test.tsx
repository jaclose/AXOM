// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSeed } from "../../lib/seed";
import { useStore } from "../../lib/store";
import { localDateKey } from "../../lib/dailyRollover";
import { DAY_BUDGET_KEY, DAY_PLAN_PREFIX, dayPlanKey } from "../../lib/dayPlan";
import { STORAGE_KEYS } from "../../lib/brand";
import { activeQuizOwnerKey, quizRecoveryOwner, type QuizRecoveryOwner } from "../../lib/quizRecovery";
import { resetQuestionAttachmentScopeForTests, setQuestionAttachmentAccount } from "../../lib/questionAttachmentScope";
import { recordWorkspaceHydration, resetWorkspaceHydrationReceiptForTests } from "../../lib/workspaceHydrationReceipt";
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
/** The owner the page plans for while no account is signed in: this device's local profile. */
const localOwner = () => quizRecoveryOwner(useStore.getState().profile.userId)!;
const savedPlan = (owner: QuizRecoveryOwner = localOwner()) => JSON.parse(localStorage.getItem(dayPlanKey(owner)) ?? "null");
function savedPlanKeys(): string[] {
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(DAY_PLAN_PREFIX)) keys.push(key);
  }
  return keys.sort();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  localStorage.clear();
  sessionStorage.clear();
  resetQuestionAttachmentScopeForTests();
  resetWorkspaceHydrationReceiptForTests();
  useStore.setState({ ...makeSeed(), questions: [], tracker: [], logs: [], quizSessions: [], cardReviews: [], questionSets: [], activeDayKey: localDateKey(NOW) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = "";
  resetQuestionAttachmentScopeForTests();
  resetWorkspaceHydrationReceiptForTests();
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
    expect(savedPlan()).toMatchObject({ version: 2, owner: localOwner(), dayKey: "2026-12-09", budget: 60 });
  });

  it("fits the plan to less time and keeps the rest one press away", () => {
    seedRecord();
    render(<TodayPlan />);
    fireEvent.click(screen.getByRole("button", { name: "30 min" }));
    expect(blocks()).toHaveLength(3);
    expect(screen.getByText("Also ready: 1 block, about 30 min.")).toBeTruthy();
    expect(savedPlan()).toMatchObject({ budget: 30 });
    expect(localStorage.getItem(DAY_BUDGET_KEY)).toBe("30");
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
    expect(savedPlan()).toMatchObject({ dayKey: "2026-12-10", skipped: [] });
  });

  it("hands over to the general next step when the record holds nothing to plan", () => {
    render(<TodayPlan fallback={<p>Invented fallback</p>} />);
    expect(screen.getByText("Invented fallback")).toBeTruthy();
    expect(screen.getByText(/AXOM plans your day from what you do in it/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Plan for today" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Plan for today" })).toBeNull();
    expect(savedPlanKeys()).toEqual([]);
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

  it("keeps a missed question in one retry block at a time, and offers it again only after another miss", () => {
    const earlier = question("Invented Renal", [right(3)]);
    const only = question("Invented Renal");
    useStore.setState({ questions: [earlier, only] });
    const missAt = (at: number) => act(() => { useStore.setState({ questions: useStore.getState().questions.map((entry) => entry.id === only.id ? { ...entry, status: "incorrect",
      attempts: [...entry.attempts, { at: new Date(at).toISOString(), status: "incorrect", answerKey: "B" }] } : entry) }); });
    render(<TodayPlan />);
    missAt(NOW.getTime());
    vi.setSystemTime(NOW.getTime() + 60_000);
    fireEvent.click(screen.getByRole("button", { name: "Add the next block" }));
    // The retry holds the question now: it is not offered a second time.
    expect(blocks().map((item) => item.querySelector("h3")?.textContent)).toEqual(["Meet 1 new question in Invented Renal", "Retry 1 missed question in Invented Renal"]);
    expect(screen.queryByText(/Also ready|More is ready/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add the next block" })).toBeNull();
    // Missed again in the retry: one more retry, once. Returning to the window brings the page's clock up to now.
    vi.setSystemTime(NOW.getTime() + 120_000);
    act(() => { window.dispatchEvent(new Event("focus")); });
    missAt(NOW.getTime() + 120_000);
    expect(screen.getByText("More is ready: 1 block, about 2 min.")).toBeTruthy();
    vi.setSystemTime(NOW.getTime() + 180_000);
    fireEvent.click(screen.getByRole("button", { name: "Add the next block" }));
    expect(blocks()).toHaveLength(3);
    expect(screen.queryByText(/Also ready|More is ready/)).toBeNull();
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

describe("whose plan it is", () => {
  const SURE_TITLE = "Recheck 3 answers you were sure of";
  /** An account signs in. Its workspace is not open yet, so nothing of a plan is shown or saved. */
  function signIn(accountId: string | undefined) {
    act(() => { setQuestionAttachmentAccount(accountId); });
  }
  /** The account's own workspace opens, as an authenticated restore does. */
  function openWorkspace(accountId: string, questions: QuestionRecord[]) {
    act(() => {
      useStore.getState().replaceAll({ ...makeSeed(), questions, tracker: [], logs: [], quizSessions: [], cardReviews: [], questionSets: [], activeDayKey: localDateKey(NOW) }, accountId);
    });
  }
  const waiting = () => screen.queryByText("Plan for today is waiting for this account's workspace to open on this device.");
  const accountOwner = (id: string): QuizRecoveryOwner => ({ accountOwner: `account:${id}`, profileUserId: useStore.getState().profile.userId });

  it("never shows one account's plan to the next, even with the same question IDs, and keeps it for the first", () => {
    seedRecord();
    const questionsA = useStore.getState().questions;
    signIn("invented-a");
    openWorkspace("invented-a", questionsA);
    render(<TodayPlan />);
    fireEvent.click(screen.getByRole("button", { name: `Skip for today: ${SURE_TITLE}` }));
    expect(savedPlan(accountOwner("invented-a")).skipped).toHaveLength(1);

    // B signs in on the same device, the same day. Until B's workspace opens, the page shows no plan at all.
    signIn("invented-b");
    expect(waiting()).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Plan for today" })).toBeNull();
    expect(screen.queryByText(SURE_TITLE)).toBeNull();
    // B's workspace holds the same shared question IDs, unanswered.
    openWorkspace("invented-b", questionsA.map((entry) => ({ ...entry, status: "unseen", attempts: [] })));
    expect(waiting()).toBeNull();
    expect(screen.queryByText(SURE_TITLE)).toBeNull();
    expect(screen.queryByText("Skipped for today")).toBeNull();
    expect(blocks()[0].getAttribute("aria-current")).toBe("step");
    expect(savedPlan(accountOwner("invented-b"))).toMatchObject({ owner: { accountOwner: "account:invented-b" }, skipped: [] });

    // A comes back: A's own plan, skip and all, is still there.
    signIn("invented-a");
    expect(waiting()).toBeTruthy();
    openWorkspace("invented-a", questionsA);
    expect(blocks()[0].querySelector("h3")?.textContent).toBe(SURE_TITLE);
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect(savedPlanKeys()).toEqual([dayPlanKey(accountOwner("invented-a")), dayPlanKey(accountOwner("invented-b"))].sort());
  });

  it("gives an account with nothing to plan the hand-over, never the last account's plan", () => {
    seedRecord();
    signIn("invented-a");
    openWorkspace("invented-a", useStore.getState().questions);
    render(<TodayPlan fallback={<p>Invented fallback</p>} />);
    expect(blocks()[0].querySelector("h3")?.textContent).toBe(SURE_TITLE);
    signIn("invented-b");
    openWorkspace("invented-b", []);
    expect(screen.getByText("Invented fallback")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Plan for today" })).toBeNull();
    expect(screen.queryByText(SURE_TITLE)).toBeNull();
    expect(savedPlanKeys()).toEqual([dayPlanKey(accountOwner("invented-a"))]);
  });

  it("keeps a guest's plan apart from the account that signs in, and gives it back after sign-out and reload", () => {
    seedRecord();
    const guest = localOwner();
    render(<TodayPlan />);
    fireEvent.click(screen.getByRole("button", { name: `Skip for today: ${SURE_TITLE}` }));
    const guestPlan = savedPlan(guest);
    expect(guestPlan.skipped).toHaveLength(1);

    signIn("invented-a");
    expect(waiting()).toBeTruthy();
    // A keeps this device's workspace as its own: A gets a plan of its own, and the guest's stays as it was.
    act(() => { recordWorkspaceHydration("invented-a", useStore.getState().journal); });
    expect(blocks()[0].getAttribute("aria-current")).toBe("step");
    expect(savedPlan(accountOwner("invented-a")).skipped).toEqual([]);
    expect(savedPlan(guest)).toEqual(guestPlan);

    signIn(undefined);
    expect(blocks()[0].textContent).toContain("Skipped for today");
    cleanup();
    render(<TodayPlan />);
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect(savedPlan(accountOwner("invented-a")).skipped).toEqual([]);
  });

  it("saves nothing for a press made while the account changes", () => {
    seedRecord();
    signIn("invented-a");
    openWorkspace("invented-a", useStore.getState().questions);
    render(<TodayPlan />);
    const before = savedPlan(accountOwner("invented-a"));
    // The account changes after the page was drawn and before the press reaches it.
    window.addEventListener("click", () => setQuestionAttachmentAccount("invented-b"), { capture: true, once: true });
    fireEvent.click(screen.getByRole("button", { name: `Skip for today: ${SURE_TITLE}` }));
    expect(savedPlan(accountOwner("invented-a"))).toEqual(before);
    expect(savedPlanKeys()).toEqual([dayPlanKey(accountOwner("invented-a"))]);
    expect(waiting()).toBeTruthy();
  });

  it("carries on from another tab's save for the same owner and ignores other owners' saves", () => {
    seedRecord();
    render(<TodayPlan />);
    const plan = savedPlan();
    const other = { ...plan, owner: { accountOwner: "device", profileUserId: "other-guest" }, skipped: [plan.blocks[1].id] };
    localStorage.setItem(dayPlanKey(other.owner), JSON.stringify(other));
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: dayPlanKey(other.owner) })); });
    expect(screen.queryByText("Skipped for today")).toBeNull();
    localStorage.setItem(dayPlanKey(localOwner()), JSON.stringify({ ...plan, skipped: [plan.blocks[0].id] }));
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: dayPlanKey(localOwner()) })); });
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect(blocks()[1].getAttribute("aria-current")).toBe("step");
  });

  it("offers to finish only this owner's unfinished block", () => {
    seedRecord();
    const run = (recoveryOwner?: QuizRecoveryOwner) => JSON.stringify({
      mode: "tutor", poolIds: ["plan-run-1", "plan-run-2", "plan-run-3"], index: 0, answers: [], revealed: false,
      startedAt: NOW.toISOString(), timed: false, filters: {}, runId: "invented-run", ...(recoveryOwner ? { recoveryOwner } : {}),
    });
    // A run another local profile left, and one no owner claims, are not this owner's to finish.
    localStorage.setItem(activeQuizOwnerKey({ accountOwner: "device", profileUserId: "other-guest" }), run({ accountOwner: "device", profileUserId: "other-guest" }));
    localStorage.setItem(STORAGE_KEYS.quizActiveSession, run());
    render(<TodayPlan />);
    expect(screen.queryByText("Finish the block you started")).toBeNull();
    cleanup();
    localStorage.removeItem(dayPlanKey(localOwner()));
    localStorage.setItem(activeQuizOwnerKey(localOwner()), run(localOwner()));
    render(<TodayPlan />);
    expect(blocks()[0].querySelector("h3")?.textContent).toBe("Finish the block you started");
    expect(blocks()[0].textContent).toContain("About 5 min");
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

describe("two tabs, a full day and a plan that cannot be saved", () => {
  const SURE = "Recheck 3 answers you were sure of";
  const CARDIO = "Retry 4 missed questions in Invented Cardio";
  const UNSAVED = "This plan could not be saved on this device, so changes to it last only while this page is open.";
  const panels = () => screen.getAllByRole("region", { name: "Plan for today" });
  const skipIn = (panel: HTMLElement, title: string) => fireEvent.click(within(panel).getByRole("button", { name: `Skip for today: ${title}` }));
  const planKey = () => dayPlanKey(localOwner());

  it("keeps a skip made in each of two tabs when neither has heard from the other", () => {
    seedRecord();
    // Both panels use this page's storage, and a page gets no storage event for its own saves: two tabs whose events have not arrived.
    render(<><TodayPlan /><TodayPlan /></>);
    const [tabA, tabB] = panels();
    skipIn(tabA, SURE);
    skipIn(tabB, CARDIO);
    expect(savedPlan().skipped).toHaveLength(2);
    expect(within(tabB).getAllByText("Skipped for today")).toHaveLength(2);
  });

  it("never replaces a plan another tab saved while this page was opening", () => {
    seedRecord();
    render(<TodayPlan />);
    const theirs = { ...savedPlan(), skipped: [savedPlan().blocks[1].id] };
    cleanup();
    localStorage.setItem(planKey(), JSON.stringify(theirs));
    // This page first finds nothing saved; the other tab's plan is there by the time this page would save its own.
    const getItem = Storage.prototype.getItem;
    let looked = false;
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation((name: string) => {
      if (name === planKey() && !looked) { looked = true; return null; }
      return getItem.call(localStorage, name);
    });
    try {
      render(<TodayPlan />);
    } finally {
      spy.mockRestore();
    }
    expect(looked).toBe(true);
    expect(localStorage.getItem(planKey())).toBe(JSON.stringify(theirs));
    expect(blocks()[1].textContent).toContain("Skipped for today");
  });

  it("leaves another tab's copy alone when it is for another day or names questions this page does not hold", () => {
    seedRecord();
    render(<TodayPlan />);
    const mine = savedPlan();
    const tomorrow = { ...mine, dayKey: "2026-12-10" };
    const elsewhere = { ...mine, blocks: [{ ...mine.blocks[0], questionIds: ["held-elsewhere"] }], skipped: [] };
    for (const theirs of [tomorrow, elsewhere]) {
      localStorage.setItem(planKey(), JSON.stringify(theirs));
      act(() => { window.dispatchEvent(new StorageEvent("storage", { key: planKey() })); });
      // This page keeps its plan on screen without writing over the other tab's copy, so the two never take turns replacing each other.
      expect(blocks()[0].querySelector("h3")?.textContent).toBe(SURE);
      expect(localStorage.getItem(planKey())).toBe(JSON.stringify(theirs));
    }
    // The learner's own change here is saved as usual.
    fireEvent.click(screen.getByRole("button", { name: `Skip for today: ${SURE}` }));
    const saved = savedPlan();
    expect(saved.dayKey).toBe("2026-12-09");
    expect(saved.blocks[0].title).toBe(SURE);
    expect(saved.skipped).toEqual([saved.blocks[0].id]);
    expect(blocks()[0].textContent).toContain("Skipped for today");
  });

  it("says when the plan could not be saved, keeps changes on the page, and saves them once it can", () => {
    seedRecord();
    const setItem = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation((name: string, value: string) => {
      if (name === planKey()) throw new DOMException("Invented quota", "QuotaExceededError");
      setItem.call(localStorage, name, value);
    });
    try {
      render(<TodayPlan />);
      expect(screen.getByText(UNSAVED)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: `Skip for today: ${SURE}` }));
      fireEvent.click(screen.getByRole("button", { name: `Skip for today: ${CARDIO}` }));
      expect(screen.getAllByText("Skipped for today")).toHaveLength(2);
      expect(screen.getByText(UNSAVED)).toBeTruthy();
      expect(localStorage.getItem(planKey())).toBeNull();
    } finally {
      spy.mockRestore();
    }
    fireEvent.click(screen.getByRole("button", { name: `Put back: ${SURE}` }));
    expect(savedPlan().skipped).toHaveLength(1);
    expect(screen.getAllByText("Skipped for today")).toHaveLength(1);
    expect(screen.queryByText(UNSAVED)).toBeNull();
  });

  /** From here every save of the plan fails, as when the device is out of room. Returns the browser's own write. */
  function refusePlanSaves() {
    const setItem = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation((name: string, value: string) => {
      if (name === planKey()) throw new DOMException("Invented quota", "QuotaExceededError");
      setItem.call(localStorage, name, value);
    });
    return { spy, write: (value: unknown) => setItem.call(localStorage, planKey(), JSON.stringify(value)) };
  }
  const idOf = (plan: { blocks: Array<{ id: string; title: string }> }, title: string) => plan.blocks.find(entry => entry.title === title)!.id;

  it("keeps changes it could not save when another tab saves, and saves both once it can", () => {
    seedRecord();
    render(<TodayPlan />);
    const mine = savedPlan();
    const { spy, write } = refusePlanSaves();
    try {
      skipIn(panels()[0], SURE);
      expect(screen.getByText(UNSAVED)).toBeTruthy();
      // Another tab saves its own skip, and its storage event arrives here.
      write({ ...mine, skipped: [idOf(mine, CARDIO)] });
      act(() => { window.dispatchEvent(new StorageEvent("storage", { key: planKey() })); });
      // This page keeps its skip and the note, and shows the other tab's skip too. The saved copy is the other tab's.
      expect(screen.getByRole("button", { name: `Put back: ${SURE}` })).toBeTruthy();
      expect(screen.getByRole("button", { name: `Put back: ${CARDIO}` })).toBeTruthy();
      expect(screen.getByText(UNSAVED)).toBeTruthy();
      expect(savedPlan().skipped).toEqual([idOf(mine, CARDIO)]);
      // Trying again while saving still fails says so and changes nothing.
      fireEvent.click(screen.getByRole("button", { name: "Try saving again" }));
      expect(screen.getByRole("alert").textContent).toBe("Saving still did not work on this device.");
      expect(savedPlan().skipped).toEqual([idOf(mine, CARDIO)]);
    } finally {
      spy.mockRestore();
    }
    fireEvent.click(screen.getByRole("button", { name: "Try saving again" }));
    expect(savedPlan().skipped).toEqual([idOf(mine, CARDIO), idOf(mine, SURE)]);
    expect(screen.queryByText(UNSAVED)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never writes changes it could not save over a newer copy, even when the other tab's event never arrives", () => {
    seedRecord();
    render(<TodayPlan />);
    const mine = savedPlan();
    const third = mine.blocks.map((entry: { title: string }) => entry.title).find((title: string) => title !== SURE && title !== CARDIO)!;
    const { spy, write } = refusePlanSaves();
    try {
      skipIn(panels()[0], SURE);
      expect(screen.getByText(UNSAVED)).toBeTruthy();
      write({ ...mine, skipped: [idOf(mine, CARDIO)] });
    } finally {
      spy.mockRestore();
    }
    // Saving works again and the learner skips one more block: all three skips are saved, the other tab's first.
    skipIn(panels()[0], third);
    expect(savedPlan().skipped).toEqual([idOf(mine, CARDIO), idOf(mine, SURE), idOf(mine, third)]);
    expect(screen.getAllByText("Skipped for today")).toHaveLength(3);
    expect(screen.queryByText(UNSAVED)).toBeNull();
  });

  it("keeps changes it could not save when another tab clears this device's storage", () => {
    seedRecord();
    render(<TodayPlan />);
    const { spy } = refusePlanSaves();
    try {
      skipIn(panels()[0], SURE);
      localStorage.removeItem(planKey());
      act(() => { window.dispatchEvent(new StorageEvent("storage", { key: null })); });
      expect(screen.getByRole("button", { name: `Put back: ${SURE}` })).toBeTruthy();
      expect(screen.getByText(UNSAVED)).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
    fireEvent.click(screen.getByRole("button", { name: "Try saving again" }));
    expect(savedPlan().skipped).toEqual([idOf(savedPlan(), SURE)]);
    expect(screen.queryByText(UNSAVED)).toBeNull();
  });

  it("shows a full day instead of offering one more block", () => {
    seedRecord();
    render(<TodayPlan />);
    const mine = savedPlan();
    const full = { ...mine, blocks: Array.from({ length: 24 }, (_, index) => ({ ...mine.blocks[0], id: `${mine.blocks[0].id}-${index}`, addedAt: index })) };
    localStorage.setItem(planKey(), JSON.stringify(full));
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: planKey() })); });
    expect(blocks()).toHaveLength(24);
    expect(screen.getByText(/Plan for today is full at 24 blocks\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Question Bank" }).getAttribute("href")).toBe("#questions");
    expect(screen.queryByRole("button", { name: "Add the next block" })).toBeNull();
  });
});

