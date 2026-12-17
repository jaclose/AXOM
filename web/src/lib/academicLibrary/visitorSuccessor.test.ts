import { beforeEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "../question-content/assets";
import { bank } from "./publicationFixture.testing";

const operation = vi.hoisted(() => ({ client: null as unknown, userId: "owner" }));
const coverage = vi.hoisted(() => ({ readyQuestions: 2, missingExplanations: 0, contentHash: "" }));
const release = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("../account/supabase", async (importOriginal) => ({ ...(await importOriginal<object>()), accountOperationClient: async () => ({ client: operation.client, userId: operation.userId, assertCurrent: async () => {} }) }));
vi.mock("./explanationReview", () => ({ inspectStoredRevisionExplanations: async () => ({ ...coverage }) }));
vi.mock("./publicCatalog", () => ({ releaseCourseToVisitors: async (value: unknown) => { release.calls.push(value); } }));
import { academicLibraryReader } from "./client";
import { checkVisitorSuccessor, prepareVisitorSuccessor, releaseVisitorSuccessor, uploadVisitorSuccessor } from "./visitorSuccessor";

const COLLECTION = "11111111-1111-4111-8111-111111111111";
const BASE = "22222222-2222-4222-8222-222222222222";
const SUCCESSOR = "33333333-3333-4333-8333-333333333333";
const SHA = "a".repeat(64);
const encoder = new TextEncoder();
const digest = async (bytes: Uint8Array) => (await sha256(bytes)).slice(7);
interface Row { revision_id: string; path: string; object_path: string; sha256: string; byte_size: number; mime_type: string }

async function backend() {
  const storage = new Map<string, Uint8Array>();
  const rows: Row[] = [];
  const addRow = async (path: string, bytes: Uint8Array, mime: string) => {
    const hash = await digest(bytes);
    storage.set(`${COLLECTION}/${hash}`, bytes);
    rows.push({ revision_id: BASE, path, object_path: `${COLLECTION}/${hash}`, sha256: hash, byte_size: bytes.length, mime_type: mime });
  };
  const pkg = bank("lecture", "GOER", 5, SHA, 2).pkg;
  const seed = { ...pkg, questions: pkg.questions.map((question, index) => ({ ...question, source: { ...question.source, questionNumber: index + 1 } })) };
  await addRow("banks/lecture/bank.json", encoder.encode(JSON.stringify({ pkg: seed, issues: [], sourceText: { rawText: "FULL TEXT" }, sourceBytes: 1, notes: [] })), "application/json");
  await addRow("originals/lecture.pdf", encoder.encode("pdf"), "application/pdf");
  await addRow("catalog.json", encoder.encode(JSON.stringify({ format: "axom-private-library", schemaVersion: 1, id: "synthetic", version: "v1", templates: [],
    sources: [{ id: "s", name: "Lecture.pdf", sourcePath: "Lecture.pdf", checksum: SHA, status: "prepared", reason: "Prepared for review", bankFile: "banks/lecture/bank.json", originalFile: "originals/lecture.pdf", ready: 2, review: 0 }] })), "application/json");
  const revisions = new Map<string, Record<string, unknown>>();
  const revision = { id: BASE, collection_id: COLLECTION, status: "ready", content_hash: "b".repeat(64), source_revision: null, template_text: "plan", provenance: { sourceChecksums: [SHA] }, ready_questions: 2, review_questions: 0 };
  revisions.set(BASE, revision);
  const useRevision = (id: string, contentHash: string) => { revisions.set(id, { ...revision, id, content_hash: contentHash }); };
  const created: { manifest?: Array<{ path: string; sha256: string; byte_size: number; mime_type: string }>; hash?: string; finished: boolean } = { finished: false };
  const world = { enabled: true, current: BASE };
  const from = (table: string) => {
    if (table === "academic_collections") return { select: () => ({ eq: () => ({ single: async () => ({ data: { current_revision_id: world.current }, error: null }) }) }) };
    if (table === "academic_revisions") return { select: () => ({ eq: (_key: string, id: string) => ({ single: async () => ({ data: revisions.get(id) ?? null, error: null }) }) }) };
    const query = (id: string) => ({
      order: () => ({ range: async (start: number, end: number) => ({ data: rows.filter((row) => row.revision_id === id).sort((a, b) => (a.path < b.path ? -1 : 1)).slice(start, end + 1), error: null }) }),
      then: undefined as undefined,
    });
    return { select: (columns: string, options?: { count?: string; head?: boolean }) => columns === "audience"
      ? { limit: async () => ({ data: [], error: world.enabled ? null : { code: "42703" } }) } : ({ eq: (_key: string, id: string) => options?.count
      ? Promise.resolve({ count: rows.filter((row) => row.revision_id === id).length, error: null }) : query(id) }) };
  };
  const bucket = { upload: vi.fn(async (path: string, bytes: Uint8Array) => { storage.set(path, bytes); return { error: null }; }),
    download: vi.fn(async (path: string) => { const bytes = storage.get(path); return bytes ? { data: new Blob([bytes as BlobPart]), error: null } : { data: null, error: { message: "missing" } }; }) };
  const rpc = vi.fn(async (name: string, args: { files?: Array<{ path: string; sha256: string; byte_size: number; mime_type: string }>; content_hash?: string; revision?: string; expected_base?: string }) => {
    if (name === "academic_create_revision") {
      created.manifest = args.files!; created.hash = args.content_hash;
      useRevision(SUCCESSOR, args.content_hash!);
      for (const file of args.files!) rows.push({ revision_id: SUCCESSOR, ...file, object_path: `${COLLECTION}/${file.sha256}` });
      return { data: { revision_id: SUCCESSOR, collection_id: COLLECTION }, error: null };
    }
    expect(name).toBe("academic_finish_visitor_revision");
    if (args.expected_base !== world.current && args.revision !== world.current) return { data: null, error: { code: "40001" } };
    created.finished = true; world.current = args.revision!;
    return { data: null, error: null };
  });
  operation.client = { from, rpc, storage: { from: () => bucket } };
  coverage.contentHash = "";
  return { storage, rows, created, bucket, useRevision, rpc, backend: world };
}
const course = { id: COLLECTION, title: "T", module: "GOER", term: "Term 5", visibility: "shared", review_status: "approved", current_revision_id: BASE, owned: true, ready_questions: 2, review_questions: 0 } as never;

beforeEach(() => { release.calls.length = 0; operation.userId = "owner"; });

describe("a visitor successor of an approved course", () => {
  it("resumes the exact successor after finish commits but its acknowledgment is lost", async () => {
    const world = await backend();
    const successor = await prepareVisitorSuccessor(course, "owner");
    const rpc = world.rpc.getMockImplementation()!;
    world.rpc.mockImplementation(async (name, args) => {
      const result = await rpc(name, args);
      return name === "academic_finish_visitor_revision" ? { data: null, error: { code: "offline" } } : result;
    });
    await expect(uploadVisitorSuccessor(successor, "owner", () => {})).rejects.toThrow(/not acknowledged/);
    expect(world.backend.current).toBe(SUCCESSOR);
    const writes = world.rpc.mock.calls.length;
    expect(await uploadVisitorSuccessor(successor, "owner", () => {})).toBe(SUCCESSOR);
    expect(world.rpc).toHaveBeenCalledTimes(writes);
    // Matching revision metadata alone cannot bless a different file manifest.
    world.rows.find((row) => row.revision_id === SUCCESSOR)!.byte_size += 1;
    await expect(uploadVisitorSuccessor(successor, "owner", () => {})).rejects.toThrow(/course changed/);
  });

  it("refuses a stale base before registration and again after an upload race", async () => {
    const world = await backend();
    const successor = await prepareVisitorSuccessor(course, "owner");
    world.backend.current = "newer";
    await expect(uploadVisitorSuccessor(successor, "owner", () => {})).rejects.toThrow(/course changed/);
    expect(world.created.manifest).toBeUndefined();
    expect(world.bucket.upload).not.toHaveBeenCalled();
    world.backend.current = BASE;
    const upload = world.bucket.upload.getMockImplementation()!;
    world.bucket.upload.mockImplementation(async (...args) => { const result = await upload(...args); world.backend.current = "newer"; return result; });
    await expect(uploadVisitorSuccessor(successor, "owner", () => {})).rejects.toThrow(/newer course is unchanged/);
    expect(world.created.finished).toBe(false);
    expect(world.backend.current).toBe("newer");
  });

  it("keeps the approved files as they are and adds only the copy", async () => {
    const world = await backend();
    const successor = await prepareVisitorSuccessor(course, "owner");
    expect(successor.report).toMatchObject({ ready: 2, visitors: 2 });
    const paths = successor.manifest.map((file) => file.path);
    for (const row of world.rows) expect(paths).toContain(row.path); // every account row, unchanged
    expect(paths.filter((path) => path.startsWith("visitor/"))).toEqual(["visitor/banks/lecture/bank.json", "visitor/catalog.json"]);
    expect(successor.uploads.map((file) => file.path)).toEqual(["visitor/banks/lecture/bank.json", "visitor/catalog.json"]);
    // The same course prepared again is the same revision, so a retry replays it.
    expect((await prepareVisitorSuccessor(course, "owner")).contentHash).toBe(successor.contentHash);
    expect((await prepareVisitorSuccessor(course, "owner", ["s"]).catch((error: Error) => error.message))).toBe("No question in this course may be offered to visitors, so there is nothing to copy.");
  });

  it("uploads only the new JSON files, finishes, and is read back whole", async () => {
    const world = await backend();
    const successor = await prepareVisitorSuccessor(course, "owner");
    coverage.contentHash = successor.contentHash;
    const revision = await uploadVisitorSuccessor(successor, "owner", () => {});
    expect(revision).toBe(SUCCESSOR);
    expect(world.created.finished).toBe(true);
    expect(world.bucket.upload).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(world.created.manifest)).toContain("originals/lecture.pdf");
    // What a learner's app reads of the new revision ignores the copy.
    const learner = await academicLibraryReader(operation.client as never, SUCCESSOR);
    expect(learner.files.some((file) => file.path.startsWith("visitor/"))).toBe(false);
    expect((await academicLibraryReader(operation.client as never, SUCCESSOR, { includeVisitor: true })).files.some((file) => file.path.startsWith("visitor/"))).toBe(true);
    const check = await checkVisitorSuccessor(course, revision, successor, "owner", ["Owner Name"]);
    expect(check.problems).toEqual([]);
    expect(check).toMatchObject({ readyQuestions: 2, explainedQuestions: 2, visitorQuestions: 2 });
    await releaseVisitorSuccessor(course, check, "owner", true);
    expect(release.calls).toEqual([{ collection: COLLECTION, revision: SUCCESSOR, contentHash: successor.contentHash, observedReady: 2, observedExplained: 2, rationaleReviewed: true, manifestHash: check.manifestHash, visitorQuestions: 2 }]);
  });

  it("resumes an interrupted release on the revision that already holds the copy", async () => {
    const world = await backend();
    const successor = await prepareVisitorSuccessor(course, "owner");
    coverage.contentHash = successor.contentHash;
    await uploadVisitorSuccessor(successor, "owner", () => {});
    const rows = world.rows.length;
    world.useRevision(SUCCESSOR, successor.contentHash);
    const pending = { ...(course as object), current_revision_id: SUCCESSOR, review_status: "pending" } as never;
    const again = await prepareVisitorSuccessor(pending, "owner");
    expect(again).toMatchObject({ stored: true, contentHash: successor.contentHash, report: { visitors: 2 } });
    expect(await uploadVisitorSuccessor(again, "owner", () => {})).toBe(SUCCESSOR);
    expect(world.rows).toHaveLength(rows); // no second revision, no second upload
    expect(world.bucket.upload).toHaveBeenCalledTimes(2);
    const check = await checkVisitorSuccessor(pending, SUCCESSOR, again, "owner", []);
    expect(check.problems).toEqual([]);
    // A choice that changes the copy is a new revision, not this one.
    expect((await prepareVisitorSuccessor(course, "owner")).stored).toBe(false);
  });

  it("refuses a stored copy that is not the one that was prepared, and never releases it", async () => {
    const world = await backend();
    const successor = await prepareVisitorSuccessor(course, "owner");
    coverage.contentHash = successor.contentHash;
    await uploadVisitorSuccessor(successor, "owner", () => {});
    // Someone replaced the stored bank with one that carries the source text.
    const name = "visitor/banks/lecture/bank.json";
    const row = world.rows.find((entry) => entry.revision_id === SUCCESSOR && entry.path === name)!;
    const bytes = encoder.encode(new TextDecoder().decode(world.storage.get(row.object_path)!).replace('"sourceText":{"rawText":""}', '"sourceText":{"rawText":"FULL TEXT"}'));
    row.sha256 = await digest(bytes); row.byte_size = bytes.length; row.object_path = `${COLLECTION}/${row.sha256}`; world.storage.set(row.object_path, bytes);
    const check = await checkVisitorSuccessor(course, SUCCESSOR, successor, "owner", []);
    expect(check.problems.join(" ")).toMatch(/source-text/);
    await expect(releaseVisitorSuccessor(course, check, "owner", true)).rejects.toThrow(/problems/);
    expect(release.calls).toEqual([]);
    // A different stored revision hash is refused as well.
    coverage.contentHash = "c".repeat(64);
    expect((await checkVisitorSuccessor(course, SUCCESSOR, successor, "owner", [])).problems).toContain("stored-revision-differs");
  });

  it("refuses a copy that cannot pass its audit before anything is written", async () => {
    const world = await backend();
    // The lecture's own title names the owner, which a visitor may never read.
    await expect(prepareVisitorSuccessor(course, "owner", [], ["GOER synthetic set"])).rejects.toThrow(/did not pass its checks \(1\)\. Nothing was saved/);
    expect(world.created.manifest).toBeUndefined();
    expect(world.bucket.upload).not.toHaveBeenCalled();
  });

  it("writes nothing on a backend that cannot release the copy", async () => {
    const world = await backend();
    world.backend.enabled = false;
    await expect(prepareVisitorSuccessor(course, "owner")).rejects.toThrow(/not enabled on this backend/);
    expect(world.created.manifest).toBeUndefined();
    expect(world.bucket.upload).not.toHaveBeenCalled();
  });

  it("stops when the account, the revision or the questions are not what was chosen", async () => {
    await backend();
    operation.userId = "someone-else";
    await expect(prepareVisitorSuccessor(course, "owner")).rejects.toThrow(/account changed/);
    operation.userId = "owner";
    await expect(prepareVisitorSuccessor({ ...(course as object), current_revision_id: "44444444-4444-4444-8444-444444444444" } as never, "owner")).rejects.toThrow(/unavailable/);
    await expect(prepareVisitorSuccessor({ ...(course as object), ready_questions: 9 } as never, "owner")).rejects.toThrow(/unavailable/);
    const broken = await backend();
    const successor = await prepareVisitorSuccessor(course, "owner");
    broken.bucket.download.mockImplementation(async () => ({ data: new Blob(["short"]), error: null }) as never);
    await expect(uploadVisitorSuccessor(successor, "owner", () => {})).rejects.toThrow(/did not reach storage intact/);
    expect(broken.created.finished).toBe(false); // the course keeps its current revision
  });
});
