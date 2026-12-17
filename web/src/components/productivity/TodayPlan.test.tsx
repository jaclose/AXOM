// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBObjectStore as FakeObjectStore } from "fake-indexeddb";
import { makeSeed } from "../../lib/seed";
import { useStore } from "../../lib/store";
import { localDateKey } from "../../lib/dailyRollover";
import { DAY_BUDGET_KEY, DAY_PLAN_PREFIX } from "../../lib/dayPlan";
import { DAY_PLAN_CHANNEL, DAY_PLAN_DB, DAY_PLAN_STORE, setDayPlanStallForTests, settleDayPlanWorkForTests, storedPlanKey } from "../../lib/dayPlanStore";
import { STORAGE_KEYS } from "../../lib/brand";
import { ACTIVE_QUIZ_RUN_ID_KEY, activeQuizOwnerKey, activeQuizRunKey, quizRecoveryOwner, quizRecoveryOwnerSuffix, readActiveQuiz, type QuizRecoveryOwner } from "../../lib/quizRecovery";
import { resetQuestionAttachmentScopeForTests, setQuestionAttachmentAccount } from "../../lib/questionAttachmentScope";
import { recordWorkspaceHydration, resetWorkspaceHydrationReceiptForTests } from "../../lib/workspaceHydrationReceipt";
import { takeRecommendedPractice } from "../../lib/exam/practiceLaunch";
import type { QuestionAttempt, QuestionRecord } from "../../lib/questions";
import type { TrackerItem } from "../../lib/types";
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

// The plan's database, read and written the way another tab or the browser itself would.
const browserPut = FakeObjectStore.prototype.put;
function planStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DAY_PLAN_DB, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(DAY_PLAN_STORE); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(DAY_PLAN_STORE, mode);
      const result = run(transaction.objectStore(DAY_PLAN_STORE));
      transaction.oncomplete = () => { db.close(); resolve(result ? result.result : undefined); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
}
/** The study day the page plans for now. */
const today = () => useStore.getState().activeDayKey;
const savedRaw = (owner: QuizRecoveryOwner = localOwner(), day = today()) => planStore("readonly", store => store.get(storedPlanKey(owner, day)));
const savedPlan = async (owner: QuizRecoveryOwner = localOwner(), day = today()) => JSON.parse(String(await savedRaw(owner, day) ?? "null"));
const savedPlanKeys = async () => ((await planStore("readonly", store => store.getAllKeys())) ?? []).map(String).filter(key => key.startsWith(DAY_PLAN_PREFIX)).sort();
/** Writes a copy straight into the database, as another tab does, even while this page's own writes are refused. */
const writeSaved = (value: unknown, owner: QuizRecoveryOwner = localOwner()) =>
  planStore("readwrite", store => browserPut.call(store, JSON.stringify(value), storedPlanKey(owner, today())) as IDBRequest<IDBValidKey>);
const clearSaved = (owner: QuizRecoveryOwner = localOwner()) => planStore("readwrite", store => store.delete(storedPlanKey(owner, today())));

/** Lets every queued plan operation finish, and the page draw its outcome. */
async function settle() {
  for (let round = 0; round < 4; round += 1) await act(async () => { await settleDayPlanWorkForTests(); });
}
async function press(button: HTMLElement) {
  fireEvent.click(button);
  await settle();
}

// Another tab: it tells this page of a save on the plan's channel, and this test hears the same message.
let otherTab: BroadcastChannel;
let overheard: BroadcastChannel;
/** Another tab saves `value` and says so. Resolves once the message has reached this page and the page has read the copy. */
async function otherTabSaves(value: unknown, owner: QuizRecoveryOwner = localOwner()) {
  await writeSaved(value, owner);
  const heard = new Promise(resolve => { overheard.onmessage = resolve; });
  otherTab.postMessage({ key: storedPlanKey(owner, today()) });
  await heard;
  await new Promise(resolve => setTimeout(resolve, 0));
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  globalThis.indexedDB = new IDBFactory();
  otherTab = new BroadcastChannel(DAY_PLAN_CHANNEL);
  overheard = new BroadcastChannel(DAY_PLAN_CHANNEL);
  localStorage.clear();
  sessionStorage.clear();
  resetQuestionAttachmentScopeForTests();
  resetWorkspaceHydrationReceiptForTests();
  useStore.setState({ ...makeSeed(), questions: [], tracker: [], logs: [], quizSessions: [], cardReviews: [], questionSets: [], activeDayKey: localDateKey(NOW) });
});
afterEach(async () => {
  cleanup();
  await settleDayPlanWorkForTests();
  otherTab.close();
  overheard.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.location.hash = "";
  resetQuestionAttachmentScopeForTests();
  resetWorkspaceHydrationReceiptForTests();
});

