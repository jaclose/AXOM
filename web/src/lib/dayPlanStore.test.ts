// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBDatabase as FakeDatabase, IDBFactory, IDBObjectStore as FakeObjectStore } from "fake-indexeddb";
import {
  addNextBlock, createDayPlan, dayPlanKey, DEFAULT_DAY_BUDGET, lastDayBudget, readLocalDayPlan, replanDay, saveDayBudget,
  type BlockClaims, type DayBlock, type DayPlanEdit, type DayPlanOwner, type DayPlanSnapshot,
} from "./dayPlan";
import {
  changeDayPlan, DAY_PLAN_CHANNEL, DAY_PLAN_DB, DAY_PLAN_STORE, DayPlanSession, KEPT_PLAN_DAYS, loadDayPlan, openDayPlan,
  setDayPlanStallForTests, settleDayPlanWorkForTests, storedPlanKey, type DayPlanCheck,
} from "./dayPlanStore";

// Invented plans and owners only.
const DAY = "2026-12-09";
const GUEST: DayPlanOwner = { accountOwner: "device", profileUserId: "invented-guest" };
const ACCOUNT_A: DayPlanOwner = { accountOwner: "account:invented-a", profileUserId: "invented-guest" };
const block = (id: string, minutes: number, patch: Partial<DayBlock> = {}): DayBlock => ({
  id, kind: "retry-missed", title: `Invented ${id}`, reason: "Invented reason.", minutes, questionIds: [`${id}-q`], actionLabel: "Start", ...patch,
});
const threeBlocks = (owner: DayPlanOwner = GUEST, at = 10) => createDayPlan([block("a", 5), block("b", 5), block("c", 5)], 60, DAY, at, owner);
const always: DayPlanCheck = { fits: () => true, current: () => true };
const skip = (id: string): DayPlanEdit => base => base.blocks.some(entry => entry.id === id) && !base.skipped.includes(id)
  ? { ...base, skipped: [...base.skipped, id] } : null;
/** One change made on a plan, as a page's draft. */
const one = (base: DayPlanSnapshot, change: DayPlanEdit) => ({ base, changes: [change] });

/** Straight to the database, as another tab or the browser itself would see it. */
function rawStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DAY_PLAN_DB, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(DAY_PLAN_STORE); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(DAY_PLAN_STORE, mode);
      const result = run(transaction.objectStore(DAY_PLAN_STORE));
      transaction.oncomplete = () => { db.close(); resolve(result.result); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
}
const storedRaw = async (owner: DayPlanOwner, day = DAY): Promise<unknown> => rawStore("readonly", store => store.get(storedPlanKey(owner, day)));
const stored = async (owner: DayPlanOwner = GUEST, day = DAY) => JSON.parse(String(await storedRaw(owner, day) ?? "null")) as DayPlanSnapshot | null;
/** Keeps a copy where the database holds the plan for `day`: by default the day the copy names, or today. */
const keep = (plan: DayPlanSnapshot | object, owner: DayPlanOwner = GUEST, day?: string) => {
  const named = (plan as { dayKey?: unknown }).dayKey;
  return rawStore("readwrite", store => store.put(JSON.stringify(plan), storedPlanKey(owner, day ?? (typeof named === "string" ? named : DAY))));
};
const storedKeys = async () => (await rawStore("readonly", store => store.getAllKeys())).map(String).sort();
/** The saved values for `keys`, exactly as stored. */
const storedBytes = (keys: readonly string[]) => Promise.all(keys.map(key => rawStore("readonly", store => store.get(key))));

/** Every write of the plan from here on fails as the browser reports it: refused at once, or the transaction aborted at commit. */
function refuseWrites(how: "at once" | "at commit" = "at once") {
  const put = FakeObjectStore.prototype.put;
  return vi.spyOn(FakeObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    if (this.name !== DAY_PLAN_STORE) return put.call(this, value, key);
    if (how === "at once") throw new DOMException("Invented quota", "QuotaExceededError");
    const request = put.call(this, value, key);
    this.transaction.abort();
    return request;
  });
}

/**
 * Starts another tab's whole operation once, inside this tab's transaction: as this tab asks for the newest copy
 * ("get"), or as it writes its change ("put"). Either way it lies between this tab's read and its write.
 */
