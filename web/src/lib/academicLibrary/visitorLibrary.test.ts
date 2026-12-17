// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "../question-content/assets";
import { visitorManifestHash } from "./visitorProjection";

const install = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../privateLibrary/install", async (importActual) => ({ ...await importActual<typeof import("../privateLibrary/install")>(), installPrivateLibrary: install.run }));
const account = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock("../account/accountStore", () => ({ useAccount: { getState: () => account } }));
const backend = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../account/supabase", () => ({ loadSupabase: async () => backend.client }));
import { useStore } from "../store";
import * as localVault from "../localVault";
import { installVisitorCourse, listVisitorFiles, readVisitorReference, visitorLibraryReader, visitorPracticeQuestions, VISITOR_REFERENCE_TYPE } from "./visitorLibrary";
import { COURSE_QUIZ_LAUNCH_KEY } from "../course-engine/quizLaunch";
import { inspectCourseLaunch } from "../exam/courseLaunchGuard";
import type { QuestionRecord } from "../questions";

const COLLECTION = "11111111-1111-4111-8111-111111111111";
const REVISION = "22222222-2222-4222-8222-222222222222";
const encoder = new TextEncoder();
const digest = async (bytes: Uint8Array) => (await sha256(bytes)).slice(7);

interface Row { path: string; object_path: string; sha256: string; byte_size: number; mime_type: string }
const contents = new Map<string, Uint8Array>();
async function row(path: string, text: string, mime = "application/json"): Promise<Row> {
  const bytes = encoder.encode(text);
  const hash = await digest(bytes);
  contents.set(`${COLLECTION}/${hash}`, bytes);
  return { path, object_path: `${COLLECTION}/${hash}`, sha256: hash, byte_size: bytes.length, mime_type: mime };
}
function fakeClient(rows: Row[], options: { corrupt?: boolean; pageSize?: number; fail?: boolean } = {}) {
  const rpc = vi.fn(async (_name: string, args: { after_path: string | null }) => {
    if (options.fail) return { data: null, error: { code: "x" } };
    const start = args.after_path ? rows.findIndex((entry) => entry.path === args.after_path) + 1 : 0;
    return { data: rows.slice(start, start + (options.pageSize ?? 500)), error: null };
  });
  const download = vi.fn(async (path: string) => {
    const bytes = contents.get(path);
    return bytes ? { data: new Blob([options.corrupt ? encoder.encode("tampered!!") : bytes as BlobPart]), error: null } : { data: null, error: { message: "nope" } };
  });
  return { rpc, storage: { from: () => ({ download }) }, download };
}
async function makeCourse(rows: Row[]) {
  return { id: COLLECTION, title: "T", module: "GOER", term: "Term 5", current_revision_id: REVISION, ready_questions: 2, template_text: "", visitor_manifest_hash: (await visitorManifestHash(rows, COLLECTION))! };
}

beforeEach(() => { contents.clear(); account.user = null; install.run.mockReset(); useStore.setState({ documents: [], questions: [] }); });
afterEach(() => vi.restoreAllMocks());

