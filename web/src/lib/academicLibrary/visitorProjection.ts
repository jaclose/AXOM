// ===========================================================================
// The visitor copy of an academic course (decision 004, D1 and D10).
//
// A visitor may practice an offered course but must never receive the account
// package: its catalog names every source, and a bank file carries the whole
// extracted source text and every held question. This module derives the copy
// that may be public from the verified account files, under the "visitor/" path
// prefix that Postgres checks (migration 20261129120000):
//
//   visitor/catalog.json         the sources with visitor questions; no original file
//   visitor/<bank file>          their ready, visitor-scope questions; no source text
//   visitor/<bank dir>/assets/x  the figures those questions use, byte-identical
//
// `projectVisitorCopy` only removes: it never adds, rewrites or re-keys a value.
// `auditVisitorCopy` proves that, independently, before a release is offered.
// Pure: no store, no network, no DOM.
// ===========================================================================
import { assessBank } from "../question-content/assessBank";
import { sha256 } from "../question-content/assets";
import { blocksToPlainText, type QuestionBlock, type TableBlock } from "../question-content/blocks";
import type { ImportPackage, PackageAxomExtension, PackageQuestion, PackageTeaching } from "../question-content/package";
import { readCatalog, readPreparedBank } from "../privateLibrary/install";
import type { PreparedBank, PrivateLibraryCatalog } from "../privateLibrary/types";
import { academicAssetPath } from "./academicPaths";
import { originPolicyFingerprint, resolveVisitorScope, VISITOR_PROJECTION_VERSION } from "./originScope";

export const VISITOR_PREFIX = "visitor/";
const VISITOR_CATALOG = `${VISITOR_PREFIX}catalog.json`;
const ACCOUNT_CATALOG = "catalog.json";
const IMAGE_MIME: Readonly<Record<string, string>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
/** A name shorter than this cannot be checked as someone's identity without false matches. */
const IDENTITY_MIN_LENGTH = 4;
/** Two normalized stems this long are the same stem in practice. */
const STEM_CHECK_LENGTH = 40;

/** A file of an academic package as the upload and the release readback hold it. */
export interface AcademicFile { path: string; bytes: Uint8Array; sha256: string; byte_size: number; mime_type: string }

export interface VisitorCopyOptions {
  /** Catalog source ids the owner keeps for signed-in learners, whatever their origin allows. */
  excludedSources?: readonly string[];
}

export interface VisitorSourceReport {
  sourceId: string;
  name: string;
  /** Questions that could be practiced from this source, before any visitor rule. */
  ready: number;
  visitors: number;
  /** Why the rest stays with signed-in learners: a code to its count, for example "origin:uworld". */
  kept: Record<string, number>;
}

export interface VisitorCopyReport {
  ready: number;
  visitors: number;
  signedIn: number;
  sources: VisitorSourceReport[];
  /** The exact origin rules this copy was made under. */
  policy: string;
}

export interface VisitorCopy { files: AcademicFile[]; report: VisitorCopyReport }

interface VisitorProjectionMarker { version: number; policy: string; accountSha256: string }

const encode = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
const decodeJson = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(bytes));
const digest = async (bytes: Uint8Array) => (await sha256(bytes)).slice(7);
const comparePath = (left: { path: string }, right: { path: string }) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);

async function makeFile(path: string, bytes: Uint8Array, mime: string): Promise<AcademicFile> {
  return { path, bytes, sha256: await digest(bytes), byte_size: bytes.length, mime_type: mime };
}

// --- One question --------------------------------------------------------------

function withoutSourcePages<T extends QuestionBlock>(blocks: readonly T[], dropped: ReadonlySet<string>): T[] {
  return blocks
    .filter((block) => !(block.type === "image" && (block.role === "source_page" || dropped.has(block.assetId))))
    .map((block) => {
      if (block.type !== "table" || block.sourceImageAssetId === undefined || !dropped.has(block.sourceImageAssetId)) return block;
      const { sourceImageAssetId: _dropped, ...table } = block as TableBlock;
      return table as unknown as T;
    });
}

/** A stem or a choice that places a source-page render needs that page to be answered, so it stays with signed-in learners. */
function needsSourcePage(question: PackageQuestion, dropped: ReadonlySet<string>): boolean {
  return [...question.stem, ...question.choices.flatMap((choice) => choice.blocks)]
    .some((block) => block.type === "image" && (block.role === "source_page" || dropped.has(block.assetId)));
}