function startInside<T>(point: "get" | "put", other: () => Promise<T>) {
  const original = FakeObjectStore.prototype[point] as (...args: unknown[]) => IDBRequest;
  let started: Promise<T> | null = null;
  const spy = vi.spyOn(FakeObjectStore.prototype, point).mockImplementation(function (this: IDBObjectStore, ...args: unknown[]) {
    started ??= other();
    return original.apply(this, args);
  } as never);
  return { spy, other: () => started };
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("opening the day", () => {
  it("saves the starting plan when nothing is saved, and keeps a saved copy that fits without writing", async () => {
    const start = threeBlocks();
    expect(await openDayPlan(DAY, GUEST, start, always)).toEqual({ plan: start, saved: true, wrote: true });
    expect(await stored()).toEqual(start);
    const later = threeBlocks(GUEST, 99);
    expect(await openDayPlan(DAY, GUEST, later, always)).toEqual({ plan: start, saved: true, wrote: false });
    expect(await stored()).toEqual(start);
  });

  it("replaces a copy that does not fit this workspace or day, leaves other days' plans alone, and says when there is nothing to plan", async () => {
    const yesterday = { ...threeBlocks(), dayKey: "2026-12-08", skipped: ["a@10"] };
    await keep(yesterday);
    // A copy kept where today's plan goes that names another day is not today's plan.
    await keep({ ...threeBlocks(), dayKey: "2026-12-07" }, GUEST, DAY);
    const start = threeBlocks(GUEST, 20);
    expect(await openDayPlan(DAY, GUEST, start, always)).toMatchObject({ plan: start, wrote: true });
    expect(await stored(GUEST, "2026-12-08")).toEqual(yesterday);
    const reopened = await openDayPlan(DAY, GUEST, threeBlocks(GUEST, 30), { ...always, fits: plan => plan.blocks[0].id === "a@30" });
    expect(reopened).toMatchObject({ saved: true, wrote: true });
    expect(reopened?.plan?.blocks.map(entry => entry.id)).toEqual(["a@30", "b@30", "c@30"]);
    globalThis.indexedDB = new IDBFactory();
    expect(await openDayPlan(DAY, GUEST, null, always)).toEqual({ plan: null, saved: true, wrote: false });
    expect(await storedKeys()).toEqual([]);
  });

  it("starts from a copy the earlier local storage kept when it fits, and leaves that copy as it was", async () => {
    const older = { ...threeBlocks(GUEST, 5), skipped: ["b@5"] };
    localStorage.setItem(dayPlanKey(GUEST), JSON.stringify(older));
    expect(await openDayPlan(DAY, GUEST, threeBlocks(), always)).toEqual({ plan: older, saved: true, wrote: true });
    expect(await stored()).toEqual(older);
    expect(localStorage.getItem(dayPlanKey(GUEST))).toBe(JSON.stringify(older));
    // One that does not fit this workspace is passed over.
    globalThis.indexedDB = new IDBFactory();
    const start = threeBlocks();
    expect(await openDayPlan(DAY, GUEST, start, { ...always, fits: plan => plan.blocks[0].id !== "a@5" })).toMatchObject({ plan: start });
  });

  it("keeps one plan when two tabs open the day at the same moment", async () => {
    const opened = await Promise.all([openDayPlan(DAY, GUEST, threeBlocks(GUEST, 10), always), openDayPlan(DAY, GUEST, threeBlocks(GUEST, 11), always)]);
    // Whichever began first saved its plan; the other opened on that plan and wrote nothing.
    expect(opened.map(entry => entry?.wrote).sort()).toEqual([false, true]);
    expect(opened[0]?.plan).toEqual(opened[1]?.plan);
    expect(await stored()).toEqual(opened[0]?.plan);
  });

  it.each(["get", "put"] as const)("keeps the first tab's plan when the second tab opens between the first tab's read and write (at %s)", async point => {
    const barrier = startInside(point, () => openDayPlan(DAY, GUEST, threeBlocks(GUEST, 11), always));
    const first = await openDayPlan(DAY, GUEST, threeBlocks(GUEST, 10), always);
    const second = await barrier.other();
    barrier.spy.mockRestore();
    expect(first).toMatchObject({ wrote: true });
    expect(second).toEqual({ plan: first!.plan, saved: true, wrote: false });
    expect(await stored()).toEqual(first!.plan);
  });

  it("writes nothing once the page has moved on, and keeps the plan on the page when the database cannot be used", async () => {
    expect(await openDayPlan(DAY, GUEST, threeBlocks(), { ...always, current: () => false })).toBeNull();
    expect(await storedKeys()).toEqual([]);
    refuseWrites();
    const start = threeBlocks();
    expect(await openDayPlan(DAY, GUEST, start, always)).toEqual({ plan: start, saved: false, wrote: false });
    vi.restoreAllMocks();
    expect(await storedKeys()).toEqual([]);
    Reflect.deleteProperty(globalThis, "indexedDB");
    expect(await openDayPlan(DAY, GUEST, start, always)).toEqual({ plan: start, saved: false, wrote: false });
    await expect(loadDayPlan(DAY, GUEST)).rejects.toThrow();
  });
});

describe("a change made in one tab keeps the other tab's change", () => {
  /** Two tabs showing the same saved plan, neither yet told of the other's saves. */
  async function twoTabs() {
    const plan = threeBlocks();
    await keep(plan);
    return { tabA: plan, tabB: plan };
  }

  it("keeps a skip made in each tab, one after the other", async () => {
    const { tabA, tabB } = await twoTabs();
    expect(await changeDayPlan(one(tabA, skip("a@10")), always)).toMatchObject({ saved: true, wrote: true, plan: { skipped: ["a@10"] } });
    expect(await changeDayPlan(one(tabB, skip("b@10")), always)).toMatchObject({ saved: true, wrote: true, plan: { skipped: ["a@10", "b@10"] } });
    expect((await loadDayPlan(DAY, GUEST))?.skipped).toEqual(["a@10", "b@10"]);
  });

  it.each([
    ["get", "a@10", "b@10"], ["get", "b@10", "a@10"],
    ["put", "a@10", "b@10"], ["put", "b@10", "a@10"],
  ] as const)("keeps both acknowledged skips when the other tab's whole change starts between this tab's read and write (at %s, %s first)", async (point, firstId, secondId) => {
    const { tabA } = await twoTabs();
    const barrier = startInside(point, () => changeDayPlan(one(tabA, skip(secondId)), always));
    const first = await changeDayPlan(one(tabA, skip(firstId)), always);
    const second = await barrier.other();
    barrier.spy.mockRestore();
    expect(first).toMatchObject({ saved: true, plan: { skipped: [firstId] } });
    expect(second).toMatchObject({ saved: true, plan: { skipped: [firstId, secondId] } });
    // Both were acknowledged, and both are what a reload reads.
    expect((await loadDayPlan(DAY, GUEST))?.skipped).toEqual([firstId, secondId]);
  });

  it("keeps every change when many tabs change the plan at the same moment", async () => {
    const plan = createDayPlan(Array.from({ length: 6 }, (_, index) => block(`m${index}`, 1)), 60, DAY, 10, GUEST);
    await keep(plan);
    const ids = plan.blocks.map(entry => entry.id);
    const results = await Promise.all(ids.map(id => changeDayPlan(one(plan, skip(id)), always)));
    expect(results.every(result => result?.saved)).toBe(true);
    expect([...(await loadDayPlan(DAY, GUEST))!.skipped].sort()).toEqual([...ids].sort());
  });

  it("keeps the other tab's skip through a replan, and its blocks when a block is added", async () => {
    const { tabA, tabB } = await twoTabs();
    await changeDayPlan(one(tabA, skip("a@10")), always);
    // The replan reads the skip from the newest copy, so the skipped block stays.
    const statuses = (base: DayPlanSnapshot): BlockClaims => new Map(base.blocks.map(entry => [entry.id, { status: base.skipped.includes(entry.id) ? "skipped" as const : "open" as const, missedIds: [] }]));
    const replanned = (await changeDayPlan(one(tabB, base => replanDay(base, [block("a", 5), block("d", 5)], 60, statuses(base), 20)), always))!;
    expect(replanned.plan.skipped).toEqual(["a@10"]);
    expect(replanned.plan.blocks.map(entry => entry.id)).toEqual(["a@10", "d@20"]);
    // Tab A adds a block without having seen the replan: both are kept, and no question is planned twice.
    const added = (await changeDayPlan(one(tabA, base => addNextBlock(base, [block("d", 5), block("e", 5)], 30)), always))!;
    expect(added.plan.blocks.map(entry => entry.id)).toEqual(["a@10", "d@20", "e@30"]);
    expect((await loadDayPlan(DAY, GUEST))?.blocks.map(entry => entry.id)).toEqual(["a@10", "d@20", "e@30"]);
  });

  it("builds on this page's own plan when the saved copy does not fit, or is for another day", async () => {
    const { tabA } = await twoTabs();
    await keep(createDayPlan([block("x", 5)], 60, DAY, 5, GUEST));
    const own = (await changeDayPlan(one(tabA, skip("a@10")), { ...always, fits: plan => plan.blocks.some(entry => entry.id === "a@10") }))!;
    expect(own.plan.blocks.map(entry => entry.id)).toEqual(["a@10", "b@10", "c@10"]);
    expect(own.plan.skipped).toEqual(["a@10"]);
    expect(own.base).toBe(tabA);
    await keep({ ...tabA, dayKey: "2026-12-08", skipped: ["c@10"] }, GUEST, DAY);
    expect(await changeDayPlan(one(tabA, skip("b@10")), always)).toMatchObject({ saved: true, plan: { dayKey: DAY, skipped: ["b@10"] } });
  });

  it("makes changes this page could not save again on the newest copy, so neither tab's change is lost or written over", async () => {
    const { tabA, tabB } = await twoTabs();
    const refusing = refuseWrites();
    const first = (await changeDayPlan(one(tabA, skip("a@10")), always))!;
    expect(first).toMatchObject({ saved: false, wrote: false, plan: { skipped: ["a@10"] } });
    refusing.mockRestore();
    expect((await loadDayPlan(DAY, GUEST))?.skipped).toEqual([]);
    // Tab B saves its own skip meanwhile.
    await changeDayPlan(one(tabB, skip("b@10")), always);
    // While saving still fails, tab A shows both skips and the saved copy keeps tab B's.
    const held = { base: first.base, changes: [skip("a@10")] };
    refuseWrites("at commit");
    expect(await changeDayPlan(held, always)).toMatchObject({ saved: false, plan: { skipped: ["b@10", "a@10"] } });
    vi.restoreAllMocks();
    expect((await loadDayPlan(DAY, GUEST))?.skipped).toEqual(["b@10"]);
    // Saving works again: tab A's next change makes its unsaved skip again on tab B's copy, and all three are saved.
    const next = await changeDayPlan({ ...held, changes: [...held.changes, skip("c@10")] }, always);
    expect(next).toMatchObject({ saved: true, plan: { skipped: ["b@10", "a@10", "c@10"] } });
    expect((await loadDayPlan(DAY, GUEST))?.skipped).toEqual(["b@10", "a@10", "c@10"]);
  });

  it("saves a plan that could not be saved before, unless a copy that fits has been saved since", async () => {
    const fresh = threeBlocks();
    expect(await changeDayPlan({ base: fresh, changes: [] }, always)).toEqual({ plan: fresh, saved: true, base: fresh, wrote: true });
    expect(await loadDayPlan(DAY, GUEST)).toEqual(fresh);
    const other = createDayPlan([block("b", 5)], 60, DAY, 20, GUEST);
    await keep(other);
    expect(await changeDayPlan({ base: fresh, changes: [] }, always)).toEqual({ plan: other, saved: true, base: other, wrote: false });
    expect(await loadDayPlan(DAY, GUEST)).toEqual(other);
  });

  it("shows the newest copy when the change has nothing left to do", async () => {
    const { tabA, tabB } = await twoTabs();
    const replanned = (await changeDayPlan(one(tabA, base => replanDay(base, [block("d", 5)], 60, new Map(), 20)), always))!;
    // Tab B skips a block tab A's replan already took out: nothing is written, and B is shown A's plan.
    expect(await changeDayPlan(one(tabB, skip("b@10")), always)).toEqual({ plan: replanned.plan, saved: true, base: replanned.plan, wrote: false });
    expect(await loadDayPlan(DAY, GUEST)).toEqual(replanned.plan);
    globalThis.indexedDB = new IDBFactory();
    expect(await changeDayPlan(one(tabA, skip("missing")), always)).toBeNull();
  });

  it("never writes a plan its own reader would refuse, so the last readable copy stays", async () => {
    const { tabA } = await twoTabs();
    const kept = await storedRaw(GUEST);
    const tooMany: DayPlanEdit = base => ({ ...base, blocks: Array.from({ length: 25 }, (_, index) => ({ ...base.blocks[0], id: `x${index}`, addedAt: index })) });
    expect(await changeDayPlan(one(tabA, tooMany), always)).toMatchObject({ saved: false, wrote: false });
    expect(await changeDayPlan(one(tabA, base => ({ ...base, budget: 45 })), always)).toMatchObject({ saved: false, wrote: false });
    expect(await storedRaw(GUEST)).toBe(kept);
  });

  it("writes nothing for a change whose page moved on to another owner, workspace or day", async () => {
    const { tabA } = await twoTabs();
    const kept = await storedRaw(GUEST);
    // The owner changes after the newest copy was read and before the write: the check at the write sees it.
    let checks = 0;
    const movesOn: DayPlanCheck = { fits: () => true, current: () => ++checks < 1 };
    expect(await changeDayPlan(one(tabA, skip("a@10")), movesOn)).toBeNull();
    expect(checks).toBe(1);
    expect(await storedRaw(GUEST)).toBe(kept);
    expect(await storedKeys()).toEqual([storedPlanKey(GUEST, DAY)]);
  });

  it("keeps each owner's plan to itself", async () => {
    const guestPlan = threeBlocks();
    const accountPlan = threeBlocks(ACCOUNT_A, 20);
    await openDayPlan(DAY, GUEST, guestPlan, always);
    await openDayPlan(DAY, ACCOUNT_A, accountPlan, always);
    await changeDayPlan(one(accountPlan, skip("a@20")), always);
    expect(await loadDayPlan(DAY, GUEST)).toEqual(guestPlan);
    expect((await loadDayPlan(DAY, ACCOUNT_A))?.skipped).toEqual(["a@20"]);
    // A copy kept under one owner's key that names another owner is never read.
    await keep(accountPlan, GUEST);
    expect(await loadDayPlan(DAY, GUEST)).toBeNull();
  });

  it("makes the change on this page's own plan when the database cannot be used at all", async () => {
    const { tabA } = await twoTabs();
    Reflect.deleteProperty(globalThis, "indexedDB");
    expect(await changeDayPlan(one(tabA, skip("a@10")), always)).toEqual({ plan: { ...tabA, skipped: ["a@10"] }, saved: false, base: tabA, wrote: false });
  });
});

describe("a page still on an earlier study day", () => {
  const YESTERDAY = "2026-12-08";
  const earlier = (owner: DayPlanOwner = GUEST) => createDayPlan([block("a", 5), block("b", 5), block("c", 5)], 60, YESTERDAY, 10, owner);

  it("opens, changes and saves its own day's plan, and never touches a later day's", async () => {
    const today = { ...threeBlocks(), skipped: ["b@10"] };
    await keep(today);
    const todays = await storedRaw(GUEST);
    const yesterday = earlier();
    expect(await openDayPlan(YESTERDAY, GUEST, yesterday, always)).toEqual({ plan: yesterday, saved: true, wrote: true });
    expect(await changeDayPlan(one(yesterday, skip("a@10")), always))
      .toMatchObject({ saved: true, wrote: true, plan: { dayKey: YESTERDAY, skipped: ["a@10"] } });
    // Trying again with nothing left to save writes nothing.
    expect(await changeDayPlan({ base: yesterday, changes: [] }, always)).toMatchObject({ saved: true, wrote: false, plan: { skipped: ["a@10"] } });
    expect(await storedRaw(GUEST)).toBe(todays);
    expect(await stored(GUEST, YESTERDAY)).toMatchObject({ dayKey: YESTERDAY, skipped: ["a@10"] });
    // Today's page still opens today's plan as it was saved.
    expect(await openDayPlan(DAY, GUEST, threeBlocks(GUEST, 30), always)).toEqual({ plan: today, saved: true, wrote: false });
  });

  it("starts from its own day's earlier local copy, leaves that copy as it was, and never brings it back over a later day's plan", async () => {
    const yesterday = { ...earlier(), skipped: ["a@10"] };
    localStorage.setItem(dayPlanKey(GUEST), JSON.stringify(yesterday));
    const today = { ...threeBlocks(), skipped: ["b@10"] };
    await keep(today);
    const todays = await storedRaw(GUEST);
    expect(await openDayPlan(YESTERDAY, GUEST, earlier(), always)).toEqual({ plan: yesterday, saved: true, wrote: true });
    expect(await storedRaw(GUEST)).toBe(todays);
    expect(localStorage.getItem(dayPlanKey(GUEST))).toBe(JSON.stringify(yesterday));
    expect(await openDayPlan(DAY, GUEST, threeBlocks(GUEST, 30), always)).toEqual({ plan: today, saved: true, wrote: false });
  });

  it("hears only its own day's saves, and its saves never reach a later day's page", async () => {
    const todayPage = new DayPlanSession(GUEST, DAY, "slot-today", () => true);
    const yesterdayPage = new DayPlanSession(GUEST, YESTERDAY, "slot-yesterday", () => true);
    try {
      todayPage.open(threeBlocks(), () => true);
      yesterdayPage.open(earlier(), () => true);
      await settleDayPlanWorkForTests();
      yesterdayPage.change(skip("a@10"), () => true);
      todayPage.change(skip("b@10"), () => true);
      await settleDayPlanWorkForTests();
      await new Promise(resolve => setTimeout(resolve, 0));
      await settleDayPlanWorkForTests();
      expect(todayPage.getView().plan).toMatchObject({ dayKey: DAY, skipped: ["b@10"] });
      expect(yesterdayPage.getView().plan).toMatchObject({ dayKey: YESTERDAY, skipped: ["a@10"] });
      expect((await loadDayPlan(DAY, GUEST))?.skipped).toEqual(["b@10"]);
      expect((await loadDayPlan(YESTERDAY, GUEST))?.skipped).toEqual(["a@10"]);
    } finally {
      todayPage.dispose();
      yesterdayPage.dispose();
    }
  });

  /** The one copy per owner an earlier build of this database kept, as it kept it. */
  const keepSingle = (plan: DayPlanSnapshot | object | string, owner: DayPlanOwner = GUEST) =>
    rawStore("readwrite", store => store.put(typeof plan === "string" ? plan : JSON.stringify(plan), dayPlanKey(owner)));
  const singleRaw = (owner: DayPlanOwner = GUEST) => rawStore("readonly", store => store.get(dayPlanKey(owner)));

  it("carries over the day's plan from the single copy an earlier build kept, before the local copy, and removes that copy in the same save", async () => {
    const single = { ...threeBlocks(), skipped: ["a@10"] };
    const local = { ...threeBlocks(), skipped: ["b@10"] };
    localStorage.setItem(dayPlanKey(GUEST), JSON.stringify(local));
    await keepSingle(single);
    // A save that fails leaves the single copy where it was.
    refuseWrites("at commit");
    expect(await openDayPlan(DAY, GUEST, threeBlocks(), always)).toMatchObject({ saved: false, wrote: false });
    vi.restoreAllMocks();
    expect(await storedKeys()).toEqual([dayPlanKey(GUEST)]);
    expect(await singleRaw()).toBe(JSON.stringify(single));
    expect(await openDayPlan(DAY, GUEST, threeBlocks(), always)).toMatchObject({ plan: { skipped: ["a@10"] }, saved: true, wrote: true });
    expect((await stored())?.skipped).toEqual(["a@10"]);
    expect(await storedKeys()).toEqual([storedPlanKey(GUEST, DAY)]);
    expect(localStorage.getItem(dayPlanKey(GUEST))).toBe(JSON.stringify(local));
  });

  it.each(["at once", "at commit"] as const)("keeps the plan it was carrying over from the single copy on the page when that save fails %s, and carries it over when tried again", async how => {
    const single = { ...threeBlocks(GUEST, 10), skipped: ["a@10"] };
    const local = { ...threeBlocks(GUEST, 20), skipped: ["b@20"] };
    localStorage.setItem(dayPlanKey(GUEST), JSON.stringify(local));
    await keepSingle(single);
    const page = new DayPlanSession(GUEST, DAY, "slot", () => true);
    try {
      const refusal = refuseWrites(how);
      page.open(threeBlocks(GUEST, 30), always.fits);
      await settleDayPlanWorkForTests();
      expect(await singleRaw()).toBe(JSON.stringify(single));
      expect(await storedRaw(GUEST)).toBeUndefined();
      expect(page.getView()).toMatchObject({ plan: single, draft: { base: single } });
      refusal.mockRestore();
      expect(await page.retry(always.fits)).toBe(true);
      expect(await stored()).toEqual(single);
      expect(await singleRaw()).toBeUndefined();
      expect(localStorage.getItem(dayPlanKey(GUEST))).toBe(JSON.stringify(local));
    } finally { page.dispose(); }
  });

  it("carries over the single copy's plan when tried again after the opening could not use the database at all", async () => {
    const single = { ...threeBlocks(), skipped: ["a@10"] };
    await keepSingle(single);
    const page = new DayPlanSession(GUEST, DAY, "slot", () => true);
    try {
      const factory = globalThis.indexedDB;
      Reflect.deleteProperty(globalThis, "indexedDB");
      page.open(threeBlocks(GUEST, 30), always.fits);
      await settleDayPlanWorkForTests();
      globalThis.indexedDB = factory;
      expect(await page.retry(always.fits)).toBe(true);
      expect(await stored()).toEqual(single);
      expect(page.getView().plan).toEqual(single);
      expect(await singleRaw()).toBeUndefined();
    } finally { page.dispose(); }
  });

  it("makes an unsaved skip again on the single copy as it is now, so a later change from an earlier build is kept", async () => {
    const single = { ...threeBlocks(), skipped: ["a@10"] };
    await keepSingle(single);
    const page = new DayPlanSession(GUEST, DAY, "slot", () => true);
    try {
      const refusal = refuseWrites();
      page.open(threeBlocks(), always.fits);
      await settleDayPlanWorkForTests();
      page.change(skip("b@10"), always.fits);
      await settleDayPlanWorkForTests();
      refusal.mockRestore();
      await keepSingle({ ...single, skipped: ["a@10", "c@10"] });
      expect(await page.retry(always.fits)).toBe(true);
      expect(await stored()).toMatchObject({ skipped: ["a@10", "c@10", "b@10"] });
      expect(await singleRaw()).toBeUndefined();
    } finally { page.dispose(); }
  });

  it("keeps the day's copy another tab saved meanwhile, and leaves the single copy as it was", async () => {
    const single = { ...threeBlocks(), skipped: ["a@10"] };
    await keepSingle(single);
    const page = new DayPlanSession(GUEST, DAY, "slot", () => true);
    try {
      const refusal = refuseWrites();
      page.open(threeBlocks(GUEST, 30), always.fits);
      await settleDayPlanWorkForTests();
      refusal.mockRestore();
      const daily = { ...threeBlocks(GUEST, 40), skipped: ["b@40"] };
      await keep(daily);
      expect(await page.retry(always.fits)).toBe(true);
      expect(await stored()).toEqual(daily);
      expect(await singleRaw()).toBe(JSON.stringify(single));
    } finally { page.dispose(); }
  });

  it("never removes the single copy for a page that moved on", async () => {
    const single = { ...threeBlocks(), skipped: ["a@10"] };
    await keepSingle(single);
    expect(await changeDayPlan({ base: threeBlocks(), changes: [] }, { ...always, current: () => false })).toBeNull();
    expect(await singleRaw()).toBe(JSON.stringify(single));
    expect(await storedRaw(GUEST)).toBeUndefined();
  });

  it.each([
    ["a later day", { ...threeBlocks(), dayKey: "2026-12-10", skipped: ["c@10"] }, threeBlocks(GUEST, 20)],
    ["an earlier day", { ...earlier(), skipped: ["c@10"] }, threeBlocks(GUEST, 20)],
    ["a later day, with nothing to plan today", { ...threeBlocks(), dayKey: "2026-12-10", skipped: ["c@10"] }, null],
  ])("keeps the single copy an earlier build kept for %s as it was, until its own day opens", async (_, single, start) => {
    await keepSingle(single);
    const bytes = JSON.stringify(single);
    const opened = await openDayPlan(DAY, GUEST, start, always);
    expect(opened).toEqual(start ? { plan: start, saved: true, wrote: true } : { plan: null, saved: true, wrote: false });
    expect(await singleRaw()).toBe(bytes);
    const todays = await storedRaw(GUEST);
    // Its own day finds it, carries it over and only then removes it; today's plan stays as it was.
    const own = single.dayKey;
    expect(await openDayPlan(own, GUEST, { ...threeBlocks(GUEST, 30), dayKey: own }, always))
      .toEqual({ plan: single, saved: true, wrote: true });
    expect(await singleRaw()).toBeUndefined();
    expect(await stored(GUEST, own)).toEqual(single);
    expect(await storedRaw(GUEST)).toBe(todays);
  });

  it.each([
    ["a day that already has a plan that fits", (single: DayPlanSnapshot) => keep({ ...single, skipped: ["b@10"] }), always],
    ["unreadable text", () => keepSingle("{not a plan"), always],
    ["another owner's plan", () => keepSingle(threeBlocks(ACCOUNT_A)), always],
    ["a plan that does not fit this workspace", () => Promise.resolve(), { ...always, fits: (plan: DayPlanSnapshot) => plan.skipped.length === 0 }],
  ])("keeps the single copy an earlier build kept as it was when it holds %s", async (_, arrange, check) => {
    const single = { ...threeBlocks(), skipped: ["a@10"] };
    await keepSingle(single);
    await arrange(single);
    const bytes = await singleRaw();
    const opened = await openDayPlan(DAY, GUEST, threeBlocks(GUEST, 20), check);
    expect(opened?.plan?.skipped).not.toEqual(["a@10"]);
    expect(await singleRaw()).toBe(bytes);
  });

  it("keeps each owner's newest seven days, removes older ones, and never another owner's plan or the single copy an earlier build kept", async () => {
    const older = Array.from({ length: 9 }, (_, index) => `2026-11-${String(22 + index).padStart(2, "0")}`);
    for (const day of older) await keep({ ...threeBlocks(), dayKey: day });
    await keep({ ...threeBlocks(ACCOUNT_A), dayKey: "2026-10-01" }, ACCOUNT_A);
    await keepSingle({ ...earlier(), skipped: ["c@10"] });
    const before = await storedKeys();
    // An opening whose page moved on changes nothing: not when it would save, not when nothing is to be planned.
    expect(await openDayPlan(DAY, GUEST, threeBlocks(GUEST, 20), { ...always, current: () => false })).toBeNull();
    expect(await openDayPlan(DAY, GUEST, null, { ...always, current: () => false })).toEqual({ plan: null, saved: true, wrote: false });
    expect(await storedKeys()).toEqual(before);
    await openDayPlan(DAY, GUEST, threeBlocks(GUEST, 20), always);
    const kept = [...older, DAY].slice(-KEPT_PLAN_DAYS).map(day => storedPlanKey(GUEST, day));
    const others = [storedPlanKey(ACCOUNT_A, "2026-10-01"), dayPlanKey(GUEST)];
    expect(await storedKeys()).toEqual([...kept, ...others].sort());
    // Not when its day's plan is already saved either.
    await keep({ ...threeBlocks(), dayKey: "2026-11-20" });
    const saved = await storedKeys();
    expect(await openDayPlan(DAY, GUEST, null, { ...always, current: () => false })).toMatchObject({ saved: true, wrote: false });
    expect(await storedKeys()).toEqual(saved);
    // Reopening a day older than all of them keeps that day too.
    await openDayPlan("2026-11-01", GUEST, { ...threeBlocks(GUEST, 40), dayKey: "2026-11-01" }, always);
    expect(await storedKeys()).toEqual([storedPlanKey(GUEST, "2026-11-01"), ...kept, ...others].sort());
  });

  it.each([7, 9])("keeps the newest seven saved days, byte for byte, when it opens a day with nothing to plan (%i saved)", async count => {
    const days = Array.from({ length: count }, (_, index) => `2026-11-${String(20 + index).padStart(2, "0")}`);
    for (const day of days) await keep({ ...threeBlocks(), dayKey: day });
    await keep({ ...threeBlocks(ACCOUNT_A), dayKey: "2026-10-01" }, ACCOUNT_A);
    await keepSingle("invented bytes an earlier build kept");
    const kept = [...days.slice(-KEPT_PLAN_DAYS).map(day => storedPlanKey(GUEST, day)), storedPlanKey(ACCOUNT_A, "2026-10-01"), dayPlanKey(GUEST)].sort();
    const bytes = await Promise.all(kept.map(key => rawStore("readonly", store => store.get(key))));
    // Nothing is saved for the day, so it takes no place among the seven.
    expect(await openDayPlan(DAY, GUEST, null, always)).toEqual({ plan: null, saved: true, wrote: false });
    expect(await storedKeys()).toEqual(kept);
    expect(await Promise.all(kept.map(key => rawStore("readonly", store => store.get(key))))).toEqual(bytes);
  });

  it("removes nothing when an opening fails or a change first saves the day, and counts that day at the next opening", async () => {
    const days = Array.from({ length: KEPT_PLAN_DAYS }, (_, index) => `2026-11-${String(20 + index).padStart(2, "0")}`);
    for (const day of days) await keep({ ...threeBlocks(), dayKey: day });
    await keep({ ...threeBlocks(ACCOUNT_A), dayKey: "2026-10-01" }, ACCOUNT_A);
    const before = await storedKeys();
    const bytes = await storedBytes(before);
    const start = threeBlocks(GUEST, 20);
    for (const how of ["at once", "at commit"] as const) {
      const refused = refuseWrites(how);
      expect(await openDayPlan(DAY, GUEST, start, always)).toEqual({ plan: start, saved: false, wrote: false });
      refused.mockRestore();
      expect(await storedKeys()).toEqual(before);
      expect(await storedBytes(before)).toEqual(bytes);
    }
    // The page saves its plan with its next change, and the change removes nothing: eight days are kept until a day opens.
    expect(await changeDayPlan(one(start, skip("a@20")), always)).toMatchObject({ saved: true, wrote: true });
    expect(await storedKeys()).toEqual([...before, storedPlanKey(GUEST, DAY)].sort());
    expect(await storedBytes(before)).toEqual(bytes);
    expect(await openDayPlan(DAY, GUEST, null, always)).toMatchObject({ plan: { skipped: ["a@20"] }, saved: true, wrote: false });
    expect(await storedKeys()).toEqual([...days.slice(1), DAY].map(day => storedPlanKey(GUEST, day)).concat(storedPlanKey(ACCOUNT_A, "2026-10-01")).sort());
  });

  it("removes nothing, byte for byte, when an opening with nothing to plan fails as it commits, and keeps the newest seven at the next", async () => {
    const days = Array.from({ length: 9 }, (_, index) => `2026-11-${String(20 + index).padStart(2, "0")}`);
    for (const day of days) await keep({ ...threeBlocks(), dayKey: day });
    await keep({ ...threeBlocks(ACCOUNT_A), dayKey: "2026-10-01" }, ACCOUNT_A);
    const before = await storedKeys();
    const bytes = await storedBytes(before);
    const byKey = new Map(before.map((key, index) => [key, bytes[index]]));
    // The transaction ends without saving once its first removal is made, as when the device fails as it commits.
    const remove = FakeObjectStore.prototype.delete;
    let aborted = 0;
    const failing = vi.spyOn(FakeObjectStore.prototype, "delete").mockImplementation(function (this: IDBObjectStore, query: IDBValidKey | IDBKeyRange) {
      const request = remove.call(this, query);
      const transaction = this.transaction;
      if (this.name === DAY_PLAN_STORE) request.addEventListener("success", () => { aborted += 1; transaction.abort(); });
      return request;
    });
    // A day with nothing to plan leaves nothing unsaved on the page, so the opening reads the same either way.
    expect(await openDayPlan(DAY, GUEST, null, always)).toEqual({ plan: null, saved: true, wrote: false });
    failing.mockRestore();
    expect(aborted).toBe(1);
    expect(await storedKeys()).toEqual(before);
    expect(await storedBytes(before)).toEqual(bytes);
    // Opened again, it commits: the newest seven and the other owner's plan stay byte for byte.
    expect(await openDayPlan(DAY, GUEST, null, always)).toEqual({ plan: null, saved: true, wrote: false });
    const kept = [...days.slice(-KEPT_PLAN_DAYS).map(day => storedPlanKey(GUEST, day)), storedPlanKey(ACCOUNT_A, "2026-10-01")].sort();
    expect(await storedKeys()).toEqual(kept);
    expect(await storedBytes(kept)).toEqual(kept.map(key => byKey.get(key)));
  });

  it.each([
    ["a day that already has a plan", "saved"],
    ["a day with nothing to plan", "nothing"],
    ["a day whose plan it starts and saves", "start"],
  ] as const)("removes no older day once the page moves on while the saved days are listed, when it opens %s", async (_, opening) => {
    const older = Array.from({ length: 9 }, (_, index) => `2026-11-${String(21 + index).padStart(2, "0")}`);
    for (const day of older) await keep({ ...threeBlocks(), dayKey: day });
    await keep({ ...threeBlocks(ACCOUNT_A), dayKey: "2026-10-01" }, ACCOUNT_A);
    await keepSingle("invented bytes an earlier build kept");
    const start = threeBlocks(GUEST, 20);
    if (opening === "saved") await keep(start);
    const open = (current: () => boolean) => openDayPlan(DAY, GUEST, opening === "start" ? start : null, { ...always, current });
    const before = await storedKeys();
    const bytes = await Promise.all(before.map(key => rawStore("readonly", store => store.get(key))));
    // The page moves on as the saved days are listed, before the older ones would be removed.
    let current = true;
    const listKeys = FakeObjectStore.prototype.getAllKeys;
    const spy = vi.spyOn(FakeObjectStore.prototype, "getAllKeys").mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["getAllKeys"]>) {
      const request = listKeys.apply(this, args);
      request.addEventListener("success", () => { current = false; });
      return request;
    } as never);
    let opened: Awaited<ReturnType<typeof openDayPlan>>;
    try {
      opened = await open(() => current);
    } finally {
      spy.mockRestore();
    }
    expect(current).toBe(false);
    // A plan saved while the page was current still counts.
    expect(opened).toEqual(opening === "nothing" ? { plan: null, saved: true, wrote: false } : { plan: start, saved: true, wrote: opening === "start" });
    const written = opening === "start" ? [storedPlanKey(GUEST, DAY)] : [];
    expect(await storedKeys()).toEqual([...before, ...written].sort());
    expect(await Promise.all(before.map(key => rawStore("readonly", store => store.get(key))))).toEqual(bytes);
    // A page that has not moved on keeps the newest seven saved days, and removes nothing else. A day with nothing to plan takes no place.
    await open(() => true);
    const removed = older.slice(0, opening === "nothing" ? 2 : 3).map(day => storedPlanKey(GUEST, day));
    expect(await storedKeys()).toEqual([...before, ...written].filter(key => !removed.includes(key)).sort());
  });
});

