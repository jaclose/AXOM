import { describe, expect, it } from "vitest";
import { sha256 } from "../question-content/assets";
import type { PackageQuestion } from "../question-content/package";
import type { PrivateLibraryCatalog } from "../privateLibrary/types";
import { bank } from "./publicationFixture.testing";
import { auditVisitorCopy, projectVisitorCopy, visitorManifestHash, visitorQuestion, type AcademicFile, type VisitorCopy } from "./visitorProjection";

// The visitor copy is derived from an account package and proved safe by an
// independent audit. Every question, name and file here is invented.

const encoder = new TextEncoder();
const digest = async (bytes: Uint8Array) => (await sha256(bytes)).slice(7);
const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value));
async function file(path: string, bytes: Uint8Array, mime: string): Promise<AcademicFile> {
  return { path, bytes, sha256: await digest(bytes), byte_size: bytes.length, mime_type: mime };
}
const hex = (letter: string) => letter.repeat(64);

type Question = PackageQuestion;
interface SourceSpec { id: string; name: string; module?: string; sourceSha: string; questions: Question[]; bankId: string; filename?: string; manifest?: Partial<ReturnType<typeof bank>["pkg"]["manifest"]> }

const baseQuestion = (id: string, sourceSha: string, overrides: Partial<Question> = {}): Question => ({
  ...bank("seed", "GOER", 5, sourceSha, 1).pkg.questions[0],
  id, source: { filename: "seed.pdf", questionNumber: 1 },
  stem: [{ type: "text", text: `A synthetic stem about ${id} long enough to compare reliably across files.` }],
  ...overrides,
});

async function buildAccount(specs: readonly SourceSpec[], figures: ReadonlyArray<[string, Uint8Array, string]> = []): Promise<AcademicFile[]> {
  const files: AcademicFile[] = [];
  const sources: PrivateLibraryCatalog["sources"] = [];
  for (const spec of specs) {
    const base = bank(spec.bankId, "GOER", 5, spec.sourceSha, 0);
    // Distinct numbers: two questions with one number in a set are sent to review, not scored.
    const questions = spec.questions.map((question, index) => ({ ...question, source: { ...question.source, questionNumber: index + 1 } }));
    const pkg = { manifest: { ...base.pkg.manifest, ...(spec.manifest ?? {}), source: { ...base.pkg.manifest.source, filename: spec.filename ?? `${spec.bankId}.pdf`, ...(spec.manifest?.source ?? {}) } }, questions };
    const ready = spec.questions.filter((question) => question.correctAnswer).length;
    const bytes = jsonBytes({ pkg, issues: [], sourceText: { rawText: "FULL EXTRACTED SOURCE TEXT with private wording", pageTexts: ["page one text"] }, sourceBytes: 36, notes: [] });
    files.push(await file(`banks/${spec.bankId}/bank.json`, bytes, "application/json"));
    sources.push({ id: spec.id, name: spec.name, sourcePath: spec.name, checksum: spec.sourceSha, ...(spec.module ? { module: spec.module } : {}),
      status: "prepared", reason: "Prepared for review", bankFile: `banks/${spec.bankId}/bank.json`, originalFile: `originals/${spec.bankId}.pdf`, ready, review: 0 });
    files.push(await file(`originals/${spec.bankId}.pdf`, encoder.encode(`%PDF original ${spec.bankId}`), "application/pdf"));
  }
  for (const [path, bytes, mime] of figures) files.push(await file(path, bytes, mime));
  const catalog: PrivateLibraryCatalog = { format: "axom-private-library", schemaVersion: 1, id: "synthetic", version: "v1", preparerVersion: 3, templates: [], sources };
  files.unshift(await file("catalog.json", jsonBytes(catalog), "application/json"));
  return files;
}

const asset = (overrides: Partial<Question["assets"][number]> & { id: string; filename: string; role: Question["assets"][number]["role"]; questionId: string }) =>
  ({ mimeType: "image/png", ...overrides });
const PNG = encoder.encode("fake png bytes");
const SHA_A = hex("a"), SHA_B = hex("b"), SHA_C = hex("c");

