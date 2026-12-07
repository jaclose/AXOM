import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcademicCourse } from "./client";

const log: string[] = [];
const api = vi.hoisted(() => ({ state: vi.fn(), offer: vi.fn(), explain: vi.fn(), prepare: vi.fn(), upload: vi.fn(), check: vi.fn(), release: vi.fn() }));
vi.mock("./publicCatalog", () => ({ publicOfferState: api.state, offerCoursePublicly: api.offer }));
vi.mock("./explanationReview", () => ({ inspectStoredRevisionExplanations: api.explain }));
vi.mock("./visitorSuccessor", () => ({ prepareVisitorSuccessor: api.prepare, uploadVisitorSuccessor: api.upload, checkVisitorSuccessor: api.check, releaseVisitorSuccessor: api.release }));
import { checkVisitorBatch, releaseVisitorBatch, visitorCandidates, type VisitorBatchOptions } from "./visitorBatch";

const course = (id: string, patch: Partial<AcademicCourse> = {}): AcademicCourse => ({ id, title: id, module: id.toUpperCase(), term: "Term 5", visibility: "shared",
  review_status: "approved", current_revision_id: `rev-${id}`, owned: true, ready_questions: 3, review_questions: 0, ...patch });
const options = (): VisitorBatchOptions & { abort: AbortController; messages: string[] } => {
  const abort = new AbortController(); const messages: string[] = [];
  return { assertCurrent: () => {}, signal: abort.signal, onProgress: (message) => { messages.push(message); }, abort, messages };
};

beforeEach(() => {
  log.length = 0;
  for (const fn of Object.values(api)) fn.mockReset();
  api.state.mockResolvedValue("not-offered");
  api.explain.mockResolvedValue({ missingExplanations: 0 });
  api.prepare.mockImplementation(async (target: AcademicCourse) => ({ course: target, stored: false, report: { visitors: 2, signedIn: 1 } }));
  api.offer.mockImplementation(async (target: AcademicCourse) => { log.push(`offer ${target.id}`); });
  api.upload.mockImplementation(async (successor: { course: AcademicCourse }) => { log.push(`save ${successor.course.id}`); return `next-${successor.course.id}`; });
  api.check.mockImplementation(async (target: AcademicCourse, revision: string) => { log.push(`check ${target.id}`); return { revision, visitorQuestions: 2, problems: [] }; });
  api.release.mockImplementation(async (target: AcademicCourse) => { log.push(`release ${target.id}`); });
});

describe("checking many courses before a visitor release", () => {
  it("covers shared courses that are approved, or pending with questions", () => {
    const all = [course("a"), course("b", { visibility: "private" }), course("c", { review_status: "rejected" }), course("d", { review_status: "pending" }),
      course("e", { review_status: "pending", ready_questions: 0 }), course("f", { ready_questions: 0 }), course("g", { visibility: "group" })];
    expect(visitorCandidates(all).map((entry) => entry.id)).toEqual(["a", "d", "f"]);
  });

  it("prepares each copy without writing, skips what is already offered and explains what cannot be released", async () => {
    api.state.mockImplementation(async (id: string) => (id === "offered" ? "offered" : id === "odd" ? "unavailable" : "not-offered"));
    api.explain.mockImplementation(async (id: string) => ({ missingExplanations: id === "bare" ? 2 : 0 }));
    api.prepare.mockImplementation(async (target: AcademicCourse) => { if (target.id === "broken") throw new Error("Nothing was saved."); return { course: target, stored: false, report: { visitors: 2, signedIn: 1 } }; });
    const batch = await checkVisitorBatch(["good", "offered", "plan", "bare", "broken", "odd"].map((id) => course(id, id === "plan" ? { ready_questions: 0 } : {})), "owner", ["Owner"], options());
    expect(batch).toMatchObject({ enabled: true, offered: 1 });
    expect(batch.entries.map((entry) => [entry.course.id, entry.reason ?? (entry.successor ? "copy" : "plan")])).toEqual([
      ["good", "copy"], ["plan", "plan"], ["bare", "2 ready questions have no explanation."], ["broken", "Nothing was saved."], ["odd", "Its visitor state could not be read. Check again."]]);
    expect(api.prepare).toHaveBeenCalledWith(expect.objectContaining({ id: "good" }), "owner", [], ["Owner"]);
    expect(log).toEqual([]); // nothing was written
  });

  it("offers nothing on a backend without the visitor catalog, and stops when asked", async () => {
    api.state.mockResolvedValue("unavailable");
    expect(await checkVisitorBatch([course("a"), course("b")], "owner", [], options())).toEqual({ enabled: false, offered: 0, entries: [] });
    api.state.mockResolvedValue("not-offered");
    const stopped = options(); stopped.abort.abort();
    expect((await checkVisitorBatch([course("a")], "owner", [], stopped)).entries).toEqual([]);
  });
});

describe("releasing many courses with one decision", () => {
  const entries = (...ids: string[]) => ids.map((id) => ({ course: course(id), successor: { course: course(id), stored: false, report: { visitors: 2, signedIn: 0 } } as never }));

  it("saves, checks and releases each course back to back, and offers a plan-only course directly", async () => {
    const outcomes = await releaseVisitorBatch([...entries("a", "b"), { course: course("plan", { ready_questions: 0 }) }], "owner", true, ["Owner"], options());
    expect(log).toEqual(["save a", "check a", "release a", "save b", "check b", "release b", "offer plan"]);
    expect(outcomes.map((outcome) => [outcome.collectionId, outcome.released, outcome.visitors])).toEqual([["a", true, 2], ["b", true, 2], ["plan", true, 0]]);
    expect(api.release).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), expect.objectContaining({ revision: "next-a" }), "owner", true);
    expect(api.check).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), "next-a", expect.anything(), "owner", ["Owner"]);
  });

  it("continues past a failure, says when a course is hidden, and never touches a refused course", async () => {
    api.upload.mockImplementation(async (successor: { course: AcademicCourse }) => { if (successor.course.id === "a") throw new Error("Could not be registered."); log.push(`save ${successor.course.id}`); return "x"; });
    api.release.mockImplementation(async (target: AcademicCourse) => { if (target.id === "b") throw new Error("The course changed."); log.push(`release ${target.id}`); });
    const outcomes = await releaseVisitorBatch([...entries("a", "b"), { ...entries("held")[0], reason: "No explanation." }, ...entries("c")], "owner", true, [], options());
    expect(outcomes.map((outcome) => [outcome.collectionId, outcome.released])).toEqual([["a", false], ["b", false], ["c", true]]);
    expect(outcomes[0].error).toBe("Could not be registered."); // nothing was saved, nothing is hidden
    expect(outcomes[1].error).toMatch(/cannot see this course until you finish/);
    expect(log).not.toContain("save held");
  });

  it("stops only between courses, and a resumed copy is never called hidden", async () => {
    const control = options();
    api.release.mockImplementation(async (target: AcademicCourse) => { log.push(`release ${target.id}`); control.abort.abort(); });
    expect((await releaseVisitorBatch(entries("a", "b"), "owner", true, [], control)).map((outcome) => outcome.collectionId)).toEqual(["a"]);
    expect(log).toEqual(["save a", "check a", "release a"]);
    api.release.mockRejectedValue(new Error("Offline."));
    const stored = [{ course: course("a"), successor: { course: course("a"), stored: true, report: { visitors: 2, signedIn: 0 } } as never }];
    expect((await releaseVisitorBatch(stored, "owner", true, [], options()))[0].error).toBe("Offline.");
  });
});
