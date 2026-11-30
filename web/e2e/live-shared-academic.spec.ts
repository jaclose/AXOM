import { readFile, writeFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";
import { completeSetup } from "../scripts/setup-flow.mjs";

/** Explicit opt-in only: uses an existing, dedicated ordinary QA account.
 * No admin key, seeded questions, mocked responses, approvals or source edits.
 * Keep credentials and screenshots outside this public repository.
 */
const enabled = process.env.AXOM_LIVE_SHARED_LIBRARY === "1";
const credentialsPath = process.env.AXOM_LIVE_READER_FILE ?? "";
const courseId = process.env.AXOM_LIVE_COURSE_ID ?? "";
const moduleName = process.env.AXOM_LIVE_COURSE_MODULE ?? "";
const expected = Number(process.env.AXOM_LIVE_EXPECTED_QUESTIONS ?? 0);
const expectMedia = process.env.AXOM_LIVE_EXPECT_MEDIA === "1";
const width = Number(process.env.AXOM_LIVE_WIDTH ?? 1440);
const templateId = process.env.AXOM_LIVE_TEMPLATE_ID;
const expectedActivities = Number(process.env.AXOM_LIVE_EXPECTED_ACTIVITIES ?? 0);
const expectUnscheduledProgress = process.env.AXOM_LIVE_EXPECT_UNSCHEDULED_PROGRESS === "1";

test.use({ trace: "off", video: "off" });
test.skip(!enabled, "Live library acceptance requires explicit opt-in and dedicated reader credentials.");

async function dismissIntroductions(page: Page) {
  for (const name of ["Review later", "Later", "Got it"]) {
    const button = page.getByRole("button", { name, exact: true });
    if (await button.isVisible()) await button.click();
  }
}

async function decodedImages(page: Page) {
  const images = page.locator("[data-study-question] img, [data-study-text=question-feedback] img");
  for (const img of await images.all()) {
    await img.scrollIntoViewIfNeeded();
    await expect.poll(() => img.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth > 0)).toBe(true);
  }
  return images.count();
}