const ready = baseQuestion("ready-plain", SHA_A);
const cited = baseQuestion("cites-first-aid", SHA_A, { explanation: [{ type: "text", text: "As First Aid lists, the key step is X." }] });
const shared = baseQuestion("signed-in-only", SHA_A, { axom: { share: "signed-in" } });
const taught = baseQuestion("taught", SHA_A, { teaching: {
  version: 1, answerLabel: "A", concept: "Mechanism", whyCorrect: "Because X.", mechanism: "X leads to Y.", highYieldRule: "X before Y.",
  distractors: [{ label: "B", option: "Second", explanation: "Not Y." }], sourceReferences: [{ sourceId: "lecture-9", pdfPages: [3], purpose: "stem" }],
  factCheck: { status: "SOURCE_CHECKED", checkedBy: "A Reviewer", checkedOn: "2026-11-30", humanReviewerApproved: true, answerChanged: false,
    limitations: ["curator note"], answerKeyEvidence: { sourceId: "lecture-9", pdfPage: 4, method: "printed" }, supportingExcerpts: [{ sourceId: "lecture-9", pdfPage: 4, excerpt: "private excerpt text" }] },
} });
const axomTagged = baseQuestion("tagged", SHA_A, { axom: { share: "visitors", origin: "imcq", alsoIn: ["Blue slides set 4"], system: "renal", yield: "high", keywords: ["nephron"] } });
const withFigures = baseQuestion("figures", SHA_A, {
  stem: [{ type: "text", text: "A stem with its own figure that is long enough." }, { type: "image", assetId: "f1" }],
  explanation: [{ type: "text", text: "Because of the marked structure." }, { type: "image", assetId: "page" }],
  assets: [asset({ id: "f1", filename: "stem.png", role: "stem", questionId: "figures" }),
    asset({ id: "reveal", filename: "reveal.png", role: "answer_reveal", questionId: "figures", sourceFile: "lecture.pdf", sourcePage: 2 }),
    asset({ id: "page", filename: "page.png", role: "source_page", questionId: "figures" })],
});
const needsPage = baseQuestion("needs-page", SHA_A, {
  stem: [{ type: "text", text: "A stem that needs the original page figure." }, { type: "image", assetId: "pg" }],
  assets: [asset({ id: "pg", filename: "whole.png", role: "source_page", questionId: "needs-page" })],
});
const amboss = baseQuestion("amboss-figure", SHA_A, { assets: [asset({ id: "x", filename: "x.png", role: "stem", questionId: "amboss-figure", sourceFile: "AMBOSS question.pdf" })],
  stem: [{ type: "text", text: "A stem that has an external figure somewhere." }, { type: "image", assetId: "x" }] });
const annotated = baseQuestion("annotated", SHA_A, {
  flags: [{ type: "student_source", message: "seen in the folder of a named student" }],
  provenance: { method: "pdf-import", tool: "parser 2.3", createdAt: "2026-11-01", notes: "found under a private path", sourceChecksum: `sha256:${SHA_A}` },
});
const held = { ...baseQuestion("held-without-key", SHA_A), correctAnswer: undefined, stem: [{ type: "text" as const, text: "A held stem that must never be legible anywhere in a visitor copy." }] };

const FIGURES: Array<[string, Uint8Array, string]> = [
  ["banks/lecture/assets/stem.png", PNG, "image/png"], ["banks/lecture/assets/reveal.png", encoder.encode("reveal"), "image/png"],
  ["banks/lecture/assets/page.png", encoder.encode("page"), "image/png"], ["banks/lecture/assets/whole.png", encoder.encode("whole"), "image/png"],
  ["banks/lecture/assets/x.png", encoder.encode("x"), "image/png"],
];
const ALL = [ready, cited, shared, taught, axomTagged, withFigures, needsPage, amboss, annotated, held];

const standardAccount = () => buildAccount([
  { id: "source-lecture", name: "Lecture.pdf", sourceSha: SHA_A, bankId: "lecture", questions: ALL },
  { id: "source-private", name: "UWorld Block 4.pdf", sourceSha: SHA_B, bankId: "uworld", questions: [baseQuestion("uworld-question", SHA_B, { source: { filename: "UWorld.pdf" } })] },
  { id: "source-owner", name: "Owner notes.pdf", sourceSha: SHA_C, bankId: "notes", questions: [baseQuestion("owner-kept", SHA_C)] },
], FIGURES);

