import { describe, expect, it } from "vitest";
import { makeSeed } from "./seed";
import { localDateKey } from "./dailyRollover";
import type { NoctyriumState, TrackerItem } from "./types";
import type { QuestionAttempt, QuestionRecord } from "./questions";
import { buildStudyRecord } from "./studyRecord";
import {
  addNextBlock, ASSUMED_SECONDS_PER_QUESTION, blockProgress, candidateBlocks, changeDayPlan, COURSE_BLOCK_MINUTES, createDayPlan, DAY_BUDGET_KEY,
  DAY_PLAN_PREFIX, dayPace, dayPlanKey, DEFAULT_DAY_BUDGET, fitToBudget, lastDayBudget, MAX_PLANNED_BLOCKS, MAX_SAVED_DAY_BLOCKS, planFitsRecord,
  planIsFull, readDayPlan, replanDay, saveDayBudget, saveDayPlan,
  releasedQuestions, replayChanges, trackerPassesSince, unclaimedBlocks, type BlockClaims, type BlockStatus, type DayBlock, type DayPlanEdit, type DayPlanOwner,
  type DayPlanSnapshot, type ProgressContext,
} from "./dayPlan";

// Invented questions only.
const NOW = new Date("2026-12-09T15:00:00");
const at = (days: number, hours = 0) => new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000).toISOString();
function question(id: string, attempts: QuestionAttempt[] = [], patch: Partial<QuestionRecord> = {}): QuestionRecord {
  return { id, source: "imported", stem: `Invented stem ${id}`, options: [{ key: "A", text: "One" }, { key: "B", text: "Two" }], correctKey: "A",
    status: attempts.at(-1)?.status ?? "unseen", tags: [], attempts, createdAt: at(40), updatedAt: at(40), module: "Invented Renal", ...patch };
}
const wrong = (days: number, patch: Partial<QuestionAttempt> = {}): QuestionAttempt => ({ at: at(days), status: "incorrect", answerKey: "B", ...patch });
const right = (days: number, patch: Partial<QuestionAttempt> = {}): QuestionAttempt => ({ at: at(days), status: "correct", answerKey: "A", ...patch });
function workspace(patch: Partial<NoctyriumState>): NoctyriumState {
  return { ...makeSeed(), questions: [], tracker: [], logs: [], quizSessions: [], cardReviews: [], questionSets: [], activeDayKey: localDateKey(NOW), ...patch };
}
const assumed = { seconds: ASSUMED_SECONDS_PER_QUESTION, measured: false };
const block = (id: string, minutes: number, patch: Partial<DayBlock> = {}): DayBlock => ({
  id, kind: "retry-missed", title: `Invented ${id}`, reason: "Invented reason.", minutes, questionIds: [`${id}-q`], actionLabel: "Start", ...patch,
});
const context = (patch: Partial<ProgressContext> = {}): ProgressContext => ({ skipped: new Set(), activeRun: null, passesSince: () => 0, ...patch });
// Invented owners: two accounts, and two local profiles on one device.
const GUEST: DayPlanOwner = { accountOwner: "device", profileUserId: "invented-guest" };
const OTHER_GUEST: DayPlanOwner = { accountOwner: "device", profileUserId: "other-guest" };
const ACCOUNT_A: DayPlanOwner = { accountOwner: "account:invented-a", profileUserId: "invented-guest" };
const ACCOUNT_B: DayPlanOwner = { accountOwner: "account:invented-b", profileUserId: "invented-guest" };
/** Block progress for claiming, by block id: [id, status, questions answered wrong since it joined]. */
function claims(...entries: Array<[string, BlockStatus, string[]?]>): BlockClaims {
  return new Map(entries.map(([id, status, missedIds = []]) => [id, { status, missedIds }]));
}
function memoryStorage() {
  const store = new Map<string, string>();
  return { store, getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
}

describe("plan for today", () => {
  it("uses the learner's typical answer time once six answers are timed, and a stated assumption before", () => {
    const five = buildStudyRecord(Array.from({ length: 5 }, (_, index) => question(`t${index}`, [right(1, { timeSpentSeconds: 40 })])), NOW);
    expect(dayPace(five)).toEqual(assumed);
    const six = buildStudyRecord(Array.from({ length: 6 }, (_, index) => question(`t${index}`, [right(1, { timeSpentSeconds: 40 + index * 10 })])), NOW);
    expect(dayPace(six)).toEqual({ seconds: 65, measured: true });
  });

  it("orders blocks by what matters most and adds due reviews after misses, each question once", () => {
    const state = workspace({ questions: [
      question("sure", [wrong(2, { certainty: "sure" })]),
      question("miss", [wrong(3)]),
      question("due-1", [right(10)], { reviewDueAt: at(3) }),
      question("due-2", [right(10)], { reviewDueAt: at(1) }),
      question("missed-and-due", [wrong(4)], { reviewDueAt: at(1) }),
      question("new"),
      question("flag", [], { marked: true, module: "Invented Cardio" }),
    ] });
    const record = buildStudyRecord(state.questions, NOW);
    const blocks = candidateBlocks(state, record, { total: 7 }, assumed, NOW);
    expect(blocks.map(entry => entry.kind)).toEqual(["resume-run", "sure-and-wrong", "retry-missed", "due-review", "new-questions", "flagged"]);
    expect(blocks.find(entry => entry.kind === "due-review")).toMatchObject({ title: "Review 2 due questions", questionIds: ["due-1", "due-2"], minutes: 3 });
    expect(blocks.find(entry => entry.kind === "due-review")!.reason).toContain("the longest wait is 3 days");
    expect(blocks[0]).toMatchObject({ route: "questions", minutes: questionMinutesFor(7) });
    const all = blocks.flatMap(entry => entry.questionIds ?? []);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toContain("missed-and-due");
  });

  it("plans course work as one focus sprint", () => {
    const tracker = [
      { id: "done", path: "Invented Course/Week 1/Done", label: "Done", kind: "Lecture", passes: 1, ankiPasses: 0, yield: "none", updated: at(1), passEvents: [{ id: "p", method: "study", at: at(1) }] },
      { id: "next", path: "Invented Course/Week 2/Next", label: "Next", kind: "Lecture", passes: 0, ankiPasses: 0, yield: "none", updated: at(20) },
    ] as TrackerItem[];
    const state = workspace({ tracker });
    const blocks = candidateBlocks(state, buildStudyRecord([], NOW), null, assumed, NOW);
    expect(blocks).toEqual([expect.objectContaining({ kind: "continue-course", route: "tracker", minutes: COURSE_BLOCK_MINUTES })]);
  });

  it("fits blocks to the time in priority order, always keeps a first step, and stops at a readable size", () => {
    expect(fitToBudget([block("a", 50), block("b", 20), block("c", 8)], 60)).toMatchObject({
      planned: [{ id: "a" }, { id: "c" }], later: [{ id: "b" }],
    });
    expect(fitToBudget([block("big", 90)], 30).planned.map(entry => entry.id)).toEqual(["big"]);
    const many = Array.from({ length: MAX_PLANNED_BLOCKS + 2 }, (_, index) => block(`m${index}`, 1));
    expect(fitToBudget(many, 120).planned).toHaveLength(MAX_PLANNED_BLOCKS);
  });

  it("counts only answers given after a block joined the plan, and keeps the questions still left in order", () => {
    const joined = NOW.getTime() - 3_600_000;
    const record = buildStudyRecord([
      question("before", [wrong(0, { at: new Date(joined - 60_000).toISOString() })]),
      question("after", [right(0, { at: new Date(joined + 60_000).toISOString() })]),
      question("left"),
      question("missed", [wrong(0, { at: new Date(joined + 120_000).toISOString() })]),
    ], NOW);
    const planned = { ...block("p", 5, { questionIds: ["before", "after", "left", "gone", "missed"] }), id: "p@1", addedAt: joined };
    expect(blockProgress(planned, record, context())).toEqual({ status: "open", answered: 2, total: 5, remainingIds: ["before", "left"], missedIds: ["missed"] });
    expect(blockProgress(planned, record, context({ skipped: new Set(["p@1"]) })).status).toBe("skipped");
    const finished = { ...planned, questionIds: ["after", "gone"] };
    expect(blockProgress(finished, record, context())).toMatchObject({ status: "done", answered: 1, remainingIds: [] });
  });

  it("finishes an unfinished run when no run is saved, and course work when a pass is recorded after it joined", () => {
    const record = buildStudyRecord([], NOW);
    const run = { ...block("run", 5, { kind: "resume-run", questionIds: undefined, route: "questions" }), id: "run@1", addedAt: 1 };
    expect(blockProgress(run, record, context({ activeRun: { total: 3 } })).status).toBe("open");
    expect(blockProgress(run, record, context()).status).toBe("done");
    const course = { ...block("course", 25, { kind: "continue-course", questionIds: undefined, route: "tracker" }), id: "course@1", addedAt: 100 };
    expect(blockProgress(course, record, context({ passesSince: since => since <= 100 ? 0 : 1 })).status).toBe("open");
    expect(blockProgress(course, record, context({ passesSince: () => 1 })).status).toBe("done");
    const pass = (id: string, at: string) => ({ id, method: "study" as const, at });
    const tracker = [{ passEvents: [pass("a", "2026-12-09T10:00:00.000Z"), pass("b", "2026-12-08T10:00:00.000Z")] }];
    expect(trackerPassesSince(tracker, Date.parse("2026-12-09T00:00:00.000Z"), NOW.getTime())).toBe(1);
    // A pass dated after now, or with no readable time, never finishes a course block.
    const later = [{ passEvents: [pass("future", new Date(NOW.getTime() + 3_600_000).toISOString()), pass("unreadable", "zz-invalid")] }];
    expect(trackerPassesSince(later, NOW.getTime() - 3_600_000, NOW.getTime())).toBe(0);
    expect(trackerPassesSince([{ passEvents: [pass("now", NOW.toISOString())] }], NOW.getTime() - 1, NOW.getTime())).toBe(1);
  });

  it("takes questions already in today's plan out of new blocks, until one is answered wrong", () => {
    const plan = createDayPlan([block("a", 5, { questionIds: ["q1", "q2"] })], 60, "2026-12-09", 10, GUEST);
    expect(plan.blocks[0]).toMatchObject({ id: "a@10", addedAt: 10 });
    const fresh = unclaimedBlocks([block("b", 4, { questionIds: ["q2", "q3"] }), block("c", 2, { questionIds: ["q1"] })], plan);
    expect(fresh).toEqual([expect.objectContaining({ id: "b", questionIds: ["q3"], minutes: 2 })]);
    // A question missed in its block may come back as a retry.
    const missed = claims(["a@10", "done", ["q1"]]);
    expect(unclaimedBlocks([block("c", 2, { questionIds: ["q1"] })], plan, missed)).toEqual([expect.objectContaining({ id: "c", questionIds: ["q1"] })]);
    expect(addNextBlock(plan, [block("c", 2, { questionIds: ["q1"] })], 20, missed)?.blocks.map(entry => entry.id)).toEqual(["a@10", "c@20"]);
    expect(addNextBlock(plan, [block("c", 2, { questionIds: ["q1"] })], 20)).toBeNull();
    expect(unclaimedBlocks([block("run", 5, { kind: "resume-run", questionIds: undefined, route: "questions" })],
      { blocks: [{ ...block("run", 5, { kind: "resume-run", questionIds: undefined, route: "questions" }), id: "run@1", addedAt: 1 }] })).toEqual([]);
  });

  it("replans open blocks for a new budget and keeps what was finished or skipped", () => {
    const plan: DayPlanSnapshot = { ...createDayPlan([block("done", 30, { questionIds: ["d1"] }), block("skip", 10, { questionIds: ["s1"] }), block("open", 10, { questionIds: ["o1"] })], 60, "2026-12-09", 10, GUEST), skipped: ["skip@10"] };
    const progress = claims(["done@10", "done"], ["skip@10", "skipped"], ["open@10", "open"]);
    const next = replanDay(plan, [block("fresh", 20, { questionIds: ["o1", "f1"] }), block("again", 5, { questionIds: ["d1"] })], 90, progress, 20);
    expect(next.budget).toBe(90);
    expect(next.blocks.map(entry => entry.id)).toEqual(["done@10", "skip@10", "fresh@20"]);
    expect(next.blocks[2].questionIds).toEqual(["o1", "f1"]);
    expect(next.skipped).toEqual(["skip@10"]);
  });

  it("keeps a missed question in the newest block that holds it, so a retry is offered once", () => {
    const retryQ1 = [block("r", 2, { questionIds: ["q1"] })];
    const plan = createDayPlan([block("a", 5, { questionIds: ["q1", "q2"] })], 60, "2026-12-09", 10, GUEST);
    const withRetry = addNextBlock(plan, retryQ1, 20, claims(["a@10", "done", ["q1"]]))!;
    expect(withRetry.blocks.map(entry => entry.id)).toEqual(["a@10", "r@20"]);
    // While the retry is open, the older miss no longer frees the question.
    const open = claims(["a@10", "done", ["q1"]], ["r@20", "open"]);
    expect(releasedQuestions(withRetry.blocks, open)).toEqual(new Set());
    expect(unclaimedBlocks(retryQ1, withRetry, open)).toEqual([]);
    expect(addNextBlock(withRetry, retryQ1, 30, open)).toBeNull();
    // Missed again in the retry, it may come back once more; a skipped retry frees nothing today.
    expect(addNextBlock(withRetry, retryQ1, 30, claims(["a@10", "done", ["q1"]], ["r@20", "done", ["q1"]]))?.blocks.map(entry => entry.id)).toEqual(["a@10", "r@20", "r@30"]);
    expect(unclaimedBlocks(retryQ1, withRetry, claims(["a@10", "done", ["q1"]], ["r@20", "skipped"]))).toEqual([]);
    // A replan drops the open retry, so the miss in the block that stays frees the question for the new plan, once.
    const replanned = replanDay(withRetry, [...retryQ1, block("n", 3, { questionIds: ["q3"] })], 60, open, 40);
    expect(replanned.blocks.map(entry => entry.id)).toEqual(["a@10", "r@40", "n@40"]);
    expect(replanned.blocks.filter(entry => entry.questionIds?.includes("q1") && entry.addedAt === 40)).toHaveLength(1);
  });

  it("adds the most pressing block not yet in the plan, or says there is none", () => {
    const plan = createDayPlan([block("a", 5)], 30, "2026-12-09", 10, GUEST);
    expect(addNextBlock(plan, [block("a", 5), block("b", 5)], 20)!.blocks.map(entry => entry.id)).toEqual(["a@10", "b@20"]);
    expect(addNextBlock(plan, [block("a", 5)], 20)).toBeNull();
  });

  it("keeps the plan for the study day on this device and refuses anything it cannot trust", () => {
    const storage = memoryStorage();
    const plan = { ...createDayPlan([block("a", 5)], 60, "2026-12-09", 10, GUEST), skipped: ["a@10", "unknown"] };
    expect(saveDayPlan(plan, storage)).toBe(true);
    expect([...storage.store.keys()]).toEqual([`${DAY_PLAN_PREFIX}device:invented-guest`]);
    expect(readDayPlan("2026-12-09", GUEST, storage)).toEqual({ ...plan, skipped: ["a@10"] });
    expect(readDayPlan("2026-12-10", GUEST, storage)).toBeNull();
    const tampered = (patch: object) => { storage.store.set(dayPlanKey(GUEST), JSON.stringify({ ...plan, ...patch })); return readDayPlan("2026-12-09", GUEST, storage); };
    expect(tampered({ budget: 45 })).toBeNull();
    expect(tampered({ blocks: [{ ...plan.blocks[0], kind: "invented" }] })).toBeNull();
    expect(tampered({ blocks: [{ ...plan.blocks[0], questionIds: Array.from({ length: 21 }, (_, index) => `q${index}`) }] })).toBeNull();
    expect(tampered({ blocks: [{ ...plan.blocks[0], questionIds: undefined }] })).toBeNull();
    // A plan from an earlier build has no owner and is never read.
    expect(tampered({ version: 1, owner: undefined })).toBeNull();
    expect(tampered({ owner: "device" })).toBeNull();
    storage.store.set(dayPlanKey(GUEST), "{not json");
    expect(readDayPlan("2026-12-09", GUEST, storage)).toBeNull();
    expect(saveDayPlan(plan, { getItem: () => null, setItem: () => { throw new Error("quota"); } })).toBe(false);
  });

  it("remembers the chosen time as a device preference, apart from any plan", () => {
    const storage = memoryStorage();
    expect(lastDayBudget(storage)).toBe(DEFAULT_DAY_BUDGET);
    // Saving a plan does not set the preference, and the preference holds only the number.
    saveDayPlan(createDayPlan([block("a", 5)], 120, "2026-12-09", 10, ACCOUNT_A), storage);
    expect(lastDayBudget(storage)).toBe(DEFAULT_DAY_BUDGET);
    expect(saveDayBudget(90, storage)).toBe(true);
    expect(storage.store.get(DAY_BUDGET_KEY)).toBe("90");
    expect(lastDayBudget(storage)).toBe(90);
    expect(saveDayBudget(45, storage)).toBe(false);
    storage.store.set(DAY_BUDGET_KEY, "45");
    expect(lastDayBudget(storage)).toBe(DEFAULT_DAY_BUDGET);
    storage.store.set(DAY_BUDGET_KEY, "{not a number");
    expect(lastDayBudget(storage)).toBe(DEFAULT_DAY_BUDGET);
    expect(saveDayBudget(30, { setItem: () => { throw new Error("quota"); } })).toBe(false);
    expect(lastDayBudget({ getItem: () => { throw new Error("blocked"); } })).toBe(DEFAULT_DAY_BUDGET);
  });

  it("notices a saved plan naming questions this workspace no longer holds", () => {
    const plan = createDayPlan([block("a", 5, { questionIds: ["elsewhere"] })], 60, "2026-12-09", 10, GUEST);
    expect(planFitsRecord(plan, buildStudyRecord([question("here")], NOW))).toBe(false);
    expect(planFitsRecord(plan, buildStudyRecord([question("elsewhere")], NOW))).toBe(true);
    expect(planFitsRecord(createDayPlan([block("c", 25, { kind: "continue-course", questionIds: undefined, route: "tracker" })], 60, "2026-12-09", 10, GUEST), buildStudyRecord([], NOW))).toBe(true);
  });
});

describe("a saved plan is read back only by its owner", () => {
  // Question IDs say nothing about whose plan it is: shared collections give every owner the same ones.
  it.each([
    ["the same question IDs", [block("a", 5, { questionIds: ["shared-1", "shared-2"] })]],
    ["partly the same question IDs", [block("a", 5, { questionIds: ["shared-1", "only-a"] })]],
    ["no question IDs, only a page", [block("c", 25, { kind: "continue-course", questionIds: undefined, route: "tracker" })]],
  ])("with %s, another owner never reads it and both plans are kept", (_label, blocks) => {
    const storage = memoryStorage();
    const planA = createDayPlan(blocks, 60, "2026-12-09", 10, ACCOUNT_A);
    saveDayPlan(planA, storage);
    for (const other of [ACCOUNT_B, GUEST, OTHER_GUEST]) expect(readDayPlan("2026-12-09", other, storage)).toBeNull();
    const planB = createDayPlan([block("b", 5, { questionIds: ["shared-1"] })], 30, "2026-12-09", 20, ACCOUNT_B);
    saveDayPlan(planB, storage);
    expect(readDayPlan("2026-12-09", ACCOUNT_B, storage)).toEqual(planB);
    expect(readDayPlan("2026-12-09", ACCOUNT_A, storage)).toEqual(planA);
  });

  it("refuses a copy whose owner does not match the place it is kept", () => {
    const storage = memoryStorage();
    const planA = createDayPlan([block("a", 5, { questionIds: ["shared-1"] })], 60, "2026-12-09", 10, ACCOUNT_A);
    storage.store.set(dayPlanKey(ACCOUNT_B), JSON.stringify(planA));
    expect(readDayPlan("2026-12-09", ACCOUNT_B, storage)).toBeNull();
    storage.store.set(dayPlanKey(GUEST), JSON.stringify({ ...planA, owner: OTHER_GUEST }));
    expect(readDayPlan("2026-12-09", GUEST, storage)).toBeNull();
  });

  it("keeps local profiles on one device apart, and an account's plan through a profile rename", () => {
    const storage = memoryStorage();
    saveDayPlan(createDayPlan([block("a", 5)], 60, "2026-12-09", 10, GUEST), storage);
    expect(readDayPlan("2026-12-09", OTHER_GUEST, storage)).toBeNull();
    const planA = createDayPlan([block("a", 5)], 60, "2026-12-09", 10, ACCOUNT_A);
    saveDayPlan(planA, storage);
    expect(readDayPlan("2026-12-09", { ...ACCOUNT_A, profileUserId: "renamed" }, storage)?.blocks).toEqual(planA.blocks);
  });
});

function questionMinutesFor(count: number): number {
  return Math.max(1, Math.ceil((count * ASSUMED_SECONDS_PER_QUESTION) / 60));
}

describe("a day's plan stays readable, and every save is checked", () => {
  const DAY = "2026-12-09";
  /** A plan of `count` blocks, each with its own invented question. */
  const planOf = (count: number): DayPlanSnapshot => ({
    ...createDayPlan([], 60, DAY, 1, GUEST),
    blocks: Array.from({ length: count }, (_, index) => ({ ...block(`b${index}`, 1, { questionIds: [`q${index}`] }), id: `b${index}@${index}`, addedAt: index })),
  });
  const allDone = (plan: DayPlanSnapshot): BlockClaims => new Map(plan.blocks.map(entry => [entry.id, { status: "done" as const, missedIds: [] }]));
  const more = [block("more", 1, { questionIds: ["q-more"] })];

  it("adds blocks up to the day's limit, refuses one more, and a replan at the limit keeps every finished block", () => {
    expect(MAX_SAVED_DAY_BLOCKS).toBe(24);
    const storage = memoryStorage();
    const almost = planOf(23);
    expect(planIsFull(almost)).toBe(false);
    const full = addNextBlock(almost, [block("next", 1, { questionIds: ["q-next"] })], 100)!;
    expect(full.blocks).toHaveLength(24);
    expect(planIsFull(full)).toBe(true);
    expect(saveDayPlan(full, storage)).toBe(true);
    expect(readDayPlan(DAY, GUEST, storage)?.blocks).toHaveLength(24);
    expect(addNextBlock(full, more, 200)).toBeNull();
    // Finished blocks are never dropped to make room, so the replanned day stays readable.
    const replanned = replanDay(full, more, 120, allDone(full), 200);
    expect(replanned.blocks).toEqual(full.blocks);
    expect(saveDayPlan(replanned, storage)).toBe(true);
    // An open block at the limit makes room for exactly one new block.
    const oneOpen: BlockClaims = new Map([...allDone(full), [full.blocks[23].id, { status: "open", missedIds: [] }]]);
    const refilled = replanDay(full, more, 120, oneOpen, 200);
    expect(refilled.blocks).toHaveLength(24);
    expect(refilled.blocks.at(-1)?.id).toBe("more@200");
  });

  it("never writes a plan its own reader would refuse, so the last readable copy stays", () => {
    const storage = memoryStorage();
    const plan = planOf(1);
    expect(saveDayPlan(plan, storage)).toBe(true);
    const kept = storage.store.get(dayPlanKey(GUEST));
    expect(saveDayPlan(planOf(25), storage)).toBe(false);
    expect(saveDayPlan({ ...plan, blocks: [{ ...plan.blocks[0], minutes: -1 }] }, storage)).toBe(false);
    expect(saveDayPlan({ ...plan, budget: 45 }, storage)).toBe(false);
    expect(storage.store.get(dayPlanKey(GUEST))).toBe(kept);
  });

  it("reports a save the browser refused, dropped or would not read back", () => {
    const storage = memoryStorage();
    saveDayPlan(planOf(1), storage);
    expect(saveDayPlan(planOf(2), { getItem: storage.getItem, setItem: () => undefined })).toBe(false);
    expect(readDayPlan(DAY, GUEST, storage)?.blocks).toHaveLength(1);
    expect(saveDayPlan(planOf(2), { getItem: () => { throw new Error("blocked"); }, setItem: () => undefined })).toBe(false);
    expect(saveDayPlan(planOf(2), { getItem: () => null, setItem: () => { throw new Error("quota"); } })).toBe(false);
  });
});

describe("a change made in one tab keeps the other tab's change", () => {
  const DAY = "2026-12-09";
  const fits = () => true;
  const skip = (id: string): DayPlanEdit => base => base.blocks.some(entry => entry.id === id) && !base.skipped.includes(id)
    ? { ...base, skipped: [...base.skipped, id] } : null;
  /** One change made on a plan, as a page's draft. */
  const one = (base: DayPlanSnapshot, change: DayPlanEdit) => ({ base, changes: [change] });
  /** Two tabs showing the same saved plan, neither yet told of the other's saves. */
  function twoTabs() {
    const storage = memoryStorage();
    const plan = createDayPlan([block("a", 5), block("b", 5), block("c", 5)], 60, DAY, 10, GUEST);
    saveDayPlan(plan, storage);
    return { storage, tabA: plan, tabB: plan };
  }

  it("keeps a skip made in each tab", () => {
    const { storage, tabA, tabB } = twoTabs();
    expect(changeDayPlan(one(tabA, skip("a@10")), fits, storage)).toMatchObject({ saved: true, plan: { skipped: ["a@10"] } });
    expect(changeDayPlan(one(tabB, skip("b@10")), fits, storage)).toMatchObject({ saved: true, plan: { skipped: ["a@10", "b@10"] } });
    expect(readDayPlan(DAY, GUEST, storage)?.skipped).toEqual(["a@10", "b@10"]);
  });

  it("keeps the other tab's skip through a replan, and its blocks when a block is added", () => {
    const { storage, tabA, tabB } = twoTabs();
    changeDayPlan(one(tabA, skip("a@10")), fits, storage);
    // The replan reads the skip from the newest copy, so the skipped block stays.
    const statuses = (base: DayPlanSnapshot): BlockClaims => claims(...base.blocks.map((entry): [string, BlockStatus] => [entry.id, base.skipped.includes(entry.id) ? "skipped" : "open"]));
    const replanned = changeDayPlan(one(tabB, base => replanDay(base, [block("a", 5), block("d", 5)], 60, statuses(base), 20)), fits, storage)!;
    expect(replanned.plan.skipped).toEqual(["a@10"]);
    expect(replanned.plan.blocks.map(entry => entry.id)).toEqual(["a@10", "d@20"]);
    // Tab A adds a block without having seen the replan: both are kept, and no question is planned twice.
    const added = changeDayPlan(one(tabA, base => addNextBlock(base, [block("d", 5), block("e", 5)], 30)), fits, storage)!;
    expect(added.plan.blocks.map(entry => entry.id)).toEqual(["a@10", "d@20", "e@30"]);
    expect(readDayPlan(DAY, GUEST, storage)?.blocks.map(entry => entry.id)).toEqual(["a@10", "d@20", "e@30"]);
  });

  it("builds on this page's own plan when the saved copy does not fit", () => {
    const { storage, tabA } = twoTabs();
    saveDayPlan(createDayPlan([block("x", 5)], 60, DAY, 5, GUEST), storage);
    const own = changeDayPlan(one(tabA, skip("a@10")), plan => plan.blocks.some(entry => entry.id === "a@10"), storage)!;
    expect(own.plan.blocks.map(entry => entry.id)).toEqual(["a@10", "b@10", "c@10"]);
    expect(own.plan.skipped).toEqual(["a@10"]);
    expect(own.base).toBe(tabA);
  });

  it("makes changes this page could not save again on the newest copy, so neither tab's change is lost or written over", () => {
    const { storage, tabA, tabB } = twoTabs();
    const refusing = { getItem: storage.getItem, setItem: () => { throw new Error("quota"); } };
    const first = changeDayPlan(one(tabA, skip("a@10")), fits, refusing)!;
    expect(first).toMatchObject({ saved: false, plan: { skipped: ["a@10"] } });
    expect(readDayPlan(DAY, GUEST, storage)?.skipped).toEqual([]);
    // Tab B saves its own skip meanwhile.
    changeDayPlan(one(tabB, skip("b@10")), fits, storage);
    // While saving still fails, tab A shows both skips and the saved copy keeps tab B's.
    const held = { base: first.base, changes: [skip("a@10")] };
    expect(changeDayPlan(held, fits, refusing)).toMatchObject({ saved: false, plan: { skipped: ["b@10", "a@10"] } });
    expect(readDayPlan(DAY, GUEST, storage)?.skipped).toEqual(["b@10"]);
    // Saving works again: tab A's next change makes its unsaved skip again on tab B's copy, and all three are saved.
    const next = changeDayPlan({ ...held, changes: [...held.changes, skip("c@10")] }, fits, storage)!;
    expect(next).toMatchObject({ saved: true, plan: { skipped: ["b@10", "a@10", "c@10"] } });
    expect(readDayPlan(DAY, GUEST, storage)?.skipped).toEqual(["b@10", "a@10", "c@10"]);
  });

  it("saves a plan that could not be saved before, unless a copy that fits has been saved since", () => {
    const storage = memoryStorage();
    const fresh = createDayPlan([block("a", 5)], 60, DAY, 10, GUEST);
    expect(changeDayPlan({ base: fresh, changes: [] }, fits, storage)).toEqual({ plan: fresh, saved: true, base: fresh });
    expect(readDayPlan(DAY, GUEST, storage)).toEqual(fresh);
    const other = createDayPlan([block("b", 5)], 60, DAY, 20, GUEST);
    saveDayPlan(other, storage);
    expect(changeDayPlan({ base: fresh, changes: [] }, fits, storage)).toEqual({ plan: other, saved: true, base: other });
    expect(readDayPlan(DAY, GUEST, storage)).toEqual(other);
  });

  it("makes changes in order and reports when none of them changes anything", () => {
    const { tabA } = twoTabs();
    expect(replayChanges(tabA, [skip("a@10"), skip("a@10"), skip("b@10")])?.skipped).toEqual(["a@10", "b@10"]);
    expect(replayChanges(tabA, [skip("missing")])).toBeNull();
    expect(replayChanges(tabA, [])).toBeNull();
  });

  it("shows the newest copy when the change has nothing left to do", () => {
    const { storage, tabA, tabB } = twoTabs();
    const replanned = changeDayPlan(one(tabA, base => replanDay(base, [block("d", 5)], 60, new Map(), 20)), fits, storage)!;
    // Tab B skips a block tab A's replan already took out: nothing is saved, and B is shown A's plan.
    expect(changeDayPlan(one(tabB, skip("b@10")), fits, storage)).toEqual({ plan: replanned.plan, saved: true, base: replanned.plan });
    expect(readDayPlan(DAY, GUEST, storage)).toEqual(replanned.plan);
    expect(changeDayPlan(one(tabA, skip("missing")), fits, memoryStorage())).toBeNull();
  });
});
