// @vitest-environment jsdom
// An invented study page. Every question, key, file and picture here is made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Blob as NativeBlob, File as NativeFile } from "node:buffer";
import { useStore } from "../store";
import { closeWorkspace, openEmptyWorkspace } from "../question-content/persistenceHarness.testing";
import { readImageInfo } from "../question-content/assets";
import { assessBank } from "../question-content/assessBank";
import { questionReadiness } from "../question-content/readiness";
import type { PackageQuestion } from "../question-content/package";
import type { TableBlock } from "../question-content/blocks";
import { resetLocalBackupRuntimeForTests } from "../localBackup";
import { planPublication, readPublicationInventory } from "../academicLibrary/publication";
import { installPrivateLibrary, readCatalog, readPreparedBank } from "./install";
import { resolveLibraryInputRoot } from "./inputRoot";
import { resolveLibraryReader } from "./nativeInput";
import {
  extractStudyBundlePayload, readStudyBundle, resolveStudyBundle, STUDY_PAGE_MAX_BYTES, studyKeyDecision, studyReleasePath, studyTermNumber,
} from "./studyBundle";
import { PRIVATE_REVIEW_DOCUMENT, type PreparedBank } from "./types";

const RELEASE = "file:///Users/example/Invented Study/release/";
const encode = (value: string) => new TextEncoder().encode(value);
const json = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));

