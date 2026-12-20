// ===========================================================================
// An offline study page as an AXOM collection.
//
// Some collections arrive as one self-contained HTML study page. A JSON
// payload inside the page holds its banks and questions; its pictures sit in
// the page's release folder, and the page reads them from its owner's disk
// through file:/// links that no hosted browser page may follow.
//
// This reads that payload and the folder the learner selected, and returns the
// same in-memory catalog and prepared banks as a prepared library. The existing
// installer, readiness rules, review queue and publisher then treat it exactly
// like any other collection. Nothing here writes, and no key is invented:
//
// - a key the original page marks is ready only with that marked page attached;
// - a key from an official exam export is a printed key;
// - a key the page's own review changed or doubted waits for a person;
// - a worked teaching case without a scored answer stays out of scored practice;
// - an exhibit the question needs but the folder lacks holds the question.
// ===========================================================================
import { sha256, readImageInfo, SHOWABLE_IMAGE_TYPES } from "../question-content/assets";
import { assessBank } from "../question-content/assessBank";
import type { AssetRole, QuestionBlock } from "../question-content/blocks";
import {
  MAX_PACKAGE_CHOICES, PACKAGE_SCHEMA_VERSION,
  type AnswerEvidence, type PackageManifest, type PackageQuestion, type QuestionAsset, type QuestionFlag,
} from "../question-content/package";
import { MAX_QUESTION_ATTACHMENT_BYTES, MAX_QUESTION_ATTACHMENTS, MAX_QUESTION_ATTACHMENT_TOTAL_BYTES } from "../questionAttachmentLimits";
import { isPackagingMetadata, safeInputPath, type LibraryInputEntry } from "./inputRoot";
import { studyHtmlToBlocks, studyHtmlToPlainText, studyTableNoteMessage, type StudyTableNote } from "./studyBundleHtml";
import type { PreparedBank, PrivateLibraryCatalog } from "./types";

type Reader = (path: string) => Promise<Uint8Array>;

/** Script ids a study page may use for its embedded question data. */
export const STUDY_BUNDLE_PAYLOAD_IDS = ["axom-study-bundle", "bsce-offline-payload"] as const;
/**
 * Bumped when the conversion below changes what a learner would see. Version 2
 * lays out merged table cells as the page shows them. Version 3 reads spans
 * written as character references and splits tags where a browser does.
 * Version 4 keeps sub- and superscripts: as formatting in a table's cells, and
 * as raised or lowered characters in one line of text, so 10³ never reads 103.
 * Version 5 keeps the words of a table inside a cell apart and holds its question.
 * Version 6 keeps a cell's words apart at paragraphs, list items and rules, and
 * holds a question whose formula, drawing, picture or struck-through words AXOM
 * does not show. Version 7 holds a key whose fields the page wrote in a form
 * AXOM cannot read, or whose scoring status it does not know. Version 8 reads a
 * script, style, embedded page or noscript to its own end tag, as a browser
 * does, so words after one that holds tag-like text are kept. Version 9 ends a
 * comment where a browser ends it, and holds a question whose comment, script
 * or style never ends, or whose noscript has words.
 */
export const STUDY_BUNDLE_CONVERTER = "axom-study-bundle@9";
/**
 * The largest study page read in one piece. A page with 30,000 questions is
 * about 240 MiB. The page is decoded to one string and browsers cap a string
 * near 512 MiB, so this leaves room without nearing that limit.
 */
export const STUDY_PAGE_MAX_BYTES = 384 * 1024 * 1024;
/** Teaching pages attached per question, after its exhibits and answer page. */
export const STUDY_TEACHING_PAGES_PER_QUESTION = 3;
const MAX_STUDY_QUESTIONS = 50_000;
const MAX_STUDY_BANKS = 2_000;
const MAX_IMAGE_PIXELS = 64_000_000;
const PAGE_CANDIDATES = 8;
const READ_CONCURRENCY = 6;

