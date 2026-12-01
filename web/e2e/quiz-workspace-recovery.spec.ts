import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import type { Store } from "../src/lib/store";
import type { NoctyriumState } from "../src/lib/types";
import type { ActiveQuizSnapshot } from "../src/lib/quizRecovery";
import { EXAM_SIM_SUSPENDED_KEY, type SuspendedBlock } from "../src/lib/examSim";
import { STORAGE_KEYS } from "../src/lib/brand";
import { expect, seedOnboarded, test } from "./fixtures";

const QUESTION = "quiz-owner-question";
const SET = "quiz-owner-set";
const ACCOUNT_A = "11111111-1111-4111-8111-111111111111";
const ACCOUNT_B = "22222222-2222-4222-8222-222222222222";
const STEM_A = "Synthetic account A question: which option is correct?";
const STEM_B = "Synthetic account B question with the same ID.";
type Dev = {
  useStore: { getState: () => Store };
  useAccount: { setState: (patch: Record<string, unknown>) => void };
  flushVault: () => Promise<void>;
};
type QuizFaultWindow = Window & {
  __AXOM_DEV__: Promise<Dev>;
  __quizReplacementFixture?: NoctyriumState;
  __releaseQuizWrites?: () => void;
};

const viewports = [
  { width: 1440, height: 900, theme: "dark" },
  { width: 390, height: 844, theme: "light" },
] as const;

test.use({ serviceWorkers: "block" });

function collectIssues(page: Page) {
  const issues: string[] = [];
  page.on("pageerror", error => issues.push(error.message));
  page.on("console", message => { if (["error", "warning"].includes(message.type())) issues.push(message.text()); });
  return issues;
}

async function prepare(page: Page, baseURL: string, viewport: (typeof viewports)[number]) {
  const origin = new URL(baseURL).origin;
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) throw new Error("Quiz recovery acceptance requires an isolated local server.");
  await page.context().route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: viewport.theme, reducedMotion: "reduce" });
  await page.addInitScript(({ key, theme }) => { localStorage.setItem(key, theme); }, { key: STORAGE_KEYS.themePreference, theme: viewport.theme });
  await page.goto("/?app=1#dashboard", { waitUntil: "networkidle" });
  await seedOnboarded(page, { dailyLoopReminders: { checkInEnabled: false, closeoutEnabled: false } });
  await page.evaluate(async ({ id, setId, stem }) => {
    const dev = await (window as unknown as QuizFaultWindow).__AXOM_DEV__;
    const now = new Date().toISOString();
    const saved = dev.useStore.getState().addQuestion({ id, source: "manual", stem,
      options: [{ key: "A", text: "Alpha" }, { key: "B", text: "Beta" }], correctKey: "B",
      explanation: "Beta is the correct answer in this synthetic fixture.", tags: [] });
    if (!saved.ok || saved.id !== id) throw new Error(saved.errors.join(" ") || "Synthetic question ID changed.");
    dev.useStore.getState().addQuestionSet({ id: setId, title: "Quiz ownership fixture", sourceDocumentIds: [],
      questionIds: [id], createdAt: now, tags: [], aiEnhanced: false, parserWarnings: [] });
    await dev.flushVault();
  }, { id: QUESTION, setId: SET, stem: STEM_A });
}