describe("plan for today", () => {
  it("builds the day from the record, most pressing first, with one clear next step", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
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
    expect(await savedPlan()).toMatchObject({ version: 2, owner: localOwner(), dayKey: "2026-12-09", budget: 60 });
  });

  it("draws nothing until the saved plan is read, so a fresh plan never shows in its place", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    await press(screen.getByRole("button", { name: "Skip for today: Recheck 3 answers you were sure of" }));
    cleanup();
    render(<TodayPlan fallback={<p>Invented fallback</p>} />);
    expect(screen.queryByRole("region", { name: "Plan for today" })).toBeNull();
    expect(screen.queryByText("Invented fallback")).toBeNull();
    await settle();
    expect(blocks()[0].textContent).toContain("Skipped for today");
  });

  it("fits the plan to less time and keeps the rest one press away", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    await press(screen.getByRole("button", { name: "30 min" }));
    expect(blocks()).toHaveLength(3);
    expect(screen.getByText("Also ready: 1 block, about 30 min.")).toBeTruthy();
    expect(await savedPlan()).toMatchObject({ budget: 30 });
    expect(localStorage.getItem(DAY_BUDGET_KEY)).toBe("30");
    await press(screen.getByRole("button", { name: "Add the next block" }));
    expect(blocks()).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "Add the next block" })).toBeNull();
  });

  it("starts the next block with exactly its questions", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    fireEvent.click(within(blocks()[0]).getByRole("button", { name: /^Start recheck/ }));
    expect(window.location.hash).toBe("#questions");
    expect(takeRecommendedPractice(useStore.getState().questions)).toEqual(sure.map((entry) => entry.id));
  });

  it("moves on as questions are answered, without reshuffling the plan", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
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

  it("skips a block for today and puts it back", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    await press(screen.getByRole("button", { name: "Skip for today: Recheck 3 answers you were sure of" }));
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect(blocks()[1].getAttribute("aria-current")).toBe("step");
    expect(screen.getByText(/0 of 3 blocks done/)).toBeTruthy();
    await press(screen.getByRole("button", { name: "Put back: Recheck 3 answers you were sure of" }));
    expect(blocks()[0].getAttribute("aria-current")).toBe("step");
  });

  it("keeps the plan through the day and starts a fresh one the next day", async () => {
    seedRecord();
    const first = render(<TodayPlan />);
    await settle();
    await press(screen.getByRole("button", { name: "Skip for today: Recheck 3 answers you were sure of" }));
    first.unmount();
    render(<TodayPlan />);
    await settle();
    expect(blocks()[0].textContent).toContain("Skipped for today");
    cleanup();
    // The store's setState returns the save promise, so the callback has a block body and act stays synchronous.
    act(() => { useStore.setState({ activeDayKey: "2026-12-10" }); });
    render(<TodayPlan />);
    await settle();
    expect(blocks()[0].getAttribute("aria-current")).toBe("step");
    expect(await savedPlan()).toMatchObject({ dayKey: "2026-12-10", skipped: [] });
  });

  it("leaves today's saved plan alone while this page is still on an earlier day, and shows it again once the day rolls over", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    await press(screen.getByRole("button", { name: "Skip for today: Recheck 3 answers you were sure of" }));
    const todaysCopy = await savedRaw();
    cleanup();
    // This page's study day has not rolled over yet, as in a tab left open overnight.
    act(() => { useStore.setState({ activeDayKey: "2026-12-08" }); });
    render(<TodayPlan />);
    await settle();
    expect(blocks()[0].getAttribute("aria-current")).toBe("step");
    await press(screen.getByRole("button", { name: "Skip for today: Recheck 3 answers you were sure of" }));
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect(await savedPlan(localOwner(), "2026-12-08")).toMatchObject({ dayKey: "2026-12-08", skipped: [expect.any(String)] });
    expect(await savedRaw(localOwner(), localDateKey(NOW))).toBe(todaysCopy);
    act(() => { useStore.setState({ activeDayKey: localDateKey(NOW) }); });
    await settle();
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect(await savedRaw(localOwner(), localDateKey(NOW))).toBe(todaysCopy);
  });

  it("hands over to the general next step when the record holds nothing to plan", async () => {
    render(<TodayPlan fallback={<p>Invented fallback</p>} />);
    await settle();
    expect(screen.getByText("Invented fallback")).toBeTruthy();
    expect(screen.getByText(/AXOM plans your day from what you do in it/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Plan for today" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Plan for today" })).toBeNull();
    expect(await savedPlanKeys()).toEqual([]);
  });

  it("offers a question missed in its block again as a retry", async () => {
    // New questions come from the module answered most recently, so one earlier answer sets it.
    const earlier = question("Invented Renal", [right(3)]);
    const only = question("Invented Renal");
    useStore.setState({ questions: [earlier, only] });
    render(<TodayPlan />);
    await settle();
    expect(blocks().map((item) => item.querySelector("h3")?.textContent)).toEqual(["Meet 1 new question in Invented Renal"]);
    act(() => { useStore.setState({ questions: useStore.getState().questions.map((entry) => entry.id === only.id ? { ...entry, status: "incorrect",
      attempts: [...entry.attempts, { at: NOW.toISOString(), status: "incorrect", answerKey: "B" }] } : entry) }); });
    expect(screen.getByText(/Done for today: 1 block finished\./)).toBeTruthy();
    expect(screen.getByText("More is ready: 1 block, about 2 min.")).toBeTruthy();
    vi.setSystemTime(NOW.getTime() + 60_000);
    await press(screen.getByRole("button", { name: "Add the next block" }));
    expect(blocks().map((item) => item.querySelector("h3")?.textContent)).toEqual(["Meet 1 new question in Invented Renal", "Retry 1 missed question in Invented Renal"]);
    expect(blocks()[1].getAttribute("aria-current")).toBe("step");
    expect(screen.queryByText(/Nothing else is waiting/)).toBeNull();
  });

  it("keeps a missed question in one retry block at a time, and offers it again only after another miss", async () => {
    const earlier = question("Invented Renal", [right(3)]);
    const only = question("Invented Renal");
    useStore.setState({ questions: [earlier, only] });
    const missAt = (at: number) => act(() => { useStore.setState({ questions: useStore.getState().questions.map((entry) => entry.id === only.id ? { ...entry, status: "incorrect",
      attempts: [...entry.attempts, { at: new Date(at).toISOString(), status: "incorrect", answerKey: "B" }] } : entry) }); });
    render(<TodayPlan />);
    await settle();
    missAt(NOW.getTime());
    vi.setSystemTime(NOW.getTime() + 60_000);
    await press(screen.getByRole("button", { name: "Add the next block" }));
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
    await press(screen.getByRole("button", { name: "Add the next block" }));
    expect(blocks()).toHaveLength(3);
    expect(screen.queryByText(/Also ready|More is ready/)).toBeNull();
  });

  it("says when the day is done and nothing else is waiting", async () => {
    const only = question("Invented Renal", [wrong(1)]);
    useStore.setState({ questions: [only] });
    render(<TodayPlan />);
    await settle();
    act(() => answerNow([only.id]));
    expect(screen.getByText(/Done for today: 1 block finished\./)).toBeTruthy();
    expect(screen.getByText(/Nothing else is waiting in your record/)).toBeTruthy();
  });
});