function visitorTeaching(teaching: PackageTeaching): PackageTeaching {
  const { factCheck, ...rest } = teaching;
  return { ...rest, sourceReferences: [],
    factCheck: { status: factCheck.status, humanReviewerApproved: factCheck.humanReviewerApproved, answerChanged: factCheck.answerChanged, limitations: [] } };
}

/** The curator tags a visitor may see; origin, share scope and other locations stay private. */
function visitorAxom(axom: PackageAxomExtension): PackageAxomExtension | undefined {
  const { origin: _origin, share: _share, alsoIn: _alsoIn, ...facets } = axom;
  return Object.keys(facets).length ? facets : undefined;
}

/**
 * The visitor's version of one question, or undefined when it needs a figure that
 * visitors never receive. Only removes: every remaining value is the account's own.
 */
export function visitorQuestion(question: PackageQuestion): PackageQuestion | undefined {
  const dropped = new Set(question.assets.filter((asset) => asset.role === "source_page").map((asset) => asset.id));
  if (needsSourcePage(question, dropped)) return undefined;
  const { provenance, teaching, axom, flags: _flags, explanation, choiceTable, ...rest } = structuredClone(question);
  const publicFacets = axom ? visitorAxom(axom) : undefined;
  return {
    ...rest,
    stem: withoutSourcePages(rest.stem, dropped),
    choices: rest.choices.map((choice) => ({ ...choice, blocks: withoutSourcePages(choice.blocks, dropped) })),
    ...(choiceTable ? { choiceTable: withoutSourcePages([choiceTable], dropped)[0] } : {}),
    ...(explanation ? { explanation: withoutSourcePages(explanation, dropped) } : {}),
    ...(teaching ? { teaching: visitorTeaching(teaching) } : {}),
    ...(publicFacets ? { axom: publicFacets } : {}),
    assets: rest.assets.filter((asset) => !dropped.has(asset.id)),
    provenance: { method: provenance.method, ...(provenance.sourceChecksum ? { sourceChecksum: provenance.sourceChecksum } : {}) },
  };
}

// --- The account package -------------------------------------------------------

interface AccountBank { source: PrivateLibraryCatalog["sources"][number]; file: AcademicFile; bank: PreparedBank; bankFile: string }
interface AccountPackage { catalog: PrivateLibraryCatalog; byPath: Map<string, AcademicFile>; banks: AccountBank[] }

function readAccountPackage(files: readonly AcademicFile[]): AccountPackage {
  const byPath = new Map(files.filter((file) => !file.path.startsWith(VISITOR_PREFIX)).map((file) => [file.path, file]));
  const catalogFile = byPath.get(ACCOUNT_CATALOG);
  if (!catalogFile) throw new Error("The course package has no catalog.");
  const catalog = readCatalog(decodeJson(catalogFile.bytes));
  const banks: AccountBank[] = [];
  for (const source of catalog.sources) {
    if (!source.bankFile) continue;
    const file = byPath.get(source.bankFile);
    if (!file) throw new Error("The course package is missing a question bank.");
    banks.push({ source, file, bank: readPreparedBank(decodeJson(file.bytes)), bankFile: source.bankFile });
  }
  return { catalog, byPath, banks };
}

/** The same gate the upload and the learner's install apply: ready means ready here too. */
function readyQuestions(entry: AccountBank, byPath: ReadonlyMap<string, AcademicFile>): Map<string, PackageQuestion> {
  const names = new Set<string>();
  for (const question of entry.bank.pkg.questions) {
    for (const asset of question.assets) if (byPath.has(academicAssetPath(entry.bankFile, asset.filename))) names.add(asset.filename);
  }
  const assessment = assessBank(entry.bank.pkg, entry.bank.issues, [...names].map((name) => ({ name })));
  return new Map(entry.bank.pkg.questions
    .filter((question) => assessment.verdicts.get(question.id)?.readiness === "ready")
    .map((question) => [question.id, question]));
}

function countReason(report: VisitorSourceReport, reason: string): void {
  report.kept[reason] = (report.kept[reason] ?? 0) + 1;
}

