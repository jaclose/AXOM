import type { Page } from "@playwright/test";
import { expect, seedOnboarded, test } from "./fixtures";
import { STORAGE_KEYS } from "../src/lib/brand";

// INC-04, fault F2: the 27 Nov "Saving…" freeze. Exit block waited for a
// workspace write that never settled, so every control stayed disabled and
// read "Saving…". Saving must never block studying (owner decision D13); the
// daily closeout and the Journal had the same wait and are covered below.
// Set AXOM_PROOF_DIR to also write screenshots for the private proof folder.

const PROOF_DIR = process.env.AXOM_PROOF_DIR;

const VARIANTS = [
  { name: "desktop-dark", width: 1440, height: 900, theme: "dark" },
  { name: "desktop-light", width: 1440, height: 900, theme: "light" },
  { name: "phone-dark", width: 390, height: 844, theme: "dark" },
  { name: "phone-light", width: 390, height: 844, theme: "light" },
] as const;

for (const variant of VARIANTS) {
  test(`F2 ${variant.name}: a save that never answers gives the block back within five seconds`, async ({ page }) => {
    const errors = collectPageErrors(page);
    await prepare(page, variant);
    page.on("dialog", (dialog) => { void dialog.accept(); });
    await startTutorBlock(page, 2);

    const block = page.getByRole("dialog", { name: "Tutor · 1 of 2" });
    await block.getByRole("button", { name: "B. Beta" }).click();
    await block.getByRole("button", { name: "Check answer" }).click();
    await neverAnswerIndexedDb(page);
    await block.getByRole("button", { name: "Exit block" }).click();
    await expect(page.getByRole("button", { name: "Saving…" }).first()).toBeVisible();
    const startedWaiting = Date.now();

    const prompt = page.getByRole("dialog", { name: "Not saved yet" });
    await expect(prompt).toBeVisible({ timeout: 6_000 });
    expect(Date.now() - startedWaiting).toBeLessThan(6_000);
    await expect(page.getByRole("button", { name: "Saving…" })).toHaveCount(0);
    await expect(prompt.getByRole("button", { name: "Keep studying" })).toBeEnabled();
    await expect(prompt.getByRole("button", { name: "Download a copy" })).toBeEnabled();
    if (PROOF_DIR) await page.screenshot({ path: `${PROOF_DIR}/after-${variant.name}-1-not-saved-yet.png` });

    // Keep studying: the block is usable again and says what is true.
    await prompt.getByRole("button", { name: "Keep studying" }).click();
    await expect(block.getByRole("button", { name: "Not saved yet · Retry" })).toBeVisible();
    await expect(block.getByRole("button", { name: "Flag question" })).toBeEnabled();
    await expect(block.getByRole("button", { name: /save & exit/ })).toBeEnabled();
    if (PROOF_DIR) await page.screenshot({ path: `${PROOF_DIR}/after-${variant.name}-2-keep-studying.png` });

    // Exit anyway: the block closes and its recovery copy stays for next time.
    await block.getByRole("button", { name: /save & exit/ }).click();
    await page.getByRole("dialog", { name: "Not saved yet" }).getByRole("button", { name: "Exit anyway" }).click({ timeout: 8_000 });
    await expect(page.getByRole("dialog", { name: /Tutor ·/ })).toHaveCount(0);
    const recoveryCopies = await page.evaluate((prefix) => Object.keys(localStorage)
      .filter((key) => key.startsWith(`${prefix}:run:`)).length, STORAGE_KEYS.quizActiveSession);
    expect(recoveryCopies).toBe(1);
    expect(errors).toEqual([]);
  });
}