describe("questions that cannot be answered now", () => {
  /** Holds questions for review, as a doubted key does, or trusts them again. */
  const holdNow = (ids: readonly string[], needsReview = true) => act(() => {
    useStore.setState({ questions: useStore.getState().questions.map((entry) => ids.includes(entry.id) ? { ...entry, needsReview } : entry) });
  });
  const removeNow = (ids: readonly string[]) => act(() => {
    useStore.setState({ questions: useStore.getState().questions.filter((entry) => !ids.includes(entry.id)) });
  });
  const titles = () => blocks().map((item) => item.querySelector("h3")?.textContent);

  it("keeps a block open with nothing to start while its question waits for review, through a reload, and starts it once it is ready", async () => {
    const only = question("Invented Renal", [wrong(1)]);
    useStore.setState({ questions: [only] });
    const first = render(<TodayPlan />);
    await settle();
    holdNow([only.id]);
    let item = blocks()[0];
    expect(item.textContent).toContain("Nothing to answer now · 0 of 1 answered · 1 waiting for review");
    expect(item.className).not.toContain("done");
    expect(item.getAttribute("aria-current")).toBeNull();
    expect(within(item).queryByRole("button", { name: /^Start/ })).toBeNull();
    expect(within(item).getByRole("button", { name: /^Skip for today/ })).toBeTruthy();
    expect(screen.getByText(/0 of 1 block done\. Nothing left in the plan can be answered now\./)).toBeTruthy();
    expect(screen.queryByText(/Done for today/)).toBeNull();
    first.unmount();
    render(<TodayPlan />);
    await settle();
    expect(blocks()[0].textContent).toContain("1 waiting for review");
    holdNow([only.id], false);
    item = blocks()[0];
    expect(item.getAttribute("aria-current")).toBe("step");
    expect(screen.getByText(/0 of 1 block done · about \d+ min left of your 1 hour\./)).toBeTruthy();
    fireEvent.click(within(item).getByRole("button", { name: /^Start retry/ }));
    expect(takeRecommendedPractice(useStore.getState().questions)).toEqual([only.id]);
  });

  it("keeps an answer given in the block when the question is held afterwards", async () => {
    const only = question("Invented Renal", [wrong(1)]);
    useStore.setState({ questions: [only] });
    render(<TodayPlan />);
    await settle();
    act(() => answerNow([only.id]));
    holdNow([only.id]);
    expect(blocks()[0].textContent).toContain("Done · 1 of 1 answered");
    expect(screen.getByText(/Done for today: 1 block finished\./)).toBeTruthy();
  });

  it("starts only the questions that are ready, and names the one waiting for review", async () => {
    const cardio = many(3, () => question("Invented Cardio", [wrong(2)]));
    useStore.setState({ questions: cardio });
    render(<TodayPlan />);
    await settle();
    holdNow([cardio[0].id]);
    const item = blocks()[0];
    expect(item.textContent).toMatch(/About \d+ min · 0 of 3 answered · 1 waiting for review/);
    fireEvent.click(within(item).getByRole("button", { name: /^Start retry/ }));
    expect(takeRecommendedPractice(useStore.getState().questions)).toEqual([cardio[1].id, cardio[2].id]);
  });

  it("gives the next step to a block it can start, and lets a block with nothing to answer be skipped, put back and replanned away", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    holdNow(sure.map((entry) => entry.id));
    let items = blocks();
    expect(items[0].textContent).toContain("Nothing to answer now · 0 of 3 answered · 3 waiting for review");
    expect(within(items[0]).queryByRole("button", { name: /^Start/ })).toBeNull();
    expect(items[1].getAttribute("aria-current")).toBe("step");
    expect(within(items[1]).getByText("Next")).toBeTruthy();
    expect(within(items[1]).getByRole("button", { name: /^Start retry/ }).className).toContain("primary");
    const header = screen.getByText(/0 of 4 blocks done · about \d+ min left of your 1 hour\./).textContent ?? "";
    expect(Number(/about (\d+) min/.exec(header)?.[1])).toBeLessThan(44);
    await press(screen.getByRole("button", { name: "Skip for today: Recheck 3 answers you were sure of" }));
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect(screen.getByText(/0 of 3 blocks done/)).toBeTruthy();
    await press(screen.getByRole("button", { name: "Put back: Recheck 3 answers you were sure of" }));
    expect(blocks()[0].textContent).toContain("Nothing to answer now");
    await press(screen.getByRole("button", { name: "Replan from your record now" }));
    items = blocks();
    expect(titles()).not.toContain("Recheck 3 answers you were sure of");
    expect(items[0].getAttribute("aria-current")).toBe("step");
    expect(screen.queryByText(/Nothing to answer now/)).toBeNull();
  });

  it("names a question no longer in the bank, and keeps the block open until it is skipped", async () => {
    const pair = many(2, () => question("Invented Cardio", [wrong(2)]));
    useStore.setState({ questions: pair });
    render(<TodayPlan />);
    await settle();
    act(() => answerNow([pair[0].id]));
    removeNow([pair[1].id]);
    expect(blocks()[0].textContent).toContain("Nothing to answer now · 1 of 2 answered · 1 no longer in your bank");
    expect(within(blocks()[0]).queryByRole("button", { name: /^(Start|Continue)/ })).toBeNull();
    expect(screen.queryByText(/Done for today/)).toBeNull();
    await press(within(blocks()[0]).getByRole("button", { name: /^Skip for today/ }));
    expect(blocks()[0].textContent).toContain("Skipped for today");
  });
});

