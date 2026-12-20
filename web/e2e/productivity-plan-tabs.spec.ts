import { expect, test, seedOnboarded } from "./fixtures";
import type { Page } from "@playwright/test";

/** Three invented misses in three modules, so Plan for today holds three retry blocks with different titles. */
async function seedMisses(page: Page) {
  await page.evaluate(async () => {
    const dev = await (window as unknown as { __AXOM_DEV__: Promise<{ useStore: { getState: () => { addQuestion: (value: unknown) => { ok: boolean; errors: string[] } } }; flushVault: () => Promise<void> }> }).__AXOM_DEV__;
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    for (const [id, module] of [["tabs-a", "Invented Renal"], ["tabs-b", "Invented Cardio"], ["tabs-c", "Invented Neuro"]]) {
      const added = dev.useStore.getState().addQuestion({ id, source: "manual", module, stem: `Invented stem ${id}`,
        options: [{ key: "A", text: "First" }, { key: "B", text: "Second" }], correctKey: "A", explanation: "Invented.", tags: [],
        attempts: [{ at: hourAgo, status: "incorrect", answerKey: "B" }] });
      if (!added.ok) throw new Error(added.errors.join("; "));
    }
    await dev.flushVault();
  });
}

function watchErrors(page: Page, errors: string[]) {
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (["warning", "error"].includes(message.type())) errors.push(message.text()); });
}

const plan = (page: Page) => page.getByRole("region", { name: "Plan for today" });
const skip = (page: Page, title: string) => plan(page).getByRole("button", { name: `Skip for today: ${title}` });
const putBack = (page: Page, title: string) => plan(page).getByRole("button", { name: `Put back: ${title}` });

/** From here every write to the plan's database in this tab fails at once, as when the device is out of room. */
async function refusePlanSaves(page: Page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    (window as unknown as { restorePlanSaves: () => void }).restorePlanSaves = () => { IDBObjectStore.prototype.put = put; };
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (this.transaction.db.name === "axom-day-plan") throw new DOMException("Invented quota", "QuotaExceededError");
      return put.call(this, value, key);
    };
  });
}

/** Presses the named buttons in two tabs at the same instant, scheduled in each tab for one shared moment. */
async function pressTogether(presses: Array<[Page, string]>) {
  const at = Date.now() + 400;
  await Promise.all(presses.map(([tab, label]) => tab.evaluate(([name, when]) => new Promise<void>((resolve, reject) => {
    const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(entry => entry.getAttribute("aria-label") === name);
    if (!button) return reject(new Error(`No button ${name}`));
    setTimeout(() => { button.click(); resolve(); }, Math.max(0, (when as number) - Date.now()));
  }), [label, at] as const)));
}

