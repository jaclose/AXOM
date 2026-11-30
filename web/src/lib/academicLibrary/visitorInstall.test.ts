// @vitest-environment jsdom
import { Blob as NativeBlob, File as NativeFile } from "node:buffer";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSupabaseForTests } from "../account/supabase";
import { closeWorkspace, openEmptyWorkspace, reloadWorkspace } from "../question-content/persistenceHarness.testing";
import { sha256 } from "../question-content/assets";
import type { PackageQuestion } from "../question-content/package";
import { useStore } from "../store";
import { bank } from "./publicationFixture.testing";
import { installVisitorCourse, readVisitorReference } from "./visitorLibrary";
import { projectVisitorCopy, visitorManifestHash, type AcademicFile } from "./visitorProjection";

// The whole visitor path over the real projection, reader, installer and saved
// workspace. Only the network is replaced. Every question is invented.
const COLLECTION = "11111111-1111-4111-8111-111111111111";
const REVISION = "22222222-2222-4222-8222-222222222222";
const SHA = "a".repeat(64);
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (character) => character.charCodeAt(0));
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const digest = async (bytes: Uint8Array) => (await sha256(bytes)).slice(7);
const file = async (path: string, bytes: Uint8Array, mime_type: string): Promise<AcademicFile> => ({ path, bytes, sha256: await digest(bytes), byte_size: bytes.length, mime_type });

async function offeredCourse() {
  const seed = bank("lecture", "GOER", 5, SHA, 4).pkg;
  const imageHash = await sha256(PNG);
  const questions: PackageQuestion[] = seed.questions.map((question) => ({ ...question }));
  questions[1] = { ...questions[1], stem: [...questions[1].stem, { type: "image", assetId: "fig" }],
    assets: [{ id: "fig", filename: "fig.png", mimeType: "image/png", width: 1, height: 1, role: "question", questionId: questions[1].id, checksum: imageHash }] };
  questions[2] = { ...questions[2], stem: [{ type: "text", text: "PRIVATE signed-in stem." }], axom: { share: "signed-in" } };
  const { correctAnswer: _key, ...held } = questions[3];
  questions[3] = { ...held, stem: [{ type: "text", text: "HELD stem without a key." }] };
  const account = [
    await file("banks/lecture/bank.json", encode({ pkg: { ...seed, questions }, issues: [], sourceText: { rawText: "FULL SOURCE TEXT" }, sourceBytes: 16, notes: ["curator note"] }), "application/json"),
    await file("banks/lecture/assets/fig.png", PNG, "image/png"),
    await file("originals/lecture.pdf", new TextEncoder().encode("%PDF"), "application/pdf"),
    await file("catalog.json", encode({ format: "axom-private-library", schemaVersion: 1, id: "synthetic", version: "v1", preparerVersion: 3, templates: [], sources: [
      { id: "s", name: "Lecture.pdf", sourcePath: "Lecture.pdf", checksum: SHA, module: "GOER", status: "prepared", reason: "Prepared for review", bankFile: "banks/lecture/bank.json", originalFile: "originals/lecture.pdf", ready: 3, review: 1 }] }), "application/json"),
  ];
  const copy = await projectVisitorCopy(account);
  const rows = copy.files.map((entry) => ({ path: entry.path, object_path: `${COLLECTION}/${entry.sha256}`, sha256: entry.sha256, byte_size: entry.byte_size, mime_type: entry.mime_type }))
    .sort((left, right) => (left.path < right.path ? -1 : 1));
  const objects = new Map(copy.files.map((entry) => [`${COLLECTION}/${entry.sha256}`, entry.bytes]));
  const downloads: string[] = [];
  resetSupabaseForTests({
    rpc: async () => ({ data: rows, error: null }),
    storage: { from: () => ({ download: async (path: string) => { downloads.push(path); const bytes = objects.get(path); return bytes ? { data: new NativeBlob([bytes]), error: null } : { data: null, error: { message: "denied" } }; } }) },
  } as unknown as SupabaseClient);
  return { report: copy.report, downloads, rows, course: { id: COLLECTION, title: "T", module: "GOER", term: "Term 5", current_revision_id: REVISION,
    ready_questions: copy.report.visitors, template_text: "", visitor_manifest_hash: (await visitorManifestHash(rows, COLLECTION))! } };
}

beforeEach(async () => { await openEmptyWorkspace(); vi.stubGlobal("Blob", NativeBlob); vi.stubGlobal("File", NativeFile);
  // jsdom decodes no image; the bytes and their checksum are still verified for real.
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 1, height: 1, close: () => {} }))); });
afterEach(async () => { resetSupabaseForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); await closeWorkspace(); });

describe("installing a released copy on a visitor's device", () => {
  it("installs exactly the released questions, ready to practice, and they survive a reload", async () => {
    const { course, report, downloads, rows } = await offeredCourse();
    expect(report).toMatchObject({ ready: 3, visitors: 2 });
    const reference = await installVisitorCourse(course, () => {});
    const state = useStore.getState();
    const installed = (state.questions ?? []).filter((question) => reference.questionIds.includes(question.id));
    expect(installed).toHaveLength(2);
    expect(state.questions).toHaveLength(2);
    for (const question of installed) expect(question.needsReview ?? false).toBe(false);
    expect(new Set(downloads)).toEqual(new Set(rows.map((row) => row.object_path)));
    // Nothing a visitor may not see reached this device in any form.
    const everything = JSON.stringify(state);
    for (const secret of ["FULL SOURCE TEXT", "PRIVATE signed-in stem", "HELD stem", "curator note", "originals/lecture.pdf"]) expect(everything, secret).not.toContain(secret);
    expect(readVisitorReference(state, course)).toEqual(reference);
    // A newer release is not this copy.
    expect(readVisitorReference(state, { ...course, visitor_manifest_hash: "f".repeat(64) })).toBeUndefined();

    await reloadWorkspace();
    expect(readVisitorReference(useStore.getState(), course)).toEqual(reference);
    expect((useStore.getState().questions ?? []).map((question) => question.id).sort()).toEqual([...reference.questionIds].sort());
  });

  it("can be downloaded again without duplicating anything, and keeps the learner's own answers", async () => {
    const { course } = await offeredCourse();
    const first = await installVisitorCourse(course, () => {});
    const [id] = first.questionIds;
    useStore.getState().updateQuestion(id, { starred: true } as never);
    const again = await installVisitorCourse(course, () => {});
    expect([...again.questionIds].sort()).toEqual([...first.questionIds].sort());
    expect(useStore.getState().questions).toHaveLength(2);
    expect(useStore.getState().questions!.find((question) => question.id === id)).toMatchObject({ starred: true });
  });
});