describe("course work", () => {
  // Invented rows: the course last worked in is Term 1/AAA 100/GOER, and Week 2 is its earliest unfinished week.
  const row = (id: string, path: string, passedAt?: string): TrackerItem => ({
    id, path, label: `Invented ${id}`, kind: "Lecture", passes: passedAt ? 1 : 0, ankiPasses: 0, yield: "none", updated: passedAt ?? ago(20),
    ...(passedAt ? { passEvents: [{ id: `pass-${id}`, method: "study" as const, at: passedAt }] } : {}),
  } as TrackerItem);
  const courseRows = () => [
    row("worked", "Term 1/AAA 100/GOER/Week 1", ago(1)),
    row("a1", "Term 1/AAA 100/GOER/Week 2"), row("a2", "Term 1/AAA 100/GOER/Week 2"),
    row("week-3", "Term 1/AAA 100/GOER/Week 3"), row("course-b", "Term 1/BBB 100/GOER/Week 2"), row("term-2", "Term 2/AAA 100/GOER/Week 2"),
  ];
  /** A pass recorded now on one row, the way the Course Tracker records one. */
  const passNow = (id: string) => act(() => {
    useStore.setState({ tracker: useStore.getState().tracker.map((item) => item.id === id ? { ...item, passes: item.passes + 1, updated: NOW.toISOString(),
      passEvents: [...(item.passEvents ?? []), { id: `now-${id}`, method: "study" as const, at: NOW.toISOString() }] } : item) });
  });
  const courseBlock = () => blocks().find((item) => item.querySelector("h3")?.textContent === "Continue GOER, Week 2")!;

  it("is done only after a pass on one of its own rows, and still knows its rows after a reload", async () => {
    useStore.setState({ tracker: courseRows() });
    const first = render(<TodayPlan />);
    await settle();
    expect(courseBlock().textContent).toContain("One 25 min focus sprint");
    // Passes in a later week, another course and another term are not this block's work.
    for (const elsewhere of ["week-3", "course-b", "term-2"]) passNow(elsewhere);
    expect(courseBlock().className).not.toContain("done");
    expect(courseBlock().getAttribute("aria-current")).toBe("step");
    expect((await savedPlan()).blocks).toEqual([expect.objectContaining({ kind: "continue-course", trackerIds: ["a1", "a2"] })]);
    first.unmount();
    render(<TodayPlan />);
    await settle();
    expect(courseBlock().className).not.toContain("done");
    passNow("a2");
    expect(courseBlock().className).toContain("done");
    expect(courseBlock().textContent).toContain("Done · a course pass is recorded");
    cleanup();
    render(<TodayPlan />);
    await settle();
    expect(courseBlock().className).toContain("done");
  });

  it("keeps course work saved without its rows open whatever is passed, and names the rows once replanned", async () => {
    useStore.setState({ tracker: courseRows() });
    const joined = NOW.getTime() - 60_000;
    await writeSaved({ version: 2, owner: localOwner(), dayKey: today(), budget: 60, skipped: [], blocks: [{
      id: `continue-course:goer:2@${joined}`, kind: "continue-course", title: "Continue GOER, Week 2", reason: "Invented earlier reason.",
      minutes: 25, route: "tracker", actionLabel: "Open Course Tracker", addedAt: joined }] });
    render(<TodayPlan />);
    await settle();
    expect(courseBlock().textContent).toContain("One 25 min focus sprint · Replan so AXOM can mark it done");
    passNow("a1");
    expect(courseBlock().className).not.toContain("done");
    await press(screen.getByRole("button", { name: "Replan from your record now" }));
    // The fresh block names the row still not started, so the pass made before it does not finish it.
    expect((await savedPlan()).blocks).toEqual([expect.objectContaining({ kind: "continue-course", trackerIds: ["a2"] })]);
    expect(courseBlock().className).not.toContain("done");
    expect(courseBlock().textContent).not.toContain("Replan so AXOM");
    passNow("a2");
    expect(courseBlock().className).toContain("done");
  });
});

describe("saved days", () => {
  it("keeps the newest seven saved days when it opens a day with nothing to plan", async () => {
    const days = Array.from({ length: 9 }, (_, index) => `2026-11-${String(20 + index).padStart(2, "0")}`);
    for (const day of days) {
      await planStore("readwrite", store => browserPut.call(store, JSON.stringify({ version: 2, owner: localOwner(), dayKey: day, budget: 60, blocks: [], skipped: [] }),
        storedPlanKey(localOwner(), day)) as IDBRequest<IDBValidKey>);
    }
    render(<TodayPlan fallback={<p>Invented fallback</p>} />);
    await settle();
    expect(screen.getByText("Invented fallback")).toBeTruthy();
    expect(await savedPlanKeys()).toEqual(days.slice(-7).map(day => storedPlanKey(localOwner(), day)).sort());
  });
});