describe("when local storage cannot be reached", () => {
  /** Reaching local storage is refused, as a browser that blocks site storage does, or there is none at all. */
  function withoutLocalStorage(how: "refused" | "absent"): () => void {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    if (how === "absent") Reflect.deleteProperty(globalThis, "localStorage");
    else Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new DOMException("Invented refusal", "SecurityError"); } });
    return () => { if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor); };
  }

  it.each(["refused", "absent"] as const)("starts, saves and reads the plan when local storage is %s, and keeps it on the page when the database cannot be used either", async how => {
    const restore = withoutLocalStorage(how);
    try {
      expect(readLocalDayPlan(DAY, GUEST)).toBeNull();
      expect(lastDayBudget()).toBe(DEFAULT_DAY_BUDGET);
      expect(saveDayBudget(90)).toBe(false);
      const start = threeBlocks();
      expect(await openDayPlan(DAY, GUEST, start, always)).toEqual({ plan: start, saved: true, wrote: true });
      expect(await loadDayPlan(DAY, GUEST)).toEqual(start);
      Reflect.deleteProperty(globalThis, "indexedDB");
      expect(await openDayPlan(DAY, GUEST, start, always)).toEqual({ plan: start, saved: false, wrote: false });
    } finally {
      restore();
    }
  });
});