// --- reading the page ----------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string => typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
const positive = (value: unknown): number | undefined => {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : Number.NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const clip = (value: string, length: number): string => value.length <= length ? value : `${value.slice(0, length - 1).trimEnd()}…`;
/** Text placed inside a rich_text block: the formatting tags stay AXOM's own. */
const escapeRichText = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The embedded payload, or undefined when the page carries none. */
export function extractStudyBundlePayload(html: string): unknown {
  for (const id of STUDY_BUNDLE_PAYLOAD_IDS) {
    const open = new RegExp(`<script\\b[^>]*\\bid\\s*=\\s*["']${id}["'][^>]*>`, "i").exec(html);
    if (!open) continue;
    const start = open.index + open[0].length;
    const end = html.indexOf("</script>", start);
    if (end === -1) throw new Error("The study page's question data is cut off. Save the complete page again, then retry.");
    try {
      return JSON.parse(html.slice(start, end));
    } catch {
      throw new Error("The study page's question data could not be read. Save the complete page again, then retry.");
    }
  }
  return undefined;
}

export interface StudyBank {
  id: string;
  title: string;
  term: string;
  module: string;
  kind: string;
  sourceGroup: string;
}

export interface StudyBundle {
  version: string;
  builtUtc?: string;
  releaseFileBase: string;
  bundleMarker?: string;
  banks: StudyBank[];
  questions: Record<string, unknown>[];
  sources: Record<string, { filename?: string }>;
  /** Route keys the page resolves to release files (lecture pages, asset aliases). */
  routes: Map<string, string>;
}

/** Check the payload's shape. Field values are read defensively during conversion. */
export function readStudyBundle(payload: unknown): StudyBundle {
  const root = isRecord(payload) ? payload : undefined;
  const content = root && isRecord(root.questions) ? root.questions : undefined;
  const banks = content && Array.isArray(content.banks) ? content.banks : undefined;
  const questions = content && Array.isArray(content.questions) ? content.questions : undefined;
  if (!root || !content || !banks || !questions) throw new Error("This page does not hold an AXOM-readable question collection.");
  if (!questions.length) throw new Error("The study page holds no questions.");
  if (questions.length > MAX_STUDY_QUESTIONS || banks.length > MAX_STUDY_BANKS) throw new Error("This study page is larger than AXOM can install at once. Split it into smaller pages.");
  const routes = new Map<string, string>();
  for (const key of ["imageRoutes", "assets"] as const) {
    const table = root[key];
    if (!isRecord(table)) continue;
    for (const [route, target] of Object.entries(table)) {
      const value = typeof target === "string" ? target : isRecord(target) ? str(target.file) : "";
      if (value && !routes.has(route)) routes.set(route, value);
    }
  }
  const sources: StudyBundle["sources"] = {};
  if (isRecord(root.sources)) {
    for (const [id, source] of Object.entries(root.sources)) {
      if (isRecord(source)) sources[id] = { filename: str(source.filename) || undefined };
    }
  }
  return {
    version: str(content.version) || "Study page",
    builtUtc: str(root.builtUtc) || undefined,
    releaseFileBase: str(root.releaseFileBase),
    bundleMarker: str(root.bundleMarker) || undefined,
    banks: banks.filter(isRecord).map(bank => ({
      id: str(bank.id), title: str(bank.title) || str(bank.id), term: str(bank.term), module: str(bank.module),
      kind: str(bank.kind), sourceGroup: str(bank.sourceGroup),
    })).filter(bank => bank.id),
    questions: questions.filter(isRecord),
    sources,
    routes,
  };
}

/** A page path or image link, as a path inside the page's release folder. */
export function studyReleasePath(bundle: Pick<StudyBundle, "releaseFileBase" | "routes">, value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let path = value.trim();
  if (!path) return undefined;
  path = bundle.routes.get(path) ?? path;
  if (bundle.releaseFileBase && path.startsWith(bundle.releaseFileBase)) path = path.slice(bundle.releaseFileBase.length);
  else if (/^file:/i.test(path)) {
    const at = path.lastIndexOf("/release/");
    if (at === -1) return undefined;
    path = path.slice(at + "/release/".length);
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) return undefined;
  path = path.split(/[?#]/)[0];
  try { path = decodeURIComponent(path); } catch { return undefined; }
  path = path.replace(/^\.\//, "").replace(/^work\/(?=(?:all_esofts_assets|cumulative_assets|t3t4_assets|t1-assets)\/)/, "");
  if (!path) return undefined;
  try { return safeInputPath(path); } catch { return undefined; }
}

// --- filing --------------------------------------------------------------------

const slug = (value: string): string => value.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 72).replace(/-+$/, "");

/** Term 1–5 from the page's own label; a cumulative collection has none (0). */
export function studyTermNumber(label: string): number {
  const match = /^\s*(?:term|t)\s*([1-5])\s*$/i.exec(label);
  return match ? Number(match[1]) : 0;
}

function studyModule(bank: StudyBank): string {
  const module = bank.module.replace(/\s+/g, " ").trim();
  if (!module || /^cumulative(?: esofts?)?$/i.test(module)) return "Cumulative";
  return clip(module.replace(/[/\\]/g, "-"), 80);
}

// --- answer keys ---------------------------------------------------------------

export interface StudyKeyDecision {
  /** Present only when the page states a key that is one of the choices. */
  label?: string;
  evidence?: AnswerEvidence;
  /** Why a person must look before the key is scored. */
  hold?: string;
  /** Written for the study set by its author, not a faculty question. */
  authored: boolean;
}

/** Words that put a key in doubt wherever they appear in the page's answer basis. */
const KEY_DOUBT = /\b(?:guess(?:ed|es|ing)?|unmarked|unverified|unconfirmed|uncertain|unclear|unknown|unresolved|insufficient|inconclusive|ambiguous|ambiguity|unavailable|missing|absent|disputed|questionable|conflict(?:s|ing)?|discrepanc(?:y|ies)|contradict(?:s|ed|ion|ory)?|disagree(?:s|d|ment)?|illegible|unreadable)\b/;
/** A negation up to three words before what would otherwise be evidence: "no official key", "no unique source checkmark". */
const NEGATED_EVIDENCE = /\b(?:no|not|none|without|never|cannot|lacks?|lacking)\b(?:[^a-z0-9]+[a-z0-9-]+){0,3}?[^a-z0-9]+(?:keys?|keyed|marks?|marked|markings?|check ?marks?|checked|answers?|flags?|labels?|evidence)\b/;
/** A key read from a printed key or a structured archive's answer flag. */
const PRINTED_KEY = /\b(?:correct-choice flag|options and key from|official (?:answer )?key|printed (?:answer )?key)\b/;
/** A key read from a mark on a source page. */
const SOURCE_MARK = /\b(?:check ?marks?|checked answer|marked|marks|marking|green|bold|highlighted|circled|ticked)\b/;
/** The page's clinical review rewrote the item or its key. */
const REWRITTEN_KEY = /\b(?:targeted authored clinical correction|clinical review answer|authored source correction)\b/;
const KNOWN_ANSWER_STATUS = new Set(["", "official-key-recovered"]);
const KNOWN_CLINICAL_STATUS = new Set(["", "source-checked"]);
const KNOWN_SCORING_STATUS = new Set(["", "manual-teaching-case"]);
/** Key fields the page writes as true or false. */
const KEY_FLAG_FIELDS = ["manual", "scorable"] as const;
/** Key fields the page writes as text. */
const KEY_TEXT_FIELDS = ["scoringStatus", "clinicalStatus", "sourceAnswerStatus", "answerProvenance", "source_answer_basis", "originalSourceCorrect"] as const;
/** Holds the page writes as true or false, text, a list or an object. */
const KEY_HOLD_FIELDS = ["clinicalHold", "sourceKeyConflict"] as const;

/** A stated hold: true, an object or text other than "false". Absent, null and false hold nothing. */
function statedHold(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "string") return value.trim() !== "" && value.trim().toLowerCase() !== "false";
  return isRecord(value) || Array.isArray(value);
}

/** A key field's text: a value that is not text reads as not written here, and `unreadableKeyFields` holds it. */
const keyText = (value: unknown): string => typeof value === "string" ? value.trim() : "";

/**
 * The key fields the page wrote in a form AXOM cannot read. Absent and null
 * read as not written. Any other value of the wrong kind holds the key, even
 * 0 or 1 or the text "true", because AXOM cannot tell what it meant.
 */
function unreadableKeyFields(question: Record<string, unknown>): string[] {
  const written = (value: unknown) => value !== undefined && value !== null;
  return [
    ...KEY_FLAG_FIELDS.filter(field => written(question[field]) && typeof question[field] !== "boolean"),
    ...KEY_TEXT_FIELDS.filter(field => written(question[field]) && typeof question[field] !== "string"),
    ...KEY_HOLD_FIELDS.filter(field => {
      const value = question[field];
      return written(value) && typeof value !== "boolean" && typeof value !== "string" && !isRecord(value) && !Array.isArray(value);
    }),
  ];
}

/**
 * Where the page says its key came from, mapped onto AXOM's evidence. The
 * mapping never upgrades evidence and fails closed: evidence needs an
 * affirmative statement, any doubt or negated evidence in the page's words
 * withholds it, and a basis AXOM does not recognise holds the key for a
 * person with the page's own words. A mark on a page is a source mark, and a
 * key the page's own review changed is held. A key field the page wrote in a
 * form AXOM cannot read, or a scoring status it does not know, holds the key;
 * absent and null read as not written.
 */
export function studyKeyDecision(question: Record<string, unknown>, bank: Pick<StudyBank, "kind">): StudyKeyDecision {
  const letters = list(question.choices).flatMap(choice => isRecord(choice) && str(choice.letter) ? [str(choice.letter)] : []);
  const correct = str(question.correct);
  const parts = [keyText(question.answerProvenance), keyText(question.source_answer_basis)]
    .map(part => part.replace(/\s+/g, " ").trim()).filter(Boolean);
  const lowered = parts.map(part => part.toLowerCase());
  const authored = bank.kind === "prediction" || lowered.some(part => /\boriginal practice question written for this study set\b/.test(part));
  const scoring = keyText(question.scoringStatus);
  if (question.manual === true || question.scorable === false || scoring === "manual-teaching-case") {
    return { authored, hold: "The study page marks this item as a worked teaching case without a scored answer." };
  }
  if (!correct || !letters.includes(correct)) {
    return { authored, hold: "The study page gives this item no scored answer, so it stays out of scored practice." };
  }
  const doubts: string[] = [];
  const unreadable = unreadableKeyFields(question);
  if (unreadable.length) doubts.push(`The study page's key fields could not be read: ${unreadable.join(", ")}.`);
  if (!KNOWN_SCORING_STATUS.has(scoring)) doubts.push(`The study page's scoring status is "${clip(scoring, 80)}".`);
  const doubtful = parts.filter((_, index) => KEY_DOUBT.test(lowered[index]) || NEGATED_EVIDENCE.test(lowered[index]));
  if (doubtful.length) doubts.push(`The study page's answer basis does not give a clear key: "${clip(doubtful.join(" | "), 240)}"`);
  // Evidence the page states affirmatively, never upgraded and never kept beside doubt.
  const evidence: AnswerEvidence | undefined = doubtful.length ? undefined
    : authored || lowered.some(part => PRINTED_KEY.test(part)) ? "printed-key"
      : lowered.some(part => SOURCE_MARK.test(part)) ? "source-mark-verified"
        : undefined;
  if (!evidence && !doubtful.length) {
    doubts.push(parts.length
      ? `AXOM does not recognise where the study page says this key came from: "${clip(parts.join(" | "), 240)}"`
      : "The study page does not say where this key came from.");
  }
  const original = keyText(question.originalSourceCorrect);
  if (original && original !== correct) doubts.push(`The original source keys ${original}; the study page changed it to ${correct}.`);
  const markedValue = question.source_marked_letters;
  // Each mark is a choice's letter written as text: a blank, a number or an object is not a mark AXOM can read.
  if (markedValue !== undefined && markedValue !== null
    && (!Array.isArray(markedValue) || markedValue.some(mark => typeof mark !== "string" || !mark.trim()))) {
    doubts.push("The study page's record of the original page's marks could not be read.");
  } else {
    const marked = [...new Set(list(markedValue).map(str).filter(Boolean))];
    if (marked.length > 1) doubts.push(`The original page marks more than one choice: ${marked.join(", ")}.`);
    else if (marked.length === 1 && marked[0] !== correct) doubts.push(`The original page marks ${marked[0]}; the study page keys ${correct}.`);
  }
  if (statedHold(question.sourceKeyConflict)) doubts.push("The study page records a conflict between the original key and this key.");
  if (statedHold(question.clinicalHold)) {
    const note = keyText(question.clinicalHold);
    doubts.push(note ? `Clinical review note: ${clip(note, 240)}` : "The study page holds this key for clinical review.");
  }
  const clinicalStatus = keyText(question.clinicalStatus);
  if (["source-conflict", "held"].includes(clinicalStatus)) doubts.push("The study page's clinical review left this key unresolved.");
  else if (!KNOWN_CLINICAL_STATUS.has(clinicalStatus)) doubts.push(`The study page's clinical review status is "${clip(clinicalStatus, 80)}".`);
  const answerStatus = keyText(question.sourceAnswerStatus);
  if (answerStatus === "conflicting-official-markings") doubts.push("The original page carries conflicting answer marks.");
  else if (!KNOWN_ANSWER_STATUS.has(answerStatus)) doubts.push(`The study page's answer status is "${clip(answerStatus, 80)}".`);
  if (lowered.some(part => REWRITTEN_KEY.test(part))) {
    doubts.push("The study page's clinical review rewrote this item or its key. Check it against the original page.");
  }
  return { label: correct, ...(evidence ? { evidence } : {}), ...(doubts.length ? { hold: doubts.join(" ") } : {}), authored };
}

// --- explanations --------------------------------------------------------------

function texts(value: unknown, depth = 0): string[] {
  if (depth > 4) return [];
  if (typeof value === "string") return value.trim() ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(item => texts(item, depth + 1));
  if (isRecord(value)) return Object.values(value).flatMap(item => texts(item, depth + 1));
  return [];
}

function choiceNotes(question: Record<string, unknown>, labels: readonly string[], tables?: Set<StudyTableNote>): Map<string, string> {
  const notes = new Map<string, string>();
  const add = (label: string, text: unknown) => {
    const plain = studyHtmlToPlainText(typeof text === "string" ? text : "", tables).replace(/\s+/g, " ").trim();
    if (labels.includes(label) && plain && !notes.has(label)) notes.set(label, plain);
  };
  const explanations = question.choiceExplanations;
  if (Array.isArray(explanations)) {
    for (const entry of explanations) if (isRecord(entry)) add(str(entry.letter), entry.text);
  } else if (isRecord(explanations)) {
    for (const [label, text] of Object.entries(explanations)) add(label.trim(), text);
  }
  const explanation = isRecord(question.explanation) ? question.explanation : undefined;
  if (!notes.size && explanation && Array.isArray(explanation.option_notes)) {
    explanation.option_notes.forEach((text, index) => { if (labels[index]) add(labels[index], text); });
  }
  return notes;
}

const heading = (label: string): QuestionBlock => ({ type: "rich_text", html: `<b>${escapeRichText(label)}</b>` });

/**
 * Reasoning, mechanism, clues and choice-by-choice teaching, in the page's
 * order. A table or other markup it cannot show exactly as the page does adds
 * to `tables`, also from a part left out because its words are empty or were
 * already shown: a formula alone reads as no words, and one beside words
 * already shown reads as those words.
 */
export function studyExplanationBlocks(question: Record<string, unknown>, labels: readonly string[], correct?: string, tables?: Set<StudyTableNote>): QuestionBlock[] {
  const blocks: QuestionBlock[] = [];
  const seen = new Set<string>();
  const section = (label: string | undefined, value: unknown) => {
    const body: QuestionBlock[] = [];
    for (const part of texts(value)) {
      const plain = studyHtmlToPlainText(part, tables).replace(/\s+/g, " ").trim();
      if (!plain || seen.has(plain)) continue;
      seen.add(plain);
      body.push(...studyHtmlToBlocks(part, tables));
    }
    if (!body.length) return;
    if (label) blocks.push(heading(label));
    blocks.push(...body);
  };
  const explanation = question.explanation;
  const notes = choiceNotes(question, labels, tables);
  if (typeof explanation === "string") section(undefined, explanation);
  else if (isRecord(explanation)) {
    section(undefined, explanation.reasoning);
    section("Mechanism", explanation.mechanism);
    section("Clues in the stem", explanation.clues);
    if (!notes.size) section("Why the other choices fail", explanation.distractors);
    const highYield = texts(explanation.highYield).map(text => studyHtmlToPlainText(text, tables)).filter(Boolean).join(" ");
    if (highYield && !seen.has(highYield)) { seen.add(highYield); blocks.push({ type: "callout", tone: "note", text: `High yield: ${highYield}` }); }
  }
  if (!blocks.length) section(undefined, question.answerText);
  if (notes.size) {
    blocks.push(heading("Choice by choice"));
    for (const label of labels) {
      const note = notes.get(label);
      if (!note) continue;
      const mark = label === correct ? " (answer)" : "";
      blocks.push({ type: "rich_text", html: `<b>${escapeRichText(`${label}${mark}.`)}</b> ${escapeRichText(note)}` });
    }
  }
  const sourceNote = isRecord(explanation) ? texts(explanation.sourceNote).map(text => studyHtmlToPlainText(text, tables)).filter(Boolean).join(" ") : "";
  if (sourceNote) blocks.push({ type: "callout", tone: "note", text: `Source note: ${sourceNote}` });
  return blocks;
}

// --- pictures --------------------------------------------------------------------

interface PlannedImage {
  path: string;
  role: AssetRole;
  placement: "stem" | "explanation";
  required: boolean;
  caption?: string;
  alt: string;
  sourceFile?: string;
  sourcePage?: number;
}

interface ImageFacts {
  checksum: string;
  byteSize: number;
  mimeType: string;
  width: number;
  height: number;
  selectionPath: string;
}

const EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

function frontExhibit(question: Record<string, unknown>): unknown {
  // The page's own rule: an answer page may also show the keys of
  // neighbouring questions, so it is never the exhibit before an answer.
  if (str(question.exhibitImage)) return question.exhibitImage;
  if (question.exhibitSafe !== true || question.imageMayReveal === true || !str(question.image) || question.image === question.answerImage) return undefined;
  return question.image;
}

function teachingReferences(question: Record<string, unknown>): Array<{ image: unknown; title: string; page?: number }> {
  const references: Array<{ image: unknown; title: string; page?: number }> = [];
  for (const ref of [...list(question.lectureRefs), ...list(question.peerReviewRefs), ...list(question.associatedSlides)]) {
    if (!isRecord(ref)) continue;
    const evidence = isRecord(ref.verificationEvidence) ? str(ref.verificationEvidence.status) : "";
    const verified = (evidence ? evidence === "verified" && ref.verified !== false : ref.verified === true) && str(ref.sourceRole) !== "original-question-context";
    const paired = evidence === "partial" && str(ref.reviewDisplay) === "paired-context";
    if (!(verified || paired) || str(ref.reviewDisplay) === "additional-supplement") continue;
    const title = clip((str(ref.title) || str(ref.originalFilename) || "Course page").replace(/\.pdf$/i, "").replace(/_/g, " ").replace(/\s+/g, " "), 120);
    references.push({ image: ref.image, title, page: positive(ref.originalPage) ?? positive(ref.page) });
  }
  return references;
}

function referenceLines(question: Record<string, unknown>): string[] {
  const lines: string[] = [];
  for (const ref of list(question.lectureRefs)) {
    if (!isRecord(ref)) continue;
    const title = clip((str(ref.title) || str(ref.originalFilename) || "").replace(/\.pdf$/i, "").replace(/_/g, " ").replace(/\s+/g, " "), 120);
    const page = positive(ref.originalPage) ?? positive(ref.page);
    const file = clip(str(ref.originalFilename).replace(/\.pdf$/i, ""), 80);
    const line = [file && file !== title ? file : "", title, page ? `p. ${page}` : ""].filter(Boolean).join(" · ");
    if (line && !lines.includes(line)) lines.push(line);
    if (lines.length === 8) break;
  }
  return lines;
}

// --- the selection -----------------------------------------------------------------

export interface StudyBundleReport {
  banks: number;
  questions: number;
  ready: number;
  held: number;
  imagesAttached: number;
  imagesMissing: number;
  /** Exhibits a question needs that the selected folder did not hold. */
  missingExhibits: number;
  pagePath: string;
  releaseRoot: string;
}

interface Selection {
  byPath: Map<string, LibraryInputEntry>;
  read: Reader;
}

async function findStudyPage(pagePaths: readonly string[], selection: Selection): Promise<{ path: string; bundle: StudyBundle }> {
  const candidates = [...pagePaths]
    .map(path => selection.byPath.get(path))
    .filter((entry): entry is LibraryInputEntry => Boolean(entry) && entry!.byteSize > 0 && entry!.byteSize <= STUDY_PAGE_MAX_BYTES)
    .sort((left, right) => right.byteSize - left.byteSize || left.path.localeCompare(right.path))
    .slice(0, PAGE_CANDIDATES);
  const found: Array<{ path: string; bundle: StudyBundle }> = [];
  for (const entry of candidates) {
    const html = new TextDecoder("utf-8").decode(await selection.read(entry.path));
    if (!STUDY_BUNDLE_PAYLOAD_IDS.some(id => html.includes(id))) continue;
    const payload = extractStudyBundlePayload(html);
    if (payload === undefined) continue;
    found.push({ path: entry.path, bundle: readStudyBundle(payload) });
  }
  if (found.length > 1) throw new Error("Several study pages were selected. Choose one study page folder at a time.");
  if (!found.length) {
    // A page over the cap is never read, so say so instead of reporting no page at all.
    const largest = [...pagePaths].map(path => selection.byPath.get(path))
      .filter((entry): entry is LibraryInputEntry => Boolean(entry) && entry!.byteSize > STUDY_PAGE_MAX_BYTES)
      .sort((left, right) => right.byteSize - left.byteSize)[0];
    if (largest) {
      const mib = (bytes: number) => Math.ceil(bytes / 1024 / 1024);
      throw new Error(`${largest.path.split("/").pop()} is ${mib(largest.byteSize)} MiB. AXOM reads a study page of up to ${mib(STUDY_PAGE_MAX_BYTES)} MiB at once. Save the bank as smaller study pages and import each from its own folder.`);
    }
    throw new Error("No AXOM study page was found in the selection. Choose the folder that holds the study page (.html) and its pictures. For PDFs, Word files or question text, use Question Bank > Import files.");
  }
  return found[0];
}

/** Where the page's release folder sits inside the selection. */
function releaseRoot(bundle: StudyBundle, pagePath: string, selection: Selection): string {
  const pageDirectory = pagePath.includes("/") ? pagePath.slice(0, pagePath.lastIndexOf("/") + 1) : "";
  const marker = bundle.bundleMarker ? studyReleasePath(bundle, bundle.bundleMarker) : undefined;
  if (marker) {
    const roots = [...selection.byPath.keys()].filter(path => path === marker || path.endsWith(`/${marker}`)).map(path => path.slice(0, path.length - marker.length));
    if (roots.length === 1) return roots[0];
  }
  const sample: string[] = [];
  for (const question of bundle.questions) {
    for (const value of [question.answerImage, question.exhibitImage, question.image]) {
      const path = studyReleasePath(bundle, value);
      if (path) sample.push(path);
    }
    if (sample.length >= 200) break;
  }
  let best = pageDirectory, hits = -1;
  for (const root of [...new Set([pageDirectory, `${pageDirectory}release/`, "", "release/"])]) {
    const count = sample.filter(path => selection.byPath.has(`${root}${path}`)).length;
    if (count > hits) { best = root; hits = count; }
  }
  return best;
}

async function measureImage(path: string, root: string, selection: Selection): Promise<ImageFacts | string> {
  const selectionPath = `${root}${path}`;
  const entry = selection.byPath.get(selectionPath);
  if (!entry) return `${path.split("/").pop()} is not in the selected folder`;
  if (entry.byteSize <= 0 || entry.byteSize > MAX_QUESTION_ATTACHMENT_BYTES) return `${path.split("/").pop()} is larger than AXOM's 8 MiB image limit`;
  const bytes = await selection.read(selectionPath);
  const info = readImageInfo(bytes);
  if (!info || !SHOWABLE_IMAGE_TYPES.has(info.mimeType) || !info.width || !info.height || info.width * info.height > MAX_IMAGE_PIXELS) {
    return `${path.split("/").pop()} is not a readable PNG, JPEG, GIF or WebP picture`;
  }
  return { checksum: await sha256(bytes), byteSize: bytes.length, mimeType: info.mimeType, width: info.width, height: info.height, selectionPath };
}

async function measureAll(paths: Iterable<string>, root: string, selection: Selection, cache: Map<string, ImageFacts | string>): Promise<void> {
  const pending = [...new Set(paths)].filter(path => !cache.has(path));
  for (let at = 0; at < pending.length; at += READ_CONCURRENCY) {
    const batch = pending.slice(at, at + READ_CONCURRENCY);
    const results = await Promise.all(batch.map(path => measureImage(path, root, selection).catch(() => `${path.split("/").pop()} could not be read`)));
    batch.forEach((path, index) => cache.set(path, results[index]));
  }
}

// --- conversion --------------------------------------------------------------------

interface ConvertedBank {
  bank: PreparedBank;
  checksum: string;
  module: string;
  title: string;
  aliases: Map<string, string>;
  ready: number;
  review: number;
  attached: number;
  missing: number;
  missingExhibits: number;
}

const QUESTION_LIMIT_NOTE = `Only ${MAX_QUESTION_ATTACHMENTS} pictures fit one question; further teaching pages stay listed as references.`;

function planImages(bundle: StudyBundle, question: Record<string, unknown>, sourceFile: string): PlannedImage[] {
  const planned: PlannedImage[] = [];
  const add = (value: unknown, image: Omit<PlannedImage, "path">) => {
    const path = studyReleasePath(bundle, value);
    if (path && !planned.some(entry => entry.path === path && entry.placement === image.placement)) planned.push({ ...image, path });
  };
  const caption = str(question.exhibitCaption) || undefined;
  add(frontExhibit(question), { role: "question", placement: "stem", required: true, alt: "Question exhibit", ...(caption ? { caption } : {}) });
  for (const extra of list(question.safeExtraImages)) add(extra, { role: "question", placement: "stem", required: true, alt: "Continuation exhibit" });
  const answerPage = positive(question.answerPage) ?? positive(question.sourcePage);
  add(question.answerImage, {
    role: "answer_reveal", placement: "explanation", required: false, alt: "Original answer page", caption: `Original answer page${answerPage ? ` · p. ${answerPage}` : ""}`,
    sourceFile, ...(answerPage ? { sourcePage: answerPage } : {}),
  });
  for (const item of [...list(question.answerExtraImages), ...list(question.explanation_images), ...(list(question.safeExtraImages).length ? [] : list(question.extraImages))]) {
    const value = isRecord(item) ? item.image ?? item.url : item;
    add(value, { role: "answer_reveal", placement: "explanation", required: false, alt: "Original answer continuation", caption: isRecord(item) && str(item.caption) ? str(item.caption) : "Original answer continuation" });
  }
  let teaching = 0;
  for (const reference of teachingReferences(question)) {
    if (teaching >= STUDY_TEACHING_PAGES_PER_QUESTION) break;
    const before = planned.length;
    add(reference.image, { role: "explanation", placement: "explanation", required: false, alt: `Course page: ${reference.title}`, caption: `${reference.title}${reference.page ? ` · p. ${reference.page}` : ""}` });
    if (planned.length > before) teaching += 1;
  }
  return planned;
}

function convertQuestion(
  bundle: StudyBundle, bank: StudyBank, question: Record<string, unknown>, sourceChecksum: string, pageName: string,
  images: Map<string, ImageFacts | string>, assetIds: Set<string>,
): { question: PackageQuestion; attached: number; missing: number; missingExhibit: boolean; aliases: Array<[string, string]> } {
  const id = str(question.id);
  // Tables AXOM cannot show exactly as the page does, by where they are: each holds the question.
  const tables = new Map<string, Set<StudyTableNote>>([["stem", new Set()]]);
  const tablesIn = (place: string) => {
    const found = tables.get(place) ?? new Set<StudyTableNote>();
    tables.set(place, found);
    return found;
  };
  const choices = list(question.choices).flatMap((choice, index) => {
    if (!isRecord(choice)) return [];
    const label = str(choice.letter) || String.fromCharCode(65 + index);
    const blocks = studyHtmlToBlocks(choice.text, tablesIn(`choice ${label}`));
    const fallback = studyHtmlToPlainText(choice.text);
    return [{ id: slug(label) || `choice-${index + 1}`, label, blocks: blocks.length ? blocks : fallback ? [{ type: "text" as const, text: fallback }] : [] }];
  });
  const labels = choices.map(choice => choice.label);
  const decision = studyKeyDecision(question, bank);
  const sourceId = str(question.sourceId);
  const sourceFile = bundle.sources[sourceId]?.filename || str(question.source_path).split("/").pop() || pageName;
  const flags: QuestionFlag[] = [];
  if (decision.hold) flags.push({ type: "answer_needs_review", message: decision.hold });
  if (decision.authored) flags.push({ type: "student_source", message: "Written for this study set by its author. It is not a faculty exam question." });

  const stem = studyHtmlToBlocks(question.stem, tablesIn("stem"));
  const explanation = studyExplanationBlocks(question, labels, decision.label, tablesIn("explanation"));
  for (const [place, found] of tables) for (const note of found) flags.push({ type: "table_parse_uncertain", message: studyTableNoteMessage(note, place) });
  const assets: QuestionAsset[] = [];
  const aliases: Array<[string, string]> = [];
  let attached = 0, missing = 0, total = 0, missingExhibit = false;
  const questionKey = slug(id) || "question";
  const answerBlocks: QuestionBlock[] = [];
  const teachingBlocks: QuestionBlock[] = [];
  for (const image of planImages(bundle, question, sourceFile)) {
    const facts = images.get(image.path);
    if (typeof facts !== "object") {
      missing += 1;
      if (image.required) {
        missingExhibit = true;
        flags.push({ type: "missing_required_media", message: `The exhibit this question shows was not found: ${facts ?? image.path}. Choose the complete study page folder, then install again.` });
      }
      continue;
    }
    if (assets.length >= MAX_QUESTION_ATTACHMENTS || total + facts.byteSize > MAX_QUESTION_ATTACHMENT_TOTAL_BYTES) {
      if (image.required) {
        missingExhibit = true;
        flags.push({ type: "missing_required_media", message: `This question's exhibits exceed AXOM's picture limits. ${QUESTION_LIMIT_NOTE}` });
      }
      continue;
    }
    let assetId = `${questionKey}-img${assets.length + 1}`;
    for (let suffix = 2; assetIds.has(assetId); suffix += 1) assetId = `${questionKey}-img${assets.length + 1}-${suffix}`;
    assetIds.add(assetId);
    const filename = `${facts.checksum.slice(7, 47)}.${EXTENSION[facts.mimeType] ?? "img"}`;
    assets.push({
      id: assetId, filename, mimeType: facts.mimeType, width: facts.width, height: facts.height, byteSize: facts.byteSize,
      role: image.role, questionId: id, checksum: facts.checksum, derivation: "page-render",
      ...(image.sourceFile ? { sourceFile: image.sourceFile } : {}),
      ...(image.sourcePage ? { sourcePage: image.sourcePage } : {}),
    });
    aliases.push([filename, facts.selectionPath]);
    total += facts.byteSize;
    attached += 1;
    const block: QuestionBlock = { type: "image", assetId, alt: image.alt, ...(image.caption ? { caption: image.caption } : {}) };
    if (image.placement === "stem") stem.push(block);
    else if (image.role === "answer_reveal") answerBlocks.push(block);
    else teachingBlocks.push(block);
  }
  const references = referenceLines(question);
  const basis = clip(str(question.answerProvenance) || str(question.source_answer_basis), 400);
  const evidence: QuestionBlock[] = [
    ...answerBlocks,
    ...(teachingBlocks.length ? [heading("Course pages"), ...teachingBlocks] : []),
    ...(references.length ? [heading("Associated course pages"), { type: "text" as const, text: references.join("\n") }] : []),
    ...(basis ? [{ type: "callout" as const, tone: "note" as const, text: `Answer basis in the study page: ${basis}` }] : []),
  ];
  const fullExplanation = [...explanation, ...evidence];
  const number = positive(question.number) ?? positive(question.source_question_number);
  const page = positive(question.sourcePage) ?? positive(question.source_page);
  const pageEnd = positive(question.source_end_page);
  const answerPage = positive(question.answerPage);
  const converted: PackageQuestion = {
    id,
    discipline: studyModule(bank),
    source: {
      filename: sourceFile,
      ...(page ? { page } : {}),
      ...(page && pageEnd && pageEnd >= page ? { pageEnd } : {}),
      ...(answerPage ? { answerEvidencePage: answerPage } : {}),
      ...(number ? { questionNumber: number } : {}),
    },
    stem,
    choices,
    ...(decision.label ? { correctAnswer: { labels: [decision.label], ...(decision.evidence ? { evidence: decision.evidence } : {}) } } : {}),
    ...(fullExplanation.length ? { explanation: fullExplanation } : {}),
    assets,
    ...(flags.length ? { flags } : {}),
    provenance: {
      method: decision.authored ? "authored" : "pdf-import",
      tool: STUDY_BUNDLE_CONVERTER,
      ...(bundle.builtUtc ? { createdAt: bundle.builtUtc } : {}),
      sourceChecksum: `sha256:${sourceChecksum}`,
      notes: clip(`From the study page ${pageName} (${bundle.version}), bank ${bank.title}.`, 400),
    },
  };
  return { question: converted, attached, missing, missingExhibit, aliases };
}

/** Content identity of one bank: its own records with release paths made relative. */
async function bankIdentity(bundle: StudyBundle, bank: StudyBank, questions: readonly Record<string, unknown>[]): Promise<string> {
  let text = JSON.stringify({ format: "axom-study-bank", version: bundle.version, bank, questions });
  if (bundle.releaseFileBase) text = text.split(bundle.releaseFileBase).join("release:/");
  return (await sha256(new TextEncoder().encode(text))).slice(7);
}

function bankRawText(bank: StudyBank, questions: readonly PackageQuestion[], pageName: string, version: string): string {
  const lines = [`${bank.title}`, `${questions.length} questions from the study page ${pageName} (${version}).`, ""];
  for (const question of questions) {
    const stem = question.stem.flatMap(block => block.type === "text" ? [block.text] : block.type === "rich_text" ? [studyHtmlToPlainText(block.html)] : []).join(" ");
    lines.push(`${question.source.questionNumber ?? "-"}. ${clip(stem.replace(/\s+/g, " "), 180)}`);
  }
  return lines.join("\n");
}

export interface StudyBundleLibrary {
  read: Reader;
  report: StudyBundleReport;
}

/**
 * Build the prepared library for one study page and its folder. Every picture
 * is read and measured once here, then read again and verified by the
 * installer. Returns the reader the installer and publisher already accept.
 */
export async function resolveStudyBundle(
  pagePaths: readonly string[], entries: readonly LibraryInputEntry[], read: Reader,
): Promise<StudyBundleLibrary> {
  // Only paths the page uses are read. A file with an unreadable name, or a
  // name given twice, can never be one of them.
  const byPath = new Map<string, LibraryInputEntry>();
  const ambiguous = new Set<string>();
  for (const entry of entries) {
    let path: string;
    try { path = safeInputPath(entry.path); } catch { continue; }
    if (isPackagingMetadata(path) || !Number.isSafeInteger(entry.byteSize) || entry.byteSize < 0) continue;
    if (byPath.has(path)) ambiguous.add(path);
    byPath.set(path, entry);
  }
  for (const path of ambiguous) byPath.delete(path);
  const selection: Selection = {
    byPath,
    read: async path => {
      const entry = byPath.get(safeInputPath(path));
      if (!entry) throw new Error(`Missing study page file: ${path.split("/").pop()}.`);
      const bytes = await read(entry.path);
      if (bytes.length !== entry.byteSize) throw new Error(`The size of ${path.split("/").pop()} changed while importing. Select the folder again.`);
      return bytes;
    },
  };
  const { path: pagePath, bundle } = await findStudyPage(pagePaths, selection);
  const pageName = pagePath.split("/").pop() ?? "study page";
  const root = releaseRoot(bundle, pagePath, selection);

  const byBank = new Map<string, Record<string, unknown>[]>();
  for (const question of bundle.questions) {
    const id = str(question.id), bank = str(question.bank);
    if (!id || !bank) continue;
    byBank.set(bank, [...(byBank.get(bank) ?? []), question]);
  }
  const banks = [...bundle.banks.filter(bank => byBank.has(bank.id))];
  for (const id of byBank.keys()) {
    if (!banks.some(bank => bank.id === id)) banks.push({ id, title: id, term: "", module: "", kind: "", sourceGroup: "" });
  }

  const images = new Map<string, ImageFacts | string>();
  const converted: ConvertedBank[] = [];
  const slugs = new Set<string>();
  const assetIds = new Set<string>();
  for (const bank of banks) {
    const questions = byBank.get(bank.id) ?? [];
    const checksum = await bankIdentity(bundle, bank, questions);
    await measureAll(questions.flatMap(question => planImages(bundle, question, "").map(image => image.path)), root, selection, images);
    let bankSlug = `study-${slug(bank.id) || "bank"}`;
    for (let suffix = 2; slugs.has(bankSlug); suffix += 1) bankSlug = `study-${slug(bank.id) || "bank"}-${suffix}`;
    slugs.add(bankSlug);
    const module = studyModule(bank);
    const term = studyTermNumber(bank.term);
    const manifest: PackageManifest = {
      schemaVersion: PACKAGE_SCHEMA_VERSION,
      course: { name: module, term, week: 0 },
      bank: { id: bankSlug, title: clip(bank.title, 160), discipline: module },
      source: {
        filename: pageName, declaredTitle: clip(bank.title, 160),
        ...(bank.term ? { declaredTerm: bank.term } : {}),
        sourceWeekDeclared: false,
      },
      questionsFile: "questions.json",
      assetsDirectory: "assets",
    };
    const aliases = new Map<string, string>();
    const packageQuestions: PackageQuestion[] = [];
    let attached = 0, missing = 0, missingExhibits = 0;
    for (const question of questions) {
      const result = convertQuestion(bundle, bank, question, checksum, pageName, images, assetIds);
      packageQuestions.push(result.question);
      attached += result.attached;
      missing += result.missing;
      if (result.missingExhibit) missingExhibits += 1;
      for (const [filename, selectionPath] of result.aliases) aliases.set(filename, selectionPath);
    }
    const pkg = { manifest, questions: packageQuestions };
    const assessed = assessBank(pkg, [], [...aliases.keys()].map(name => ({ name })));
    const oversized = packageQuestions.filter(question => question.choices.length > MAX_PACKAGE_CHOICES).length;
    const prepared: PreparedBank = {
      pkg, issues: [], sourceText: { rawText: bankRawText(bank, packageQuestions, pageName, bundle.version) }, sourceBytes: 0,
      notes: [
        `Converted from the study page ${pageName} by ${STUDY_BUNDLE_CONVERTER}. Keys keep the page's stated basis; AXOM's answer review rules decide readiness.`,
        ...(missingExhibits ? [`${missingExhibits} question${missingExhibits === 1 ? " needs an exhibit" : "s need exhibits"} that the selected folder did not hold.`] : []),
        ...(oversized ? [`${oversized} question${oversized === 1 ? " has" : "s have"} more than ${MAX_PACKAGE_CHOICES} choices and stay${oversized === 1 ? "s" : ""} out of scored practice.`] : []),
      ],
    };
    converted.push({ bank: prepared, checksum, module, title: bank.title, aliases, ready: assessed.counts.ready,
      review: assessed.counts["needs-review"] + assessed.counts.unresolved, attached, missing, missingExhibits });
  }

  const virtual = new Map<string, Uint8Array>();
  const aliasPaths = new Map<string, string>();
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const sources: PrivateLibraryCatalog["sources"] = converted.map(entry => {
    const prefix = `_axom-study/${entry.checksum}`;
    const bankFile = `${prefix}/prepared-bank.json`;
    virtual.set(bankFile, encode(entry.bank));
    for (const [filename, selectionPath] of entry.aliases) aliasPaths.set(`${prefix}/assets/${filename}`, selectionPath);
    const reasons = [
      `From the study page ${pageName}.`,
      entry.review ? `${entry.review} held for answer, exhibit or source review.` : "Every question passed AXOM's answer review rules.",
      ...(entry.missingExhibits ? [`${entry.missingExhibits} exhibit${entry.missingExhibits === 1 ? " is" : "s are"} missing from the selected folder.`] : []),
    ];
    return {
      id: `study-${entry.checksum.slice(0, 32)}`, name: entry.title, sourcePath: `${pageName}#${entry.bank.pkg.manifest.bank.id}`,
      checksum: entry.checksum, module: entry.module, status: entry.ready ? "prepared" as const : "review-required" as const,
      reason: reasons.join(" "), bankFile, ready: entry.ready, review: entry.review,
    };
  });
  const identity = (await sha256(encode(converted.map(entry => entry.checksum)))).slice(7);
  const catalog: PrivateLibraryCatalog = {
    format: "axom-private-library", schemaVersion: 1, id: `study-${identity.slice(0, 24)}`,
    version: clip(`${bundle.version}${bundle.builtUtc ? ` · built ${bundle.builtUtc}` : ""}`, 200), templates: [], sources,
  };
  virtual.set("catalog.json", encode(catalog));
  const report: StudyBundleReport = {
    banks: converted.length,
    questions: converted.reduce((total, entry) => total + entry.bank.pkg.questions.length, 0),
    ready: converted.reduce((total, entry) => total + entry.ready, 0),
    held: converted.reduce((total, entry) => total + entry.review, 0),
    imagesAttached: converted.reduce((total, entry) => total + entry.attached, 0),
    imagesMissing: converted.reduce((total, entry) => total + entry.missing, 0),
    missingExhibits: converted.reduce((total, entry) => total + entry.missingExhibits, 0),
    pagePath,
    releaseRoot: root,
  };
  return {
    report,
    read: async path => {
      const key = safeInputPath(path);
      const bytes = virtual.get(key);
      if (bytes) return bytes.slice();
      const actual = aliasPaths.get(key);
      if (!actual) throw new Error(`Missing study page file: ${key.split("/").pop()}. Choose the complete study page folder.`);
      return selection.read(actual);
    },
  };
}