describe("whose plan it is", () => {
  const SURE_TITLE = "Recheck 3 answers you were sure of";
  /** An account signs in. Its workspace is not open yet, so nothing of a plan is shown or saved. */
  function signIn(accountId: string | undefined) {
    act(() => { setQuestionAttachmentAccount(accountId); });
  }
  /** The account's own workspace opens, as an authenticated restore does. */
  async function openWorkspace(accountId: string, questions: QuestionRecord[]) {
    act(() => {
      useStore.getState().replaceAll({ ...makeSeed(), questions, tracker: [], logs: [], quizSessions: [], cardReviews: [], questionSets: [], activeDayKey: localDateKey(NOW) }, accountId);
    });
    await settle();
  }
  const waiting = () => screen.queryByText("Plan for today is waiting for this account's workspace to open on this device.");
  const accountOwner = (id: string): QuizRecoveryOwner => ({ accountOwner: `account:${id}`, profileUserId: useStore.getState().profile.userId });

  it("never shows one account's plan to the next, even with the same question IDs, and keeps it for the first", async () => {
    seedRecord();
    const questionsA = useStore.getState().questions;
    signIn("invented-a");
    await openWorkspace("invented-a", questionsA);
    render(<TodayPlan />);
    await settle();
    await press(screen.getByRole("button", { name: `Skip for today: ${SURE_TITLE}` }));
    expect((await savedPlan(accountOwner("invented-a"))).skipped).toHaveLength(1);

    // B signs in on the same device, the same day. Until B's workspace opens, the page shows no plan at all.
    signIn("invented-b");
    expect(waiting()).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Plan for today" })).toBeNull();
    expect(screen.queryByText(SURE_TITLE)).toBeNull();
    // B's workspace holds the same shared question IDs, unanswered.
    await openWorkspace("invented-b", questionsA.map((entry) => ({ ...entry, status: "unseen", attempts: [] })));
    expect(waiting()).toBeNull();
    expect(screen.queryByText(SURE_TITLE)).toBeNull();
    expect(screen.queryByText("Skipped for today")).toBeNull();
    expect(blocks()[0].getAttribute("aria-current")).toBe("step");
    expect(await savedPlan(accountOwner("invented-b"))).toMatchObject({ owner: { accountOwner: "account:invented-b" }, skipped: [] });

    // A comes back: A's own plan, skip and all, is still there.
    signIn("invented-a");
    expect(waiting()).toBeTruthy();
    await openWorkspace("invented-a", questionsA);
    expect(blocks()[0].querySelector("h3")?.textContent).toBe(SURE_TITLE);
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect(await savedPlanKeys()).toEqual([storedPlanKey(accountOwner("invented-a"), today()), storedPlanKey(accountOwner("invented-b"), today())].sort());
  });

  it("gives an account with nothing to plan the hand-over, never the last account's plan", async () => {
    seedRecord();
    signIn("invented-a");
    await openWorkspace("invented-a", useStore.getState().questions);
    render(<TodayPlan fallback={<p>Invented fallback</p>} />);
    await settle();
    expect(blocks()[0].querySelector("h3")?.textContent).toBe(SURE_TITLE);
    signIn("invented-b");
    await openWorkspace("invented-b", []);
    expect(screen.getByText("Invented fallback")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Plan for today" })).toBeNull();
    expect(screen.queryByText(SURE_TITLE)).toBeNull();
    expect(await savedPlanKeys()).toEqual([storedPlanKey(accountOwner("invented-a"), today())]);
  });

  it("keeps a guest's plan apart from the account that signs in, and gives it back after sign-out and reload", async () => {
    seedRecord();
    const guest = localOwner();
    render(<TodayPlan />);
    await settle();
    await press(screen.getByRole("button", { name: `Skip for today: ${SURE_TITLE}` }));
    const guestPlan = await savedPlan(guest);
    expect(guestPlan.skipped).toHaveLength(1);

    signIn("invented-a");
    expect(waiting()).toBeTruthy();
    // A keeps this device's workspace as its own: A gets a plan of its own, and the guest's stays as it was.
    act(() => { recordWorkspaceHydration("invented-a", useStore.getState().journal); });
    await settle();
    expect(blocks()[0].getAttribute("aria-current")).toBe("step");
    expect((await savedPlan(accountOwner("invented-a"))).skipped).toEqual([]);
    expect(await savedPlan(guest)).toEqual(guestPlan);

    signIn(undefined);
    await settle();
    expect(blocks()[0].textContent).toContain("Skipped for today");
    cleanup();
    render(<TodayPlan />);
    await settle();
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect((await savedPlan(accountOwner("invented-a"))).skipped).toEqual([]);
  });

  it("saves nothing for a press made while the account changes", async () => {
    seedRecord();
    signIn("invented-a");
    await openWorkspace("invented-a", useStore.getState().questions);
    render(<TodayPlan />);
    await settle();
    const before = await savedPlan(accountOwner("invented-a"));
    // The account changes after the page was drawn and before the press reaches it.
    window.addEventListener("click", () => setQuestionAttachmentAccount("invented-b"), { capture: true, once: true });
    await press(screen.getByRole("button", { name: `Skip for today: ${SURE_TITLE}` }));
    expect(await savedPlan(accountOwner("invented-a"))).toEqual(before);
    expect(await savedPlanKeys()).toEqual([storedPlanKey(accountOwner("invented-a"), today())]);
    expect(waiting()).toBeTruthy();
  });

  it.each(["account", "study day"] as const)("removes no saved day when the %s changes as the opening lists them, and only a current page keeps the newest seven", async change => {
    seedRecord();
    signIn("invented-a");
    await openWorkspace("invented-a", useStore.getState().questions);
    const owner = accountOwner("invented-a");
    const opened = today();
    const older = Array.from({ length: 9 }, (_, index) => `2026-11-${String(21 + index).padStart(2, "0")}`);
    for (const day of older) await planStore("readwrite", store => store.put(JSON.stringify({ dayKey: day }), storedPlanKey(owner, day)));
    // The opening lists the saved days to keep the newest seven, and the account or day changes just then.
    const listKeys = FakeObjectStore.prototype.getAllKeys;
    const remove = FakeObjectStore.prototype.delete;
    let opening: IDBTransaction | null = null;
    const removedByOpening: string[] = [];
    const listed = vi.spyOn(FakeObjectStore.prototype, "getAllKeys").mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["getAllKeys"]>) {
      const request = listKeys.apply(this, args);
      if (this.name === DAY_PLAN_STORE && !opening) {
        opening = this.transaction;
        request.addEventListener("success", () => {
          if (change === "account") setQuestionAttachmentAccount("invented-b");
          else useStore.setState({ activeDayKey: "2026-12-10" });
        });
      }
      return request;
    } as never);
    const removed = vi.spyOn(FakeObjectStore.prototype, "delete").mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["delete"]>) {
      if (this.transaction === opening) removedByOpening.push(String(args[0]));
      return remove.apply(this, args);
    } as never);
    render(<TodayPlan />);
    await settle();
    listed.mockRestore();
    removed.mockRestore();
    expect(opening).not.toBeNull();
    expect(removedByOpening).toEqual([]);
    const olderKeys = older.map(day => storedPlanKey(owner, day));
    if (change === "account") {
      // Nothing opens for an account whose workspace has not opened: every day stays, with today's plan saved before the change.
      expect(waiting()).toBeTruthy();
      expect(await savedPlanKeys()).toEqual([...olderKeys, storedPlanKey(owner, opened)].sort());
    } else {
      // The next day's page opens and keeps the newest seven days.
      expect(await savedPlan(owner, "2026-12-10")).toMatchObject({ dayKey: "2026-12-10" });
      expect(await savedPlanKeys()).toEqual([...olderKeys.slice(4), storedPlanKey(owner, opened), storedPlanKey(owner, "2026-12-10")].sort());
    }
  });

  it("carries on from another tab's save for the same owner and ignores other owners' saves", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    const plan = await savedPlan();
    const otherOwner = { accountOwner: "device", profileUserId: "other-guest" };
    await otherTabSaves({ ...plan, owner: otherOwner, skipped: [plan.blocks[1].id] }, otherOwner);
    expect(screen.queryByText("Skipped for today")).toBeNull();
    await otherTabSaves({ ...plan, skipped: [plan.blocks[0].id] });
    expect(blocks()[0].textContent).toContain("Skipped for today");
    expect(blocks()[1].getAttribute("aria-current")).toBe("step");
  });

  it("offers to finish only this owner's unfinished block", async () => {
    seedRecord();
    const run = (recoveryOwner?: QuizRecoveryOwner) => JSON.stringify({
      mode: "tutor", poolIds: ["plan-run-1", "plan-run-2", "plan-run-3"], index: 0, answers: [], revealed: false,
      startedAt: NOW.toISOString(), timed: false, filters: {}, runId: "invented-run", ...(recoveryOwner ? { recoveryOwner } : {}),
    });
    // A run another local profile left, and one no owner claims, are not this owner's to finish.
    localStorage.setItem(activeQuizOwnerKey({ accountOwner: "device", profileUserId: "other-guest" }), run({ accountOwner: "device", profileUserId: "other-guest" }));
    localStorage.setItem(STORAGE_KEYS.quizActiveSession, run());
    render(<TodayPlan />);
    await settle();
    expect(screen.queryByText("Finish the block you started")).toBeNull();
    cleanup();
    await clearSaved();
    localStorage.setItem(activeQuizOwnerKey(localOwner()), run(localOwner()));
    render(<TodayPlan />);
    await settle();
    expect(blocks()[0].querySelector("h3")?.textContent).toBe("Finish the block you started");
    expect(blocks()[0].textContent).toContain("About 5 min");
  });

  it("never marks the unfinished block done while its saved copy cannot be read, and writes nothing over it", async () => {
    seedRecord();
    const owner = localOwner();
    const ownerKey = activeQuizOwnerKey(owner);
    const saved = JSON.stringify({
      mode: "tutor", poolIds: ["plan-run-1", "plan-run-2", "plan-run-3"], index: 0, answers: [], revealed: false,
      startedAt: NOW.toISOString(), timed: false, filters: {}, runId: "invented-run", recoveryOwner: owner,
    });
    localStorage.setItem(ownerKey, saved);
    render(<TodayPlan />);
    await settle();
    const RESUME = "Finish the block you started";
    const UNREADABLE = "Not marked done · the block saved on this device cannot be read right now";
    const resume = () => within(blocks()[0]).queryByRole("button", { name: `Resume: ${RESUME}` });
    const heading = () => screen.getByRole("region", { name: "Plan for today" }).querySelector(".today-plan-head p")?.textContent ?? "";
    const reopen = async () => { cleanup(); render(<TodayPlan />); await settle(); };
    expect(blocks()[0].querySelector("h3")?.textContent).toBe(RESUME);
    expect(resume()).not.toBeNull();
    const planBefore = await savedRaw();

    // A damaged copy: the block stays open with nothing to start, and the next block is the step to take.
    localStorage.setItem(ownerKey, "{damaged");
    await reopen();
    expect(blocks()[0].querySelector("h3")?.textContent).toBe(RESUME);
    expect(blocks()[0].textContent).toContain(UNREADABLE);
    expect(blocks()[0].className).toContain("open");
    expect(resume()).toBeNull();
    expect(within(blocks()[0]).getByRole("button", { name: `Skip for today: ${RESUME}` })).toBeTruthy();
    expect(blocks()[0].getAttribute("aria-current")).toBeNull();
    expect(blocks()[1].getAttribute("aria-current")).toBe("step");
    expect(heading()).toMatch(/^0 of /);
    expect(localStorage.getItem(ownerKey)).toBe("{damaged");

    // A refused read is read the same way.
    localStorage.setItem(ownerKey, saved);
    const read = Storage.prototype.getItem;
    const refuse = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
      if (key === ownerKey) throw new DOMException("Invented refusal", "SecurityError");
      return read.call(this, key);
    });
    await reopen();
    expect(blocks()[0].textContent).toContain(UNREADABLE);
    expect(resume()).toBeNull();
    expect(heading()).toMatch(/^0 of /);
    refuse.mockRestore();

    // Once the copy reads again the block can be resumed, and only once no copy is saved is it done.
    await reopen();
    expect(resume()).not.toBeNull();
    expect(localStorage.getItem(ownerKey)).toBe(saved);
    localStorage.removeItem(ownerKey);
    await reopen();
    expect(blocks()[0].textContent).toContain("Done · no unfinished block is saved");
    expect(heading()).toMatch(/^1 of /);
    // Reading the run never changed the saved plan.
    expect(await savedRaw()).toBe(planBefore);
  });

  // The two cases below describe the plan as it reads saved runs now (FORGE R592), not a decided rule.
  describe("as the saved run is read now", () => {
    const RESUME = "Finish the block you started";
    const resume = () => within(blocks()[0]).queryByRole("button", { name: `Resume: ${RESUME}` });
    const heading = () => screen.getByRole("region", { name: "Plan for today" }).querySelector(".today-plan-head p")?.textContent ?? "";
    const reopen = async () => { cleanup(); render(<TodayPlan />); await settle(); };
    const runCopy = (owner: QuizRecoveryOwner, runId: string, size: number) => JSON.stringify({
      mode: "tutor", poolIds: Array.from({ length: size }, (_, index) => `${runId}-q${index + 1}`), index: 0, answers: [], revealed: false,
      startedAt: NOW.toISOString(), timed: false, filters: {}, runId, recoveryOwner: owner,
    });

    it("holds the block back on a damaged copy this tab points to, while Question Bank still resumes this owner's own copy", async () => {
      seedRecord();
      const owner = localOwner();
      const ownCopy = runCopy(owner, "invented-run", 3);
      localStorage.setItem(activeQuizOwnerKey(owner), ownCopy);
      render(<TodayPlan />);
      await settle();
      expect(resume()).not.toBeNull();
      const planBefore = await savedRaw();

      const pointed = activeQuizRunKey("invented-run", owner);
      sessionStorage.setItem(`${ACTIVE_QUIZ_RUN_ID_KEY}:${quizRecoveryOwnerSuffix(owner)}`, "invented-run");
      localStorage.setItem(pointed, "{damaged");
      await reopen();
      expect(blocks()[0].textContent).toContain("Not marked done · the block saved on this device cannot be read right now");
      expect(resume()).toBeNull();
      expect(heading()).toMatch(/^0 of /);
      // Question Bank's own reader passes over the damaged copy and resumes the intact one.
      expect(readActiveQuiz(owner)).toEqual(expect.objectContaining({ runId: "invented-run", poolIds: ["invented-run-q1", "invented-run-q2", "invented-run-q3"] }));
      expect(localStorage.getItem(pointed)).toBe("{damaged");
      expect(localStorage.getItem(activeQuizOwnerKey(owner))).toBe(ownCopy);

      // Once the damaged copy is gone the block can be resumed again.
      localStorage.removeItem(pointed);
      await reopen();
      expect(resume()).not.toBeNull();
      expect(await savedRaw()).toBe(planBefore);
    });

    it("names no run: a run started after the first one finished opens the same block again until it is gone too", async () => {
      seedRecord();
      const owner = localOwner();
      localStorage.setItem(activeQuizOwnerKey(owner), runCopy(owner, "run-a", 3));
      render(<TodayPlan />);
      await settle();
      expect(blocks()[0].querySelector("h3")?.textContent).toBe(RESUME);
      expect(blocks()[0].textContent).toContain("About 5 min");
      const planBefore = await savedRaw();

      localStorage.removeItem(activeQuizOwnerKey(owner));
      await reopen();
      expect(blocks()[0].textContent).toContain("Done · no unfinished block is saved");
      expect(heading()).toMatch(/^1 of /);

      // Run B, larger than A: the block A was planned for is open again, with A's estimate, and no second block is added.
      localStorage.setItem(activeQuizOwnerKey(owner), runCopy(owner, "run-b", 5));
      await reopen();
      expect(resume()).not.toBeNull();
      expect(blocks()[0].textContent).toContain("About 5 min");
      expect(heading()).toMatch(/^0 of /);
      expect(blocks().filter(entry => entry.querySelector("h3")?.textContent === RESUME)).toHaveLength(1);

      localStorage.removeItem(activeQuizOwnerKey(owner));
      await reopen();
      expect(blocks()[0].textContent).toContain("Done · no unfinished block is saved");
      expect(heading()).toMatch(/^1 of /);
      expect(await savedRaw()).toBe(planBefore);
    });
  });
});