describe("a database that stops answering", () => {
  const STALL = 40;
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  /** What a promise has come to after `ms`, or "still waiting". */
  const after = <T>(promise: Promise<T>, ms = 400) => Promise.race([promise, pause(ms).then(() => "still waiting" as const)]);
  /** A connection the way another page holds one: it does not close when asked to. */
  const holdDatabase = () => new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DAY_PLAN_DB, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(DAY_PLAN_STORE); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  /** Another page holds the database and a delete waits on it, so every open waits behind the delete and hears nothing. */
  async function stuckOpening() {
    const holder = await holdDatabase();
    const deleting = indexedDB.deleteDatabase(DAY_PLAN_DB);
    const deleted = new Promise(resolve => { deleting.onsuccess = resolve; deleting.onerror = resolve; });
    return { release: async () => { holder.close(); await deleted; await pause(STALL); } };
  }
  /** Another page's transaction keeps the plans busy, so a change waits behind it and hears nothing. */
  async function busyPlans() {
    const other = await holdDatabase();
    const busy = other.transaction(DAY_PLAN_STORE, "readwrite");
    let holding = true;
    const spin = () => { busy.objectStore(DAY_PLAN_STORE).get("invented-other-page").onsuccess = () => { if (holding) spin(); }; };
    spin();
    const done = new Promise(resolve => { busy.oncomplete = resolve; busy.onabort = resolve; });
    return { release: async () => { holding = false; await done; other.close(); } };
  }
  let restoreStall: () => void;
  beforeEach(() => { restoreStall = setDayPlanStallForTests(STALL); });
  afterEach(() => restoreStall());

  it("stops waiting for a database that does not open, keeps the plan on this page, and never creates it later", async () => {
    const stuck = await stuckOpening();
    try {
      expect(await after(openDayPlan(DAY, GUEST, threeBlocks(), always))).toMatchObject({ plan: { dayKey: DAY, skipped: [] }, saved: false, wrote: false });
    } finally {
      await stuck.release();
    }
    // The open given up on reaches the database only after the delete; it creates nothing and writes no plan.
    expect((await indexedDB.databases()).map(entry => entry.name)).not.toContain(DAY_PLAN_DB);
  });

  it("gives up on a change held behind another page's transaction, writes nothing then or later, and saves it once that page is done", async () => {
    await keep(threeBlocks());
    const before = await storedRaw(GUEST);
    const busy = await busyPlans();
    try {
      expect(await after(changeDayPlan(one(threeBlocks(), skip("a@10")), always))).toMatchObject({ plan: { skipped: ["a@10"] }, saved: false, wrote: false });
    } finally {
      await busy.release();
    }
    expect(await storedRaw(GUEST)).toBe(before);
    expect(await changeDayPlan(one(threeBlocks(), skip("a@10")), always)).toMatchObject({ saved: true, wrote: true });
    expect((await stored())?.skipped).toEqual(["a@10"]);
  });

  it("never calls a change the browser is already committing failed: it waits for the outcome", async () => {
    await keep(threeBlocks());
    // Past the wait, the browser can no longer end the transaction, and its outcome arrives late.
    const transaction = FakeDatabase.prototype.transaction;
    let release = () => {};
    const arrived = new Promise<void>(resolve => {
      vi.spyOn(FakeDatabase.prototype, "transaction").mockImplementation(function (this: IDBDatabase, ...args: Parameters<IDBDatabase["transaction"]>) {
        const opened = transaction.apply(this, args);
        let outcome: ((event: Event) => void) | null = null;
        Object.defineProperty(opened, "oncomplete", { configurable: true, get: () => null, set: (handler) => { outcome = handler; } });
        opened.abort = () => { throw new DOMException("Invented: already committing", "InvalidStateError"); };
        opened.addEventListener("complete", event => { release = () => outcome?.call(opened, event); resolve(); });
        return opened;
      } as never);
    });
    const change = changeDayPlan(one(threeBlocks(), skip("a@10")), always);
    await arrived;
    expect(await after(change, STALL * 4)).toBe("still waiting");
    release();
    expect(await change).toMatchObject({ saved: true, wrote: true });
  });

  it("shows a page's plan after the wait as not saved, and saves it once the database answers", async () => {
    const stuck = await stuckOpening();
    const page = new DayPlanSession(GUEST, DAY, "slot-stuck", () => true);
    try {
      page.open(threeBlocks(), () => true);
      page.change(skip("a@10"), () => true);
      await after(settleDayPlanWorkForTests());
      expect(page.getView()).toMatchObject({ ready: true, plan: { skipped: ["a@10"] }, draft: { changes: [expect.any(Function)] } });
      await stuck.release();
      expect(await page.retry(() => true)).toBe(true);
      expect(page.getView().draft).toBeUndefined();
      expect((await stored())?.skipped).toEqual(["a@10"]);
    } finally {
      page.dispose();
    }
  });
});