async function openBlock(page: Page, mode: "tutor" | "exam" = "tutor") {
  await page.evaluate(() => { location.hash = "questions"; });
  const book = page.getByRole("dialog", { name: /Unfiled & mixed/ });
  if (!await book.isVisible()) await page.getByRole("region", { name: "Question bank library" }).getByRole("button", { name: /Unfiled & mixed/ }).click();
  await book.getByRole("button", { name: "Create Quiz" }).click();
  let setup = page.getByRole("dialog", { name: "Set up a tutor block" });
  if (mode === "exam") {
    await setup.getByRole("button", { name: /^Exam \(/ }).click();
    setup = page.getByRole("dialog", { name: "Set up an exam block" });
  }
  await setup.getByRole("button", { name: `Start ${mode} block`, exact: true }).click();
  const block = page.getByRole("dialog", { name: `${mode === "tutor" ? "Tutor" : "Exam"} · 1 of 1` });
  await expect(block).toBeVisible();
  return block;
}

async function recoveryRecords(page: Page, accountOwner?: string) {
  return page.evaluate(({ prefix, owner }) => Object.fromEntries(Object.keys(localStorage)
    .filter(key => key.startsWith(`${prefix}:run:`))
    .flatMap(key => {
      const raw = localStorage.getItem(key)!;
      const value = JSON.parse(raw) as ActiveQuizSnapshot;
      return !owner || value.recoveryOwner?.accountOwner === owner ? [[key, raw]] : [];
    })), { prefix: STORAGE_KEYS.quizActiveSession, owner: accountOwner });
}

async function openSimulation(page: Page) {
  await page.evaluate(() => { location.hash = "questions"; });
  await page.getByRole("button", { name: "Quick practice", exact: true }).click();
  const setup = page.getByRole("dialog", { name: "Set up a tutor block" });
  await setup.getByRole("button", { name: /^Exam \(/ }).click();
  const examSetup = page.getByRole("dialog", { name: "Set up an exam block" });
  await examSetup.getByRole("radio", { name: /UWorld-style/ }).click();
  await examSetup.getByRole("button", { name: "Start exam block", exact: true }).click();
  const sim = page.getByRole("dialog", { name: "UWorld-style exam simulation" });
  await expect(sim).toBeVisible();
  return sim;
}

async function simulationRecords(page: Page) {
  return page.evaluate(prefix => Object.fromEntries(Object.keys(localStorage)
    .filter(key => key.startsWith(prefix)).map(key => [key, localStorage.getItem(key)])), EXAM_SIM_SUSPENDED_KEY);
}

async function activateAccount(page: Page, accountId: string, stem?: string) {
  await page.evaluate(async ({ accountId, stem, questionId }) => {
    const dev = await (window as unknown as QuizFaultWindow).__AXOM_DEV__;
    dev.useAccount.setState({ phase: "signed-in", link: "unlinked", protection: "local-only",
      user: { id: accountId, email: "synthetic@example.invalid", displayName: "Synthetic learner", emailConfirmed: true } });
    const current = dev.useStore.getState();
    const next = JSON.parse(JSON.stringify(current)) as NoctyriumState;
    if (stem) {
      next.questions = next.questions.map(question => question.id === questionId ? { ...question, stem, attempts: [] } : question);
      next.quizSessions = [];
    }
    current.replaceAll(next, accountId);
    await dev.flushVault();
  }, { accountId, stem, questionId: QUESTION });
}

async function proof(page: Page, testInfo: TestInfo, name: string) {
  const file = process.env.AXOM_PROOF_DIR ? join(process.env.AXOM_PROOF_DIR, `${name}.png`) : testInfo.outputPath(`${name}.png`);
  await mkdir(dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: "image/png" });
}

for (const viewport of viewports) {
  test(`owned quiz keeps its selected answer and run after reload at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    const issues = collectIssues(page);
    await prepare(page, baseURL!, viewport);
    const block = await openBlock(page);
    await block.getByRole("button", { name: "A. Alpha", exact: true }).click();
    const before = await recoveryRecords(page, "device");
    expect(Object.keys(before)).toHaveLength(1);
    const saved = JSON.parse(Object.values(before)[0]) as ActiveQuizSnapshot;
    expect(saved.recoveryOwner?.profileUserId).toBeTruthy();
    await page.evaluate(async () => { await (await (window as unknown as QuizFaultWindow).__AXOM_DEV__).flushVault(); });
    await page.reload({ waitUntil: "networkidle" });
    const resumed = page.getByRole("dialog", { name: "Tutor · 1 of 1" });
    await expect(resumed.getByRole("button", { name: "A. Alpha", exact: true })).toHaveAttribute("aria-pressed", "true");
    const after = await recoveryRecords(page, "device");
    expect(Object.keys(after)).toEqual(Object.keys(before));
    expect(JSON.parse(Object.values(after)[0])).toMatchObject({ runId: saved.runId, picked: "A", recoveryOwner: saved.recoveryOwner });
    await proof(page, testInfo, `quiz-owned-reload-${viewport.width}`);
    expect(issues).toEqual([]);
  });

  test(`account B cannot resume account A's block with shared question IDs at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    const issues = collectIssues(page);
    await prepare(page, baseURL!, viewport);
    await activateAccount(page, ACCOUNT_A);
    const block = await openBlock(page);
    await block.getByRole("button", { name: "A. Alpha", exact: true }).click();
    const ownedA = await recoveryRecords(page, `account:${ACCOUNT_A}`);
    expect(Object.keys(ownedA)).toHaveLength(1);
    await activateAccount(page, ACCOUNT_B, STEM_B);
    const paused = page.getByRole("dialog", { name: "This block belongs to an earlier workspace" });
    await expect(paused).toBeVisible();
    await expect(paused.getByRole("button", { name: "Download block recovery", exact: true })).toBeInViewport();
    expect((await paused.getByRole("button", { name: "Download block recovery", exact: true }).boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await proof(page, testInfo, `quiz-account-fence-${viewport.width}`);
    await paused.getByRole("button", { name: "Close block", exact: true }).click();
    // Create Quiz changes the collection to its weeks view. Reopen through
    // the persistent practice action instead of assuming the bookshelf remains.
    await page.getByRole("button", { name: "Quick practice", exact: true }).click();
    await page.getByRole("dialog", { name: "Set up a tutor block" })
      .getByRole("button", { name: "Start tutor block", exact: true }).click();
    const current = page.getByRole("dialog", { name: "Tutor · 1 of 1" });
    await expect(current).toContainText(STEM_B);
    await expect(current).not.toContainText(STEM_A);
    await expect(current.getByRole("button", { name: "A. Alpha", exact: true })).toHaveAttribute("aria-pressed", "false");
    await current.getByRole("button", { name: "B. Beta", exact: true }).click();
    expect(await recoveryRecords(page, `account:${ACCOUNT_A}`)).toEqual(ownedA);
    expect(Object.keys(await recoveryRecords(page, `account:${ACCOUNT_B}`))).toHaveLength(1);
    const saved = await page.evaluate(async () => {
      const state = (await (window as unknown as QuizFaultWindow).__AXOM_DEV__).useStore.getState();
      return { sessions: state.quizSessions.length, attempts: state.questions.reduce((sum, question) => sum + question.attempts.length, 0) };
    });
    expect(saved).toEqual({ sessions: 0, attempts: 0 });
    expect(issues).toEqual([]);
  });

  test(`unknown upgrade block is downloadable without being applied at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    const issues = collectIssues(page);
    await prepare(page, baseURL!, viewport);
    const raw = `\n${JSON.stringify({ mode: "tutor", runId: "unknown-upgrade-run", poolIds: [QUESTION], index: 0,
      answers: [{ questionId: QUESTION, answerKey: "A", flagged: true, seconds: 3 }], picked: "A", revealed: true,
      startedAt: "2026-11-30T12:00:00Z", timed: false, filters: { count: 1, status: "all" } }, null, 2)}\n`;
    await page.evaluate(({ key, raw }) => { localStorage.setItem(key, raw); location.hash = "questions"; }, { key: STORAGE_KEYS.quizActiveSession, raw });
    await expect(page.getByRole("dialog", { name: /Tutor ·/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Review earlier block recovery", exact: true }).click();
    const review = page.getByRole("dialog", { name: "Set up a tutor block" });
    await expect(review).toContainText("its account was not recorded");
    const downloadButton = review.getByRole("button", { name: "Download earlier block", exact: true });
    await expect(downloadButton).toBeInViewport();
    const pending = page.waitForEvent("download");
    await downloadButton.click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe("axom-unassigned-block-recovery.json");
    const file = testInfo.outputPath("unassigned-block.json");
    await download.saveAs(file);
    expect(await readFile(file, "utf8")).toBe(raw);
    expect(await page.evaluate(key => localStorage.getItem(key), STORAGE_KEYS.quizActiveSession)).toBe(raw);
    const counts = await page.evaluate(async () => {
      const state = (await (window as unknown as QuizFaultWindow).__AXOM_DEV__).useStore.getState();
      return { sessions: state.quizSessions.length, attempts: state.questions.reduce((sum, question) => sum + question.attempts.length, 0) };
    });
    expect(counts).toEqual({ sessions: 0, attempts: 0 });
    await proof(page, testInfo, `quiz-unknown-recovery-${viewport.width}`);
    expect(issues).toEqual([]);
  });

  test(`same-profile replacement invalidates a pending final save at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    const issues = collectIssues(page);
    await prepare(page, baseURL!, viewport);
    const block = await openBlock(page, "exam");
    await block.getByRole("button", { name: "B. Beta", exact: true }).click();
    const owned = await recoveryRecords(page, "device");
    await page.evaluate(async () => {
      const target = window as unknown as QuizFaultWindow;
      const dev = await target.__AXOM_DEV__;
      await dev.flushVault();
      target.__quizReplacementFixture = JSON.parse(JSON.stringify(dev.useStore.getState())) as NoctyriumState;
      const open = IDBFactory.prototype.open;
      const waiting: Array<() => void> = [];
      IDBFactory.prototype.open = function (...args: Parameters<IDBFactory["open"]>) {
        const actual = open.apply(this, args);
        const held = {} as IDBOpenDBRequest;
        Object.defineProperty(held, "result", { get: () => actual.result });
        Object.defineProperty(held, "error", { get: () => actual.error });
        actual.onupgradeneeded = event => held.onupgradeneeded?.call(held, event);
        actual.onerror = event => held.onerror?.call(held, event);
        actual.onblocked = event => held.onblocked?.call(held, event);
        actual.onsuccess = event => { waiting.push(() => held.onsuccess?.call(held, event)); };
        return held;
      };
      target.__releaseQuizWrites = () => {
        IDBFactory.prototype.open = open;
        for (const complete of waiting.splice(0)) complete();
      };
    });
    try {
      await block.getByRole("button", { name: "Submit & finish", exact: true }).click();
      await expect(block.getByText(/AXOM keeps trying in the background/)).toBeVisible({ timeout: 6_500 });
      const profile = await page.evaluate(async () => {
        const target = window as unknown as QuizFaultWindow;
        const state = (await target.__AXOM_DEV__).useStore.getState();
        const previous = state.profile.userId;
        state.replaceAll(target.__quizReplacementFixture!);
        return { previous, current: (await target.__AXOM_DEV__).useStore.getState().profile.userId };
      });
      expect(profile.current).toBe(profile.previous);
      const paused = page.getByRole("dialog", { name: "This block belongs to an earlier workspace" });
      await expect(paused).toBeVisible();
      await page.evaluate(async () => {
        const target = window as unknown as QuizFaultWindow;
        target.__releaseQuizWrites!();
        await (await target.__AXOM_DEV__).flushVault();
      });
      await expect(paused).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Block results" })).toHaveCount(0);
      await expect(page.getByText(/This block is stored on this device now/)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Not saved yet · Retry", exact: true })).toHaveCount(0);
      const counts = await page.evaluate(async () => {
        const state = (await (window as unknown as QuizFaultWindow).__AXOM_DEV__).useStore.getState();
        return { sessions: state.quizSessions.length, attempts: state.questions.reduce((sum, question) => sum + question.attempts.length, 0) };
      });
      expect(counts).toEqual({ sessions: 0, attempts: 0 });
      expect(await recoveryRecords(page, "device")).toEqual(owned);
      await proof(page, testInfo, `quiz-replacement-fence-${viewport.width}`);
    } finally {
      await page.evaluate(() => (window as unknown as QuizFaultWindow).__releaseQuizWrites?.());
    }
    expect(issues).toEqual([]);
  });

  test(`owned simulation resumes answers and notes after reload at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    const issues = collectIssues(page);
    await prepare(page, baseURL!, viewport);
    const sim = await openSimulation(page);
    await sim.getByRole("radio", { name: "A. Alpha", exact: true }).click();
    await sim.getByRole("button", { name: "Notes", exact: true }).click();
    await sim.getByRole("textbox", { name: "Block notes" }).fill("Synthetic retained simulation notes");
    await sim.getByRole("button", { name: "Save & exit", exact: true }).click();
    await expect(sim).toHaveCount(0);
    const before = await simulationRecords(page);
    expect(Object.keys(before).length).toBeGreaterThan(0);
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Continue session", exact: true }).click();
    await page.getByRole("button", { name: "Resume", exact: true }).click();
    const resumed = page.getByRole("dialog", { name: "UWorld-style exam simulation" });
    await expect(resumed.getByRole("radio", { name: "A. Alpha", exact: true })).toBeChecked();
    await resumed.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(resumed.getByRole("textbox", { name: "Block notes" })).toHaveValue("Synthetic retained simulation notes");
    const after = await simulationRecords(page);
    expect(Object.keys(after)).toEqual(Object.keys(before));
    const snapshot = JSON.parse(Object.values(after)[0]!) as SuspendedBlock;
    expect(snapshot.recoveryOwner?.accountOwner).toBe("device");
    expect(snapshot.items[QUESTION].answerKey).toBe("A");
    await proof(page, testInfo, `simulation-owned-reload-${viewport.width}`);
    expect(issues).toEqual([]);
  });

  test(`account B cannot resume a suspended A simulation at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    const issues = collectIssues(page);
    await prepare(page, baseURL!, viewport);
    await activateAccount(page, ACCOUNT_A);
    const sim = await openSimulation(page);
    await sim.getByRole("radio", { name: "A. Alpha", exact: true }).click();
    await sim.getByRole("button", { name: "Save & exit", exact: true }).click();
    const savedA = await simulationRecords(page);
    expect(Object.keys(savedA).length).toBeGreaterThan(0);
    await activateAccount(page, ACCOUNT_B, STEM_B);
    await expect(page.getByRole("button", { name: "Continue session", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Quick practice", exact: true }).click();
    const setup = page.getByRole("dialog", { name: "Set up a tutor block" });
    await expect(setup.getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
    await expect(setup.getByRole("button", { name: "Download earlier simulation", exact: true })).toHaveCount(0);
    expect(await simulationRecords(page)).toEqual(savedA);
    await proof(page, testInfo, `simulation-foreign-denied-${viewport.width}`);
    expect(issues).toEqual([]);
  });

  test(`unknown upgrade simulation downloads exact original bytes at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    const issues = collectIssues(page);
    await prepare(page, baseURL!, viewport);
    const raw = `\n${JSON.stringify({ version: 1, runId: "unknown-simulation", skin: "uworld", mode: "exam",
      poolIds: [QUESTION], index: 0, items: { [QUESTION]: { answerKey: "A", marked: true, struck: [], seconds: 7, visited: true } },
      elapsedMs: 7_000, notes: "Unknown ownership retained notes", startedAt: "2026-11-30T12:00:00Z", suspendedAt: "2026-11-30T12:00:07Z" }, null, 2)}\n`;
    await page.evaluate(({ key, raw }) => { localStorage.setItem(key, raw); location.hash = "questions"; }, { key: EXAM_SIM_SUSPENDED_KEY, raw });
    await expect(page.getByRole("button", { name: "Continue session", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Review earlier simulation recovery", exact: true }).click();
    const setup = page.getByRole("dialog", { name: "Set up an exam block" });
    await expect(setup.getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
    const button = setup.getByRole("button", { name: "Download earlier simulation", exact: true });
    await expect(button).toBeInViewport();
    const pending = page.waitForEvent("download");
    await button.click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe("axom-earlier-simulation-recovery.json");
    const file = testInfo.outputPath("unknown-simulation.json");
    await download.saveAs(file);
    expect(await readFile(file, "utf8")).toBe(raw);
    expect(await page.evaluate(key => localStorage.getItem(key), EXAM_SIM_SUSPENDED_KEY)).toBe(raw);
    await proof(page, testInfo, `simulation-legacy-download-${viewport.width}`);
    expect(issues).toEqual([]);
  });

  test(`live simulation retains A answers and text when B uses the same question ID at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    const issues = collectIssues(page);
    await prepare(page, baseURL!, viewport);
    await activateAccount(page, ACCOUNT_A);
    const sim = await openSimulation(page);
    await sim.getByRole("radio", { name: "A. Alpha", exact: true }).click();
    await sim.getByRole("button", { name: "Notes", exact: true }).click();
    await sim.getByRole("textbox", { name: "Block notes" }).fill("Retained A simulation scratchwork");
    expect(await simulationRecords(page)).toEqual({});
    await activateAccount(page, ACCOUNT_B, STEM_B);
    const retained = page.getByRole("dialog", { name: "Exam retained for recovery" });
    await expect(retained).toBeVisible();
    await expect(page.getByRole("button", { name: "Save & exit", exact: true })).toHaveCount(0);
    const button = retained.getByRole("button", { name: "Download retained exam", exact: true });
    await expect(button).toBeInViewport();
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    const pending = page.waitForEvent("download");
    await button.focus();
    await page.keyboard.press("Enter");
    const download = await pending;
    expect(download.suggestedFilename()).toBe("axom-exam-recovery.json");
    const file = testInfo.outputPath("retained-exam.json");
    await download.saveAs(file);
    const raw = await readFile(file, "utf8");
    expect(JSON.parse(raw)).toMatchObject({ format: "axom-exam-recovery", version: 1,
      snapshot: { recoveryOwner: { accountOwner: `account:${ACCOUNT_A}` }, items: { [QUESTION]: { answerKey: "A" } }, notes: "Retained A simulation scratchwork" },
      questions: [{ id: QUESTION, stem: STEM_A }] });
    expect(raw).not.toContain(STEM_B);
    expect(await simulationRecords(page)).toEqual({});
    const counts = await page.evaluate(async () => {
      const state = (await (window as unknown as QuizFaultWindow).__AXOM_DEV__).useStore.getState();
      return { sessions: state.quizSessions.length, attempts: state.questions.reduce((sum, question) => sum + question.attempts.length, 0) };
    });
    expect(counts).toEqual({ sessions: 0, attempts: 0 });
    await proof(page, testInfo, `simulation-live-fence-${viewport.width}`);
    await retained.getByRole("button", { name: "Close exam", exact: true }).click();
    await expect(retained).toHaveCount(0);
    expect(issues).toEqual([]);
  });
}