const bankOf = (copy: VisitorCopy, name: string) => copy.files.find((entry) => entry.path === `visitor/banks/${name}/bank.json`);
const parse = (entry: AcademicFile) => JSON.parse(new TextDecoder().decode(entry.bytes)) as Record<string, unknown>;
const visibleText = (copy: VisitorCopy) => copy.files.filter((entry) => entry.mime_type === "application/json").map((entry) => new TextDecoder().decode(entry.bytes)).join("\n");

describe("projectVisitorCopy", () => {
  it("keeps exactly the ready, visitor-scope questions and says why the rest stays with signed-in learners", async () => {
    const copy = await projectVisitorCopy(await standardAccount(), { excludedSources: ["source-owner"] });
    const questions = (parse(bankOf(copy, "lecture")!).pkg as { questions: Question[] }).questions.map((question) => question.id);
    expect(questions.sort()).toEqual(["annotated", "figures", "ready-plain", "tagged", "taught"]);
    const report = copy.report.sources.find((source) => source.sourceId === "source-lecture")!;
    expect(report).toMatchObject({ ready: 9, visitors: 5 });
    expect(report.kept).toEqual({ "mention:first-aid": 1, "share:signed-in": 1, "source-page-figure": 1, "origin:amboss": 1 });
    expect(copy.report.sources.find((source) => source.sourceId === "source-private")).toMatchObject({ ready: 1, visitors: 0, kept: { "origin:uworld": 1 } });
    expect(copy.report.sources.find((source) => source.sourceId === "source-owner")).toMatchObject({ ready: 1, visitors: 0, kept: { "owner-excluded": 1 } });
    expect(copy.report).toMatchObject({ ready: 11, visitors: 5, signedIn: 6 });
  });

  it("lists only visitor sources, names no private origin, count or original", async () => {
    const copy = await projectVisitorCopy(await standardAccount(), { excludedSources: ["source-owner"] });
    const catalog = parse(copy.files.find((entry) => entry.path === "visitor/catalog.json")!) as unknown as PrivateLibraryCatalog & { visitorProjection: { policy: string } };
    expect(catalog.id).toBe("synthetic-visitors");
    expect(catalog.sources.map((source) => source.id)).toEqual(["source-lecture"]);
    expect(catalog.sources[0]).toMatchObject({ ready: 5, review: 0, checksum: SHA_A, status: "prepared" });
    expect(catalog.sources[0]).not.toHaveProperty("originalFile");
    expect(catalog.templates).toEqual([]);
    const text = visibleText(copy);
    for (const forbidden of ["uworld", "UWorld", "Owner notes", "source-private", SHA_B, SHA_C, "FULL EXTRACTED", "private wording", "page one text", "curator note", "private excerpt",
      "A Reviewer", "named student", "private path", "parser 2.3", "student_source", "held stem", "held-without-key", "signed-in-only", "cites-first-aid", "needs-page", "amboss", "originals/"]) {
      expect(text.toLowerCase(), forbidden).not.toContain(forbidden.toLowerCase());
    }
  });

  it("strips what visitors must not see and changes nothing else", async () => {
    const copy = await projectVisitorCopy(await standardAccount());
    const questions = new Map(((parse(bankOf(copy, "lecture")!).pkg as { questions: Question[] }).questions).map((question) => [question.id, question]));
    const visitorTaught = questions.get("taught")!;
    expect(visitorTaught.teaching).toEqual({ version: 1, answerLabel: "A", concept: "Mechanism", whyCorrect: "Because X.", mechanism: "X leads to Y.", highYieldRule: "X before Y.",
      distractors: taught.teaching!.distractors, sourceReferences: [], factCheck: { status: "SOURCE_CHECKED", humanReviewerApproved: true, answerChanged: false, limitations: [] } });
    expect(questions.get("tagged")!.axom).toEqual({ system: "renal", yield: "high", keywords: ["nephron"] });
    expect(questions.get("annotated")!.flags).toBeUndefined();
    expect(questions.get("annotated")!.provenance).toEqual({ method: "pdf-import", sourceChecksum: `sha256:${SHA_A}` });
    const figures = questions.get("figures")!;
    expect(figures.assets.map((entry) => entry.id)).toEqual(["f1", "reveal"]);
    expect(figures.explanation).toEqual([{ type: "text", text: "Because of the marked structure." }]);
    expect(figures.correctAnswer).toEqual(withFigures.correctAnswer);
    expect(figures.stem).toEqual(withFigures.stem);
    // The answer, choices and stems are the account's own objects' values.
    expect(visitorTaught.choices).toEqual(taught.choices);
    expect(visitorTaught.correctAnswer).toEqual(taught.correctAnswer);
    // Figures of kept questions only, byte-identical.
    expect(copy.files.filter((entry) => entry.mime_type === "image/png").map((entry) => entry.path).sort()).toEqual(["visitor/banks/lecture/assets/reveal.png", "visitor/banks/lecture/assets/stem.png"]);
    expect(copy.files.find((entry) => entry.path.endsWith("stem.png"))!.sha256).toBe(await digest(PNG));
    // The projection is deterministic.
    const again = await projectVisitorCopy(await standardAccount());
    expect(again.files.map((entry) => [entry.path, entry.sha256])).toEqual(copy.files.map((entry) => [entry.path, entry.sha256]));
  });

  it("drops a question that needs a source page, and one whose own copy would not run", () => {
    expect(visitorQuestion(needsPage)).toBeUndefined();
    const projected = visitorQuestion(withFigures)!;
    expect(projected.assets).toHaveLength(2);
    expect(projected.provenance).toEqual({ method: "authored", sourceChecksum: `sha256:${SHA_A}` });
    expect(projected.flags).toBeUndefined();
    // The input question is untouched.
    expect(withFigures.assets).toHaveLength(3);
    expect(taught.teaching!.factCheck.checkedBy).toBe("A Reviewer");
  });

  it("emits a plan-only copy as an empty catalog, and nothing at all without ready questions", async () => {
    const privateOnly = await buildAccount([{ id: "source-private", name: "UWorld Block 4.pdf", sourceSha: SHA_B, bankId: "uworld", questions: [baseQuestion("uworld-question", SHA_B, { source: { filename: "UWorld.pdf" } })] }]);
    const copy = await projectVisitorCopy(privateOnly);
    expect(copy.files.map((entry) => entry.path)).toEqual(["visitor/catalog.json"]);
    expect((parse(copy.files[0]).sources as unknown[]).length).toBe(0);
    expect(copy.report).toMatchObject({ ready: 1, visitors: 0 });
    expect(JSON.stringify(parse(copy.files[0]))).not.toMatch(/uworld/i);
    const noQuestions = await buildAccount([{ id: "s", name: "Empty.pdf", sourceSha: SHA_A, bankId: "empty", questions: [held as Question] }]);
    expect((await projectVisitorCopy(noQuestions)).files).toEqual([]);
  });

  it("refuses a package whose question bank is missing", async () => {
    const files = (await standardAccount()).filter((entry) => entry.path !== "banks/lecture/bank.json");
    await expect(projectVisitorCopy(files)).rejects.toThrow(/missing a question bank/);
    await expect(projectVisitorCopy([])).rejects.toThrow(/no catalog/);
  });
});

