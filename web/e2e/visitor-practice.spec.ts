import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import type { PreparedBank } from "../src/lib/privateLibrary/types";
import type { NoctyriumState } from "../src/lib/types";
import { expect, reloadAfterSave, seedOnboarded, test } from "./fixtures";

const origin = "https://visitor-practice-fixture.invalid";
const collection = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const revision = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** Synthetic browser contract. The migration suite separately proves anonymous RLS. */
async function visitorFixture(page: Page, total = 1) {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const source = "A precedes B in the supplied pair.";
  const bank: PreparedBank = {
    pkg: {
      manifest: {
        schemaVersion: 1, course: { name: "GOER", term: 5, week: 2 },
        bank: { id: "visitor-fixture", title: "Synthetic visitor practice", discipline: "Test" },
        source: { filename: "synthetic.txt", sourceWeekDeclared: true }, questionsFile: "questions.json", assetsDirectory: "assets",
      },
      questions: [{
        id: "visitor-q1", source: { filename: "synthetic.txt", questionNumber: 1 },
        stem: [{ type: "text", text: "Which label appears first in the ordered pair A, B?" },
          { type: "image", assetId: "figure", role: "question", alt: "Synthetic test figure" }],
        choices: [{ id: "a", label: "A", blocks: [{ type: "text", text: "A" }] },
          { id: "b", label: "B", blocks: [{ type: "text", text: "B" }] }],
        correctAnswer: { labels: ["A"], evidence: "printed-key" }, explanation: [{ type: "text", text: source }],
        assets: [{ id: "figure", filename: "figure.png", mimeType: "image/png", width: 1, height: 1,
          role: "question", questionId: "visitor-q1", checksum: `sha256:${hash(png)}` }],
        provenance: { method: "authored", sourceChecksum: `sha256:${hash(source)}` },
      }],
    },
    issues: [], sourceText: { rawText: "" }, sourceBytes: 0, notes: [],
  };
  if (total > 1) {
    const base = bank.pkg.questions[0];
    bank.pkg.questions = Array.from({ length: total }, (_, index) => ({ ...base,
      id: `visitor-q${index + 1}`, source: { ...base.source, questionNumber: index + 1 },
      stem: [{ type: "text", text: `Item ${index + 1}: which label appears first in the ordered pair A, B?` }],
      assets: [],
    }));
  }
  const catalog = {
    format: "axom-private-library", schemaVersion: 1, id: "visitor-fixture", version: "1", preparerVersion: "1",
    templates: [], sources: [{ id: "source", name: "synthetic.txt", sourcePath: "synthetic.txt", checksum: hash(source),
      module: "GOER", status: "prepared", reason: "Reviewed fixture", bankFile: "banks/test/bank.json", ready: total, review: 0 }],
  };
  const files = [
    { path: "visitor/catalog.json", bytes: Buffer.from(JSON.stringify(catalog)), mime_type: "application/json" },
    { path: "visitor/banks/test/bank.json", bytes: Buffer.from(JSON.stringify(bank)), mime_type: "application/json" },
    { path: "visitor/banks/test/assets/figure.png", bytes: png, mime_type: "image/png" },
  ];
  const rows = files.map(({ path, bytes, mime_type }) => ({ path, sha256: hash(bytes), byte_size: bytes.length,
    mime_type, object_path: `${collection}/${hash(bytes)}` })).sort((a, b) => a.path < b.path ? -1 : 1);
  const manifest = hash(rows.map((row) => `${row.path}\n${row.sha256}\n${row.byte_size}\n${row.mime_type}\n${row.object_path}\n`).join(""));
  const course = { id: collection, title: "Synthetic visitor course", module: "GOER", term: "Term 5",
    current_revision_id: revision, ready_questions: total, has_plan: true, visitor_manifest_hash: manifest };
  const unexpected: string[] = [], downloaded: string[] = [];
  await page.addInitScript(({ origin }) => {
    Object.assign(window, { __AXOM_E2E_ACCOUNT__: { url: origin, key: "sb_publishable_fixture" } });
  }, { origin });
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const json = (value: unknown, status = 200) => route.fulfill({ status, headers, json: value });
    if (path.endsWith("/rpc/academic_public_catalog")) return json([course]);
    if (path.endsWith("/rpc/academic_public_course")) return json({ ...course,
      template_text: "T5 - GOER - Lectures:\nWeek 2:\nLecture 01 Synthetic catalog example [Lecture]\n" });
    if (path.endsWith("/rpc/academic_public_files")) {
      const body = request.postDataJSON() as { collection?: string; revision?: string };
      expect(body.collection).toBe(collection);
      expect(body.revision).toBe(revision);
      return json(rows);
    }
    if (path.includes("/storage/v1/object/") && path.includes("/academic-content/")) {
      const file = files.find((entry) => path.endsWith(`/${collection}/${hash(entry.bytes)}`));
      if (file) {
        downloaded.push(file.path);
        return route.fulfill({ headers, body: file.bytes, contentType: file.mime_type });
      }
    }
    unexpected.push(`${request.method()} ${path}`);
    return json({ message: "Unexpected account or nonvisitor request" }, 404);
  });
  await seedOnboarded(page);
  return { downloaded, unexpected };
}

