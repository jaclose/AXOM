import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "../question-content/assets";
import { bank } from "./publicationFixture.testing";

// A question is offered to visitors only if the copy, judged on its own, still runs.
// The assessor is made to disagree about one projected question on purpose.
// The second assessment of a run judges the finished copy; the first judges the account bank.
const disagree = vi.hoisted(() => ({ about: "", calls: 0 }));
vi.mock("../question-content/assessBank", async (importActual) => {
  const actual = await importActual<typeof import("../question-content/assessBank")>();
  return { ...actual, assessBank: (...args: Parameters<typeof actual.assessBank>) => {
    const result = actual.assessBank(...args);
    disagree.calls += 1;
    if (disagree.about && disagree.calls === 2) result.verdicts.set(disagree.about, { ...result.verdicts.get(disagree.about)!, readiness: "needs-review" });
    return result;
  } };
});
const { projectVisitorCopy } = await import("./visitorProjection");

const SHA = "a".repeat(64);
afterEach(() => { disagree.about = ""; disagree.calls = 0; });

async function account(ids: string[]) {
  const seed = bank("lecture", "GOER", 5, SHA, ids.length);
  const questions = seed.pkg.questions.map((question, index) => ({ ...question, id: ids[index] }));
  const encoder = new TextEncoder();
  const make = async (path: string, value: unknown) => {
    const bytes = encoder.encode(JSON.stringify(value));
    return { path, bytes, sha256: (await sha256(bytes)).slice(7), byte_size: bytes.length, mime_type: "application/json" };
  };
  return [
    await make("catalog.json", { format: "axom-private-library", schemaVersion: 1, id: "synthetic", version: "v1", templates: [],
      sources: [{ id: "s", name: "Lecture.pdf", sourcePath: "Lecture.pdf", checksum: SHA, status: "prepared", reason: "Prepared for review", bankFile: "banks/lecture/bank.json", ready: ids.length, review: 0 }] }),
    await make("banks/lecture/bank.json", { pkg: { ...seed.pkg, questions }, issues: [], sourceText: { rawText: "" }, sourceBytes: 1, notes: [] }),
  ];
}

describe("a visitor question must still run as a copy", () => {
  it("leaves out a question whose copy the assessor no longer calls ready", async () => {
    const files = await account(["kept", "broken"]);
    expect((await projectVisitorCopy(files)).report).toMatchObject({ ready: 2, visitors: 2 });
    disagree.about = "broken";
    disagree.calls = 0;
    const copy = await projectVisitorCopy(files);
    expect(copy.report).toMatchObject({ ready: 2, visitors: 1, signedIn: 1 });
    expect(copy.report.sources[0].kept).toEqual({ "projection-not-ready": 1 });
    expect(new TextDecoder().decode(copy.files.find((file) => file.path.endsWith("bank.json"))!.bytes)).not.toContain('"broken"');
  });
});