/** Splits one bank's ready questions into those visitors may practice and why the others may not. */
function chooseVisitorQuestions(
  entry: AccountBank, byPath: ReadonlyMap<string, AcademicFile>, excluded: ReadonlySet<string>, report: VisitorSourceReport,
): PackageQuestion[] {
  const kept: PackageQuestion[] = [];
  for (const question of readyQuestions(entry, byPath).values()) {
    report.ready += 1;
    if (excluded.has(entry.source.id)) { countReason(report, "owner-excluded"); continue; }
    const scope = resolveVisitorScope({ question, bank: entry.bank.pkg.manifest, source: { name: entry.source.name, ...(entry.source.module ? { module: entry.source.module } : {}) } });
    if (scope.scope !== "visitors") { countReason(report, scope.reason); continue; }
    const projected = visitorQuestion(question);
    if (!projected) { countReason(report, "source-page-figure"); continue; }
    if (projected.assets.some((asset) => !byPath.has(academicAssetPath(entry.bankFile, asset.filename)))) { countReason(report, "missing-figure"); continue; }
    kept.push(projected);
  }
  // A question is offered only if the copy itself, judged on its own, still runs.
  const check = assessBank({ manifest: entry.bank.pkg.manifest, questions: kept }, [], [...new Set(kept.flatMap((question) => question.assets.map((asset) => asset.filename)))].map((name) => ({ name })));
  return kept.filter((question) => {
    if (check.verdicts.get(question.id)?.readiness === "ready") return true;
    countReason(report, "projection-not-ready");
    return false;
  });
}

/** The figure files a projected question needs, as account paths. */
function figurePaths(entry: AccountBank, questions: readonly PackageQuestion[]): string[] {
  return [...new Set(questions.flatMap((question) => question.assets.map((asset) => academicAssetPath(entry.bankFile, asset.filename))))];
}

function visitorBank(entry: AccountBank, questions: readonly PackageQuestion[], marker: VisitorProjectionMarker): Uint8Array {
  const pkg: ImportPackage = { manifest: entry.bank.pkg.manifest, questions: [...questions] };
  return encode({
    pkg, issues: [], sourceText: { rawText: "" }, sourceBytes: 0, notes: [],
    ...(entry.bank.reviewedFiling ? { reviewedFiling: entry.bank.reviewedFiling } : {}),
    visitorProjection: marker,
  });
}

/**
 * Derive the visitor copy of verified account files. The result is a closed list to
 * add to the same revision, or nothing to publish when no question may be public.
 */
export async function projectVisitorCopy(files: readonly AcademicFile[], options: VisitorCopyOptions = {}): Promise<VisitorCopy> {
  const { catalog, byPath, banks } = readAccountPackage(files);
  const policy = await originPolicyFingerprint();
  const excluded = new Set(options.excludedSources ?? []);
  const outputs: AcademicFile[] = [];
  const sources: PrivateLibraryCatalog["sources"] = [];
  const report: VisitorCopyReport = { ready: 0, visitors: 0, signedIn: 0, sources: [], policy };

  for (const entry of banks) {
    const sourceReport: VisitorSourceReport = { sourceId: entry.source.id, name: entry.source.name, ready: 0, visitors: 0, kept: {} };
    const questions = chooseVisitorQuestions(entry, byPath, excluded, sourceReport);
    sourceReport.visitors = questions.length;
    report.ready += sourceReport.ready;
    report.visitors += questions.length;
    report.sources.push(sourceReport);
    if (!questions.length) continue;

    const marker: VisitorProjectionMarker = { version: VISITOR_PROJECTION_VERSION, policy, accountSha256: entry.file.sha256 };
    outputs.push(await makeFile(`${VISITOR_PREFIX}${entry.bankFile}`, visitorBank(entry, questions, marker), "application/json"));
    for (const path of figurePaths(entry, questions)) {
      const account = byPath.get(path)!;
      const mime = IMAGE_MIME[path.split(".").at(-1)?.toLowerCase() ?? ""];
      if (!mime || mime !== account.mime_type) throw new Error("A visitor figure is not a verified raster image.");
      if (!outputs.some((output) => output.path === `${VISITOR_PREFIX}${path}`)) {
        outputs.push({ path: `${VISITOR_PREFIX}${path}`, bytes: account.bytes, sha256: account.sha256, byte_size: account.byte_size, mime_type: mime });
      }
    }
    // The source lists only what visitors get: no private name, checksum or count appears anywhere else.
    sources.push({ id: entry.source.id, name: entry.source.name, sourcePath: entry.source.sourcePath, checksum: entry.source.checksum,
      ...(entry.source.module ? { module: entry.source.module } : {}), status: "prepared", reason: "Prepared for review",
      bankFile: entry.bankFile, ready: questions.length, review: 0 });
  }
  report.signedIn = report.ready - report.visitors;

  if (sources.length || report.ready > 0) {
    // With no visitor question the empty catalog still lets a plan be offered, and
    // keeps the copy's absence distinguishable from a lost file.
    outputs.push(await makeFile(VISITOR_CATALOG, encode({
      format: catalog.format, schemaVersion: catalog.schemaVersion, id: `${catalog.id}-visitors`, version: catalog.version,
      ...(catalog.preparerVersion !== undefined ? { preparerVersion: catalog.preparerVersion } : {}),
      templates: [], sources, visitorProjection: { version: VISITOR_PROJECTION_VERSION, policy },
    }), "application/json"));
  }
  return { files: outputs.sort(comparePath), report };
}