for (const width of [1440, 390]) test(`a visitor practices a released figure question without signing in at ${width}px`, async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const backend = await visitorFixture(page);
  await page.goto("/#questions");
  const catalog = page.getByRole("region", { name: "Available question banks" });
  await catalog.locator(`[data-course-id="${collection}"]`).click();
  const plan = page.getByRole("region", { name: "GOER course plan" });
  await plan.getByRole("button", { name: "Practice 1 question", exact: true }).click();
  await expect(plan.getByText("On this device. Your answers stay here unless you sign in.", { exact: true })).toBeVisible();
  await plan.getByRole("button", { name: "Practice 1 question", exact: true }).click();
  const block = page.getByRole("dialog", { name: "Tutor · 1 of 1" });
  const stem = block.getByLabel("Question stem", { exact: true });
  await expect.poll(() => stem.locator("img").first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  expect(await block.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`visitor-question-${width}.png`) });
  await stem.focus();
  await page.keyboard.press("A");
  await page.keyboard.press("Enter");
  await expect(block.getByText("A precedes B in the supplied pair.", { exact: true })).toBeVisible();
  await block.getByRole("button", { name: "Finish block", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Block results" })).toBeVisible();
  await reloadAfterSave(page);
  const saved = await page.evaluate(async () => {
    const dev = await (window as unknown as { __AXOM_DEV__: Promise<{ useStore: { getState: () => NoctyriumState } }> }).__AXOM_DEV__;
    const state = dev.useStore.getState();
    return { questions: state.questions.length, attempts: state.questions.flatMap((question) => question.attempts).length,
      sessions: state.quizSessions.length, accounts: Object.keys(localStorage).filter((key) => /^sb-.*-auth-token$/.test(key)) };
  });
  expect(saved).toEqual({ questions: 1, attempts: 1, sessions: 1, accounts: [] });
  expect(new Set(backend.downloaded)).toEqual(new Set([
    "visitor/catalog.json", "visitor/banks/test/bank.json", "visitor/banks/test/assets/figure.png",
  ]));
  expect(backend.unexpected).toEqual([]);
  expect(errors).toEqual([]);
});

test("a phone visitor can select and practice the final section of a large release", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const backend = await visitorFixture(page, 2001);
  await page.goto("/#questions");
  await page.getByRole("region", { name: "Available question banks" }).locator(`[data-course-id="${collection}"]`).click();
  const plan = page.getByRole("region", { name: "GOER course plan" });
  await plan.getByRole("button", { name: "Practice 2001 questions", exact: true }).click();
  const sections = plan.getByRole("combobox", { name: "Practice section" });
  await expect(sections).toBeVisible({ timeout: 120_000 });
  await sections.selectOption("1");
  await expect(plan.getByRole("button", { name: "Practice 1 question", exact: true })).toBeEnabled();
  expect(await sections.evaluate((element) => element.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await sections.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("visitor-large-section-phone.png") });
  await plan.getByRole("button", { name: "Practice 1 question", exact: true }).click();
  const block = page.getByRole("dialog", { name: "Tutor · 1 of 1" });
  await expect(block).toContainText("Item 2001: which label appears first");
  expect(backend.unexpected).toEqual([]);
});