describe("visitorManifestHash", () => {
  it("covers exactly the visitor rows in byte order", async () => {
    const copy = await projectVisitorCopy(await standardAccount());
    const collection = "11111111-1111-4111-8111-111111111111";
    const hash = await visitorManifestHash([...copy.files].reverse(), collection);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(await visitorManifestHash([...(await standardAccount()), ...copy.files], collection)).toBe(hash);
    expect(await visitorManifestHash(await standardAccount(), collection)).toBeUndefined();
    const changed = copy.files.map((entry, index) => (index ? entry : { ...entry, byte_size: entry.byte_size + 1 }));
    expect(await visitorManifestHash(changed, collection)).not.toBe(hash);
    expect(await visitorManifestHash(copy.files, "22222222-2222-4222-8222-222222222222")).not.toBe(hash);
  });
});

describe("auditVisitorCopy", () => {
  async function audited(mutate?: (files: AcademicFile[], copy: VisitorCopy) => Promise<AcademicFile[]> | AcademicFile[], options: { forbidden?: string[]; excludedSources?: string[] } = {}) {
    const account = await standardAccount();
    const copy = await projectVisitorCopy(account, { excludedSources: options.excludedSources });
    const visitorFiles = mutate ? await mutate(copy.files, copy) : copy.files;
    return auditVisitorCopy({ accountFiles: account, visitorFiles, excludedSources: options.excludedSources ?? [], forbidden: options.forbidden ?? [] });
  }
  /** Rewrites one JSON file of the copy, keeping its path and refreshing its digest. */
  const patch = (path: string, change: (value: Record<string, unknown>) => void) => async (files: AcademicFile[]) =>
    Promise.all(files.map(async (entry) => {
      if (entry.path !== path) return entry;
      const value = parse(entry);
      change(value);
      const bytes = jsonBytes(value);
      return { ...entry, bytes, sha256: await digest(bytes), byte_size: bytes.length };
    }));
  const BANK = "visitor/banks/lecture/bank.json";
  const CATALOG = "visitor/catalog.json";
  const questionsOf = (value: Record<string, unknown>) => (value.pkg as { questions: Question[] }).questions;

  it("accepts the copy it was designed to accept", async () => {
    expect(await audited()).toEqual([]);
    expect(await audited(undefined, { excludedSources: ["source-owner"] })).toEqual([]);
    expect(await audited(undefined, { forbidden: ["learner-xyz", "JD", "x"] })).toEqual([]);
  });

  it("accepts an origin-only tag after removing its private facets", async () => {
    const account = await buildAccount([{ id: "s", name: "Lecture.pdf", sourceSha: SHA_A, bankId: "lecture",
      questions: [baseQuestion("origin-only", SHA_A, { axom: { origin: "imcq", share: "visitors" } })] }]);
    const copy = await projectVisitorCopy(account);
    expect(copy.report.visitors).toBe(1);
    expect(await auditVisitorCopy({ accountFiles: account, visitorFiles: copy.files })).toEqual([]);
    expect((parse(bankOf(copy, "lecture")!).pkg as { questions: Question[] }).questions[0]).not.toHaveProperty("axom");
  });

  it.each(["package", "source text", "bank marker", "catalog marker", "catalog version", "source reason"])(
    "rejects an unvalidated payload in %s even with a refreshed file hash", async (target) => {
      const path = target.startsWith("catalog") || target === "source reason" ? CATALOG : BANK;
      const problems = await audited(patch(path, (value) => {
        const hidden = "Private source excerpt not approved for visitor publication";
        if (target === "package") (value.pkg as Record<string, unknown>).privateNotes = hidden;
        else if (target === "source text") (value.sourceText as Record<string, unknown>).privateNotes = hidden;
        else if (target.endsWith("marker")) (value.visitorProjection as Record<string, unknown>).privateNotes = hidden;
        else if (target === "catalog version") value.version = hidden;
        else (value.sources as Array<Record<string, unknown>>)[0].reason = hidden;
      }));
      expect(problems.length).toBeGreaterThan(0);
    },
  );

  it("detects held wording and owner identity after JSON escape decoding", async () => {
    const wording = 'A held clinical stem with "quoted wording"\nand another line that must stay private.';
    const identity = 'Owner "Quoted" Name';
    const account = await buildAccount([{ id: "s", name: "Lecture.pdf", sourceSha: SHA_A, bankId: "lecture", questions: [
      baseQuestion("exposed", SHA_A, { explanation: [{ type: "text", text: `${wording}\n${identity}` }] }),
      baseQuestion("held", SHA_A, { correctAnswer: undefined, stem: [{ type: "text", text: wording }] }),
    ] }]);
    const copy = await projectVisitorCopy(account);
    const problems = await auditVisitorCopy({ accountFiles: account, visitorFiles: copy.files, forbidden: [identity] });
    expect(problems).toContain("private-stem banks/lecture/bank.json");
    expect(problems).toContain("forbidden-string");
  });

  it.each(["explanation", "choice table"])("detects rendered private wording in %s", async (placement) => {
    const wording = 'A held clinical stem with "quoted wording" that must stay private.';
    const identity = 'Owner "Quoted" Name';
    const html = `${wording.replaceAll('"', '&#34;')} Owner <b>&#34;Quoted&#x22;</b> Name`;
    const exposed = placement === "explanation"
      ? { explanation: [{ type: "rich_text" as const, html }] }
      : { choiceTable: { type: "table" as const, rich: true, rows: [[html], ["Second"]], rowKeys: ["A", "B"] } };
    const account = await buildAccount([{ id: "s", name: "Lecture.pdf", sourceSha: SHA_A, bankId: "lecture", questions: [
      baseQuestion("exposed", SHA_A, exposed),
      baseQuestion("held", SHA_A, { correctAnswer: undefined, stem: [{ type: "text", text: wording }] }),
    ] }]);
    const copy = await projectVisitorCopy(account);
    const problems = await auditVisitorCopy({ accountFiles: account, visitorFiles: copy.files, forbidden: [identity] });
    expect(problems).toContain("private-stem banks/lecture/bank.json");
    expect(problems).toContain("forbidden-string");
  });

  it("catches every way a copy could carry more than it should", async () => {
    const cases: Array<[label: string, code: string, mutate: (files: AcademicFile[]) => Promise<AcademicFile[]>]> = [
      ["a held question", "held-question", patch(BANK, (value) => { questionsOf(value).push(held as Question); })],
      ["an unknown question", "unknown-question", patch(BANK, (value) => { questionsOf(value).push(baseQuestion("never-existed", SHA_A)); })],
      ["the source text", "source-text", patch(BANK, (value) => { value.sourceText = { rawText: "private wording" }; })],
      ["page texts", "source-text", patch(BANK, (value) => { value.sourceText = { rawText: "", pageTexts: ["x"] }; })],
      ["unpublished issues", "source-text", patch(BANK, (value) => { value.issues = [{ severity: "info", code: "needs_review", message: "x" }]; })],
      ["a teaching excerpt", "not-the-projection", patch(BANK, (value) => { questionsOf(value).find((question) => question.id === "taught")!.teaching = taught.teaching; })],
      ["a private tag", "changed-question", patch(BANK, (value) => { questionsOf(value).find((question) => question.id === "tagged")!.axom = { alsoIn: ["UWorld block"], system: "renal" }; })],
      ["a changed key", "changed-question", patch(BANK, (value) => { questionsOf(value)[0].correctAnswer = { labels: ["B"], evidence: "printed-key" }; })],
      ["a rewritten stem", "changed-question", patch(BANK, (value) => { questionsOf(value)[0].stem = [{ type: "text", text: "Rewritten." }]; })],
      ["a removed explanation", "not-the-projection", patch(BANK, (value) => { delete questionsOf(value)[0].explanation; })],
      ["a signed-in question", "private-origin", patch(BANK, (value) => { questionsOf(value).push(visitorQuestion(shared)!); })],
      ["a First Aid question", "private-origin", patch(BANK, (value) => { questionsOf(value).push(visitorQuestion(cited)!); })],
      ["an AMBOSS figure question", "private-origin", patch(BANK, (value) => { questionsOf(value).push(visitorQuestion(amboss)!); })],
      ["an older policy", "policy", patch(BANK, (value) => { value.visitorProjection = { ...(value.visitorProjection as object), policy: "0".repeat(64) }; })],
      ["another bank's marker", "marker", patch(BANK, (value) => { value.visitorProjection = { ...(value.visitorProjection as object), accountSha256: "0".repeat(64) }; })],
      ["an extra field", "extra-fields", patch(BANK, (value) => { value.unreviewed = true; })],
      ["a changed manifest", "manifest", patch(BANK, (value) => { (value.pkg as { manifest: { course: { week: number } } }).manifest.course.week = 9; })],
      ["an original in the catalog", "catalog-source", patch(CATALOG, (value) => { (value.sources as Array<Record<string, unknown>>)[0].originalFile = "originals/x.pdf"; })],
      ["a wrong count in the catalog", "catalog-source", patch(CATALOG, (value) => { (value.sources as Array<Record<string, unknown>>)[0].ready = 99; })],
      ["a private source in the catalog", "catalog-source", patch(CATALOG, (value) => { (value.sources as Array<Record<string, unknown>>).push({ ...(value.sources as Array<Record<string, unknown>>)[0], id: "source-private", name: "UWorld Block 4.pdf" }); })],
      ["an unlisted catalog field", "catalog-source-fields", patch(CATALOG, (value) => { (value.sources as Array<Record<string, unknown>>)[0].localPath = "/private"; })],
      ["a template", "catalog-templates", patch(CATALOG, (value) => { value.templates = [{ file: "templates/a.txt", name: "a", checksum: hex("a") }]; })],
      ["a missing source in the catalog", "catalog-sources-missing", patch(CATALOG, (value) => { value.sources = []; })],
      ["an unknown catalog field", "catalog-fields", patch(CATALOG, (value) => { value.provenance = "x"; })],
      ["an older catalog policy", "catalog-marker", patch(CATALOG, (value) => { value.visitorProjection = { version: 1, policy: "0".repeat(64) }; })],
    ];
    for (const [label, code, mutate] of cases) {
      const problems = await audited(mutate);
      expect(problems.map((problem) => problem.split(" ")[0]), label).toContain(code);
    }
  });

  it("catches figures that are missing, changed, unlisted or extra", async () => {
    const figure = "visitor/banks/lecture/assets/stem.png";
    const codes = async (mutate: (files: AcademicFile[]) => Promise<AcademicFile[]> | AcademicFile[]) =>
      (await audited(async (files) => mutate(files))).map((problem) => problem.split(" ")[0]);
    expect(await codes((files) => files.filter((entry) => entry.path !== figure))).toContain("missing-figure");
    expect(await codes(async (files) => Promise.all(files.map(async (entry) => entry.path === figure ? { ...entry, bytes: encoder.encode("other"), sha256: await digest(encoder.encode("other")), byte_size: 5 } : entry)))).toContain("figure-differs");
    // A figure no visitor question uses (an account figure of a held or private question).
    const unlisted = "visitor/banks/lecture/assets/x.png";
    expect(await codes(async (files) => [...files, { path: unlisted, bytes: encoder.encode("x"), sha256: await digest(encoder.encode("x")), byte_size: 1, mime_type: "image/png" }])).toContain("unused-figure");
    // An original under the visitor prefix is refused by its type, or by having no account file at all.
    const original = (path: string) => async (files: AcademicFile[]) => [...files, { path, bytes: encoder.encode("x"), sha256: await digest(encoder.encode("x")), byte_size: 1, mime_type: "application/pdf" }];
    expect(await codes(original("visitor/originals/lecture.pdf"))).toContain("mime");
    expect(await codes(original("visitor/originals/unknown.pdf"))).toContain("no-account-file");
    expect(await codes((files) => files.map((entry) => entry.path === BANK ? { ...entry, sha256: hex("d") } : entry))).toContain("bytes");
    expect(await codes((files) => [...files, files[0]])).toContain("duplicate-path");
    expect(await codes(async (files) => {
      const account = (await standardAccount()).find((entry) => entry.path === "banks/lecture/bank.json")!;
      return files.map((entry) => entry.path === BANK ? { ...entry, bytes: account.bytes, sha256: account.sha256, byte_size: account.byte_size } : entry);
    })).toContain("unfiltered");
    expect(await codes((files) => files.filter((entry) => entry.path !== CATALOG))).toContain("missing-catalog");
    expect(await codes((files) => [...files, { path: "outside.json", bytes: encoder.encode("{}"), sha256: hex("a"), byte_size: 2, mime_type: "application/json" }])).toContain("outside-prefix");
  });

  it("refuses an owner identity string, a question of an excluded source, and a copy of a changed account bank", async () => {
    const identity = await audited(patch(BANK, (value) => { questionsOf(value)[0].topic = "Learner.Person@Example.com"; }), { forbidden: ["learner.person@example.com"] });
    expect(identity.map((problem) => problem.split(" ")[0])).toContain("forbidden-string");
    // Excluding a source after the copy was made is caught.
    const account = await standardAccount();
    const copy = await projectVisitorCopy(account);
    expect((await auditVisitorCopy({ accountFiles: account, visitorFiles: copy.files, excludedSources: ["source-lecture"] })).map((problem) => problem.split(" ")[0])).toContain("excluded-source");
    // The account bank was replaced after the copy was made: its marker no longer matches.
    const replaced = await buildAccount([{ id: "source-lecture", name: "Lecture.pdf", sourceSha: SHA_A, bankId: "lecture", questions: [ready] },
      { id: "source-owner", name: "Owner notes.pdf", sourceSha: SHA_C, bankId: "notes", questions: [baseQuestion("owner-kept", SHA_C)] }], FIGURES);
    const changed = (await auditVisitorCopy({ accountFiles: replaced, visitorFiles: copy.files })).map((problem) => problem.split(" ")[0]);
    expect(changed).toContain("marker");
    expect(changed).toContain("unknown-question");
  });

  it("keeps a question with a private stem out even if its id is reused", async () => {
    const problems = await audited(patch(BANK, (value) => {
      const first = questionsOf(value)[0] as Question & { stem: Array<{ type: "text"; text: string }> };
      first.explanation = [{ type: "text", text: "A held stem that must never be legible anywhere in a visitor copy." }];
    }));
    expect(problems.join(" ")).toMatch(/private-stem/);
  });
});