// --- Manifest hash -------------------------------------------------------------

interface ManifestRow { path: string; sha256: string; byte_size: number; mime_type: string }

/** Match PostgreSQL COLLATE "C" over UTF-8, as the server's visitor hash orders paths. */
function compareBytes(left: string, right: string): number {
  const a = new TextEncoder().encode(left), b = new TextEncoder().encode(right);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return a.length - b.length;
}

/** The hash of exactly the visitor rows, in the server's canonical form. */
export async function visitorManifestHash(rows: readonly ManifestRow[], collectionId: string): Promise<string | undefined> {
  const visitor = rows.filter((row) => row.path.startsWith(VISITOR_PREFIX)).sort((left, right) => compareBytes(left.path, right.path));
  if (!visitor.length) return undefined;
  return digest(new TextEncoder().encode(visitor.map((row) =>
    `${row.path}\n${row.sha256}\n${row.byte_size}\n${row.mime_type}\n${collectionId}/${row.sha256}\n`).join("")));
}

// --- Audit ---------------------------------------------------------------------

/**
 * JSON subset test: every object key and value of `copy` is in `original`, and each array of `copy`
 * is an ordered subsequence of the original array. Removal is allowed; addition and change are not.
 */
function isProjection(copy: unknown, original: unknown): boolean {
  if (Array.isArray(copy)) {
    if (!Array.isArray(original)) return false;
    let next = 0;
    return copy.every((item) => {
      while (next < original.length && !isProjection(item, original[next])) next += 1;
      return next++ < original.length;
    });
  }
  if (copy && typeof copy === "object") {
    if (!original || typeof original !== "object" || Array.isArray(original)) return false;
    const source = original as Record<string, unknown>;
    return Object.entries(copy as Record<string, unknown>).every(([key, value]) => key in source && isProjection(value, source[key]));
  }
  return copy === original;
}

/** JSON with sorted object keys, so two spellings of the same value compare equal. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([left], [right]) => (left < right ? -1 : 1)))
    : item) ?? "";
}

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
const stemOf = (question: PackageQuestion) => normalize(blocksToPlainText(question.stem));
/** Scan decoded values, so JSON escapes cannot conceal readable source text. */
function jsonStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(jsonStrings);
  if (value && typeof value === "object") return Object.values(value).flatMap(jsonStrings);
  return [];
}

export interface VisitorAuditInput {
  accountFiles: readonly AcademicFile[];
  visitorFiles: readonly AcademicFile[];
  excludedSources?: readonly string[];
  /** Strings that must not appear in any visitor JSON, such as the owner's id, email or display name. */
  forbidden?: readonly string[];
  /** The owner's readback of a stored revision has image rows but not their bytes: their hash is the
   * account row's and Storage verified it at upload, so only their rows are compared. */
  imageBytes?: "checked" | "rows-only";
}

/**
 * Checks a visitor copy against the account files it was made from, independently of how it was made.
 * Returns what is wrong, as codes and file paths; never question text. Empty means it may be released.
 */