describe("recorded today", () => {
  it("shows the Study report's own numbers for today, with held keys and shared IDs read the same way", async () => {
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
    await settle();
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
  const skipButton = (panel: HTMLElement, title: string) => within(panel).getByRole("button", { name: `Skip for today: ${title}` });
  const skipIn = (panel: HTMLElement, title: string) => press(skipButton(panel, title));
  /** From here every write of the plan fails, as when the device is out of room. */
  function refusePlanSaves() {
    return vi.spyOn(FakeObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (this.name === DAY_PLAN_STORE) throw new DOMException("Invented quota", "QuotaExceededError");
      return browserPut.call(this, value, key);
    });
  }
  const idOf = (plan: { blocks: Array<{ id: string; title: string }> }, title: string) => plan.blocks.find(entry => entry.title === title)!.id;

  it("keeps a skip pressed in each of two tabs at the same moment, even when neither hears of the other", async () => {
    // No broadcast channel: neither panel is ever told of the other's save. Each press is still made on the newest copy, in one transaction.
    vi.stubGlobal("BroadcastChannel", undefined);
    seedRecord();
    render(<><TodayPlan /><TodayPlan /></>);
    await settle();
    const [tabA, tabB] = panels();
    // Both presses land before either save finishes.
    fireEvent.click(skipButton(tabA, SURE));
    fireEvent.click(skipButton(tabB, CARDIO));
    await settle();
    const saved = await savedPlan();
    expect([...saved.skipped].sort()).toEqual([idOf(saved, SURE), idOf(saved, CARDIO)].sort());
    // The second save was made on the first, so that panel shows both skips.
    expect(within(tabA).getAllByText("Skipped for today").length + within(tabB).getAllByText("Skipped for today").length).toBe(3);
  });

  it("never replaces a plan another tab saved before this page opened", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    const mine = await savedPlan();
    const theirs = { ...mine, skipped: [mine.blocks[1].id] };
    cleanup();
    await writeSaved(theirs);
    render(<TodayPlan />);
    await settle();
    expect(await savedRaw()).toBe(JSON.stringify(theirs));
    expect(blocks()[1].textContent).toContain("Skipped for today");
  });

  it("leaves another tab's copy alone when it is for another day or names questions this page does not hold", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    const mine = await savedPlan();
    const tomorrow = { ...mine, dayKey: "2026-12-10" };
    const elsewhere = { ...mine, blocks: [{ ...mine.blocks[0], questionIds: ["held-elsewhere"] }], skipped: [] };
    for (const theirs of [tomorrow, elsewhere]) {
      await otherTabSaves(theirs);
      // This page keeps its plan on screen without writing over the other tab's copy, so the two never take turns replacing each other.
      expect(blocks()[0].querySelector("h3")?.textContent).toBe(SURE);
      expect(await savedRaw()).toBe(JSON.stringify(theirs));
    }
    // The learner's own change here is saved as usual.
    await press(screen.getByRole("button", { name: `Skip for today: ${SURE}` }));
    const saved = await savedPlan();
    expect(saved.dayKey).toBe("2026-12-09");
    expect(saved.blocks[0].title).toBe(SURE);
    expect(saved.skipped).toEqual([saved.blocks[0].id]);
    expect(blocks()[0].textContent).toContain("Skipped for today");
  });

  it("says when the plan could not be saved, keeps changes on the page, and saves them once it can", async () => {
    seedRecord();
    const refusing = refusePlanSaves();
    render(<TodayPlan />);
    await settle();
    expect(screen.getByText(UNSAVED)).toBeTruthy();
    await press(screen.getByRole("button", { name: `Skip for today: ${SURE}` }));
    await press(screen.getByRole("button", { name: `Skip for today: ${CARDIO}` }));
    expect(screen.getAllByText("Skipped for today")).toHaveLength(2);
    expect(screen.getByText(UNSAVED)).toBeTruthy();
    expect(await savedPlanKeys()).toEqual([]);
    refusing.mockRestore();
    await press(screen.getByRole("button", { name: `Put back: ${SURE}` }));
    expect((await savedPlan()).skipped).toHaveLength(1);
    expect(screen.getAllByText("Skipped for today")).toHaveLength(1);
    expect(screen.queryByText(UNSAVED)).toBeNull();
  });

  it("shows the plan as not saved when its database does not answer, instead of nothing at all, and saves it once it does", async () => {
    seedRecord();
    const restore = setDayPlanStallForTests(40);
    // Another page holds the database and a delete waits on it, so this page's open hears nothing.
    const holder = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DAY_PLAN_DB, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore(DAY_PLAN_STORE); };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    const deleting = indexedDB.deleteDatabase(DAY_PLAN_DB);
    const deleted = new Promise(resolve => { deleting.onsuccess = resolve; deleting.onerror = resolve; });
    try {
      render(<TodayPlan />);
      await act(async () => { await Promise.race([settleDayPlanWorkForTests(), new Promise(resolve => setTimeout(resolve, 400))]); });
      await act(async () => { await Promise.race([settleDayPlanWorkForTests(), new Promise(resolve => setTimeout(resolve, 400))]); });
      expect(blocks()[0].querySelector("h3")?.textContent).toBe(SURE);
      expect(screen.getByText(UNSAVED)).toBeTruthy();
    } finally {
      holder.close();
      await deleted;
      restore();
    }
    await press(screen.getByRole("button", { name: "Try saving again" }));
    expect(screen.queryByText(UNSAVED)).toBeNull();
    expect((await savedPlan()).blocks).toHaveLength(4);
  });

  it("builds, saves and changes the plan when this site's local storage is refused, and never says it was not saved", async () => {
    seedRecord();
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    // From here on, as in a browser that blocks site storage, reaching local storage throws.
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new DOMException("Invented refusal", "SecurityError"); } });
    try {
      render(<TodayPlan />);
      await settle();
      expect(blocks()[0].querySelector("h3")?.textContent).toBe(SURE);
      expect(screen.getByRole("button", { name: "1 hour" }).getAttribute("aria-pressed")).toBe("true");
      await press(screen.getByRole("button", { name: `Skip for today: ${SURE}` }));
      await press(screen.getByRole("button", { name: "30 min" }));
      expect(screen.getByRole("button", { name: "30 min" }).getAttribute("aria-pressed")).toBe("true");
      expect(screen.queryByText(UNSAVED)).toBeNull();
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    }
    expect(await savedPlan()).toMatchObject({ budget: 30, skipped: [expect.any(String)] });
    // The chosen time could not be remembered for tomorrow, so tomorrow starts from the usual hour.
    expect(localStorage.getItem(DAY_BUDGET_KEY)).toBeNull();
  });

  it("keeps changes it could not save when another tab saves, and saves both once it can", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    const mine = await savedPlan();
    const refusing = refusePlanSaves();
    await skipIn(panels()[0], SURE);
    expect(screen.getByText(UNSAVED)).toBeTruthy();
    // Another tab saves its own skip, and its message arrives here.
    await otherTabSaves({ ...mine, skipped: [idOf(mine, CARDIO)] });
    // This page keeps its skip and the note, and shows the other tab's skip too. The saved copy is the other tab's.
    expect(screen.getByRole("button", { name: `Put back: ${SURE}` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `Put back: ${CARDIO}` })).toBeTruthy();
    expect(screen.getByText(UNSAVED)).toBeTruthy();
    expect((await savedPlan()).skipped).toEqual([idOf(mine, CARDIO)]);
    // Trying again while saving still fails says so and changes nothing.
    await press(screen.getByRole("button", { name: "Try saving again" }));
    expect(screen.getByRole("alert").textContent).toBe("Saving still did not work on this device.");
    expect((await savedPlan()).skipped).toEqual([idOf(mine, CARDIO)]);
    refusing.mockRestore();
    await press(screen.getByRole("button", { name: "Try saving again" }));
    expect((await savedPlan()).skipped).toEqual([idOf(mine, CARDIO), idOf(mine, SURE)]);
    expect(screen.queryByText(UNSAVED)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never writes changes it could not save over a newer copy, even when the other tab's message never arrives", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    const mine = await savedPlan();
    const third = mine.blocks.map((entry: { title: string }) => entry.title).find((title: string) => title !== SURE && title !== CARDIO)!;
    const refusing = refusePlanSaves();
    await skipIn(panels()[0], SURE);
    expect(screen.getByText(UNSAVED)).toBeTruthy();
    await writeSaved({ ...mine, skipped: [idOf(mine, CARDIO)] });
    refusing.mockRestore();
    // Saving works again and the learner skips one more block: all three skips are saved, the other tab's first.
    await skipIn(panels()[0], third);
    expect((await savedPlan()).skipped).toEqual([idOf(mine, CARDIO), idOf(mine, SURE), idOf(mine, third)]);
    expect(screen.getAllByText("Skipped for today")).toHaveLength(3);
    expect(screen.queryByText(UNSAVED)).toBeNull();
  });

  it("keeps changes it could not save when the saved copy is cleared", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    const refusing = refusePlanSaves();
    await skipIn(panels()[0], SURE);
    await clearSaved();
    expect(screen.getByRole("button", { name: `Put back: ${SURE}` })).toBeTruthy();
    expect(screen.getByText(UNSAVED)).toBeTruthy();
    refusing.mockRestore();
    await press(screen.getByRole("button", { name: "Try saving again" }));
    const saved = await savedPlan();
    expect(saved.skipped).toEqual([idOf(saved, SURE)]);
    expect(screen.queryByText(UNSAVED)).toBeNull();
  });

  it("shows a full day instead of offering one more block", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    const mine = await savedPlan();
    const full = { ...mine, blocks: Array.from({ length: 24 }, (_, index) => ({ ...mine.blocks[0], id: `${mine.blocks[0].id}-${index}`, addedAt: index })) };
    await otherTabSaves(full);
    expect(blocks()).toHaveLength(24);
    expect(screen.getByText(/Plan for today is full at 24 blocks\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Question Bank" }).getAttribute("href")).toBe("#questions");
    expect(screen.queryByRole("button", { name: "Add the next block" })).toBeNull();
  });
});

