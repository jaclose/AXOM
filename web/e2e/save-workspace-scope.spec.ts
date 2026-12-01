import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { STORAGE_KEYS } from "../src/lib/brand";
import type { Store } from "../src/lib/store";
import type { NoctyriumState } from "../src/lib/types";
import { expect, seedOnboarded, test } from "./fixtures";

const ACCOUNT_A = "11111111-1111-4111-8111-111111111111";
const ACCOUNT_B = "22222222-2222-4222-8222-222222222222";
const ORIGINAL = "  Synthetic original closeout.\nKeep this exact spacing.  ";
const WIN = "Synthetic original win";
const REPLACEMENT = "Synthetic replacement workspace writing";
type Dev = {
  useStore: { getState: () => Store };
  useAccount: { setState: (patch: Record<string, unknown>) => void };
  flushVault: () => Promise<void>;
};
type CloseoutWindow = Window & {
  __AXOM_DEV__: Promise<Dev>;
  __closeoutReplacement?: NoctyriumState;
  __closeoutHeldCompletions?: number;
  __closeoutDiagnostics?: Array<Record<string, unknown>>;
  __releaseCloseoutCompletion?: () => void;
};

const viewports = [
  { width: 1440, height: 900, theme: "dark", afterCeiling: false },
  { width: 390, height: 844, theme: "light", afterCeiling: true },
] as const;

test.use({ serviceWorkers: "block" });
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus || page.isClosed()) return;
  const events = await page.evaluate(() => (window as CloseoutWindow).__closeoutDiagnostics ?? []);
  await testInfo.attach("closeout-save-events", { body: JSON.stringify(events, null, 2), contentType: "application/json" });
});