export async function auditVisitorCopy({ accountFiles, visitorFiles, excludedSources = [], forbidden = [], imageBytes = "checked" }: VisitorAuditInput): Promise<string[]> {
  const problems: string[] = [];
  const report = (problem: string) => { problems.push(problem); };
  const account = readAccountPackage(accountFiles);
  const policy = await originPolicyFingerprint();
  const excluded = new Set(excludedSources);
  const byPath = new Map(visitorFiles.map((file) => [file.path, file]));
  if (byPath.size !== visitorFiles.length) report("duplicate-path");
  if (!byPath.has(VISITOR_CATALOG)) report("missing-catalog");

  // Shape, integrity and figures.
  for (const file of visitorFiles) {
    if (!file.path.startsWith(VISITOR_PREFIX)) { report(`outside-prefix ${file.path}`); continue; }
    const rowsOnly = imageBytes === "rows-only" && file.mime_type.startsWith("image/");
    if (!rowsOnly && (await digest(file.bytes) !== file.sha256 || file.bytes.length !== file.byte_size)) report(`bytes ${file.path}`);
    const mirror = account.byPath.get(file.path.slice(VISITOR_PREFIX.length));
    if (!mirror || mirror.mime_type !== file.mime_type) { report(`no-account-file ${file.path}`); continue; }
    if (file.mime_type.startsWith("image/")) {
      if (mirror.sha256 !== file.sha256) report(`figure-differs ${file.path}`);
    } else if (file.mime_type !== "application/json") {
      report(`mime ${file.path}`);
    } else if (mirror.sha256 === file.sha256) {
      report(`unfiltered ${file.path}`);
    }
  }

  // JSON files, against the account banks they came from.
  const visitorQuestions = new Map<string, { bank: AccountBank; question: PackageQuestion }>();
  const referencedFigures = new Set<string>();
  const declared = new Map<string, number>();
  for (const file of visitorFiles) {
    if (!file.path.startsWith(VISITOR_PREFIX) || file.mime_type !== "application/json" || file.path === VISITOR_CATALOG) continue;
    const entry = account.banks.find((bank) => `${VISITOR_PREFIX}${bank.bankFile}` === file.path);
    if (!entry) { report(`unknown-bank ${file.path}`); continue; }
    let parsed: Record<string, unknown>;
    let bank: PreparedBank;
    try { parsed = decodeJson(file.bytes) as Record<string, unknown>; bank = readPreparedBank(parsed); } catch { report(`unreadable ${file.path}`); continue; }
    const marker = parsed.visitorProjection as Partial<VisitorProjectionMarker> | undefined;
    if (marker?.version !== VISITOR_PROJECTION_VERSION || marker.accountSha256 !== entry.file.sha256) report(`marker ${file.path}`);
    if (marker?.policy !== policy) report(`policy ${file.path}`);
    const text = parsed.sourceText as { rawText?: unknown; pageTexts?: unknown } | undefined;
    if (text?.rawText !== "" || text.pageTexts !== undefined || parsed.sourceBytes !== 0
      || (parsed.issues as unknown[])?.length || (parsed.notes as unknown[])?.length || parsed.unreadableQuestions !== undefined) report(`source-text ${file.path}`);
    const allowed = new Set(["pkg", "issues", "sourceText", "sourceBytes", "notes", "reviewedFiling", "visitorProjection"]);
    if (Object.keys(parsed).some((key) => !allowed.has(key))) report(`extra-fields ${file.path}`);
    // The parser deliberately discards unknown nested fields. Those fields are
    // still present in downloaded bytes, so a lossy parse cannot approve them.
    if (stable(parsed.pkg) !== stable(bank.pkg) || stable(parsed.sourceText) !== stable({ rawText: "" })
      || stable(parsed.notes) !== "[]" || stable(marker) !== stable({
        version: VISITOR_PROJECTION_VERSION, policy, accountSha256: entry.file.sha256,
      })) report(`extra-fields ${file.path}`);
    if (!isProjection(parsed.reviewedFiling, entry.bank.reviewedFiling)) report(`filing ${file.path}`);
    if (!isProjection((parsed.pkg as { manifest?: unknown })?.manifest, entry.bank.pkg.manifest)) report(`manifest ${file.path}`);
    const ready = readyQuestions(entry, account.byPath);
    const originals = new Map(entry.bank.pkg.questions.map((question) => [question.id, question]));
    for (const question of bank.pkg.questions) {
      if (visitorQuestions.has(question.id)) report(`duplicate-question ${file.path}`);
      const original = originals.get(question.id);
      if (!original) { report(`unknown-question ${file.path}`); continue; }
      if (!isProjection(question, original)) report(`changed-question ${file.path}`);
      if (!ready.has(question.id)) report(`held-question ${file.path}`);
      if (excluded.has(entry.source.id)) report(`excluded-source ${file.path}`);
      const scope = resolveVisitorScope({ question: original, bank: entry.bank.pkg.manifest, source: { name: entry.source.name, ...(entry.source.module ? { module: entry.source.module } : {}) } });
      if (scope.scope !== "visitors") report(`private-origin ${file.path}`);
      // The strictest reading of the projection: nothing extra may remain.
      const expected = visitorQuestion(original);
      if (!expected || stable(expected) !== stable(question)) report(`not-the-projection ${file.path}`);
      for (const asset of question.assets) referencedFigures.add(`${VISITOR_PREFIX}${academicAssetPath(entry.bankFile, asset.filename)}`);
      visitorQuestions.set(question.id, { bank: entry, question });
    }
    declared.set(entry.source.id, bank.pkg.questions.length);
  }

  // The catalog lists exactly the visitor sources, and nothing the account catalog does not say.
  const catalogFile = byPath.get(VISITOR_CATALOG);
  if (catalogFile) {
    try {
      const raw = decodeJson(catalogFile.bytes) as Record<string, unknown>;
      const catalog = readCatalog(raw);
      const marker = raw.visitorProjection as Partial<VisitorProjectionMarker> | undefined;
      if (marker?.version !== VISITOR_PROJECTION_VERSION || marker.policy !== policy) report("catalog-marker");
      if (stable(marker) !== stable({ version: VISITOR_PROJECTION_VERSION, policy })
        || raw.id !== `${account.catalog.id}-visitors` || raw.version !== account.catalog.version
        || raw.preparerVersion !== account.catalog.preparerVersion) report("catalog-projection");
      if (catalog.templates.length) report("catalog-templates");
      const listed = new Set<string>();
      for (const source of catalog.sources) {
        const entry = account.banks.find((bank) => bank.source.id === source.id);
        if (!entry || !declared.has(source.id) || source.originalFile !== undefined || source.bankId !== undefined || source.duplicateOf !== undefined
          || source.name !== entry.source.name || source.sourcePath !== entry.source.sourcePath || source.checksum !== entry.source.checksum
          || source.module !== entry.source.module || source.bankFile !== entry.bankFile || source.status !== "prepared"
          || source.ready !== declared.get(source.id) || source.review !== 0 || source.reason !== "Prepared for review"
          || listed.has(source.id)) report(`catalog-source ${source.id.slice(0, 24)}`);
        listed.add(source.id);
      }
      if (listed.size !== declared.size) report("catalog-sources-missing");
      const keys = Object.keys(raw).sort().join(",");
      if (keys !== ["format", "id", "preparerVersion", "schemaVersion", "sources", "templates", "version", "visitorProjection"].filter((key) => key !== "preparerVersion" || account.catalog.preparerVersion !== undefined).sort().join(",")) report("catalog-fields");
      for (const source of raw.sources as Array<Record<string, unknown>>) {
        const extra = Object.keys(source).filter((key) => !["id", "name", "sourcePath", "checksum", "module", "status", "reason", "bankFile", "ready", "review"].includes(key));
        if (extra.length) report("catalog-source-fields");
      }
    } catch { report("catalog-unreadable"); }
  }

  // Figures are exactly what the questions use.
  for (const file of visitorFiles) {
    if (file.mime_type.startsWith("image/") && !referencedFigures.has(file.path)) report(`unused-figure ${file.path}`);
  }
  for (const path of referencedFigures) if (!byPath.has(path)) report(`missing-figure ${path}`);

  // Nothing that stays with signed-in learners or is held may be legible in the copy.
  const decoded: string[] = [];
  for (const file of visitorFiles.filter((entry) => entry.mime_type === "application/json")) {
    try { decoded.push(...jsonStrings(decodeJson(file.bytes))); }
    catch { report(`unreadable ${file.path}`); }
  }
  // Also join rich-text blocks as learners read them, without structural JSON
  // fields between paragraphs or table cells.
  for (const { question } of visitorQuestions.values()) {
    decoded.push(blocksToPlainText(question.stem), blocksToPlainText(question.explanation ?? []),
      ...question.choices.map((choice) => blocksToPlainText(choice.blocks)),
      blocksToPlainText(question.choiceTable ? [question.choiceTable] : []));
  }
  const visible = normalize(decoded.join("\n"));
  for (const entry of account.banks) {
    for (const question of entry.bank.pkg.questions) {
      if (visitorQuestions.has(question.id)) continue;
      const stem = stemOf(question);
      if (stem.length >= STEM_CHECK_LENGTH && visible.includes(stem)) report(`private-stem ${entry.bankFile}`);
    }
  }
  for (const value of forbidden) {
    const needle = normalize(value);
    if (needle.length >= IDENTITY_MIN_LENGTH && visible.includes(needle)) report("forbidden-string");
  }
  return [...new Set(problems)];
}
