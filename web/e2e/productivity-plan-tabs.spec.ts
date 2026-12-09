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

test("Plan for today keeps the copy an earlier build saved for another day, and carries one saved for today over once", async ({ page, context }) => {
  const errors: string[] = [];
  watchErrors(page, errors);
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
  const next = new Date(`${today.dayKey}T12:00:00`);
  next.setDate(next.getDate() + 1);
  const tomorrow = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;

  // Its one copy per owner holds tomorrow's plan with a block skipped. Opening today keeps it exactly as it was.
  const forTomorrow = JSON.stringify({ ...today, dayKey: tomorrow, skipped: [today.blocks[0].id] });
  await writePlans(earlierBuild, { [ownerKey]: forTomorrow });
  await page.reload({ waitUntil: "networkidle" });
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(3);
  await expect(plan(page).getByRole("button", { name: /^Put back: / })).toHaveCount(0);
  expect(await readPlans(earlierBuild)).toEqual({ ...before, [ownerKey]: forTomorrow });

  // Now it holds today's plan with that block skipped, and this build has no copy of today: the plan is carried over and the copy removed with it.
  await writePlans(earlierBuild, { [ownerKey]: JSON.stringify({ ...today, skipped: [today.blocks[0].id] }) }, [todayKey]);
  await page.reload({ waitUntil: "networkidle" });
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