test("ordinary learner downloads a published collection, answers it, and keeps progress after reload", async ({ page }, info) => {
  test.setTimeout(600_000);
  if (!credentialsPath || !courseId || !moduleName || !Number.isInteger(expected) || expected < 1)
    throw new Error("Set AXOM_LIVE_READER_FILE, AXOM_LIVE_COURSE_ID, AXOM_LIVE_COURSE_MODULE and AXOM_LIVE_EXPECTED_QUESTIONS.");
  if (!process.env.AXOM_E2E_BASE_URL) throw new Error("Set AXOM_E2E_BASE_URL explicitly for live acceptance.");
  const credentials = JSON.parse(await readFile(credentialsPath, "utf8")) as {
    url: string; anon: string; email: string; password: string; id: string;
  };
  const client = createClient(credentials.url, credentials.anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const login = await client.auth.signInWithPassword({ email: credentials.email, password: credentials.password });
  if (login.error) throw new Error(`Reader sign-in failed: ${login.error.code}`);
  expect(login.data.user?.id).toBe(credentials.id);
  const reviewer = await client.rpc("academic_is_reviewer");
  expect(reviewer.error).toBeNull();
  expect(reviewer.data).toBe(false);
  const catalog = await client.rpc("academic_catalog", { search: moduleName, term_filter: "", after_id: null });
  await client.auth.dispose();
  expect(catalog.error).toBeNull();
  const course = (catalog.data as Array<{ id: string; owned: boolean; ready_questions: number; current_revision_id: string }>).find(value => value.id === courseId);
  expect(course).toBeDefined();
  expect(course?.owned).toBe(false);
  expect(course?.ready_questions).toBe(expected);

  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => {
    if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${new URL(response.url()).pathname}`);
  });
  page.on("console", message => {
    if (["error", "warning"].includes(message.type())) errors.push(message.text());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?app=1#about", { waitUntil: "domcontentloaded" });
  await completeSetup(page, "Library Verification");
  await page.goto("/?app=1#about", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  await dismissIntroductions(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const account = page.getByRole("dialog");
  await account.getByRole("tab", { name: "Account", exact: true }).click();
  await account.getByLabel("Email", { exact: true }).fill(credentials.email);
  await account.getByLabel(/^Password/).fill(credentials.password);
  await account.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(account.getByRole("button", { name: "Sign out", exact: true })).toBeVisible({ timeout: 60_000 });
  if (process.env.AXOM_LIVE_DARK === "1") {
    await account.getByRole("tab", { name: "Appearance", exact: true }).click();
    await account.getByRole("radio", { name: "Dark A quieter room", exact: true }).click();
  }
  await account.getByRole("button", { name: "Done", exact: true }).click();
  await page.goto("/?app=1#questions", { waitUntil: "networkidle" });
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await expect(page.getByRole("heading", { name: "Question Bank", exact: true })).toBeVisible();
  await dismissIntroductions(page);
  const search = page.getByRole("searchbox", { name: "Search available banks" });
  await expect.poll(async () => await search.isVisible()
    || await page.getByText("Browse the course catalog", { exact: true }).isVisible()).toBe(true);
  if (!await search.isVisible()) await page.getByText("Browse the course catalog", { exact: true }).click();
  await search.fill(moduleName);
  await page.locator(`[data-course-id="${courseId}"]`).click();
  const plan = page.getByRole("region", { name: `${moduleName} question collection`, exact: true });
  await expect(plan).toBeVisible({ timeout: 60_000 });
  await plan.getByRole("button", { name: "Download questions", exact: true }).click();
  const practice = plan.getByRole("button", { name: "Create Quiz", exact: true });
  await expect(practice).toBeEnabled({ timeout: 180_000 });
  await page.screenshot({ path: info.outputPath(`download-${width}.png`) });
  await practice.click();

  const answered = new Set<string>();
  let imageAppearances = 0;
  for (let index = 0; index < expected; index += 1) {
    const stem = page.getByLabel("Question stem", { exact: true });
    await expect(stem).toBeVisible();
    const questionId = await page.locator("[data-study-question]").getAttribute("data-question-id");
    expect(questionId).toBeTruthy();
    expect(answered.has(questionId!)).toBe(false);
    answered.add(questionId!);
    await expect(page.getByLabel("Question source", { exact: true })).toBeVisible();
    await dismissIntroductions(page);
    imageAppearances += await decodedImages(page);
    // A QA response, never an authored or inferred answer key.
    await stem.focus();
    await page.keyboard.press("A");
    await page.keyboard.press("Enter");
    await expect(page.locator(".result-banner[role=status]")).toBeVisible();
    const explanation = page.locator(".feedback-explanation:not(.feedback-explanation-missing)");
    await expect(explanation).toBeVisible();
    expect((await explanation.innerText()).trim().length).toBeGreaterThan("Explanation".length);
    imageAppearances += await decodedImages(page);
    if (index === 0 || index === expected - 1) await page.screenshot({ path: info.outputPath(`answer-${index + 1}-${width}.png`) });
    await page.getByRole("button", { name: index + 1 === expected ? "Finish block" : "Next question", exact: true }).click();
  }
  if (expectMedia) expect(imageAppearances).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  if (templateId) {
    if (!Number.isInteger(expectedActivities) || expectedActivities < 1)
      throw new Error("Template acceptance requires AXOM_LIVE_EXPECTED_ACTIVITIES.");
    await page.goto("/?app=1#tracker", { waitUntil: "networkidle" });
    await dismissIntroductions(page);
    await page.getByRole("button", { name: "Course Library / Load Course", exact: true }).click();
    await page.getByRole("searchbox", { name: "Search courses", exact: true }).fill(moduleName);
    await page.locator(`[data-course-id="${templateId}"]`).click();
    await page.getByRole("button", { name: "Load Course", exact: true }).click();
    await expect(page.getByText("Course downloaded and enrollment saved to your account.", { exact: true })).toBeVisible({ timeout: 90_000 });
    await page.goto("/?app=1#tracker", { waitUntil: "networkidle" });
    await expect(page.getByText(new RegExp(`^${expectedActivities} items ·`))).toBeVisible();
    await page.screenshot({ path: info.outputPath(`adopted-course-${width}.png`) });
    await page.goto("/?app=1#questions", { waitUntil: "networkidle" });
  }
  await page.reload({ waitUntil: "networkidle" });
  await dismissIntroductions(page);
  await page.getByRole("tab", { name: "Insights", exact: true }).click();
  await expect(page.getByText(new RegExp(`${expected} answers on ${expected} questions\\.`))).toBeVisible();
  await page.screenshot({ path: info.outputPath(`saved-progress-${width}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (expectMedia) {
    await page.getByRole("tab", { name: /^Library/ }).click();
    if (!await search.isVisible()) await page.getByText("Browse the course catalog", { exact: true }).click();
    await search.fill(moduleName);
    await page.locator(`[data-course-id="${courseId}"]`).click();
    await practice.click();
    const stem = page.getByLabel("Question stem", { exact: true });
    await stem.focus();
    await page.keyboard.press("A");
    await page.keyboard.press("Enter");
    await expect(page.locator(".result-banner[role=status]")).toBeVisible();
    expect(await decodedImages(page)).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath(`reloaded-media-${width}.png`) });
  }
  if (expectUnscheduledProgress) {
    await page.goto("/?app=1#tracker", { waitUntil: "networkidle" });
    const evidence = page.getByRole("region", { name: "Question practice without assigned weeks", exact: true });
    await expect(evidence).toContainText(`Week unassigned · ${expected} of ${expected} questions answered`);
    await evidence.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`tracker-evidence-${width}.png`) });
    await evidence.getByRole("button", { name: "Practice", exact: true }).click();
    await expect(page.getByLabel("Question stem", { exact: true })).toBeVisible();
  }
  expect(errors).toEqual([]);
  const receipt = JSON.stringify({
    collectionId: courseId, revisionId: course?.current_revision_id, ordinaryLearner: true,
    answeredQuestions: answered.size, imageAppearances, reloadVerified: true, mediaReloadVerified: expectMedia, width,
    unscheduledProgressVerified: expectUnscheduledProgress,
    ...(templateId ? { templateId, adoptedActivities: expectedActivities } : {}),
  }, null, 2);
  await writeFile(info.outputPath("live-library-receipt.json"), receipt, { mode: 0o600 });
  await info.attach("live-library-receipt", { body: receipt, contentType: "application/json" });
});
