import { mkdir, readFile } from "node:fs/promises";
import type { Store } from "../src/lib/store";
import { expect, reloadAfterSave, seedOnboarded, test, waitForWorkspace } from "./fixtures";

type Dev = { useStore: { getState: () => Store }; flushVault: () => Promise<void> };
type JournalWindow = Window & {
  __AXOM_DEV__: Promise<Dev>;
  __journalHeldCompletions?: number;
  __releaseJournalCompletion?: () => void;
};
const OLD = "Synthetic original draft: preserve this exact sentence, punctuation & spacing.\nSecond line remains private.";
const RESTORED = "Synthetic restored workspace text.";
const UPDATED = "Synthetic restored workspace text, deliberately revised after recovery.";

for (const width of [1440, 390]) test(`Journal isolates a pending old draft after workspace replacement at ${width}px`, async ({ page, baseURL }, testInfo) => {
  test.setTimeout(90_000);
  const origin = new URL(baseURL!).origin;
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) throw new Error("Journal recovery proof requires localhost.");
  await page.context().route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
  await seedOnboarded(page, {
    dailyLoopReminders: { checkInEnabled: false, closeoutEnabled: false },
    journalNotebook: { setupCompleted: true, writingMode: "free", weatherCycle: false },
  });
  await page.goto("/?app=1#journal");
  await page.getByRole("button", { name: "Open today’s page", exact: true }).click();
  await page.getByRole("button", { name: "Write full page", exact: true }).click();
  await page.evaluate(async () => {
    const target = window as JournalWindow;
    const dev = await target.__AXOM_DEV__;
    await dev.flushVault();
    // The transaction really commits; only its first completion notification
    // is held, reproducing a late save receipt without corrupting storage.
    const descriptor = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, "oncomplete")!;
    const completions: Array<() => void> = [];
    let held = false;
    Object.defineProperty(IDBTransaction.prototype, "oncomplete", {
      ...descriptor,
      set(this: IDBTransaction, listener: ((this: IDBTransaction, event: Event) => void) | null) {
        if (!listener || held || this.mode !== "readwrite" || !this.objectStoreNames.contains("state")) {
          descriptor.set!.call(this, listener); return;
        }
        held = true;
        descriptor.set!.call(this, (event: Event) => {
          completions.push(() => listener.call(this, event));
          target.__journalHeldCompletions = completions.length;
        });
      },
    });
    target.__releaseJournalCompletion = () => {
      Object.defineProperty(IDBTransaction.prototype, "oncomplete", descriptor);
      for (const complete of completions.splice(0)) complete();
      target.__journalHeldCompletions = 0;
    };
  });
  await page.getByRole("textbox", { name: "Free writing", exact: true }).fill(OLD);
  await page.getByRole("button", { name: "Done for today", exact: true }).click();
  await page.waitForFunction(() => (window as JournalWindow).__journalHeldCompletions === 1);
  await expect(page.getByText("Saving to this workspace…", { exact: true })).toBeVisible();
  await page.evaluate(async restoredText => {
    const target = window as JournalWindow;
    const dev = await target.__AXOM_DEV__;
    const state = dev.useStore.getState();
    const old = state.journal.find(entry => entry.freeWriting?.startsWith("Synthetic original draft:"));
    if (!old) throw new Error("The synthetic old draft never entered the workspace.");
    state.replaceAll({ ...state, journal: [{ ...old, id: "journal-restored-proof", freeWriting: restoredText, notebookStatus: "draft" }] });
    target.__releaseJournalCompletion!();
    await dev.flushVault();
  }, RESTORED);
  await expect(page.getByText("Day kept.", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Write full page", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/#journal$/);
  const pendingDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download previous Journal draft", exact: true }).click();
  const download = await pendingDownload;
  const path = testInfo.outputPath("previous-journal-drafts.json");
  await download.saveAs(path);
  const previous = JSON.parse(await readFile(path, "utf8")) as Array<{ draft: { freeWriting: string } }>;
  expect(previous.map(entry => entry.draft.freeWriting)).toEqual([OLD]);
  await page.getByRole("button", { name: "Write full page", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Full journal", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Free writing", exact: true })).toHaveValue(RESTORED);
  await page.getByRole("textbox", { name: "Free writing", exact: true }).fill(UPDATED);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved to this workspace", { exact: true })).toBeVisible();
  if (process.env.AXOM_PROOF_DIR) {
    await mkdir(process.env.AXOM_PROOF_DIR, { recursive: true });
    await page.screenshot({ path: `${process.env.AXOM_PROOF_DIR}/journal-replacement-${width}.png`, fullPage: true });
  }
  await reloadAfterSave(page);
  await waitForWorkspace(page);
  const entries = await page.evaluate(async () => (await (window as JournalWindow).__AXOM_DEV__).useStore.getState().journal);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ id: "journal-restored-proof", freeWriting: UPDATED, notebookStatus: "draft" });
  await page.getByRole("button", { name: "Open today’s page", exact: true }).click();
  await page.getByRole("button", { name: "Write full page", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Free writing", exact: true })).toHaveValue(UPDATED);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