/** A PNG header with a given size; the salt makes each picture's bytes its own. */
function png(width: number, height: number, salt: string): Uint8Array {
  const tail = encode(salt);
  const bytes = new Uint8Array(33 + tail.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  view.setUint32(8, 13);
  bytes.set(encode("IHDR"), 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes[24] = 8; bytes[25] = 2;
  bytes.set(tail, 33);
  return bytes;
}

function payload() {
  const choices = (...texts: string[]) => texts.map((text, index) => ({ letter: String.fromCharCode(65 + index), text }));
  return {
    questions: {
      version: "Invented practice set v1",
      banks: [
        { id: "t2-invented-quiz", title: "Term 2 Invented Quiz", term: "Term 2", module: "Invented Module", kind: "quiz", sourceGroup: "quizzes" },
        { id: "cumulative-invented", title: "Cumulative Invented Review", term: "Cumulative", module: "Cumulative ESOFT", kind: "esoft", sourceGroup: "esofts" },
        { id: "invented-predictions", title: "Invented Predictions", term: "Term 2", module: "Invented Module", kind: "prediction", sourceGroup: "predictions" },
      ],
      questions: [
        {
          id: "inv-1", bank: "t2-invented-quiz", number: 1, sourceId: "src-1", sourcePage: 3, answerPage: 4,
          stem: "<p>An invented learner sees a value of <b>40</b>. Which invented finding is <i>most</i> likely?</p>",
          choices: choices("Invented finding one", "Invented finding two", "Na<sup>+</sup> &lt; 120"),
          correct: "B", answerProvenance: "Original source key from a green checkmark on the answer page.",
          // The page's own answer page: it may show the answer, so it is never the exhibit.
          image: `${RELEASE}slides/answer-1.png`, answerImage: `${RELEASE}slides/answer-1.png`, exhibitSafe: true,
          explanation: { reasoning: "<p>Invented reasoning.</p>", mechanism: "Invented mechanism.", highYield: "Invented rule." },
          choiceExplanations: { A: "Invented reason A fails.", B: "Invented reason B fits.", C: "Invented reason C fails." },
          lectureRefs: [{ title: "Invented lecture", originalFilename: "Invented Lecture.pdf", originalPage: 12, image: "lecture-pages/one.jpg", verified: true, verificationEvidence: { status: "verified" } }],
        },
        {
          id: "inv-2", bank: "t2-invented-quiz", number: 2, sourceId: "src-1", sourcePage: 5,
          stem: "Which invented trace is shown?", exhibitImage: `${RELEASE}exhibits/trace-2.png`,
          choices: choices("Trace one", "Trace two"), correct: "A",
          answerProvenance: "Options and key from the structured ESOFT archive correct-choice flag.",
        },
        {
          id: "inv-3", bank: "t2-invented-quiz", number: 3, sourceId: "src-1", sourcePage: 6, answerPage: 6,
          stem: "Which invented option did the review change?", choices: choices("One", "Two", "Three"),
          correct: "A", originalSourceCorrect: "C", answerProvenance: "Original source key from a checkmark.",
          answerImage: `${RELEASE}slides/answer-3.png`,
        },
        {
          id: "inv-4", bank: "t2-invented-quiz", number: 4, sourceId: "src-1", sourcePage: 7, manual: true,
          stem: "Work through this invented case.", choices: choices("Step one", "Step two"),
        },
        {
          id: "cum-1", bank: "cumulative-invented", number: 1,
          stem: "Which invented cumulative answer is right?", choices: choices("Left", "Right"), correct: "B",
          answerProvenance: "Options and key from the structured ESOFT archive correct-choice flag.",
        },
        {
          id: "pred-1", bank: "invented-predictions", number: 1,
          stem: "Which invented prediction is right?", choices: choices("Up", "Down"), correct: "A",
          answerProvenance: "Original practice question written for this study set.",
        },
      ],
    },
    sources: { "src-1": { filename: "Invented Quiz.pdf" } },
    imageRoutes: { "lecture-pages/one.jpg": `${RELEASE}slides/lecture-one.png` },
    assets: {},
    releaseFileBase: RELEASE,
    bundleMarker: "brand/marker.png",
    builtUtc: "2026-12-01T00:00:00Z",
  };
}

/**
 * The invented page with six more questions whose tables merge cells or hold
 * sub- and superscripts: three AXOM lays out exactly, one of them with its spans
 * written as character references, and three it cannot show exactly as the page does.
 */
function tabled() {
  const data = payload();
  const choices = (...texts: string[]) => texts.map((text, index) => ({ letter: String.fromCharCode(65 + index), text }));
  const PATIENTS = "<tr><th>Patient</th><th>Test</th><th>Value</th></tr>";
  const SPANNED = `<table>${PATIENTS}<tr><td rowspan="2">A</td><td>Na</td><td>130</td></tr><tr><td>K</td><td>5.8</td></tr></table>`;
  const OVERLAPPING = "<table><tr><td>a</td><td rowspan=\"2\">b</td><td>c</td></tr><tr><td colspan=\"3\">d</td><td>e</td></tr></table>";
  const WIDE = `<table><tr>${Array.from({ length: 60 }, (_, index) => `<td colspan="1000">v${index}</td>`).join("")}</tr></table>`;
  const ENCODED = `<table>${PATIENTS}<tr><td rowspan="&#50;">C</td><td>Na</td><td>141</td></tr><tr><td>K</td><td>3.1</td></tr></table>`;
  const POWERS = "<table><tr><th>Test</th><th>Value</th></tr><tr><td>Platelets</td><td>150 ×10<sup>3</sup>/µL</td></tr><tr><td>Water</td><td>H<sub>2</sub>O</td></tr></table>";
  const archive = "Options and key from the structured ESOFT archive correct-choice flag.";
  (data.questions.questions as Array<Record<string, unknown>>).push(
    {
      id: "tab-1", bank: "t2-invented-quiz", number: 5, sourceId: "src-1", sourcePage: 8,
      stem: `<p>Which invented patient has the higher potassium?</p>${SPANNED}`,
      choices: choices("<table><tr><th colspan=\"2\">Patient A</th></tr><tr><td>Na 130</td><td>K 5.8</td></tr></table>", "Patient B"),
      correct: "A", answerProvenance: archive,
      explanation: { reasoning: `<p>Invented reasoning.</p><table><tr><th>Test</th><th colspan="2">Days 1-2</th></tr><tr><td>K</td><td>5.8</td><td>6.1</td></tr></table>` },
      choiceExplanations: { A: `Invented reason A fits: ${SPANNED}`, B: "Invented reason B fails." },
    },
    {
      id: "tab-2", bank: "t2-invented-quiz", number: 6, sourceId: "src-1", sourcePage: 9,
      stem: `<p>Read the invented table.</p>${OVERLAPPING}`, choices: choices("One", "Two"), correct: "A", answerProvenance: archive,
    },
    {
      id: "tab-3", bank: "t2-invented-quiz", number: 7, sourceId: "src-1", sourcePage: 10,
      stem: "Which invented value is last?", choices: choices("v0", "v59"), correct: "B", answerProvenance: archive,
      explanation: { reasoning: `<p>Invented reasoning.</p>${WIDE}` },
    },
    {
      id: "tab-4", bank: "t2-invented-quiz", number: 8, sourceId: "src-1", sourcePage: 11,
      stem: `<p>Which invented patient has the lower potassium?</p>${ENCODED}`,
      choices: choices("<table><tr><th colspan='&#x32;'>Patient C</th></tr><tr><td>Na 141</td><td>K 3.1</td></tr></table>", "Patient D"),
      correct: "A", answerProvenance: archive,
      explanation: { reasoning: `<p>Invented reasoning for C.</p><table><tr><th>Test</th><th colspan="&#32;2">Days 3-4</th></tr><tr><td>K</td><td>3.1</td><td>3.4</td></tr></table>` },
      choiceExplanations: { A: `Invented reason C fits: ${ENCODED}`, B: "Invented reason D fails." },
    },
    {
      id: "tab-5", bank: "t2-invented-quiz", number: 9, sourceId: "src-1", sourcePage: 12,
      stem: "Which invented value is in the table?", choices: choices("<table><tr><td title=a<b>One</td></tr></table>", "Two"),
      correct: "A", answerProvenance: archive,
    },
    {
      id: "tab-6", bank: "t2-invented-quiz", number: 10, sourceId: "src-1", sourcePage: 13,
      stem: `<p>Which invented count is a thousand?</p>${POWERS}`,
      choices: choices("<table><tr><td rowspan=\"2\">10<sup>3</sup></td><td>A</td></tr><tr><td>B</td></tr></table>", "103"),
      correct: "A", answerProvenance: archive,
      explanation: { reasoning: "<p>Invented reasoning.</p><table><tr><td>10<sup>−3</sup> mol/L</td></tr></table>" },
      choiceExplanations: { A: "Invented reason: 10<sup>3</sup> is a thousand.", B: "Invented reason: 103 is a hundred and three." },
    },
  );
  return data;
}

const page = (data: unknown = payload()) => encode(
  `<!doctype html><html><head><title>Invented</title></head><body><script>var x = "</div>";</script>`
  // As a working page must, "</script" inside the data is written "<\/script", so it never ends the script holding it.
  + `<script id="axom-study-bundle" type="application/json">${JSON.stringify(data).replace(/<\/script/gi, "<\\/script")}</script></body></html>`,
);

function selection(options: { folder?: boolean; omit?: string[]; data?: unknown } = {}) {
  const files = new Map<string, Uint8Array>([["Invented Study/Invented Study.html", page(options.data)]]);
  if (options.folder !== false) {
    files.set("Invented Study/release/brand/marker.png", png(4, 4, "marker"));
    files.set("Invented Study/release/slides/answer-1.png", png(20, 10, "answer-1"));
    files.set("Invented Study/release/slides/answer-3.png", png(20, 10, "answer-3"));
    files.set("Invented Study/release/slides/lecture-one.png", png(30, 20, "lecture"));
  }
  for (const path of options.omit ?? []) files.delete(path);
  const entries = [...files].map(([path, bytes]) => ({ path, byteSize: bytes.length }));
  // The page's folder also holds originals far beyond a collection's bounds. They are never read.
  if (options.folder !== false) entries.push({ path: "Invented Study/release/source-pdfs/original.pdf", byteSize: 900 * 1024 * 1024 });
  const reads: string[] = [];
  const read = async (path: string) => {
    reads.push(path);
    const bytes = files.get(path);
    if (!bytes) throw new Error(`not in the selection: ${path}`);
    return bytes;
  };
  return { files, entries, read, reads };
}

async function banks(read: (path: string) => Promise<Uint8Array>) {
  const catalog = readCatalog(json(await read("catalog.json")));
  const result = new Map<string, PreparedBank>();
  for (const source of catalog.sources) result.set(source.name, readPreparedBank(json(await read(source.bankFile!))));
  return { catalog, banks: result };
}

const question = (bank: PreparedBank, id: string): PackageQuestion => bank.pkg.questions.find(entry => entry.id === id)!;

describe("reading a study page", () => {
  it("finds the embedded question data and only that", () => {
    expect(extractStudyBundlePayload("<html><body>No data</body></html>")).toBeUndefined();
    expect(extractStudyBundlePayload('<script id="bsce-offline-payload" type="application/json">{"a":1}</script>')).toEqual({ a: 1 });
    expect(() => extractStudyBundlePayload('<script id="axom-study-bundle">{"a":')).toThrow(/cut off/);
    expect(() => extractStudyBundlePayload('<script id="axom-study-bundle">{"a":</script>')).toThrow(/could not be read/);
    expect(() => readStudyBundle({ questions: { banks: [], questions: [] } })).toThrow(/no questions/);
    expect(() => readStudyBundle({ hello: "world" })).toThrow(/AXOM-readable/);
  });

  it("maps the page's own links to paths inside its folder, and nothing outside it", () => {
    const bundle = readStudyBundle(payload());
    expect(studyReleasePath(bundle, `${RELEASE}slides/answer-1.png`)).toBe("slides/answer-1.png");
    expect(studyReleasePath(bundle, "lecture-pages/one.jpg")).toBe("slides/lecture-one.png");
    expect(studyReleasePath(bundle, "file:///Users/someone/Elsewhere/release/exhibits/a%20b.png")).toBe("exhibits/a b.png");
    expect(studyReleasePath(bundle, "work/all_esofts_assets/esoft-1.jpeg")).toBe("all_esofts_assets/esoft-1.jpeg");
    for (const outside of ["https://example.com/a.png", "//example.com/a.png", "file:///etc/passwd", "../secret.png", "data:image/png;base64,AAAA", "", 7]) {
      expect(studyReleasePath(bundle, outside)).toBeUndefined();
    }
  });

  it("files numbered terms and keeps a cumulative collection out of any one term", () => {
    expect(studyTermNumber("Term 3")).toBe(3);
    expect(studyTermNumber("t5")).toBe(5);
    expect(studyTermNumber("Cumulative")).toBe(0);
    expect(studyTermNumber("Term 7")).toBe(0);
  });

  it("maps the page's answer basis without ever upgrading it", () => {
    const choices = [{ letter: "A", text: "x" }, { letter: "B", text: "y" }];
    const quiz = { kind: "quiz" };
    expect(studyKeyDecision({ choices, correct: "A", answerProvenance: "structured ESOFT archive correct-choice flag" }, quiz))
      .toEqual({ label: "A", evidence: "printed-key", authored: false });
    expect(studyKeyDecision({ choices, correct: "B", answerProvenance: "Green checkmark beside B" }, quiz))
      .toEqual({ label: "B", evidence: "source-mark-verified", authored: false });
    const recalled = studyKeyDecision({ choices, correct: "B", answerProvenance: "Recalled by a classmate" }, quiz);
    expect(recalled).toMatchObject({ label: "B", authored: false, hold: expect.stringMatching(/does not recognise.*Recalled by a classmate/) });
    expect(recalled.evidence).toBeUndefined();
    expect(studyKeyDecision({ choices, correct: "A" }, { kind: "prediction" }))
      .toEqual({ label: "A", evidence: "printed-key", authored: true });
    expect(studyKeyDecision({ choices, correct: "Z" }, quiz).label).toBeUndefined();
    expect(studyKeyDecision({ choices, correct: "A", manual: true }, quiz)).toMatchObject({ hold: expect.stringMatching(/teaching case/) });
    const changed = studyKeyDecision({ choices, correct: "A", originalSourceCorrect: "B", source_marked_letters: ["B"], answerProvenance: "checkmark" }, quiz);
    expect(changed).toMatchObject({ label: "A", evidence: "source-mark-verified" });
    expect(changed.hold).toMatch(/original source keys B/);
    expect(changed.hold).toMatch(/original page marks B/);
    expect(studyKeyDecision({ choices, correct: "A", clinicalHold: "Two defensible answers", answerProvenance: "official key" }, quiz).hold)
      .toMatch(/Clinical review note: Two defensible answers/);
  });

  it("fails closed when the page's words or fields put the key in doubt", () => {
    const choices = [{ letter: "A", text: "x" }, { letter: "B", text: "y" }];
    const quiz = { kind: "quiz" };
    const held = (question: Record<string, unknown>) => {
      const decision = studyKeyDecision({ choices, correct: "A", ...question }, quiz);
      expect(decision.label).toBe("A");
      expect(decision.hold).toBeTruthy();
      return decision;
    };
    // Negated or doubtful words never become evidence.
    for (const answerProvenance of [
      "No official key available; guessed",
      "Unmarked source page",
      "No unique source checkmark",
      "Not marked on the original",
      "The marked choice is A. The source does not resolve the discrepancy.",
    ]) {
      const decision = held({ answerProvenance });
      expect(decision.evidence, answerProvenance).toBeUndefined();
      expect(decision.hold).toContain(answerProvenance);
    }
    expect(held({ answerProvenance: "Official key", source_answer_basis: "no unique answer marking" }).evidence).toBeUndefined();
    // Evidence words inside other words are not evidence.
    expect(held({ answerProvenance: "Remarked on by the tutor" }).hold).toMatch(/does not recognise/);
    expect(held({ answerProvenance: "Greenstick fracture case" }).evidence).toBeUndefined();
    expect(held({}).hold).toMatch(/does not say where this key came from/);
    // Fields: more than one mark, an unreadable mark record, a boolean or object hold, unknown statuses.
    expect(held({ answerProvenance: "Green checkmark", source_marked_letters: ["A", "B"] }).hold).toMatch(/more than one choice: A, B/);
    expect(held({ answerProvenance: "Green checkmark", source_marked_letters: "A,B" }).hold).toMatch(/could not be read/);
    expect(held({ answerProvenance: "Official key", clinicalHold: true }).hold).toMatch(/holds this key for clinical review/);
    expect(held({ answerProvenance: "Official key", clinicalHold: { reason: "two answers" } }).hold).toMatch(/clinical review/);
    expect(held({ answerProvenance: "Official key", sourceKeyConflict: true }).hold).toMatch(/conflict between the original key/);
    expect(held({ answerProvenance: "Official key", clinicalStatus: "pending-review" }).hold).toMatch(/status is "pending-review"/);
    expect(held({ answerProvenance: "Official key", sourceAnswerStatus: "partially-recovered" }).hold).toMatch(/answer status is "partially-recovered"/);
  });

  it("holds a key whose fields the page wrote in a form AXOM cannot read, and reads absent and null as not written", () => {
    const choices = [{ letter: "A", text: "x" }, { letter: "B", text: "y" }];
    const quiz = { kind: "quiz" };
    const decide = (fields: Record<string, unknown>) => {
      const question = { choices, correct: "A", answerProvenance: "Official key", ...fields };
      const before = structuredClone(question);
      const decision = studyKeyDecision(question, quiz);
      // Reading a question never changes it.
      expect(question).toEqual(before);
      return decision;
    };
    const held: Array<[Record<string, unknown>, RegExp]> = [
      [{ manual: "true" }, /key fields could not be read: manual\./],
      [{ manual: 0 }, /key fields could not be read: manual\./],
      [{ scorable: "false" }, /key fields could not be read: scorable\./],
      [{ scorable: 1 }, /key fields could not be read: scorable\./],
      [{ scoringStatus: [] }, /key fields could not be read: scoringStatus\./],
      [{ scoringStatus: "unscored-draft" }, /scoring status is "unscored-draft"/],
      [{ clinicalStatus: { status: "held" } }, /key fields could not be read: clinicalStatus\./],
      [{ clinicalStatus: false }, /key fields could not be read: clinicalStatus\./],
      [{ sourceAnswerStatus: { status: "conflicting-official-markings" } }, /key fields could not be read: sourceAnswerStatus\./],
      [{ sourceAnswerStatus: [] }, /key fields could not be read: sourceAnswerStatus\./],
      [{ answerProvenance: 1, source_answer_basis: "Official key" }, /key fields could not be read: answerProvenance\./],
      [{ source_answer_basis: { status: "conflict" } }, /key fields could not be read: source_answer_basis\./],
      [{ originalSourceCorrect: { letter: "B" } }, /key fields could not be read: originalSourceCorrect\./],
      [{ originalSourceCorrect: 1 }, /key fields could not be read: originalSourceCorrect\./],
      [{ clinicalHold: 1 }, /key fields could not be read: clinicalHold\./],
      [{ clinicalHold: 0 }, /key fields could not be read: clinicalHold\./],
      [{ sourceKeyConflict: 1 }, /key fields could not be read: sourceKeyConflict\./],
      [{ sourceKeyConflict: 0 }, /key fields could not be read: sourceKeyConflict\./],
      [{ manual: "true", clinicalHold: 1 }, /key fields could not be read: manual, clinicalHold\./],
      [{ source_marked_letters: ["A", { letter: "B" }] }, /marks could not be read/],
      [{ source_marked_letters: ["A", ""] }, /marks could not be read/],
      [{ source_marked_letters: ["A", null] }, /marks could not be read/],
      [{ source_marked_letters: ["A", 1] }, /marks could not be read/],
      [{ source_marked_letters: ["Z"] }, /original page marks Z; the study page keys A/],
      [{ source_marked_letters: ["A", "Z"] }, /more than one choice: A, Z/],
    ];
    for (const [fields, reason] of held) {
      const decision = decide(fields);
      // The page's key stays for the person who checks it; it is not scored until then.
      expect(decision.label, JSON.stringify(fields)).toBe("A");
      expect(decision.hold, JSON.stringify(fields)).toMatch(reason);
    }
    for (const fields of [
      {}, { manual: false, scorable: true }, { manual: null, scorable: null, scoringStatus: null },
      { clinicalHold: false, sourceKeyConflict: false }, { clinicalHold: "false" }, { clinicalHold: "False" }, { clinicalHold: null, sourceKeyConflict: null },
      { clinicalStatus: "source-checked", sourceAnswerStatus: "official-key-recovered" }, { clinicalStatus: null, sourceAnswerStatus: null },
      { source_marked_letters: [] }, { source_marked_letters: ["A"] }, { source_marked_letters: [" A ", "A"] }, { source_marked_letters: null },
      { originalSourceCorrect: "A" }, { originalSourceCorrect: null },
      { answerProvenance: null, source_answer_basis: "Official key" }, { source_answer_basis: null },
    ]) {
      expect(decide(fields), JSON.stringify(fields)).toEqual({ label: "A", evidence: "printed-key", authored: false });
    }
  });

  it("keeps affirmative evidence when a negation is about something else", () => {
    const choices = [{ letter: "A", text: "x" }, { letter: "B", text: "y" }];
    const quiz = { kind: "quiz" };
    expect(studyKeyDecision({ choices, correct: "A", answerProvenance: "Exact checked answer in source PDF; no independent clinical adjudication." }, quiz))
      .toEqual({ label: "A", evidence: "source-mark-verified", authored: false });
    expect(studyKeyDecision({ choices, correct: "B", answerProvenance: "Options and key from the structured archive.", sourceAnswerStatus: "official-key-recovered", clinicalStatus: "source-checked", clinicalHold: false, sourceKeyConflict: null, source_marked_letters: ["B"] }, quiz))
      .toEqual({ label: "B", evidence: "printed-key", authored: false });
    expect(studyKeyDecision({ choices, correct: "A", answerProvenance: "single fully bold answer choice", clinicalHold: "false", source_marked_letters: [] }, quiz))
      .toEqual({ label: "A", evidence: "source-mark-verified", authored: false });
  });
});

describe("a study page as a prepared library", () => {
  it("is recognised as a study page only when no AXOM package is selected with it", () => {
    const { entries } = selection();
    expect(resolveLibraryInputRoot(entries)).toEqual({ kind: "study-bundle", pagePaths: ["Invented Study/Invented Study.html"] });
    // Any package file keeps the selection on the package path, with its usual bounds.
    expect(resolveLibraryInputRoot([{ path: "a/page.html", byteSize: 2 }, { path: "a/manifest.json", byteSize: 2 }]).kind).toBe("native-packages");
    expect(() => resolveLibraryInputRoot([...entries, { path: "Invented Study/package/manifest.json", byteSize: 2 }])).toThrow(/256 MiB/);
    expect(() => resolveLibraryInputRoot([{ path: "notes.pdf", byteSize: 1 }])).toThrow(/study page/);
  });

  it("converts each bank with its keys, teaching, pictures and holds, reading only what the questions use", async () => {
    const { entries, read, reads } = selection();
    const library = await resolveStudyBundle(["Invented Study/Invented Study.html"], entries, read);
    expect(library.report).toMatchObject({ banks: 3, questions: 6, ready: 3, held: 3, imagesAttached: 3, missingExhibits: 1, releaseRoot: "Invented Study/release/" });
    expect(reads.some(path => path.endsWith(".pdf"))).toBe(false);
    const { catalog, banks: byName } = await banks(library.read);
    expect(catalog.sources.map(source => [source.name, source.module, source.ready, source.review])).toEqual([
      ["Term 2 Invented Quiz", "Invented Module", 1, 3],
      ["Cumulative Invented Review", "Cumulative", 1, 0],
      ["Invented Predictions", "Invented Module", 1, 0],
    ]);

    const quiz = byName.get("Term 2 Invented Quiz")!;
    expect(quiz.pkg.manifest.course).toEqual({ name: "Invented Module", term: 2, week: 0 });
    expect(byName.get("Cumulative Invented Review")!.pkg.manifest.course.term).toBe(0);
    const verdicts = assessBank(quiz.pkg, quiz.issues, quiz.pkg.questions.flatMap(entry => entry.assets.map(asset => ({ name: asset.filename })))).verdicts;

    const first = question(quiz, "inv-1");
    expect(verdicts.get("inv-1")?.readiness).toBe("ready");
    expect(first.correctAnswer).toEqual({ labels: ["B"], evidence: "source-mark-verified" });
    expect(first.stem).toEqual([{ type: "rich_text", html: "An invented learner sees a value of <b>40</b>. Which invented finding is <i>most</i> likely?" }]);
    expect(first.choices[2].blocks).toEqual([{ type: "rich_text", html: "Na<sup>+</sup> &lt; 120" }]);
    const answer = first.assets.find(asset => asset.role === "answer_reveal")!;
    expect(answer).toMatchObject({ sourceFile: "Invented Quiz.pdf", sourcePage: 4, width: 20, height: 10, questionId: "inv-1" });
    expect(answer.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(first.assets.find(asset => asset.role === "explanation")).toMatchObject({ width: 30, height: 20 });
    // The answer page is never placed in the stem, even when the page also calls it the question image.
    expect(first.stem.some(block => block.type === "image")).toBe(false);
    const explanation = first.explanation!;
    expect(explanation.filter(block => block.type === "image").map(block => block.type === "image" && block.assetId))
      .toEqual(first.assets.filter(asset => asset.role === "answer_reveal").concat(first.assets.filter(asset => asset.role === "explanation")).map(asset => asset.id));
    expect(JSON.stringify(explanation)).toContain("Choice by choice");
    expect(JSON.stringify(explanation)).toContain("<b>B (answer).</b> Invented reason B fits.");
    expect(JSON.stringify(explanation)).toContain("High yield: Invented rule.");
    expect(JSON.stringify(explanation)).toContain("Invented Lecture · Invented lecture · p. 12");
    expect(first.provenance).toMatchObject({ method: "pdf-import", tool: "axom-study-bundle@9", sourceChecksum: `sha256:${catalog.sources[0].checksum}` });

    const missing = question(quiz, "inv-2");
    expect(missing.correctAnswer).toEqual({ labels: ["A"], evidence: "printed-key" });
    expect(missing.flags).toEqual([expect.objectContaining({ type: "missing_required_media", message: expect.stringMatching(/trace-2\.png is not in the selected folder/) })]);
    expect(verdicts.get("inv-2")?.readiness).not.toBe("ready");

    const changed = question(quiz, "inv-3");
    expect(changed.flags).toEqual([expect.objectContaining({ type: "answer_needs_review", message: expect.stringMatching(/original source keys C/) })]);
    expect(verdicts.get("inv-3")?.readiness).toBe("needs-review");

    const teaching = question(quiz, "inv-4");
    expect(teaching.correctAnswer).toBeUndefined();
    expect(verdicts.get("inv-4")?.readiness).toBe("needs-review");

    const prediction = question(byName.get("Invented Predictions")!, "pred-1");
    expect(prediction.provenance.method).toBe("authored");
    expect(prediction.flags).toEqual([expect.objectContaining({ type: "student_source" })]);
    expect(questionReadiness(prediction, []).readiness).toBe("ready");
  });

  it("installs the page alone without guessing what its folder would have verified", async () => {
    const { entries, read } = selection({ folder: false });
    const library = await resolveStudyBundle(["Invented Study/Invented Study.html"], entries, read);
    expect(library.report).toMatchObject({ ready: 2, imagesAttached: 0, releaseRoot: "Invented Study/" });
    const { banks: byName } = await banks(library.read);
    const quiz = byName.get("Term 2 Invented Quiz")!;
    const verdict = questionReadiness(question(quiz, "inv-1"), []);
    expect(verdict.readiness).toBe("needs-review");
    expect(verdict.reasons.join(" ")).toMatch(/missing its answer image/);
  });

  it("gives the same banks the same identity on every read, so reinstalling does not duplicate", async () => {
    const one = selection(), two = selection();
    const first = await banks((await resolveStudyBundle(["Invented Study/Invented Study.html"], one.entries, one.read)).read);
    const second = await banks((await resolveStudyBundle(["Invented Study/Invented Study.html"], two.entries, two.read)).read);
    expect(second.catalog.id).toBe(first.catalog.id);
    expect(second.catalog.sources.map(source => source.checksum)).toEqual(first.catalog.sources.map(source => source.checksum));
  });

  it("plans one academic course per numbered term and module, and keeps cumulative banks on this device", async () => {
    const { entries, read } = selection();
    const library = await resolveStudyBundle(["Invented Study/Invented Study.html"], entries, read);
    const plan = planPublication(await readPublicationInventory(library.read));
    expect(plan.courses.map(course => [course.term, course.module, course.banks, course.ready, course.review])).toEqual([
      ["Term 2", "Invented Module", 2, 2, 3],
    ]);
    expect(plan.excluded).toEqual([expect.objectContaining({ name: "Cumulative Invented Review", reason: expect.stringMatching(/no reviewed Term 1-5/) })]);
  });

  it("lays out merged table cells in the stem, a choice and the explanation, however their spans are written, and holds a table it cannot show exactly", async () => {
    const { entries, read } = selection({ data: tabled() });
    const library = await resolveStudyBundle(["Invented Study/Invented Study.html"], entries, read);
    const { banks: byName } = await banks(library.read);
    const quiz = byName.get("Term 2 Invented Quiz")!;
    const verdicts = assessBank(quiz.pkg, quiz.issues, quiz.pkg.questions.flatMap(entry => entry.assets.map(asset => ({ name: asset.filename })))).verdicts;

    const exact = question(quiz, "tab-1");
    expect(exact.stem).toEqual([
      { type: "text", text: "Which invented patient has the higher potassium?" },
      { type: "table", headers: ["Patient", "Test", "Value"], rows: [["A", "Na", "130"], ["", "K", "5.8"]], merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }] },
    ]);
    expect(exact.choices[0].blocks).toEqual([
      { type: "table", headers: ["Patient A", ""], rows: [["Na 130", "K 5.8"]], merges: [{ row: 0, column: 0, rowSpan: 1, columnSpan: 2 }] },
    ]);
    expect(exact.explanation).toContainEqual(
      { type: "table", headers: ["Test", "Days 1-2", ""], rows: [["K", "5.8", "6.1"]], merges: [{ row: 0, column: 1, rowSpan: 1, columnSpan: 2 }] },
    );
    // A choice's reason is one line: each row still names its own patient.
    expect(JSON.stringify(exact.explanation)).toContain("Invented reason A fits: Patient | Test | Value A | Na | 130 A | K | 5.8");
    expect(exact.flags ?? []).toEqual([]);
    expect(verdicts.get("tab-1")?.readiness).toBe("ready");

    const overlapping = question(quiz, "tab-2");
    expect(overlapping.flags).toEqual([{ type: "table_parse_uncertain", message: expect.stringMatching(/^Cells of a table in the stem overlap on the study page/) }]);
    expect(verdicts.get("tab-2")?.readiness).toBe("needs-review");
    expect(verdicts.get("tab-2")?.reasons.join(" ")).toMatch(/Compare it with the page/);

    const wide = question(quiz, "tab-3");
    expect(wide.flags).toEqual([{ type: "table_parse_uncertain", message: expect.stringMatching(/^A table in the explanation spans more rows and columns than AXOM lays out/) }]);
    expect(wide.explanation).toContainEqual({ type: "text", text: Array.from({ length: 60 }, (_, index) => `v${index}`).join(" | ") });
    expect(verdicts.get("tab-3")?.readiness).toBe("needs-review");

    // Spans written as character references, as rowspan="&#50;", read as a browser reads them on every path.
    const encoded = question(quiz, "tab-4");
    expect(encoded.stem).toEqual([
      { type: "text", text: "Which invented patient has the lower potassium?" },
      { type: "table", headers: ["Patient", "Test", "Value"], rows: [["C", "Na", "141"], ["", "K", "3.1"]], merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }] },
    ]);
    expect(encoded.choices[0].blocks).toEqual([
      { type: "table", headers: ["Patient C", ""], rows: [["Na 141", "K 3.1"]], merges: [{ row: 0, column: 0, rowSpan: 1, columnSpan: 2 }] },
    ]);
    expect(encoded.explanation).toContainEqual(
      { type: "table", headers: ["Test", "Days 3-4", ""], rows: [["K", "3.1", "3.4"]], merges: [{ row: 0, column: 1, rowSpan: 1, columnSpan: 2 }] },
    );
    expect(JSON.stringify(encoded.explanation)).toContain("Invented reason C fits: Patient | Test | Value C | Na | 141 C | K | 3.1");
    expect(encoded.flags ?? []).toEqual([]);
    expect(verdicts.get("tab-4")?.readiness).toBe("ready");

    // A cell tag AXOM cannot split as a browser does holds its question, naming the choice it is in.
    const unread = question(quiz, "tab-5");
    expect(unread.flags).toEqual([{ type: "table_parse_uncertain", message: expect.stringMatching(/^AXOM could not read a table tag in the choice A the way a browser does/) }]);
    expect(verdicts.get("tab-5")?.readiness).toBe("needs-review");

    // Sub- and superscripts stay formatting in tables on every path, and raised characters in a choice's reason.
    const powers = question(quiz, "tab-6");
    expect(powers.stem).toEqual([
      { type: "text", text: "Which invented count is a thousand?" },
      { type: "table", headers: ["Test", "Value"], rows: [["Platelets", "150 ×10<sup>3</sup>/µL"], ["Water", "H<sub>2</sub>O"]], rich: true },
    ]);
    expect(powers.choices.map(choice => choice.blocks)).toEqual([
      [{ type: "table", rows: [["10<sup>3</sup>", "A"], ["", "B"]], rich: true, merges: [{ row: 0, column: 0, rowSpan: 2, columnSpan: 1 }] }],
      [{ type: "text", text: "103" }],
    ]);
    expect(powers.explanation).toContainEqual({ type: "table", rows: [["10<sup>−3</sup> mol/L"]], rich: true });
    expect(JSON.stringify(powers.explanation)).toContain("Invented reason: 10³ is a thousand.");
    expect(JSON.stringify(powers.explanation)).toContain("Invented reason: 103 is a hundred and three.");
    expect(powers.flags ?? []).toEqual([]);
    expect(verdicts.get("tab-6")?.readiness).toBe("ready");

    // Only the tables AXOM shows exactly can reach a published course as ready.
    const plan = planPublication(await readPublicationInventory(library.read));
    expect(plan.courses.map(course => [course.term, course.module, course.ready, course.review])).toEqual([["Term 2", "Invented Module", 5, 6]]);
  });

  it("holds a question whose page shows a formula or struck-through words AXOM does not show, naming where", async () => {
    const data = payload();
    (data.questions.questions as Array<Record<string, unknown>>).push({
      id: "math-1", bank: "t2-invented-quiz", number: 5, sourceId: "src-1", sourcePage: 8,
      stem: "<p>Which invented rate grows faster?</p>", correct: "A",
      answerProvenance: "Options and key from the structured ESOFT archive correct-choice flag.",
      choices: [{ letter: "A", text: "Rate <math><msup><mi>x</mi><mn>2</mn></msup></math>" }, { letter: "B", text: "Rate x" }],
      explanation: { reasoning: "<p>Invented reasoning: the answer is <del>B</del> A.</p>" },
    });
    const { entries, read } = selection({ data });
    const library = await resolveStudyBundle(["Invented Study/Invented Study.html"], entries, read);
    const { banks: byName } = await banks(library.read);
    const quiz = byName.get("Term 2 Invented Quiz")!;
    const verdicts = assessBank(quiz.pkg, quiz.issues, quiz.pkg.questions.flatMap(entry => entry.assets.map(asset => ({ name: asset.filename })))).verdicts;
    const held = question(quiz, "math-1");
    expect(held.flags).toEqual([
      { type: "table_parse_uncertain", message: expect.stringMatching(/^The choice A has a formula, drawing, embedded page, picture, struck-through words/) },
      { type: "table_parse_uncertain", message: expect.stringMatching(/^The explanation has a formula, drawing, embedded page, picture, struck-through words/) },
    ]);
    // The formula's markup is never shown as words.
    expect(JSON.stringify(held.choices[0].blocks)).not.toMatch(/msup|<mi>|x2/);
    expect(verdicts.get("math-1")?.readiness).toBe("needs-review");
    expect(verdicts.get("math-1")?.reasons.join(" ")).toMatch(/Compare it with the page/);
  });

  it("keeps the hold of an explanation part that reads as no words or as words already shown", async () => {
    const data = payload();
    const shown = "<p>Invented reasoning: rate A grows faster.</p>";
    const base = {
      bank: "t2-invented-quiz", sourceId: "src-1", sourcePage: 9, stem: "<p>Which invented rate grows faster?</p>", correct: "A",
      answerProvenance: "Options and key from the structured ESOFT archive correct-choice flag.",
      choices: [{ letter: "A", text: "Rate A" }, { letter: "B", text: "Rate B" }],
    };
    (data.questions.questions as Array<Record<string, unknown>>).push(
      // A formula alone reads as no words.
      { ...base, id: "empty-1", number: 6, explanation: { reasoning: shown, mechanism: "<math><mi>x</mi></math>" } },
      // A drawing beside words already shown reads as those words.
      { ...base, id: "repeat-1", number: 7, explanation: { reasoning: shown, mechanism: "<p>Invented reasoning: rate A grows <svg><text>much</text></svg>faster.</p>" } },
      // A table inside a cell reads as the words of a table already shown.
      { ...base, id: "repeat-2", number: 8, explanation: {
        reasoning: "<table><tr><td>Na</td><td>140</td></tr></table>",
        mechanism: "<table><tr><td>Na</td><td><table><tr><td>140</td></tr></table></td></tr></table>",
      } },
      // Words repeated without anything AXOM leaves out hold nothing.
      { ...base, id: "repeat-3", number: 9, explanation: { reasoning: shown, mechanism: shown } },
    );
    const { entries, read } = selection({ data });
    const library = await resolveStudyBundle(["Invented Study/Invented Study.html"], entries, read);
    const { banks: byName } = await banks(library.read);
    const quiz = byName.get("Term 2 Invented Quiz")!;
    const verdicts = assessBank(quiz.pkg, quiz.issues, quiz.pkg.questions.flatMap(entry => entry.assets.map(asset => ({ name: asset.filename })))).verdicts;
    const unshown = { type: "table_parse_uncertain", message: expect.stringMatching(/^The explanation has a formula, drawing, embedded page, picture, struck-through words/) };
    expect(question(quiz, "empty-1").flags).toEqual([unshown]);
    expect(question(quiz, "repeat-1").flags).toEqual([unshown]);
    expect(question(quiz, "repeat-2").flags).toEqual([
      { type: "table_parse_uncertain", message: expect.stringMatching(/^A table in the explanation has another table inside one of its cells/) },
    ]);
    expect(question(quiz, "repeat-3").flags).toBeUndefined();
    for (const id of ["empty-1", "repeat-1", "repeat-2"]) {
      expect(verdicts.get(id)?.readiness).toBe("needs-review");
      expect(verdicts.get(id)?.reasons.join(" ")).toMatch(/Compare it with the page/);
    }
    expect(verdicts.get("repeat-3")?.readiness).toBe("ready");
    // The part already shown is shown once, and what AXOM leaves out is never shown as words.
    for (const id of ["empty-1", "repeat-1", "repeat-3"]) {
      const explanation = JSON.stringify(question(quiz, id).explanation);
      expect(explanation.split("Invented reasoning").length - 1).toBe(1);
      expect(explanation).not.toMatch(/much|<mi>|<math/);
    }
  });

  it("keeps the words after a script, style or noscript whose text looks like tags, never shows what they hold, and holds a noscript's words", async () => {
    const data = payload();
    (data.questions.questions as Array<Record<string, unknown>>).push({
      id: "raw-1", bank: "t2-invented-quiz", number: 6, sourceId: "src-1", sourcePage: 9, correct: "A",
      stem: "<p>Invented case.</p><script>var tag = \"<svg>\";</script><p>Which invented pressure is higher?</p>",
      answerProvenance: "Options and key from the structured ESOFT archive correct-choice flag.",
      choices: [{ letter: "A", text: "120<style>/* <style> */</style>/80" }, { letter: "B", text: "110/70" }],
      explanation: { reasoning: "<p>Invented reasoning.</p><noscript><math></noscript><p>A is higher.</p>" },
    });
    const { entries, read } = selection({ data });
    const library = await resolveStudyBundle(["Invented Study/Invented Study.html"], entries, read);
    const { banks: byName } = await banks(library.read);
    const quiz = byName.get("Term 2 Invented Quiz")!;
    const verdicts = assessBank(quiz.pkg, quiz.issues, quiz.pkg.questions.flatMap(entry => entry.assets.map(asset => ({ name: asset.filename })))).verdicts;
    const kept = question(quiz, "raw-1");
    // A page that reads its markup with scripts off shows a noscript's words, so leaving them out holds the question.
    expect(kept.flags).toEqual([
      { type: "table_parse_uncertain", message: expect.stringMatching(/^The explanation has a formula, drawing, embedded page, picture, struck-through words or words for a browser without scripts/) },
    ]);
    expect(verdicts.get("raw-1")?.readiness).toBe("needs-review");
    const shown = JSON.stringify([kept.stem, kept.choices, kept.explanation]);
    for (const words of ["Invented case.", "Which invented pressure is higher?", "120/80", "Invented reasoning.", "A is higher."]) expect(shown).toContain(words);
    expect(shown).not.toMatch(/var tag|svg|style|math|noscript/);
  });

  it("refuses several study pages at once and a page without question data", async () => {
    const { entries, read, files } = selection();
    files.set("Invented Study/Copy.html", page());
    await expect(resolveStudyBundle(["Invented Study/Copy.html", "Invented Study/Invented Study.html"],
      [...entries, { path: "Invented Study/Copy.html", byteSize: files.get("Invented Study/Copy.html")!.length }], read)).rejects.toThrow(/Several study pages/);
    const plain = encode("<html><body>Just a page</body></html>");
    await expect(resolveStudyBundle(["notes.html"], [{ path: "notes.html", byteSize: plain.length }], async () => plain)).rejects.toThrow(/No AXOM study page/);
  });

  it("names a page too large to read at once instead of reporting no page, and never reads it", async () => {
    const read = vi.fn(async (): Promise<Uint8Array> => { throw new Error("an oversized page must not be read"); });
    const size = STUDY_PAGE_MAX_BYTES + 1;
    await expect(resolveStudyBundle(["Invented Study/Invented Study.html"], [{ path: "Invented Study/Invented Study.html", byteSize: size }], read))
      .rejects.toThrow("Invented Study.html is 385 MiB. AXOM reads a study page of up to 384 MiB at once. Save the bank as smaller study pages and import each from its own folder.");
    expect(read).not.toHaveBeenCalled();
  });
});