test("F9: reloading during a stalled save restores the answer and finishes the same run once", async ({ page }) => {
  const errors = collectPageErrors(page);
  await prepare(page, VARIANTS[0]);
  page.on("dialog", (dialog) => { void dialog.accept(); });
  await startTutorBlock(page, 2);
  const block = page.getByRole("dialog", { name: "Tutor · 1 of 2" });
  await neverAnswerIndexedDb(page);
  await block.getByRole("button", { name: "B. Beta" }).click();
  await block.getByRole("button", { name: "Check answer" }).click();
  const recovery = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null") as {
    runId: string; answers: Array<{ questionId: string; answerKey: string }>;
  } | null, STORAGE_KEYS.quizActiveSession);
  expect(recovery?.runId).toBeTruthy();
  expect(recovery?.answers).toHaveLength(1);
  expect(recovery?.answers[0].answerKey).toBe("B");
  await block.getByRole("button", { name: "Exit block" }).click();
  await expect(page.getByRole("button", { name: "Saving…" }).first()).toBeVisible();

  // A real navigation discards the pending promise and restores normal storage.
  // The learner's block reopens without reseeding the workspace or recovery.
  await page.reload({ waitUntil: "networkidle" });
  await expect(block).toBeVisible();
  await expect(block.getByText("Beta is correct in this synthetic item.")).toBeVisible();
  await expect(block.getByRole("button", { name: "Check answer" })).toHaveCount(0);
  await block.getByRole("button", { name: "Next question" }).click();
  const next = page.getByRole("dialog", { name: "Tutor · 2 of 2" });
  await next.getByRole("button", { name: "B. Beta" }).click();
  await next.getByRole("button", { name: "Check answer" }).click();
  await next.getByRole("button", { name: "Finish block" }).click();
  await expect(page.getByRole("dialog", { name: "Block results" })).toBeVisible();
  await page.reload({ waitUntil: "networkidle" });
  const saved = await page.evaluate(async (runId) => {
    type Dev = { useStore: { getState: () => {
      quizSessions: Array<{ id: string; answers: Array<{ questionId: string; answerKey?: string }> }>;
      questions: Array<{ id: string; attempts: Array<{ quizSessionId?: string; answerKey?: string }> }>;
    } }; flushVault: () => Promise<void> };
    const dev = await (window as unknown as { __AXOM_DEV__: Promise<Dev> }).__AXOM_DEV__;
    await dev.flushVault();
    const state = dev.useStore.getState();
    return {
      sessions: state.quizSessions.filter((session) => session.id === runId),
      attempts: state.questions.filter((question) => question.id.startsWith("save-freeze-"))
        .map((question) => question.attempts.filter((attempt) => attempt.quizSessionId === runId)),
    };
  }, recovery!.runId);
  expect(saved.sessions).toHaveLength(1);
  expect(saved.sessions[0].answers).toHaveLength(2);
  expect(saved.sessions[0].answers.map((answer) => answer.answerKey)).toEqual(["B", "B"]);
  expect(saved.attempts.map((attempts) => attempts.length)).toEqual([1, 1]);
  expect(await page.evaluate((key) => localStorage.getItem(key), `${STORAGE_KEYS.quizActiveSession}:run:${recovery!.runId}`)).toBeNull();
  expect(errors).toEqual([]);
});

test("F11: a squeezed storage quota never freezes finishing a block", async ({ page }) => {
  const errors = collectPageErrors(page);
  await prepare(page, VARIANTS[0]);
  await startTutorBlock(page, 1);
  const cdp = await page.context().newCDPSession(page);
  const origin = new URL(page.url()).origin;
  await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: 0 });
  try {
    const block = page.getByRole("dialog", { name: "Tutor · 1 of 1" });
    await block.getByRole("button", { name: "B. Beta" }).click();
    await block.getByRole("button", { name: "Check answer" }).click();
    await block.getByRole("button", { name: "Finish block" }).click();
    // Either the fallback keeps the save and the results open, or the block
    // says "Not saved yet · Retry" with every control usable. Never frozen.
    const results = page.getByRole("dialog", { name: "Block results" });
    const retry = block.getByRole("button", { name: "Not saved yet · Retry" });
    await expect(results.or(retry)).toBeVisible({ timeout: 6_000 });
    await expect(page.getByRole("button", { name: "Saving…" })).toHaveCount(0);
    if (await retry.isVisible()) await expect(block.getByRole("button", { name: "Retry finish" })).toBeEnabled();
  } finally {
    await cdp.send("Storage.overrideQuotaForOrigin", { origin });
  }
  expect(errors.filter((message) => !/QuotaExceeded|quota/i.test(message))).toEqual([]);
});