describe("a page's plan", () => {
  const sessions: DayPlanSession[] = [];
  const open = (start: DayPlanSnapshot | null, isCurrent = () => true) => {
    const session = new DayPlanSession(GUEST, DAY, `slot-${sessions.length}`, isCurrent);
    sessions.push(session);
    session.open(start, () => true);
    return session;
  };
  afterEach(() => {
    for (const session of sessions.splice(0)) session.dispose();
  });

  it("makes quick changes in the order they were made, each on the outcome of the one before", async () => {
    const page = open(threeBlocks());
    page.change(skip("a@10"), () => true);
    page.change(skip("b@10"), () => true);
    page.change(base => base.skipped.includes("a@10") ? { ...base, skipped: base.skipped.filter(id => id !== "a@10") } : null, () => true);
    await settleDayPlanWorkForTests();
    expect(page.getView()).toMatchObject({ ready: true, plan: { skipped: ["b@10"] } });
    expect(page.getView().draft).toBeUndefined();
    expect((await loadDayPlan(DAY, GUEST))?.skipped).toEqual(["b@10"]);
  });

  it("shows another tab's save once it hears of it, with its own unsaved changes made on it", async () => {
    const pageA = open(threeBlocks());
    await settleDayPlanWorkForTests();
    const pageB = open(threeBlocks(GUEST, 99));
    await settleDayPlanWorkForTests();
    expect(pageB.getView().plan).toEqual(pageA.getView().plan);
    const refusing = refuseWrites();
    pageB.change(skip("c@10"), () => true);
    await settleDayPlanWorkForTests();
    refusing.mockRestore();
    expect(pageB.getView()).toMatchObject({ plan: { skipped: ["c@10"] }, draft: { changes: [expect.any(Function)] } });
    pageA.change(skip("a@10"), () => true);
    await vi.waitFor(() => expect(pageB.getView().plan?.skipped).toEqual(["a@10", "c@10"]));
    expect(pageB.getView().draft?.base.skipped).toEqual(["a@10"]);
    expect(await pageB.retry(() => true)).toBe(true);
    expect(pageB.getView().draft).toBeUndefined();
    await vi.waitFor(() => expect(pageA.getView().plan?.skipped).toEqual(["a@10", "c@10"]));
    expect((await loadDayPlan(DAY, GUEST))?.skipped).toEqual(["a@10", "c@10"]);
  });

  it("tells other tabs only that the plan was saved, and does nothing more once closed", async () => {
    const heard: unknown[] = [];
    const listener = new BroadcastChannel(DAY_PLAN_CHANNEL);
    listener.onmessage = event => heard.push(event.data);
    try {
      const page = open(threeBlocks());
      await vi.waitFor(() => expect(heard).toEqual([{ key: storedPlanKey(GUEST, DAY) }]));
      page.dispose();
      page.change(skip("a@10"), () => true);
      await settleDayPlanWorkForTests();
      expect((await loadDayPlan(DAY, GUEST))?.skipped).toEqual([]);
    } finally {
      listener.close();
    }
  });

  it("keeps the plan on the page with a note when it cannot be saved, and reports a retry that still fails", async () => {
    refuseWrites();
    const page = open(threeBlocks());
    await settleDayPlanWorkForTests();
    expect(page.getView()).toMatchObject({ ready: true, plan: { skipped: [] }, draft: { changes: [] } });
    page.change(skip("a@10"), () => true);
    await settleDayPlanWorkForTests();
    expect(page.getView().draft?.changes).toHaveLength(1);
    expect(await page.retry(() => true)).toBe(false);
    vi.restoreAllMocks();
    expect(await page.retry(() => true)).toBe(true);
    expect((await loadDayPlan(DAY, GUEST))?.skipped).toEqual(["a@10"]);
  });
});