test("Plan for today keeps a skip made in each of two tabs, even when one tab never heard of the other", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  watchErrors(page, errors);
  await seedOnboarded(page);
  await seedMisses(page);
  await page.goto("/#productivity");
  const skips = plan(page).getByRole("button", { name: /^Skip for today: / });
  await expect(skips).toHaveCount(3);
  const titles = (await skips.evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label") ?? "")))
    .map(label => label.replace("Skip for today: ", ""));
  expect(new Set(titles).size).toBe(3);

  // The second tab shares this device's plan but is never told about the first tab's saves:
  // a listener added before the app's own holds back every message on the plan's channel.
  const other = await context.newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  watchErrors(other, errors);
  await other.addInitScript(() => {
    const Channel = window.BroadcastChannel;
    window.BroadcastChannel = class extends Channel {
      constructor(name: string) {
        super(name);
        if (name === "axom.dayPlan") this.addEventListener("message", event => event.stopImmediatePropagation());
      }
    };
  });
  await other.goto("/#productivity");
  await expect(skip(other, titles[0])).toBeVisible();

  await skip(page, titles[0]).click();
  await expect(putBack(page, titles[0])).toBeVisible();
  // The second tab still shows the first block as planned, then skips the second block.
  await expect(skip(other, titles[0])).toBeVisible();
  await skip(other, titles[1]).click();
  // Its change was made on the newest saved plan, so the first tab's skip is kept, there and in the first tab.
  await expect(putBack(other, titles[0])).toBeVisible();
  await expect(putBack(other, titles[1])).toBeVisible();
  await expect(putBack(page, titles[1])).toBeVisible();
  await expect(putBack(page, titles[0])).toBeVisible();
  await expect(skip(page, titles[2])).toBeVisible();

  for (const tab of [page, other]) {
    await tab.reload({ waitUntil: "networkidle" });
    await expect(putBack(tab, titles[0])).toBeVisible();
    await expect(putBack(tab, titles[1])).toBeVisible();
    await expect(skip(tab, titles[2])).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("Plan for today keeps both changes when two tabs press at the same instant", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  watchErrors(page, errors);
  await seedOnboarded(page);
  await seedMisses(page);
  await page.goto("/#productivity");
  const skips = plan(page).getByRole("button", { name: /^Skip for today: / });
  await expect(skips).toHaveCount(3);
  const titles = (await skips.evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label") ?? "")))
    .map(label => label.replace("Skip for today: ", ""));
  const other = await context.newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  watchErrors(other, errors);
  await other.goto("/#productivity");
  await expect(skip(other, titles[1])).toBeVisible();

  // Both presses land at the same moment, so both saves are in flight at once.
  await pressTogether([[page, `Skip for today: ${titles[0]}`], [other, `Skip for today: ${titles[1]}`]]);
  for (const tab of [page, other]) {
    await expect(putBack(tab, titles[0])).toBeVisible();
    await expect(putBack(tab, titles[1])).toBeVisible();
  }
  await pressTogether([[page, `Put back: ${titles[0]}`], [other, `Skip for today: ${titles[2]}`]]);
  for (const tab of [page, other]) {
    await expect(skip(tab, titles[0])).toBeVisible();
    await expect(putBack(tab, titles[1])).toBeVisible();
    await expect(putBack(tab, titles[2])).toBeVisible();
  }
  for (const tab of [page, other]) {
    await tab.reload({ waitUntil: "networkidle" });
    await expect(skip(tab, titles[0])).toBeVisible();
    await expect(putBack(tab, titles[1])).toBeVisible();
    await expect(putBack(tab, titles[2])).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("Plan for today gives a replan made in the same millisecond new block ids, so a tab that missed it cannot skip the new blocks", async ({ page, context }) => {
  // Every clock in these tabs reads one moment, as on a browser that rounds its time,
  // so the replan makes its blocks in the very millisecond the first plan made its own.
  await context.clock.setFixedTime(Date.now());
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  watchErrors(page, errors);
  await seedOnboarded(page);
  await seedMisses(page);
  await page.goto("/#productivity");
  const skips = plan(page).getByRole("button", { name: /^Skip for today: / });
  await expect(skips).toHaveCount(3);
  const titles = (await skips.evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label") ?? "")))
    .map(label => label.replace("Skip for today: ", ""));
  const saved = async () => Object.values(await readPlans(page)).map(raw => JSON.parse(raw) as { blocks: Array<{ id: string; addedAt: number }>; skipped: string[] });
  const [first] = await saved();
  expect(first.blocks).toHaveLength(3);

  // The second tab is never told about the first tab's saves, and counts the plan writes it finishes.
  const other = await context.newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  watchErrors(other, errors);
  await other.addInitScript(() => {
    const Channel = window.BroadcastChannel;
    window.BroadcastChannel = class extends Channel {
      constructor(name: string) {
        super(name);
        if (name === "axom.dayPlan") this.addEventListener("message", event => event.stopImmediatePropagation());
      }
    };
    const writes = { done: 0 };
    (window as unknown as { planWrites: typeof writes }).planWrites = writes;
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, names: string | string[], mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      const made = transaction.call(this, names, mode, options);
      if (this.name === "axom-day-plan" && made.mode === "readwrite") made.addEventListener("complete", () => { writes.done += 1; });
      return made;
    } as IDBDatabase["transaction"];
  });
  await other.goto("/#productivity");
  await expect(skip(other, titles[0])).toBeVisible();
  const writesIn = (tab: Page) => tab.evaluate(() => (window as unknown as { planWrites: { done: number } }).planWrites.done);

  // The first tab replans: the same three blocks, made in the same millisecond, each under an id of its own.
  await plan(page).getByRole("button", { name: "Replan from your record now" }).click();
  await expect.poll(async () => (await saved())[0].blocks.map(block => block.id)).not.toEqual(first.blocks.map(block => block.id));
  const [replanned] = await saved();
  expect(replanned.blocks.map(block => block.addedAt)).toEqual(first.blocks.map(block => block.addedAt));
  expect(new Set([...first.blocks, ...replanned.blocks].map(block => block.id)).size).toBe(6);

  // The second tab still shows the first plan and skips its first block. Its change is made on the newest
  // saved plan, where that block is gone, so nothing is skipped.
  const before = await writesIn(other);
  await skip(other, titles[0]).click();
  await expect.poll(() => writesIn(other)).toBe(before + 1);
  expect(await saved()).toEqual([replanned]);
  await expect(skip(other, titles[0])).toBeVisible();
  await expect(putBack(other, titles[0])).toHaveCount(0);
  for (const tab of [page, other]) {
    await tab.reload({ waitUntil: "networkidle" });
    for (const title of titles) await expect(skip(tab, title)).toBeVisible();
  }
  expect(await saved()).toEqual([replanned]);
  expect(errors).toEqual([]);
});

test("Plan for today keeps a change it could not save when another tab saves, and saves both when tried again", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  watchErrors(page, errors);
  await seedOnboarded(page);
  await seedMisses(page);
  await page.goto("/#productivity");
  const skips = plan(page).getByRole("button", { name: /^Skip for today: / });
  await expect(skips).toHaveCount(3);
  const titles = (await skips.evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label") ?? "")))
    .map(label => label.replace("Skip for today: ", ""));
  const other = await context.newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  watchErrors(other, errors);
  await other.goto("/#productivity");
  await expect(skip(other, titles[1])).toBeVisible();

  // This tab can no longer save the plan, as when the device is out of room. Its skip stays on screen with the note.
  await refusePlanSaves(page);
  await skip(page, titles[0]).click();
  const note = plan(page).getByRole("status").filter({ hasText: "This plan could not be saved on this device" });
  await expect(note).toBeVisible();
  // The other tab, which can save, skips another block. Its save reaches this tab, which keeps its own skip and the note.
  await skip(other, titles[1]).click();
  await expect(putBack(other, titles[1])).toBeVisible();
  await expect(putBack(page, titles[1])).toBeVisible();
  await expect(putBack(page, titles[0])).toBeVisible();
  await expect(note).toBeVisible();
  await expect(skip(other, titles[0])).toBeVisible();

  // Saving works again here, and trying again saves both skips.
  await page.evaluate(() => (window as unknown as { restorePlanSaves: () => void }).restorePlanSaves());
  await plan(page).getByRole("button", { name: "Try saving again" }).click();
  await expect(note).toHaveCount(0);
  await expect(putBack(other, titles[0])).toBeVisible();
  for (const tab of [page, other]) {
    await tab.reload({ waitUntil: "networkidle" });
    await expect(putBack(tab, titles[0])).toBeVisible();
    await expect(putBack(tab, titles[1])).toBeVisible();
    await expect(skip(tab, titles[2])).toBeVisible();
  }
  expect(errors).toEqual([]);
});

/** Every key and value in the plan's database, as another tab of the same site reads them. */
function readPlans(tab: Page) {
  return tab.evaluate(() => new Promise<Record<string, string>>((resolve, reject) => {
    const request = indexedDB.open("axom-day-plan");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const store = db.transaction("plans", "readonly").objectStore("plans");
      const keys = store.getAllKeys();
      const values = store.getAll();
      store.transaction.oncomplete = () => { db.close(); resolve(Object.fromEntries(keys.result.map((key, index) => [String(key), String(values.result[index])]))); };
      store.transaction.onabort = () => { db.close(); reject(store.transaction.error); };
    };
  }));
}

/** The study day `days` after `dayKey`, as YYYY-MM-DD. */
function shiftDay(dayKey: string, days: number) {
  const at = new Date(`${dayKey}T12:00:00`);
  at.setDate(at.getDate() + days);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

const FAIL_PLAN_SAVES = "axom.test.failPlanSaves";
/**
 * From now on in this tab, through reloads: while its session holds the flag, a transaction that writes a plan
 * ends without saving anything once its write is made, as when the device runs out of room as it saves.
 */
function failPlanSavesWhenFlagged(tab: Page) {
  return tab.addInitScript(flag => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      const request = put.call(this, value, key);
      if (this.transaction.db.name === "axom-day-plan" && sessionStorage.getItem(flag)) {
        const transaction = this.transaction;
        request.addEventListener("success", () => transaction.abort());
      }
      return request;
    };
  }, FAIL_PLAN_SAVES);
}

/** Writes and removes plan copies in one transaction, as a tab still on the earlier build that kept one copy per owner would. */
function writePlans(tab: Page, puts: Record<string, string>, removals: string[] = []) {
  return tab.evaluate(([entries, removed]) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("axom-day-plan");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const store = db.transaction("plans", "readwrite").objectStore("plans");
      for (const key of removed) store.delete(key);
      for (const [key, value] of Object.entries(entries)) store.put(value, key);
      store.transaction.oncomplete = () => { db.close(); resolve(); };
      store.transaction.onabort = () => { db.close(); reject(store.transaction.error); };
    };
  }), [puts, removals] as const);
}

test("Plan for today keeps the copy an earlier build saved for another day, and carries one saved for today over once it can be saved", async ({ page, context }) => {
  const errors: string[] = [];
  watchErrors(page, errors);
  await failPlanSavesWhenFlagged(page);
  await seedOnboarded(page);
  await seedMisses(page);
  await page.goto("/#productivity");
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(3);
  // Another tab of the site without this build's page in it stands in for a tab still on the earlier build.
  const earlierBuild = await context.newPage();
  await earlierBuild.goto("/version.json");
  const before = await readPlans(earlierBuild);
  const [todayKey] = Object.keys(before);
  expect(Object.keys(before)).toEqual([todayKey]);
  const ownerKey = todayKey.slice(0, todayKey.indexOf(":day:"));
  const today = JSON.parse(before[todayKey]) as { dayKey: string; blocks: Array<{ id: string }>; skipped: string[] };
  const tomorrow = shiftDay(today.dayKey, 1);

  // Its one copy per owner holds tomorrow's plan with a block skipped. Opening today keeps it exactly as it was.
  const forTomorrow = JSON.stringify({ ...today, dayKey: tomorrow, skipped: [today.blocks[0].id] });
  await writePlans(earlierBuild, { [ownerKey]: forTomorrow });
  await page.reload({ waitUntil: "networkidle" });
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(3);
  await expect(plan(page).getByRole("button", { name: /^Put back: / })).toHaveCount(0);
  expect(await readPlans(earlierBuild)).toEqual({ ...before, [ownerKey]: forTomorrow });

  // Now it holds today's plan with that block skipped, and this build has no copy of today.
  const forToday = JSON.stringify({ ...today, skipped: [today.blocks[0].id] });
  await writePlans(earlierBuild, { [ownerKey]: forToday }, [todayKey]);
  // While saving fails as the transaction ends, the page says so, and the copy stays exactly as it was with no copy of today written.
  await page.evaluate(flag => sessionStorage.setItem(flag, "yes"), FAIL_PLAN_SAVES);
  await page.reload({ waitUntil: "networkidle" });
  await expect(plan(page).getByRole("status").filter({ hasText: "This plan could not be saved on this device" })).toBeVisible();
  expect(await readPlans(earlierBuild)).toEqual({ [ownerKey]: forToday });
  // While it cannot be carried over, the page still shows the earlier build's plan, with its skip.
  await expect(plan(page).getByRole("button", { name: /^Put back: / })).toHaveCount(1);
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(2);
  // Once saving works again, opening the day carries the plan over and removes the copy with it.
  await page.evaluate(flag => sessionStorage.removeItem(flag), FAIL_PLAN_SAVES);
  await page.reload({ waitUntil: "networkidle" });
  await expect(plan(page).getByRole("button", { name: /^Put back: / })).toHaveCount(1);
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(2);
  const reopened = await readPlans(earlierBuild);
  expect(Object.keys(reopened)).toEqual([todayKey]);
  expect(JSON.parse(reopened[todayKey]).skipped).toEqual([today.blocks[0].id]);

  // The same again, now carried over by trying again on the same page, without opening the day again.
  await writePlans(earlierBuild, { [ownerKey]: forToday }, [todayKey]);
  await page.evaluate(flag => sessionStorage.setItem(flag, "yes"), FAIL_PLAN_SAVES);
  await page.reload({ waitUntil: "networkidle" });
  await expect(plan(page).getByRole("status").filter({ hasText: "This plan could not be saved on this device" })).toBeVisible();
  await expect(plan(page).getByRole("button", { name: /^Put back: / })).toHaveCount(1);
  expect(await readPlans(earlierBuild)).toEqual({ [ownerKey]: forToday });
  await page.evaluate(flag => sessionStorage.removeItem(flag), FAIL_PLAN_SAVES);
  await plan(page).getByRole("button", { name: "Try saving again" }).click();
  await expect(plan(page).getByRole("button", { name: "Try saving again" })).toHaveCount(0);
  await expect(plan(page).getByRole("button", { name: /^Put back: / })).toHaveCount(1);
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(2);
  const after = await readPlans(earlierBuild);
  expect(Object.keys(after)).toEqual([todayKey]);
  expect(JSON.parse(after[todayKey]).skipped).toEqual([today.blocks[0].id]);
  // A reload opens today's own copy; nothing is carried over again.
  await page.reload({ waitUntil: "networkidle" });
  await expect(plan(page).getByRole("button", { name: /^Put back: / })).toHaveCount(1);
  expect(await readPlans(earlierBuild)).toEqual(after);
  expect(errors).toEqual([]);
});

test("Plan for today removes no saved day for a page whose study day changes as it opens, and keeps the newest seven", async ({ page, context }) => {
  const errors: string[] = [];
  watchErrors(page, errors);
  await seedOnboarded(page);
  await seedMisses(page);
  await page.goto("/#productivity");
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(3);
  // Another tab reads and writes the plans, so nothing it does passes through this page.
  const reader = await context.newPage();
  await reader.goto("/version.json");
  const saved = await readPlans(reader);
  const [todayKey] = Object.keys(saved);
  expect(Object.keys(saved)).toEqual([todayKey]);
  const ownerKey = todayKey.slice(0, todayKey.indexOf(":day:"));
  const today = JSON.parse(saved[todayKey]) as { dayKey: string };
  const dayKeyOf = (day: string) => `${ownerKey}:day:${day}`;
  // Nine earlier days, as a device used for weeks keeps them.
  const older = Array.from({ length: 9 }, (_, index) => shiftDay(today.dayKey, index - 30));
  await writePlans(reader, Object.fromEntries(older.map(day => [dayKeyOf(day), JSON.stringify({ ...today, dayKey: day })])));
  const tomorrow = shiftDay(today.dayKey, 1);

  // The next opening lists the saved days to keep the newest seven, and the page's study day changes to tomorrow just then.
  await page.evaluate(async later => {
    const dev = await (window as unknown as { __AXOM_DEV__: Promise<{ useStore: {
      getState: () => { activeDayKey: string }; setState: (patch: { activeDayKey: string }) => unknown;
    } }> }).__AXOM_DEV__;
    const listKeys = IDBObjectStore.prototype.getAllKeys;
    const remove = IDBObjectStore.prototype.delete;
    const fault = { store: null as IDBObjectStore | null, listedFor: "", removed: [] as string[] };
    (window as unknown as { planFault: typeof fault }).planFault = fault;
    IDBObjectStore.prototype.getAllKeys = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["getAllKeys"]>) {
      const request = listKeys.apply(this, args);
      if (this.transaction.db.name === "axom-day-plan" && !fault.store) {
        fault.store = this;
        fault.listedFor = dev.useStore.getState().activeDayKey;
        request.addEventListener("success", () => { dev.useStore.setState({ activeDayKey: later }); });
      }
      return request;
    };
    IDBObjectStore.prototype.delete = function (this: IDBObjectStore, query: IDBValidKey | IDBKeyRange) {
      if (this === fault.store) fault.removed.push(String(query));
      return remove.call(this, query);
    };
  }, tomorrow);
  // Leaving Productivity and coming back opens today again.
  await page.evaluate(() => { location.hash = "#dashboard"; });
  await expect(plan(page)).toHaveCount(0);
  await page.evaluate(() => { location.hash = "#productivity"; });
  // Tomorrow's page then opens on its own and keeps the newest seven days.
  await expect.poll(async () => Object.keys(await readPlans(reader)).sort())
    .toEqual([...older.slice(4), today.dayKey, tomorrow].map(dayKeyOf).sort());
  const fault = await page.evaluate(() => {
    const seen = (window as unknown as { planFault: { store: IDBObjectStore | null; listedFor: string; removed: string[] } }).planFault;
    return { listed: seen.store !== null, listedFor: seen.listedFor, removed: seen.removed };
  });
  // The page that moved on removed nothing; the four oldest days went with tomorrow's opening.
  expect(fault).toEqual({ listed: true, listedFor: today.dayKey, removed: [] });
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(3);
  expect(errors).toEqual([]);
});

