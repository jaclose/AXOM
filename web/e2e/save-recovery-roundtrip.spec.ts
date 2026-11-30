import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import JSZip from "jszip";
import type { BrowserContext, Page } from "@playwright/test";
import type { Store } from "../src/lib/store";
import type { NoctyriumState } from "../src/lib/types";
import type { SourceDocument } from "../src/lib/library";
import { expect, QUIET_NUDGES, seedOnboarded, test, waitForWorkspace } from "./fixtures";

const QUESTION = "recovery-roundtrip-question";
const IMAGE = "recovery-roundtrip-image";
const DOCUMENT = "recovery-roundtrip-source";
const ORIGINAL = "Synthetic source: Beta is the correct answer.\nPreserve these exact original bytes.\n";
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
type Dev = { useStore: { getState: () => Store }; flushVault: () => Promise<void> };
type Manifest = NoctyriumState & {
  media: { file: string; metadata: { blobKey: string } }[];
  originals: { file: string; documentId: string; sha256: string }[];
};

async function isolate(context: BrowserContext, origin: string) {
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) throw new Error("Recovery acceptance requires a local dev server.");
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(entries => {
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
  }, QUIET_NUDGES);
}

function collectErrors(page: Page) {
  const errors: Array<{ message: string; url: string }> = [];
  page.on("pageerror", error => errors.push({ message: error.message, url: "" }));
  page.on("console", message => {
    if (["error", "warning"].includes(message.type())) errors.push({ message: message.text(), url: message.location().url });
  });
  return errors;
}

async function seedSynthetic(page: Page, includeImage: boolean) {
  await page.goto("/?app=1#dashboard");
  await seedOnboarded(page, { dailyLoopReminders: { checkInEnabled: false, closeoutEnabled: false } });
  return page.evaluate(async ({ questionId, imageId, documentId, original, include }) => {
    const dev = await (window as unknown as { __AXOM_DEV__: Promise<Dev> }).__AXOM_DEV__;
    const attachmentPath = "/src/lib/questionAttachments.ts", originalPath = "/src/lib/decode/sources.ts";
    const { putQuestionAttachmentBlob } = await import(/* @vite-ignore */ attachmentPath) as typeof import("../src/lib/questionAttachments");
    const { saveSourceOriginal } = await import(/* @vite-ignore */ originalPath) as typeof import("../src/lib/decode/sources");
    const canvas = document.createElement("canvas"); canvas.width = 12; canvas.height = 12;
    const painter = canvas.getContext("2d")!; painter.fillStyle = "#173b65"; painter.fillRect(0, 0, 12, 12);
    const image = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), "image/png"));
    const now = new Date().toISOString();
    const source = new Blob([original], { type: "text/plain" });
    const checksum = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await source.arrayBuffer())), byte => byte.toString(16).padStart(2, "0")).join("");
    const doc: SourceDocument = { id: documentId, title: "Recovery source", fileName: "recovery-source.txt", fileType: "text/plain",
      uploadedAt: now, rawText: original, sizeBytes: source.size, checksum, tags: [], linkedQuestionSetIds: [], libraryOnly: true };
    await saveSourceOriginal(doc, source);
    const attachment = { id: imageId, blobKey: imageId, fileName: "recovery-image.png", mimeType: "image/png" as const,
      byteSize: image.size, width: 12, height: 12, altText: "Synthetic blue square", createdAt: now, updatedAt: now };
    if (include) await putQuestionAttachmentBlob(imageId, { blob: image, mimeType: "image/png", byteSize: image.size, questionId, updatedAt: now });
    const state = dev.useStore.getState();
    state.addDocument(doc);
    const result = state.addQuestion({ id: questionId, source: "manual", stem: "Synthetic recovery question: which option is correct?",
      options: [{ key: "A", text: "Alpha" }, { key: "B", text: "Beta" }], correctKey: "B",
      explanation: "Beta is correct in this synthetic fixture.", tags: [], attachments: [attachment] });
    if (!result.ok || result.id !== questionId) throw new Error(result.errors.join(" ") || "Synthetic question identity changed.");
    dev.useStore.getState().addQuestionSet({ id: "recovery-roundtrip-set", title: "Recovery roundtrip", sourceDocumentIds: [],
      questionIds: [questionId], createdAt: now, tags: [], aiEnhanced: false, parserWarnings: [] });
    await dev.flushVault();
    return canvas.toDataURL("image/png").split(",")[1];
  }, { questionId: QUESTION, imageId: IMAGE, documentId: DOCUMENT, original: ORIGINAL, include: includeImage });
}