describe("same-millisecond identity across mounted tabs", () => {
  it("does not let a stale tab skip a newly replanned block with the old identity", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    seedRecord();
    render(<><TodayPlan /><TodayPlan /></>);
    await settle();
    const before = await savedPlan();
    const [tabA, tabB] = screen.getAllByRole("region", {name: "Plan for today"});
    fireEvent.click(within(tabA).getByRole("button", {name: "Replan from your record now"}));
    await settle();
    const replaced = await savedPlan();
    fireEvent.click(within(tabB).getByRole("button", {name: /^Skip for today: Recheck/}));
    await settle();
    expect((await savedPlan()).skipped).toEqual([]);
    expect(replaced.blocks[0].id).not.toBe(before.blocks[0].id);
    cleanup();
    render(<TodayPlan />);
    await settle();
    expect((await savedPlan()).blocks[0].id).toBe(replaced.blocks[0].id);
    expect(screen.queryByText("Skipped for today")).toBeNull();
  });
});


describe("operation identity on failed-save recovery", () => {
  it("keeps a skip made against a failed replan when the draft is replayed and saved", async () => {
    seedRecord();
    render(<TodayPlan />);
    await settle();
    const original = await savedRaw();
    const refuse = vi.spyOn(FakeObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (this.name === DAY_PLAN_STORE) throw new DOMException("Invented quota", "QuotaExceededError");
      return browserPut.call(this, value, key);
    });
    try {
      await press(screen.getByRole("button", {name: "Replan from your record now"}));
      await press(screen.getByRole("button", {name: /^Skip for today: Recheck/}));
      expect(screen.getAllByText("Skipped for today")).toHaveLength(1);
      expect(await savedRaw()).toBe(original);
    } finally {
      refuse.mockRestore();
    }
    await press(screen.getByRole("button", {name: "Try saving again"}));
    const recovered = await savedPlan();
    expect(recovered.blocks[0].id).not.toBe(JSON.parse(String(original)).blocks[0].id);
    expect(recovered.skipped).toEqual([recovered.blocks[0].id]);
    cleanup();
    render(<TodayPlan />);
    await settle();
    expect(screen.getAllByText("Skipped for today")).toHaveLength(1);
  });
});