test("Plan for today keeps the newest seven saved days when it opens a day with nothing to plan, and removes none when that opening fails as it commits", async ({ page, context }) => {
  const errors: string[] = [];
  watchErrors(page, errors);
  await seedOnboarded(page);
  await seedMisses(page);
  await page.goto("/#productivity");
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(3);
  const reader = await context.newPage();
  await reader.goto("/version.json");
  const saved = await readPlans(reader);
  const [todayKey] = Object.keys(saved);
  expect(Object.keys(saved)).toEqual([todayKey]);
  const ownerKey = todayKey.slice(0, todayKey.indexOf(":day:"));
  const today = JSON.parse(saved[todayKey]) as { dayKey: string };
  const dayKeyOf = (day: string) => `${ownerKey}:day:${day}`;

  // The questions go, so today has nothing left to plan. Nine earlier days are saved, and today's plan is gone.
  await page.evaluate(() => { location.hash = "#dashboard"; });
  await expect(plan(page)).toHaveCount(0);
  await page.evaluate(async () => {
    const dev = await (window as unknown as { __AXOM_DEV__: Promise<{ useStore: { setState: (patch: { questions: never[] }) => unknown }; flushVault: () => Promise<void> }> }).__AXOM_DEV__;
    dev.useStore.setState({ questions: [] });
    await dev.flushVault();
  });
  const older = Array.from({ length: 9 }, (_, index) => shiftDay(today.dayKey, index - 30));
  const nine = Object.fromEntries(older.map(day => [dayKeyOf(day), JSON.stringify({ ...today, dayKey: day })]));
  await writePlans(reader, nine, [todayKey]);
  expect(await readPlans(reader)).toEqual(nine);

  // The first transaction that removes a saved day ends without saving once its removal is made, as when the device fails as it commits.
  await page.evaluate(() => {
    const remove = IDBObjectStore.prototype.delete;
    const fault = { aborted: 0 };
    (window as unknown as { planFault: typeof fault }).planFault = fault;
    IDBObjectStore.prototype.delete = function (this: IDBObjectStore, query: IDBValidKey | IDBKeyRange) {
      const request = remove.call(this, query);
      if (this.transaction.db.name === "axom-day-plan" && !fault.aborted) {
        const transaction = this.transaction;
        request.addEventListener("success", () => {
          if (fault.aborted) return;
          fault.aborted += 1;
          transaction.abort();
        });
      }
      return request;
    };
  });
  await page.evaluate(() => { location.hash = "#productivity"; });
  await expect.poll(() => page.evaluate(() => (window as unknown as { planFault: { aborted: number } }).planFault.aborted)).toBe(1);
  // Every saved day is still there, byte for byte, and nothing was saved for a day with nothing to plan.
  expect(await readPlans(reader)).toEqual(nine);
  await expect(plan(page)).toHaveCount(0);

  // Opened again, the day commits: the newest seven stay byte for byte, and the day itself takes no place among them.
  await page.reload({ waitUntil: "networkidle" });
  const kept = older.slice(2).map(dayKeyOf);
  await expect.poll(async () => Object.keys(await readPlans(reader)).sort()).toEqual([...kept].sort());
  expect(await readPlans(reader)).toEqual(Object.fromEntries(kept.map(key => [key, nine[key]])));
  await expect(plan(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Plan for today stops at 24 blocks, still opens after a reload, and says when a change could not be saved", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  watchErrors(page, errors);
  await seedOnboarded(page);
  await seedMisses(page);
  await page.goto("/#productivity");
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(3);
  // Fill the day to the limit, as another tab could have, and reload: the full plan is read back.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("axom-day-plan");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const store = db.transaction("plans", "readwrite").objectStore("plans");
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        const key = keys.result.find(name => String(name).startsWith("axom.dayPlan.v2:owner:"));
        if (!key) return reject(new Error("No saved plan"));
        const read = store.get(key);
        read.onsuccess = () => {
          const saved = JSON.parse(String(read.result)) as { blocks: Array<{ id: string; addedAt: number }> };
          const first = saved.blocks[0];
          saved.blocks = Array.from({ length: 24 }, (_, index) => ({ ...first, id: `${first.id}-${index}`, addedAt: first.addedAt + index }));
          store.put(JSON.stringify(saved), key);
        };
      };
      store.transaction.oncomplete = () => { db.close(); resolve(); };
      store.transaction.onabort = () => { db.close(); reject(store.transaction.error); };
    };
  }));
  await page.reload({ waitUntil: "networkidle" });
  const full = plan(page).getByText("Plan for today is full at 24 blocks.");
  await expect(full).toBeVisible();
  await expect(plan(page).getByRole("link", { name: "Question Bank" })).toHaveAttribute("href", "#questions");
  await expect(plan(page).getByRole("button", { name: "Add the next block" })).toHaveCount(0);
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(24);

  // From here every save of the plan fails. The skip stays on screen, and the panel says it lasts only while the page is open.
  await refusePlanSaves(page);
  await plan(page).getByRole("button", { name: /^Skip for today: / }).first().click();
  await expect(plan(page).getByRole("status").filter({ hasText: "This plan could not be saved on this device" })).toBeVisible();
  await expect(plan(page).getByRole("button", { name: /^Put back: / })).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test("Plan for today offers the template course's own new questions, as the Course Tracker counts them", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  watchErrors(page, errors);
  await seedOnboarded(page);
  await page.evaluate(async () => {
    type Dev = { useStore: { getState: () => { addQuestion: (value: unknown) => { ok: boolean; errors: string[] } }; setState: (patch: unknown) => void }; flushVault: () => Promise<void> };
    const dev = await (window as unknown as { __AXOM_DEV__: Promise<Dev> }).__AXOM_DEV__;
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const row = (week: number, passed: boolean) => ({ id: `course-${week}`, path: `Term 1/BPM 500/MSK/Week ${week}`, label: `Invented lecture ${week}`,
      kind: "Lecture", passes: passed ? 1 : 0, ankiPasses: 0, yield: "none", updated: yesterday,
      ...(passed ? { passEvents: [{ id: `pass-${week}`, method: "study", at: yesterday }] } : {}) });
    dev.useStore.setState({ tracker: [row(1, true), row(2, false)] });
    const add = (id: string, module: string, attempts: unknown[] = []) => {
      const added = dev.useStore.getState().addQuestion({ id, source: "manual", module, stem: `Invented stem ${id}`,
        options: [{ key: "A", text: "First" }, { key: "B", text: "Second" }], correctKey: "A", explanation: "Invented.", tags: [], attempts });
      if (!added.ok) throw new Error(added.errors.join("; "));
    };
    // Filed by module alone, as a study page installs them; the course template teaches MSK in one course only.
    for (const id of ["msk-1", "msk-2", "msk-3"]) add(id, "MSK");
    // The newest answer is in another module, yet the course in progress decides the new questions.
    add("cpr-seen", "CPR 1", [{ at: new Date(Date.now() - 3_600_000).toISOString(), status: "correct", answerKey: "A" }]);
    add("cpr-new", "CPR 1");
    await dev.flushVault();
  });
  await page.goto("/#productivity");
  await expect(plan(page).getByRole("heading", { name: "Meet 3 new questions in MSK" })).toBeVisible();
  await expect(plan(page).getByRole("heading", { name: /in CPR 1$/ })).toHaveCount(0);
  // Only the Next block shows its reason: with the course block skipped, the new questions are next.
  await skip(page, "Continue MSK, Week 2").click();
  await expect(plan(page)).toContainText("3 answer-ready questions in MSK have never been answered. It is the course you are working in.");
  expect(errors).toEqual([]);
});