async function openRecovery(page: Page, phone: boolean) {
  const menu = page.getByRole("button", { name: "Open navigation menu" });
  if (await menu.isVisible()) await menu.click();
  await page.getByTitle("Account and protection", { exact: true }).click();
  if (phone) await page.getByRole("combobox", { name: "Settings section" }).selectOption("backup");
  else await page.getByRole("tab", { name: "Emergency recovery", exact: true }).click();
  return page.getByRole("dialog", { name: "Settings", exact: true });
}

async function readRestored(page: Page) {
  await waitForWorkspace(page);
  return page.evaluate(async ({ questionId, imageId, documentId }) => {
    const dev = await (window as unknown as { __AXOM_DEV__: Promise<Dev> }).__AXOM_DEV__;
    await dev.flushVault();
    const state = dev.useStore.getState(), question = state.questions.find(item => item.id === questionId)!;
    const doc = state.documents.find(item => item.id === documentId)!;
    const attachmentPath = "/src/lib/questionAttachments.ts", originalPath = "/src/lib/decode/sources.ts";
    const { getQuestionAttachmentBlob } = await import(/* @vite-ignore */ attachmentPath) as typeof import("../src/lib/questionAttachments");
    const { readSourceOriginal } = await import(/* @vite-ignore */ originalPath) as typeof import("../src/lib/decode/sources");
    const image = await getQuestionAttachmentBlob(imageId, { localOnly: true });
    const original = await readSourceOriginal(doc.id, doc.checksum);
    if (!image || !original) throw new Error("Restored media is missing.");
    return { id: question.id, attempts: question.attempts, sessions: state.quizSessions,
      documentId: doc.id, image: Array.from(new Uint8Array(await image.blob.arrayBuffer())),
      original: Array.from(new Uint8Array(await original.arrayBuffer())) };
  }, { questionId: QUESTION, imageId: IMAGE, documentId: DOCUMENT });
}