for (const viewport of viewports) for (const transition of ["account-change", "same-profile-restore"] as const) {
  test(`Closeout retains a pending draft across ${transition} at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    const issues = collectIssues(page);
    await prepare(page, baseURL!, viewport);
    await page.getByRole("button", { name: "Quick closeout", exact: true }).click();
    const closeout = page.getByRole("dialog", { name: "Daily closeout" });
    await closeout.getByRole("textbox", { name: "What went well?", exact: true }).fill(ORIGINAL);
    await closeout.getByRole("textbox", { name: "One win", exact: true }).fill(WIN);
    await closeout.getByRole("textbox", { name: "What got in the way?", exact: true }).fill("A synthetic interruption");
    await closeout.getByRole("textbox", { name: "One unfinished loop", exact: true }).fill("One synthetic unfinished chapter");
    await closeout.getByRole("textbox", { name: "What matters tomorrow?", exact: true }).fill("Review the synthetic chapter");
    await closeout.getByRole("spinbutton", { name: "Energy now (0–100)", exact: true }).fill("73");
    await closeout.getByRole("checkbox").check();
    const originalDay = await holdNextSaveReceipt(page);
    await closeout.getByRole("button", { name: "Expand into full notebook", exact: true }).click();
    await page.waitForFunction(() => (window as CloseoutWindow).__closeoutHeldCompletions === 1);
    if (viewport.afterCeiling) {
      await expect(closeout.getByRole("button", { name: "Not saved yet · Retry", exact: true })).toBeEnabled({ timeout: 6_500 });
    } else {
      await expect(closeout.getByRole("button", { name: "Saving…", exact: true })).toBeVisible();
    }

    const profile = await page.evaluate(async ({ transition, accountA, accountB, replacement }) => {
      const target = window as CloseoutWindow;
      const dev = await target.__AXOM_DEV__;
      const next = target.__closeoutReplacement!;
      const previousProfile = dev.useStore.getState().profile.userId;
      if (transition === "account-change") {
        dev.useAccount.setState({ phase: "signed-in", link: "unlinked", protection: "local-only",
          user: { id: accountB, email: "synthetic-b@example.invalid", displayName: "Synthetic B", emailConfirmed: true } });
        next.profile = { ...next.profile, userId: "synthetic-replacement-profile", name: "Synthetic B" };
      }
      next.closeouts = [];
      next.journal = [{ id: "closeout-replacement-journal", date: `${next.activeDayKey}T09:00:00`,
        today: replacement, tomorrow: "", blockers: "", energy: "Medium", rating: "Useful" }];
      dev.useStore.getState().replaceAll(next, transition === "account-change" ? accountB : accountA);
      return { previous: previousProfile, current: dev.useStore.getState().profile.userId };
    }, { transition, accountA: ACCOUNT_A, accountB: ACCOUNT_B, replacement: REPLACEMENT });
    if (transition === "same-profile-restore") expect(profile.current).toBe(profile.previous);
    else expect(profile.current).not.toBe(profile.previous);

    await expect(closeout.getByRole("alert")).toContainText("Your account or workspace changed");
    await expect(closeout.getByRole("textbox", { name: "What went well?", exact: true })).toHaveValue(ORIGINAL);
    await expect(closeout.getByRole("textbox", { name: "What went well?", exact: true })).toHaveAttribute("readonly", "");
    await expect(closeout.getByRole("textbox", { name: "One win", exact: true })).toHaveValue(WIN);
    await expect(closeout.getByRole("checkbox")).toBeDisabled();
    await expect(closeout.getByRole("button", { name: /^(Saving…|Close the day|Expand into full notebook|Not saved yet · Retry)$/ })).toHaveCount(0);
    await expect(closeout.getByRole("button", { name: "Download draft copy", exact: true })).toBeInViewport();
    await expect(closeout.getByRole("button", { name: "Close draft", exact: true })).toBeInViewport();

    // Deliver the old, real transaction's receipt after the new workspace is
    // active. It may finish its own save, but must not confirm this new scope.
    await page.evaluate(async () => {
      const target = window as CloseoutWindow;
      target.__releaseCloseoutCompletion!();
      await (await target.__AXOM_DEV__).flushVault();
    });
    await expect(closeout).toBeVisible();
    await expect(closeout.getByText(/This closeout is stored on this device now/)).toHaveCount(0);
    await expect(page).toHaveURL(/#dashboard$/);
    const pendingDownload = page.waitForEvent("download");
    await closeout.getByRole("button", { name: "Download draft copy", exact: true }).click();
    const download = await pendingDownload;
    expect(download.suggestedFilename()).toBe(`axom-closeout-draft-${originalDay}.json`);
    const downloadPath = testInfo.outputPath("original-closeout-draft.json");
    await download.saveAs(downloadPath);
    const raw = await readFile(downloadPath, "utf8");
    expect(JSON.parse(raw)).toEqual({ format: "axom-closeout-draft", version: 1, dayKey: originalDay,
      draft: { completedSummary: ORIGINAL, remainingSummary: "One synthetic unfinished chapter", blocker: "A synthetic interruption",
        oneWin: WIN, energyNow: "73", tomorrowFirstTask: "Review the synthetic chapter", energyVsMorning: null,
        tomorrowMode: "auto", addToJournal: true } });
    expect(raw).not.toContain(REPLACEMENT);
    await expect(closeout.getByRole("status")).toContainText("not a complete workspace backup");
    await expect(closeout.getByRole("button", { name: "Close draft", exact: true })).toBeInViewport();
    await proof(page, testInfo, `closeout-${transition}-${viewport.width}`);

    await closeout.getByRole("button", { name: "Close draft", exact: true }).click();
    await expect(closeout).toHaveCount(0);
    const current = await page.evaluate(async () => {
      const state = (await (window as CloseoutWindow).__AXOM_DEV__).useStore.getState();
      return { closeouts: state.closeouts, journal: state.journal.map(entry => ({ id: entry.id, today: entry.today })) };
    });
    expect(current).toEqual({ closeouts: [], journal: [{ id: "closeout-replacement-journal", today: REPLACEMENT }] });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(issues).toEqual([]);
  });
}

async function prepare(page: Page, baseURL: string, viewport: (typeof viewports)[number]) {
  const origin = new URL(baseURL).origin;
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) throw new Error("Closeout recovery proof requires an isolated local server.");
  await page.context().route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: viewport.theme, reducedMotion: "reduce" });
  await page.addInitScript(({ key, theme }) => { localStorage.setItem(key, theme); }, { key: STORAGE_KEYS.themePreference, theme: viewport.theme });
  await page.goto("/?app=1#dashboard", { waitUntil: "networkidle" });
  await seedOnboarded(page, { dailyLoopReminders: {
    checkInEnabled: false, closeoutEnabled: true, closeoutTime: "00:00",
    quietHoursEnabled: true, quietHoursStart: "00:00", quietHoursEnd: "23:59",
  } });
  await page.evaluate(async accountId => {
    const dev = await (window as CloseoutWindow).__AXOM_DEV__;
    dev.useAccount.setState({ phase: "signed-in", link: "unlinked", protection: "local-only",
      user: { id: accountId, email: "synthetic-a@example.invalid", displayName: "Synthetic A", emailConfirmed: true } });
    await dev.flushVault();
  }, ACCOUNT_A);
}

async function holdNextSaveReceipt(page: Page) {
  return page.evaluate(async oneWin => {
    const target = window as CloseoutWindow;
    const dev = await target.__AXOM_DEV__;
    await dev.flushVault();
    target.__closeoutReplacement = JSON.parse(JSON.stringify(dev.useStore.getState())) as NoctyriumState;
    const descriptor = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, "oncomplete")!;
    const nativePut = IDBObjectStore.prototype.put;
    const transactions = new WeakMap<IDBTransaction, { keys: string[]; hasCloseout: boolean }>();
    const events = target.__closeoutDiagnostics = [] as Array<Record<string, unknown>>;
    const record = (event: Record<string, unknown>) => {
      const state = dev.useStore.getState();
      events.push({ at: performance.now(), day: state.activeDayKey, profile: state.profile.userId, route: location.hash, ...event });
    };
    for (const type of ["mousedown", "click"]) document.addEventListener(type, event => {
      record({ type, button: (event.target as Element)?.closest?.("button")?.textContent });
    }, true);
    let dialogVisible = true;
    const observer = new MutationObserver(() => {
      const visible = [...document.querySelectorAll('[role="dialog"]')].some(dialog => dialog.textContent?.includes("Daily closeout"));
      if (visible !== dialogVisible) { dialogVisible = visible; record({ type: "dialog", visible }); }
    });
    observer.observe(document.body, { subtree: true, childList: true });
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.name === "state") {
        const receipt = transactions.get(this.transaction) ?? { keys: [], hasCloseout: false };
        receipt.keys.push(String(key));
        if (typeof value === "string") {
          try {
            const snapshot = JSON.parse(value) as { state?: { closeouts?: Array<{ oneWin?: string }> } };
            receipt.hasCloseout ||= snapshot.state?.closeouts?.some(closeout => closeout.oneWin === oneWin) ?? false;
          } catch { /* A non-workspace state value does not identify this save. */ }
        }
        transactions.set(this.transaction, receipt);
      }
      return nativePut.call(this, value, key);
    };
    const completions: Array<() => void> = [];
    let held = false;
    Object.defineProperty(IDBTransaction.prototype, "oncomplete", {
      ...descriptor,
      set(this: IDBTransaction, listener: ((this: IDBTransaction, event: Event) => void) | null) {
        if (!listener || held || this.mode !== "readwrite" || !this.objectStoreNames.contains("state")) {
          descriptor.set!.call(this, listener); return;
        }
        descriptor.set!.call(this, (event: Event) => {
          const receipt = transactions.get(this);
          record({ type: "transaction", ...receipt });
          // A scheduled profile/clock write may race the button. Hold only the
          // real transaction containing this exact submitted closeout.
          if (held || !receipt?.hasCloseout) { listener.call(this, event); return; }
          held = true;
          completions.push(() => listener.call(this, event));
          target.__closeoutHeldCompletions = completions.length;
        });
      },
    });
    target.__releaseCloseoutCompletion = () => {
      Object.defineProperty(IDBTransaction.prototype, "oncomplete", descriptor);
      IDBObjectStore.prototype.put = nativePut;
      for (const complete of completions.splice(0)) complete();
      target.__closeoutHeldCompletions = 0;
    };
    return dev.useStore.getState().activeDayKey;
  }, WIN);
}

function collectIssues(page: Page) {
  const issues: string[] = [];
  page.on("pageerror", error => issues.push(error.message));
  page.on("console", message => { if (["error", "warning"].includes(message.type())) issues.push(message.text()); });
  return issues;
}

async function proof(page: Page, testInfo: TestInfo, name: string) {
  const file = process.env.AXOM_PROOF_DIR ? join(process.env.AXOM_PROOF_DIR, `${name}.png`) : testInfo.outputPath(`${name}.png`);
  await mkdir(dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: "image/png" });
}