describe("the visitor's reader", () => {
  it("lists every released file across pages and binds the list to the released hash", async () => {
    const rows = [await row("visitor/banks/a/bank.json", "{}"), await row("visitor/catalog.json", "{\"sources\":[]}"), await row("visitor/z.json", "{\"a\":1}")].sort((a, b) => (a.path < b.path ? -1 : 1));
    const course = await makeCourse(rows);
    const client = fakeClient(rows, { pageSize: 500 });
    expect((await listVisitorFiles(client as never, course)).map((entry) => entry.path)).toEqual(rows.map((entry) => entry.path));
    // The database pages 500 rows; a full page asks for the next.
    const many = Array.from({ length: 502 }, (_, index) => `visitor/banks/a/assets/f${String(index).padStart(3, "0")}.png`);
    const figures = await Promise.all(many.map((path, index) => row(path, `figure ${index}`, "image/png")));
    const all = [...figures, ...rows].sort((a, b) => (a.path < b.path ? -1 : 1));
    const big = fakeClient(all);
    expect(await listVisitorFiles(big as never, await makeCourse(all))).toHaveLength(all.length);
    expect(big.rpc).toHaveBeenCalledTimes(2);
  });

  it("refuses a list that is changed, incomplete, foreign or malformed", async () => {
    const rows = [await row("visitor/catalog.json", "{}"), await row("visitor/banks/a/bank.json", "{}")].sort((a, b) => (a.path < b.path ? -1 : 1));
    const course = await makeCourse(rows);
    const refuses = (bad: Row[], reason: RegExp) => expect(listVisitorFiles(fakeClient(bad) as never, course)).rejects.toThrow(reason);
    await refuses(rows.slice(1), /changed while it was being opened/); // a missing file, and no catalog
    await refuses([...rows, await row("visitor/extra.json", "x")], /changed/);
    await refuses([{ ...rows[0], path: "banks/a/bank.json" }], /file list is invalid/); // an account path
    await refuses([{ ...rows[0], object_path: `other/${rows[0].sha256}` }], /file list is invalid/);
    await refuses([{ ...rows[0], mime_type: "application/pdf" }], /file list is invalid/);
    await refuses([rows[0], rows[0]], /file list is invalid/);
    await refuses([{ ...rows[0], byte_size: 60 * 1024 * 1024 }], /file list is invalid/);
    await expect(listVisitorFiles(fakeClient(rows, { fail: true }) as never, course)).rejects.toThrow(/could not be listed/);
  });

  it("downloads by logical path, checks every byte, and reads nothing outside the copy", async () => {
    const rows = [await row("visitor/catalog.json", "{\"ok\":1}"), await row("visitor/banks/a/bank.json", "{\"b\":1}")].sort((a, b) => (a.path < b.path ? -1 : 1));
    const course = await makeCourse(rows);
    const client = fakeClient(rows);
    const read = await visitorLibraryReader(client as never, course);
    expect(new TextDecoder().decode(await read("banks/a/bank.json"))).toBe("{\"b\":1}");
    await expect(read("originals/secret.pdf")).rejects.toThrow(/missing from this release/);
    await expect(read("../catalog.json")).rejects.toThrow();
    const tampered = await visitorLibraryReader(fakeClient(rows, { corrupt: true }) as never, course);
    await expect(tampered("catalog.json")).rejects.toThrow(/integrity check/);
  });
});

describe("a visitor copy as the launch reads it", () => {
  const question = (id: string, patch: Partial<QuestionRecord> = {}): QuestionRecord => ({
    id, source: "manual", stem: "An invented stem", options: [{ key: "A", text: "x" }, { key: "B", text: "y" }], correctKey: "A",
    status: "unseen", tags: [], attempts: [], createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", ...patch,
  });
  const launchReads = (questions: QuestionRecord[], questionIds: string[]) => {
    sessionStorage.setItem(COURSE_QUIZ_LAUNCH_KEY, JSON.stringify({ module: "GOER", term: "Term 5", questionIds, setIds: [] }));
    try { return inspectCourseLaunch(questions); } finally { sessionStorage.removeItem(COURSE_QUIZ_LAUNCH_KEY); }
  };

  it("holds exactly the questions the launch would refuse, and starts the rest", () => {
    const cases: Array<[string, QuestionRecord[], string[], string[]]> = [
      // [case, questions on this device, receipt question IDs, held]
      ["every question ready", [question("q1"), question("q2")], ["q1", "q2"], []],
      ["the receipt names a question twice", [question("q1"), question("q2")], ["q1", "q1", "q2"], []],
      ["this device has a question twice", [question("q1"), question("q1"), question("q2")], ["q1", "q2"], ["q1"]],
      ["its answer was marked wrong", [question("q1", { needsReview: true }), question("q2")], ["q1", "q2"], ["q1"]],
      ["its key is not a choice", [question("q1", { correctKey: "C" }), question("q2")], ["q1", "q2"], ["q1"]],
      ["two choices share a letter", [question("q1", { options: [{ key: "A", text: "x" }, { key: "A", text: "y" }] }), question("q2")], ["q1", "q2"], ["q1"]],
      ["its reading was never reviewed", [question("q1", { extraction: { reviewed: false } as QuestionRecord["extraction"] }), question("q2")], ["q1", "q2"], ["q1"]],
      ["its stem picture is not on this device", [question("q1", { content: { assets: [{ id: "pic", role: "stem" }] } as unknown as QuestionRecord["content"], attachments: [] }), question("q2")], ["q1", "q2"], ["q1"]],
      ["every question held", [question("q1", { needsReview: true }), question("q2", { correctKey: "C" })], ["q1", "q2"], ["q1", "q2"]],
    ];
    for (const [name, questions, questionIds, held] of cases) {
      const before = structuredClone(questions);
      const practice = visitorPracticeQuestions(questions, { questionIds });
      expect(practice.ids, name).toEqual([...new Set(questionIds)]);
      expect(practice.ids.filter((id) => !practice.ready.has(id)), name).toEqual(held);
      // The launch reads the whole receipt exactly so: ready only when nothing is held, otherwise it names the held ones.
      const whole = launchReads(questions, practice.ids);
      expect(whole.state, name).toBe(held.length ? "pending" : "ready");
      if (whole.state === "pending") expect(whole.reviewIds, name).toEqual(held);
      // What the visitor page offers always starts.
      const offered = practice.ids.filter((id) => practice.ready.has(id));
      if (offered.length) expect(launchReads(questions, offered).state, name).toBe("ready");
      expect(questions, name).toEqual(before);
    }
  });
});