describe("installing a study page", () => {
  beforeEach(async () => {
    await openEmptyWorkspace();
    resetLocalBackupRuntimeForTests();
    vi.stubGlobal("Blob", NativeBlob);
    vi.stubGlobal("File", NativeFile);
    vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => {
      const info = readImageInfo(new Uint8Array(await blob.arrayBuffer()));
      if (!info) throw new Error("Invalid header");
      return { width: info.width, height: info.height, close: () => {} };
    }));
  });
  afterEach(async () => { resetLocalBackupRuntimeForTests(); await closeWorkspace(); vi.unstubAllGlobals(); });

  it("saves ready questions for practice and keeps the rest in the review queue", async () => {
    const { entries, read } = selection();
    const result = await installPrivateLibrary(await resolveLibraryReader(entries, read));
    expect(result.status).toBe("complete");
    const state = useStore.getState();
    expect(state.questions.map(entry => entry.content?.id).sort()).toEqual(["cum-1", "inv-1", "pred-1"]);
    const installed = state.questions.find(entry => entry.content?.id === "inv-1")!;
    expect(installed.content?.assets.map(asset => asset.role).sort()).toEqual(["answer_reveal", "explanation"]);
    // Each bank keeps its own review, so held questions stay with their bank.
    const reviewedBanks = () => useStore.getState().documents.filter(document => document.fileType === PRIVATE_REVIEW_DOCUMENT)
      .map(document => JSON.parse(document.rawText).pkg.questions.map((entry: PackageQuestion) => entry.id).join(" ")).sort();
    expect(reviewedBanks()).toEqual(["cum-1", "inv-1 inv-2 inv-3 inv-4", "pred-1"]);

    // The same page again adds nothing new.
    const again = selection();
    await installPrivateLibrary(await resolveLibraryReader(again.entries, again.read));
    expect(useStore.getState().questions).toHaveLength(3);
    expect(reviewedBanks()).toEqual(["cum-1", "inv-1 inv-2 inv-3 inv-4", "pred-1"]);
  });

  it("saves a question with merged table cells as laid out, and keeps the tables it cannot show exactly in review", async () => {
    const { entries, read } = selection({ data: tabled() });
    const result = await installPrivateLibrary(await resolveLibraryReader(entries, read));
    expect(result.status).toBe("complete");
    const state = useStore.getState();
    expect(state.questions.map(entry => entry.content?.id).sort()).toEqual(["cum-1", "inv-1", "pred-1", "tab-1", "tab-4", "tab-6"]);
    const saved = state.questions.find(entry => entry.content?.id === "tab-1")!;
    expect(saved.content?.stem[1]).toEqual(
      { type: "table", headers: ["Patient", "Test", "Value"], rows: [["A", "Na", "130"], ["", "K", "5.8"]], merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }] },
    );
    const review = state.documents.filter(document => document.fileType === PRIVATE_REVIEW_DOCUMENT)
      .flatMap(document => JSON.parse(document.rawText).pkg.questions as PackageQuestion[]);
    expect(review.find(entry => entry.id === "tab-2")?.flags).toEqual([expect.objectContaining({ type: "table_parse_uncertain" })]);
    expect(review.find(entry => entry.id === "tab-3")?.flags).toEqual([expect.objectContaining({ type: "table_parse_uncertain" })]);
    expect(review.find(entry => entry.id === "tab-5")?.flags).toEqual([expect.objectContaining({ type: "table_parse_uncertain" })]);
    expect(state.questions.find(entry => entry.content?.id === "tab-6")!.content?.stem[1]).toEqual(
      { type: "table", headers: ["Test", "Value"], rows: [["Platelets", "150 ×10<sup>3</sup>/µL"], ["Water", "H<sub>2</sub>O"]], rich: true },
    );
  });

  it("keeps a question whose explanation has a drawing AXOM leaves out in review, out of scored practice", async () => {
    const data = payload();
    const base = {
      bank: "t2-invented-quiz", sourceId: "src-1", sourcePage: 9, stem: "<p>Which invented rate grows faster?</p>", correct: "A",
      answerProvenance: "Options and key from the structured ESOFT archive correct-choice flag.",
      choices: [{ letter: "A", text: "Rate A" }, { letter: "B", text: "Rate B" }],
    };
    const shown = "<p>Invented reasoning: rate A grows faster.</p>";
    (data.questions.questions as Array<Record<string, unknown>>).push(
      { ...base, id: "repeat-1", number: 7, explanation: { reasoning: shown, mechanism: "<p>Invented reasoning: rate A grows <svg><text>much</text></svg>faster.</p>" } },
      { ...base, id: "repeat-3", number: 9, explanation: { reasoning: shown, mechanism: shown } },
    );
    const { entries, read } = selection({ data });
    expect((await installPrivateLibrary(await resolveLibraryReader(entries, read))).status).toBe("complete");
    const state = useStore.getState();
    expect(state.questions.map(entry => entry.content?.id).sort()).toEqual(["cum-1", "inv-1", "pred-1", "repeat-3"]);
    const review = state.documents.filter(document => document.fileType === PRIVATE_REVIEW_DOCUMENT)
      .flatMap(document => JSON.parse(document.rawText).pkg.questions as PackageQuestion[]);
    expect(review.find(entry => entry.id === "repeat-1")?.flags).toEqual([
      { type: "table_parse_uncertain", message: expect.stringMatching(/^The explanation has a formula, drawing, embedded page, picture, struck-through words/) },
    ]);
  });

  it("keeps a key whose fields the page wrote in a form AXOM cannot read in review, out of scored practice", async () => {
    const data = payload();
    const base = {
      bank: "t2-invented-quiz", sourceId: "src-1", sourcePage: 9, stem: "<p>Which invented rate grows faster?</p>", correct: "A",
      answerProvenance: "Options and key from the structured ESOFT archive correct-choice flag.",
      choices: [{ letter: "A", text: "Rate A" }, { letter: "B", text: "Rate B" }],
      explanation: { reasoning: "<p>Invented reasoning: rate A grows faster.</p>" },
    };
    (data.questions.questions as Array<Record<string, unknown>>).push(
      { ...base, id: "typed-1", number: 10, manual: "true" },
      { ...base, id: "typed-2", number: 11, source_marked_letters: ["A", { letter: "B" }] },
      { ...base, id: "typed-3", number: 12, manual: false, clinicalHold: null, source_marked_letters: ["A"] },
    );
    const { entries, read } = selection({ data });
    expect((await installPrivateLibrary(await resolveLibraryReader(entries, read))).status).toBe("complete");
    const state = useStore.getState();
    expect(state.questions.map(entry => entry.content?.id).sort()).toEqual(["cum-1", "inv-1", "pred-1", "typed-3"]);
    const review = state.documents.filter(document => document.fileType === PRIVATE_REVIEW_DOCUMENT)
      .flatMap(document => JSON.parse(document.rawText).pkg.questions as PackageQuestion[]);
    expect(review.find(entry => entry.id === "typed-1")?.flags).toEqual([
      { type: "answer_needs_review", message: "The study page's key fields could not be read: manual." },
    ]);
    expect(review.find(entry => entry.id === "typed-2")?.flags).toEqual([
      { type: "answer_needs_review", message: "The study page's record of the original page's marks could not be read." },
    ]);
  });

  /**
   * Install the page, put `earlier` back as the saved stem table of question `id`, as an earlier build saved
   * it, answer and mark it, then install the page again: nothing saved may change.
   */
  async function reinstallOverEarlierTable(id: string, earlier: TableBlock, tool: string) {
    const first = selection({ data: tabled() });
    expect((await installPrivateLibrary(await resolveLibraryReader(first.entries, first.read))).status).toBe("complete");
    const store = () => useStore.getState();
    const review = store().documents.find(document => document.fileType === PRIVATE_REVIEW_DOCUMENT && document.rawText.includes(`"${id}"`))!;
    const reviewed = JSON.parse(review.rawText) as PreparedBank;
    reviewed.pkg.questions = reviewed.pkg.questions.map(entry => entry.id !== id ? entry
      : { ...entry, stem: [entry.stem[0], earlier], provenance: { ...entry.provenance, tool } });
    const earlierReview = JSON.stringify(reviewed);
    store().updateDocument(review.id, { rawText: earlierReview, sizeBytes: earlierReview.length });
    // The learner then answered it, marked it up and wrote a note.
    const saved = store().questions.find(entry => entry.content?.id === id)!;
    const at = "2026-12-01T10:00:00.000Z";
    store().updateQuestion(saved.id, {
      content: { ...saved.content!, stem: [saved.content!.stem[0], earlier], provenance: { ...saved.content!.provenance, tool } },
      status: "incorrect", userAnswerKey: "B", attemptedAt: at, attempts: [{ at, answerKey: "B", status: "incorrect", timeSpentSeconds: 42 }],
      notes: "Invented note", annotations: [{
        id: "invented-mark", target: "stem", startOffset: 0, endOffset: 5, exactText: "Which", prefix: "", suffix: " invented",
        tone: "yellow", createdAt: at, updatedAt: at, sourceTextHash: "invented", status: "active",
      }],
    });
    const before = { questions: structuredClone(store().questions), review: store().documents.find(document => document.id === review.id)!.rawText };

    const again = selection({ data: tabled() });
    const result = await installPrivateLibrary(await resolveLibraryReader(again.entries, again.read));
    // The newer reading would change the earlier table, so the bank is not reinstalled over it.
    expect(result.status).toBe("partial");
    expect(result.warnings.join(" ")).toContain(`changed the structure of ${id} stem. Keep both copies and reconcile it before reinstalling`);
    // Nothing saved is rewritten, duplicated or given another identity: the questions with their bank, answers,
    // marks and notes, and the review the earlier build left, are exactly as they were.
    expect(store().questions).toEqual(before.questions);
    expect(store().documents.find(document => document.id === review.id)!.rawText).toBe(before.review);
  }

  it("leaves an earlier build's install exactly as it was when a newer reading would change a saved table, and says so", async () => {
    // What a build before merged cells (axom-study-bundle@1) saved: patient A's second row shifted left, nothing merged.
    await reinstallOverEarlierTable("tab-1", { type: "table", headers: ["Patient", "Test", "Value"], rows: [["A", "Na", "130"], ["K", "5.8", ""]] }, "axom-study-bundle@1");
  });

  it("leaves an earlier build's install exactly as it was when a newer reading would keep formatting in a saved table", async () => {
    // What a build before formatted cells (axom-study-bundle@3) saved: 10 to the third read as 103, the formula as H2O.
    await reinstallOverEarlierTable("tab-6", { type: "table", headers: ["Test", "Value"], rows: [["Platelets", "150 ×103/µL"], ["Water", "H2O"]] }, "axom-study-bundle@3");
  });
});