// The same freeze on the other screens that awaited a save (save-wait audit).
// On the dashboard the closeout dialog lives inside the evening card, which
// leaves as soon as the closeout reaches the open workspace, so the dialog
// never waits on the device. What must hold: nothing freezes, the closeout is
// kept, and the stalled write lands in the browser-storage fallback within
// the vault's 20 s budget.
for (const variant of [VARIANTS[0], VARIANTS[3]]) {
  test(`F2 closeout ${variant.name}: a save that never answers never holds the learner, and the closeout is kept`, async ({ page }) => {
    const errors = collectPageErrors(page);
    await prepare(page, variant);
    // The closeout is due at once. Quiet hours keep its toast from firing
    // (and marking it shown), so the dashboard card offers it instead.
    await seedOnboarded(page, { dailyLoopReminders: {
      checkInEnabled: false, closeoutEnabled: true, closeoutTime: "00:00",
      quietHoursEnabled: true, quietHoursStart: "00:00", quietHoursEnd: "23:59",
    } });
    await page.evaluate(() => { window.location.hash = "dashboard"; });
    await page.getByRole("button", { name: "Quick closeout" }).click();
    const closeout = page.getByRole("dialog", { name: "Daily closeout" });
    await closeout.getByLabel("One win").fill("Kept while storage is silent");
    await neverAnswerIndexedDb(page);
    const clickedAt = Date.now();

    await closeout.getByRole("button", { name: "Close the day" }).click();
    await expect(closeout).toHaveCount(0, { timeout: 1_000 });
    await expect(page.getByRole("button", { name: "Saving…" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit dashboard" })).toBeEnabled();
    const kept = await page.evaluate(async () => {
      type Dev = { useStore: { getState: () => { closeouts?: Array<{ oneWin?: string }> } } };
      const dev = await (window as unknown as { __AXOM_DEV__: Promise<Dev> }).__AXOM_DEV__;
      return dev.useStore.getState().closeouts?.[0]?.oneWin;
    });
    expect(kept).toBe("Kept while storage is silent");
    if (PROOF_DIR) await page.screenshot({ path: `${PROOF_DIR}/after-closeout-${variant.name}-kept.png` });

    // The stalled IndexedDB write is abandoned and the browser-storage
    // fallback takes the closeout ("retried in the background").
    await expect.poll(() => page.evaluate((key) => {
      const marker = JSON.parse(localStorage.getItem(key) ?? "null") as { at?: string; target?: string } | null;
      return marker && Date.parse(marker.at ?? "") ? `${marker.target}@${Date.parse(marker.at ?? "")}` : "none";
    }, STORAGE_KEYS.lastVaultWriteAt), { timeout: 26_000, intervals: [1_000] }).toMatch(new RegExp(`^local-fallback@(\\d+)$`));
    const landedAt = await page.evaluate((key) => Date.parse((JSON.parse(localStorage.getItem(key) ?? "{}") as { at?: string }).at ?? ""), STORAGE_KEYS.lastVaultWriteAt);
    expect(landedAt).toBeGreaterThan(clickedAt);
    expect(errors).toEqual([]);
  });
}

for (const variant of [VARIANTS[1], VARIANTS[2]]) {
  test(`F2 journal ${variant.name}: a page save that never answers gives the page back within five seconds`, async ({ page }) => {
    const errors = collectPageErrors(page);
    await prepare(page, variant);
    await page.emulateMedia({ colorScheme: variant.theme, reducedMotion: "reduce" });
    await seedOnboarded(page);
    await page.evaluate(() => { window.location.hash = "journal"; });
    await page.getByRole("dialog", { name: "Make this notebook yours" }).getByRole("button", { name: "Skip for now" }).click();
    await page.getByRole("button", { name: "Open today’s page", exact: true }).click();
    await page.getByRole("button", { name: "Write full page" }).click();
    await neverAnswerIndexedDb(page);

    await page.getByLabel("Free writing").fill("Kept while storage is silent");
    await page.getByRole("button", { name: "Previous journal page" }).click();
    const startedWaiting = Date.now();
    await expect(page.locator(".journal-page-position")).toContainText("Not saved yet", { timeout: 6_500 });
    expect(Date.now() - startedWaiting).toBeLessThan(6_500);
    await expect(page.getByText("Saving to this workspace…")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Today’s page" })).toBeVisible();
    await expect(page.getByLabel("Free writing")).toHaveValue("Kept while storage is silent");
    await expect(page.getByRole("button", { name: "Previous journal page" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    if (PROOF_DIR) await page.screenshot({ path: `${PROOF_DIR}/after-journal-${variant.name}-not-saved-yet.png` });
    expect(errors).toEqual([]);
  });
}

async function prepare(page: Page, variant: (typeof VARIANTS)[number]): Promise<void> {
  await page.setViewportSize({ width: variant.width, height: variant.height });
  await page.emulateMedia({ colorScheme: variant.theme });
  await page.addInitScript(({ key, theme }) => { localStorage.setItem(key, theme); }, { key: STORAGE_KEYS.themePreference, theme: variant.theme });
}

/** Every IndexedDB open from now on never answers: a storage backend that
 * stopped responding, as on the nearly full disk behind the 27 Nov freeze. */
async function neverAnswerIndexedDb(page: Page): Promise<void> {
  await page.evaluate(() => {
    IDBFactory.prototype.open = function open() { return {} as IDBOpenDBRequest; };
  });
}

/** Uncaught errors and console errors, read at the end of a test. */
function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  return errors;
}

/** A finished profile, a small synthetic set, and a running tutor block. */
async function startTutorBlock(page: Page, count: number): Promise<void> {
  await page.goto("/", { waitUntil: "networkidle" });
  await seedOnboarded(page);
  await page.evaluate(async (total) => {
    type Dev = {
      useStore: { getState: () => {
        addQuestion: (input: unknown) => { ok: boolean; errors: string[]; id?: string };
        addQuestionSet: (set: unknown) => void;
      } };
      flushVault: () => Promise<void>;
    };
    const dev = await (window as unknown as { __AXOM_DEV__: Promise<Dev> }).__AXOM_DEV__;
    const ids: string[] = [];
    for (let index = 0; index < total; index += 1) {
      const result = dev.useStore.getState().addQuestion({
        id: `save-freeze-${index + 1}`,
        source: "manual",
        stem: `Synthetic question ${index + 1}: which option is correct?`,
        options: [{ key: "A", text: "Alpha" }, { key: "B", text: "Beta" }, { key: "C", text: "Gamma" }],
        correctKey: "B",
        explanation: "Beta is correct in this synthetic item.",
        tags: [],
      });
      if (!result.ok || !result.id) throw new Error(result.errors.join(" "));
      ids.push(result.id);
    }
    dev.useStore.getState().addQuestionSet({
      id: "save-freeze-set", title: "Save freeze set", sourceDocumentIds: [], createdAt: new Date().toISOString(),
      questionIds: ids, tags: [], aiEnhanced: false, parserWarnings: [],
    });
    await dev.flushVault();
  }, count);
  await page.evaluate(() => { window.location.hash = "questions"; });
  await page.getByRole("region", { name: "Question bank library" }).getByRole("button", { name: /Unfiled & mixed/ }).click();
  const book = page.getByRole("dialog", { name: /Unfiled & mixed/ });
  await expect(book.getByRole("checkbox", { name: "Practise from Save freeze set" })).toBeChecked();
  await book.getByRole("button", { name: "Create Quiz" }).click();
  const setup = page.getByRole("dialog", { name: "Set up a tutor block" });
  await expect(setup).toBeVisible();
  await setup.getByRole("button", { name: "Start tutor block" }).click();
  await expect(page.getByRole("dialog", { name: new RegExp(`Tutor · 1 of ${count}`) })).toBeVisible();
}
