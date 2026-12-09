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

  // The second tab shares this device's storage but is never told about the first tab's saves:
  // a listener added before the app's own holds back every storage event for the plan.
  const other = await context.newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  watchErrors(other, errors);
  await other.addInitScript(() => {
    window.addEventListener("storage", event => {
      if (event.key?.startsWith("axom.dayPlan.v2:")) event.stopImmediatePropagation();
    }, true);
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
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    (window as unknown as { restorePlanSaves: () => void }).restorePlanSaves = () => { Storage.prototype.setItem = setItem; };
    Storage.prototype.setItem = function (name: string, value: string) {
      if (name.startsWith("axom.dayPlan.v2:owner:")) throw new DOMException("Invented quota", "QuotaExceededError");
      return setItem.call(this, name, value);
    };
  });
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

test("Plan for today stops at 24 blocks, still opens after a reload, and says when a change could not be saved", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  watchErrors(page, errors);
  await seedOnboarded(page);
  await seedMisses(page);
  await page.goto("/#productivity");
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(3);
  // Fill the day to the limit, as another tab could have, and reload: the full plan is read back.
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(name => name.startsWith("axom.dayPlan.v2:owner:"));
    if (!key) throw new Error("No saved plan");
    const saved = JSON.parse(localStorage.getItem(key) ?? "null") as { blocks: Array<{ id: string; addedAt: number }> };
    const first = saved.blocks[0];
    saved.blocks = Array.from({ length: 24 }, (_, index) => ({ ...first, id: `${first.id}-${index}`, addedAt: first.addedAt + index }));
    localStorage.setItem(key, JSON.stringify(saved));
  });
  await page.reload({ waitUntil: "networkidle" });
  const full = plan(page).getByText("Plan for today is full at 24 blocks.");
  await expect(full).toBeVisible();
  await expect(plan(page).getByRole("link", { name: "Question Bank" })).toHaveAttribute("href", "#questions");
  await expect(plan(page).getByRole("button", { name: "Add the next block" })).toHaveCount(0);
  await expect(plan(page).getByRole("button", { name: /^Skip for today: / })).toHaveCount(24);

  // From here every save of the plan fails. The skip stays on screen, and the panel says it lasts only while the page is open.
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name: string, value: string) {
      if (name.startsWith("axom.dayPlan.v2:owner:")) throw new DOMException("Invented quota", "QuotaExceededError");
      return setItem.call(this, name, value);
    };
  });
  await plan(page).getByRole("button", { name: /^Skip for today: / }).first().click();
  await expect(plan(page).getByRole("status").filter({ hasText: "This plan could not be saved on this device" })).toBeVisible();
  await expect(plan(page).getByRole("button", { name: /^Put back: / })).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