async function proof(page: Page, name: string) {
  if (!process.env.AXOM_PROOF_DIR) return;
  await mkdir(process.env.AXOM_PROOF_DIR, { recursive: true });
  await page.screenshot({ path: `${process.env.AXOM_PROOF_DIR}/${name}.png`, fullPage: true });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`complete recovery ZIP survives a fresh device and reload at ${viewport.width}px`, async ({ page, browser, baseURL }, testInfo) => {
    test.setTimeout(120_000);
    const origin = new URL(baseURL!).origin;
    await isolate(page.context(), origin);
    await page.setViewportSize(viewport);
    const errors = collectErrors(page);
    const imageBytes = Buffer.from(await seedSynthetic(page, true), "base64");
    await page.evaluate(() => { location.hash = "questions"; });
    await page.getByRole("region", { name: "Question bank library" }).getByRole("button", { name: /Unfiled & mixed/ }).click();
    await page.getByRole("dialog", { name: /Unfiled & mixed/ }).getByRole("button", { name: "Create Quiz" }).click();
    await page.getByRole("dialog", { name: "Set up a tutor block" }).getByRole("button", { name: "Start tutor block" }).click();
    const block = page.getByRole("dialog", { name: "Tutor · 1 of 1" });
    await block.getByRole("button", { name: "B. Beta", exact: true }).click();
    await block.getByRole("button", { name: "Check answer", exact: true }).click();
    await block.getByRole("button", { name: "Finish block", exact: true }).click();
    const results = page.getByRole("dialog", { name: "Block results" });
    await expect(results).toBeVisible();
    await results.getByRole("button", { name: "Done", exact: true }).click();
    const before = await readRestored(page);
    expect(before.attempts).toHaveLength(1);
    expect(before.sessions).toHaveLength(1);
    await openRecovery(page, viewport.width === 390);
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export complete backup", exact: true }).click();
    const download = await pending, path = testInfo.outputPath("synthetic-complete.zip");
    expect(download.suggestedFilename()).toMatch(/^axom-backup-.*\.zip$/);
    await download.saveAs(path);
    const zip = await JSZip.loadAsync(await readFile(path), { checkCRC32: true });
    const manifest = JSON.parse(await zip.file("workspace.json")!.async("string")) as Manifest;
    expect(manifest.questions.find(item => item.id === QUESTION)?.attempts).toEqual(before.attempts);
    expect(manifest.quizSessions).toEqual(before.sessions);
    expect(manifest.media).toHaveLength(1); expect(manifest.originals).toHaveLength(1);
    expect(manifest.media[0].metadata.blobKey).toBe(IMAGE);
    expect(digest(await zip.file(manifest.media[0].file)!.async("uint8array"))).toBe(digest(imageBytes));
    expect(manifest.originals[0]).toMatchObject({ documentId: DOCUMENT, sha256: digest(ORIGINAL) });
    expect(digest(await zip.file(manifest.originals[0].file)!.async("uint8array"))).toBe(digest(ORIGINAL));
    const fresh = await browser.newContext({ baseURL: origin, viewport, reducedMotion: "reduce", serviceWorkers: "block" });
    try {
      await isolate(fresh, origin);
      const restored = await fresh.newPage(), restoredErrors = collectErrors(restored);
      await restored.goto("/?app=1#dashboard"); await seedOnboarded(restored);
      const settings = await openRecovery(restored, viewport.width === 390);
      restored.once("dialog", dialog => dialog.accept());
      const chooser = restored.waitForEvent("filechooser");
      await settings.getByRole("button", { name: "Choose backup to restore", exact: true }).click();
      await (await chooser).setFiles(path);
      await expect(settings).toContainText("Saved on this device.");
      await expect(settings).not.toContainText("Recovery did not finish.");
      expect(await readRestored(restored)).toEqual(before);
      await proof(restored, `recovery-restored-${viewport.width}`);
      await settings.getByRole("button", { name: "Done", exact: true }).click();
      await restored.reload({ waitUntil: "networkidle" });
      expect(await readRestored(restored)).toEqual(before);
      expect(digest(Uint8Array.from(before.image))).toBe(digest(imageBytes));
      expect(digest(Uint8Array.from(before.original))).toBe(digest(ORIGINAL));
      expect(restoredErrors).toEqual([]);
    } finally { await fresh.close(); }
    expect(errors).toEqual([]);
  });

  test(`incomplete recovery export cannot authorize refresh at ${viewport.width}px`, async ({ page, baseURL }) => {
    test.setTimeout(90_000);
    await isolate(page.context(), new URL(baseURL!).origin);
    await page.setViewportSize(viewport);
    const errors = collectErrors(page);
    await seedSynthetic(page, false);
    await page.evaluate(async () => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore["put"]>) {
        if (this.name === "state") throw new DOMException("Synthetic storage refusal", "QuotaExceededError");
        return put.apply(this, args);
      };
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key.startsWith("noctyrium-state")) throw new DOMException("Synthetic storage refusal", "QuotaExceededError");
        return setItem.call(this, key, value);
      };
      const dev = await (window as unknown as { __AXOM_DEV__: Promise<Dev> }).__AXOM_DEV__;
      dev.useStore.getState().updateProfile({ tagline: "Unsaved synthetic edit" });
    });
    await expect(page.getByText("AXOM could not save on this device", { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.route(/\/src\/pages\/ReportsPage\.tsx/, route => route.abort());
    await page.evaluate(() => { location.hash = "reports"; });
    await expect(page.getByRole("heading", { name: "This screen needs the latest AXOM" })).toBeVisible();
    await page.getByRole("button", { name: "Reload AXOM", exact: true }).click();
    const recovery = page.getByRole("group", { name: "Refresh after a backup" });
    await expect(recovery).toBeVisible({ timeout: 15_000 });
    const pending = page.waitForEvent("download");
    await recovery.getByRole("button", { name: "Download backup", exact: true }).click();
    expect((await pending).suggestedFilename()).toMatch(/\.zip$/);
    await expect(recovery).toContainText("Backup downloaded, but it is incomplete.");
    await expect(recovery.getByRole("button", { name: "Refresh now", exact: true })).toBeDisabled();
    await expect(recovery.getByText(/^Backup downloaded at /)).toHaveCount(0);
    await proof(page, `recovery-incomplete-${viewport.width}`);
    // This test deliberately aborts the Reports module. React emits the
    // corresponding boundary stack in development; unrelated errors still fail.
    const unexpected = errors.filter(({ message, url }) => {
      const injectedBoundary = message.startsWith("The above error occurred in one of your React components:")
        && message.includes("at reports") && message.includes("RouteErrorBoundary");
      const injectedLoad = (url.includes("/src/pages/ReportsPage.tsx") && message.startsWith("Failed to load resource"))
        || (message.includes("dynamically imported module") && message.includes("/src/pages/ReportsPage.tsx"));
      return !injectedBoundary && !injectedLoad;
    });
    expect(unexpected).toEqual([]);
  });
}