describe("installing a visitor course", () => {
  it("downloads without an account, writes a receipt, and finds it again only while every question is here", async () => {
    const rows = [await row("visitor/catalog.json", "{}"), await row("visitor/banks/a/bank.json", "{}")].sort((a, b) => (a.path < b.path ? -1 : 1));
    const course = await makeCourse(rows);
    backend.client = fakeClient(rows);
    vi.spyOn(localVault, "flushLocalVaultWrites").mockResolvedValue();
    vi.spyOn(localVault, "assertVaultWritesSince").mockImplementation(() => undefined);
    install.run.mockImplementation(async (read: (path: string) => Promise<Uint8Array>, _progress: unknown, scope: { key: string }, options: { cacheOriginals: boolean }) => {
      expect(scope.key).toBe(`visitor:${REVISION}`);
      expect(options).toEqual({ cacheOriginals: false });
      await read("catalog.json");
      return { status: "complete", warnings: [], templateIds: [], documentIds: ["d1"], questionIds: ["q1", "q2"], setIds: ["s1"] };
    });
    const reference = await installVisitorCourse(course, () => {});
    expect(reference).toMatchObject({ revisionId: REVISION, questionIds: ["q1", "q2"], setIds: ["s1"] });
    const stored = useStore.getState().documents.find((document) => document.fileType === VISITOR_REFERENCE_TYPE)!;
    expect(stored.id).toBe(`academic-visitor-${REVISION}`);
    const read = (questions: Array<{ id: string }>) => readVisitorReference({ documents: useStore.getState().documents, questions: questions as never }, course);
    expect(read([{ id: "q1" }, { id: "q2" }])).toMatchObject({ questionIds: ["q1", "q2"] });
    expect(read([{ id: "q1" }])).toBeUndefined();
    expect(readVisitorReference({ documents: useStore.getState().documents, questions: [{ id: "q1" }, { id: "q2" }] as never }, { ...course, visitor_manifest_hash: "0".repeat(64) })).toBeUndefined();
  });

  it("never mixes with an account, a partial download or a signed-in learner", async () => {
    const rows = [await row("visitor/catalog.json", "{}")];
    const course = await makeCourse(rows);
    backend.client = fakeClient(rows);
    account.user = { id: "u" };
    await expect(installVisitorCourse(course, () => {})).rejects.toThrow(/signed in/);
    account.user = null;
    await expect(installVisitorCourse({ ...course, visitor_manifest_hash: undefined }, () => {})).rejects.toThrow(/no practice questions/);
    install.run.mockResolvedValue({ status: "partial", warnings: ["figure 3 failed"], templateIds: [], documentIds: [], questionIds: [], setIds: [] });
    await expect(installVisitorCourse(course, () => {})).rejects.toThrow(/incomplete.*figure 3/);
    expect(useStore.getState().documents).toHaveLength(0);
    // Signing in during the download belongs to another workspace.
    install.run.mockImplementation(async (read: (path: string) => Promise<Uint8Array>) => { account.user = { id: "u" }; await read("catalog.json"); return { status: "complete", warnings: [], templateIds: [], documentIds: [], questionIds: ["q"], setIds: [] }; });
    await expect(installVisitorCourse(course, () => {})).rejects.toThrow(/signed in while/);
    expect(useStore.getState().documents).toHaveLength(0);
  });
});
