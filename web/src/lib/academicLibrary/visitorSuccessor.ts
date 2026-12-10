// ===========================================================================
// The owner's side of a visitor release (decision 004, D1 and D4).
//
// An approved revision is immutable and has no visitor copy, so the copy is added
// as a successor revision: the approved files as they are, plus the copy derived
// from them. Only the new JSON files are uploaded; every figure and original
// already exists. The owner then checks the stored result and releases it with
// one action (academic_release_to_visitors).
// ===========================================================================
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "../question-content/assets";
import { accountOperationClient } from "../account/supabase";
import { academicLibraryReader, type AcademicCourse, type AcademicFile } from "./client";
import { inspectStoredRevisionExplanations } from "./explanationReview";
import { releaseCourseToVisitors } from "./publicCatalog";
import { auditVisitorCopy, projectVisitorCopy, visitorManifestHash, VISITOR_PREFIX, type AcademicFile as ProjectedFile, type VisitorCopyReport } from "./visitorProjection";

const JSON_MIME = "application/json";
const IMAGE = /^image\/(?:png|jpeg|webp|gif)$/;
const hex = async (bytes: Uint8Array) => (await sha256(bytes)).slice(7);
type ManifestEntry = { path: string; sha256: string; byte_size: number; mime_type: string };
const entryOf = ({ path, sha256: digest, byte_size, mime_type }: ManifestEntry): ManifestEntry => ({ path, sha256: digest, byte_size, mime_type });
const byPath = (left: ManifestEntry, right: ManifestEntry) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);

interface RevisionRow {
  id: string; collection_id: string; content_hash: string; source_revision: string | null;
  template_text: string; provenance: { sourceChecksums?: unknown } & Record<string, unknown>;
  ready_questions: number; review_questions: number;
}

export interface VisitorSuccessor {
  course: AcademicCourse;
  base: RevisionRow;
  report: VisitorCopyReport;
  excludedSources: readonly string[];
  /** The complete manifest of the new revision, and the new objects it needs. */
  manifest: ManifestEntry[];
  uploads: ProjectedFile[];
  contentHash: string;
  /** The current revision already holds exactly this copy: an interrupted release resumes at its checks. */
  stored: boolean;
}

/** Download the JSON files of a stored revision, and take the image rows without their bytes. */
async function readRevision(client: SupabaseClient, revision: string, assertCurrent: () => Promise<void>) {
  const reader = await academicLibraryReader(client, revision, { includeVisitor: true });
  const files: ProjectedFile[] = [];
  for (const row of reader.files as AcademicFile[]) {
    if (row.mime_type === JSON_MIME) {
      const bytes = await reader(row.path);
      await assertCurrent();
      files.push({ path: row.path, bytes, sha256: row.sha256, byte_size: row.byte_size, mime_type: row.mime_type });
    } else if (IMAGE.test(row.mime_type)) {
      files.push({ path: row.path, bytes: new Uint8Array(), sha256: row.sha256, byte_size: row.byte_size, mime_type: row.mime_type });
    }
  }
  return { files, rows: reader.files as AcademicFile[] };
}

/**
 * Derive the visitor copy of the course's current approved revision and the successor revision
 * that would carry it. Reads only; nothing is written until `uploadVisitorSuccessor`.
 */
export async function prepareVisitorSuccessor(
  course: AcademicCourse, accountId: string, excludedSources: readonly string[] = [], forbidden: readonly string[] = [],
): Promise<VisitorSuccessor> {
  const operation = await accountOperationClient();
  if (operation.userId !== accountId) throw new Error("The signed-in account changed. Reopen this course.");
  await operation.assertCurrent();
  // Saving a copy hides the course until its release, so stop here on a backend that cannot release it.
  const enabled = await operation.client.from("academic_files").select("audience").limit(1);
  if (enabled.error) throw new Error("Visitor releases are not enabled on this backend yet.");
  await operation.assertCurrent();
  const { data, error } = await operation.client.from("academic_revisions")
    .select("id,collection_id,content_hash,source_revision,template_text,provenance,ready_questions,review_questions")
    .eq("id", course.current_revision_id).single();
  const base = data as RevisionRow | null;
  if (error || !base || base.collection_id !== course.id || typeof base.template_text !== "string" || !Array.isArray(base.provenance?.sourceChecksums)
    || base.ready_questions !== course.ready_questions || !/^[a-f0-9]{64}$/.test(base.content_hash)) throw new Error("This exact course revision is unavailable. Refresh the course and retry.");
  if (!base.ready_questions) throw new Error("This course has no questions to copy. Offer it directly.");
  await operation.assertCurrent();
  const { files, rows: everyRow } = await readRevision(operation.client, base.id, operation.assertCurrent);
  const rows = everyRow.filter((row) => !row.path.startsWith(VISITOR_PREFIX));
  if (!rows.some((row) => row.path === "catalog.json")) throw new Error("This course package is incomplete and cannot be copied.");
  const copy = await projectVisitorCopy(files.filter((file) => !file.path.startsWith(VISITOR_PREFIX)), { excludedSources });
  // With no question left, the projection is an empty catalog: never a copy worth registering.
  if (copy.report.visitors < 1) throw new Error("No question in this course may be offered to visitors, so there is nothing to copy.");
  // Saving hides the course until its release, so a copy that cannot pass its audit is refused before any write.
  const problems = await auditVisitorCopy({ accountFiles: files.filter((file) => !file.path.startsWith(VISITOR_PREFIX)), visitorFiles: copy.files,
    excludedSources, forbidden: [...forbidden, accountId], imageBytes: "rows-only" });
  if (problems.length) throw new Error(`The visitor copy did not pass its checks (${problems.length}). Nothing was saved.`);
  const manifest = [...rows, ...copy.files].map(entryOf).sort(byPath);
  const stored = JSON.stringify(manifest) === JSON.stringify(everyRow.map(entryOf).sort(byPath));
  if (manifest.length > 1500) throw new Error("This course is too large for a visitor copy. Split it first.");
  const contentHash = stored ? base.content_hash
    : await hex(new TextEncoder().encode(JSON.stringify({ format: "axom-visitor-successor-v1", base: { revisionId: base.id, contentHash: base.content_hash }, files: manifest })));
  return { course, base, report: copy.report, excludedSources, manifest, uploads: copy.files.filter((file) => file.mime_type === JSON_MIME), contentHash, stored };
}

/** Create the successor revision, upload only its new JSON files, and confirm the stored result. */
export async function uploadVisitorSuccessor(successor: VisitorSuccessor, accountId: string, progress: (message: string) => void): Promise<string> {
  const operation = await accountOperationClient();
  if (operation.userId !== accountId) throw new Error("The signed-in account changed. Reopen this course.");
  const { client, assertCurrent } = operation;
  const { course, base } = successor;
  await assertCurrent();
  const current = await client.from("academic_collections").select("current_revision_id").eq("id", course.id).single();
  if (current.error || !current.data?.current_revision_id) throw new Error("The course changed. Prepare its visitor copy again.");
  if (current.data.current_revision_id !== base.id) {
    // A finish may commit before its response is lost. Resume only the exact
    // prepared successor; an unrelated newer revision must stay current.
    const completed = await client.from("academic_revisions").select("id,collection_id,content_hash,status")
      .eq("id", current.data.current_revision_id).single();
    await assertCurrent();
    if (!completed.error && completed.data?.collection_id === course.id && completed.data.content_hash === successor.contentHash && completed.data.status === "ready") {
      const reader = await academicLibraryReader(client, completed.data.id, { includeVisitor: true });
      await assertCurrent();
      if (JSON.stringify(reader.files.map(entryOf).sort(byPath)) === JSON.stringify(successor.manifest)) return completed.data.id;
    }
    throw new Error("The course changed. Prepare its visitor copy again.");
  }
  await assertCurrent();
  if (successor.stored) return base.id;
  const { data, error } = await client.rpc("academic_create_revision", {
    metadata: { title: course.title, module: course.module, term: course.term, academic_term: course.academic_term, cohort: course.cohort,
      source_revision: base.source_revision ?? undefined, ready_questions: base.ready_questions, review_questions: base.review_questions },
    template: base.template_text, provenance: base.provenance, files: successor.manifest, content_hash: successor.contentHash, collection: course.id,
  });
  const created = data as { revision_id?: string; collection_id?: string } | null;
  if (error || !created?.revision_id || created.collection_id !== course.id) throw new Error("The visitor copy could not be registered. Your course is unchanged; retry.");
  for (const [index, file] of successor.uploads.entries()) {
    await assertCurrent();
    progress(`Saving the visitor copy · ${index + 1} of ${successor.uploads.length} files`);
    const path = `${course.id}/${file.sha256}`;
    const bucket = client.storage.from("academic-content");
    const result = await bucket.upload(path, file.bytes, { contentType: JSON_MIME, upsert: false, cacheControl: "0" });
    if (result.error && String((result.error as { statusCode?: unknown }).statusCode) !== "409") progress(`Checking file ${index + 1} of ${successor.uploads.length}`);
    const stored = await bucket.download(path);
    if (stored.error || !stored.data || stored.data.size !== file.byte_size || await hex(new Uint8Array(await stored.data.arrayBuffer())) !== file.sha256) {
      throw new Error("A visitor file did not reach storage intact. Your course is unchanged; retry.");
    }
  }
  await assertCurrent();
  const finished = await client.rpc("academic_finish_visitor_revision", { revision: created.revision_id, expected_base: base.id });
  if (finished.error?.code === "40001") throw new Error("The course changed during the upload. Prepare its visitor copy again; the newer course is unchanged.");
  if (finished.error) throw new Error("The visitor copy was uploaded but not acknowledged. Retry to finish it.");
  await assertCurrent();
  const index = await client.from("academic_files").select("revision_id", { count: "exact", head: true }).eq("revision_id", created.revision_id);
  if (index.error || index.count !== successor.manifest.length) throw new Error("The stored copy could not be confirmed. Refresh the course and check it before releasing.");
  return created.revision_id;
}

export interface VisitorReleaseCheck {
  revision: string;
  contentHash: string;
  manifestHash: string;
  readyQuestions: number;
  explainedQuestions: number;
  visitorQuestions: number;
  /** Empty only when the stored copy is safe to release. */
  problems: string[];
}

/** Read the stored successor back and prove the copy before it can be released. */
export async function checkVisitorSuccessor(
  course: AcademicCourse, revision: string, successor: VisitorSuccessor, accountId: string, forbidden: readonly string[],
): Promise<VisitorReleaseCheck> {
  const coverage = await inspectStoredRevisionExplanations(course.id, revision, accountId);
  const operation = await accountOperationClient();
  if (operation.userId !== accountId) throw new Error("The signed-in account changed. Reopen this course.");
  const { client, assertCurrent } = operation;
  const { files, rows } = await readRevision(client, revision, assertCurrent);
  const accountFiles = files.filter((file) => !file.path.startsWith(VISITOR_PREFIX));
  const visitorFiles = files.filter((file) => file.path.startsWith(VISITOR_PREFIX));
  const problems = await auditVisitorCopy({ accountFiles, visitorFiles, excludedSources: successor.excludedSources, forbidden: [...forbidden, accountId], imageBytes: "rows-only" });
  const manifestHash = await visitorManifestHash(rows, course.id);
  if (!manifestHash || coverage.contentHash !== successor.contentHash) problems.push("stored-revision-differs");
  const visitorQuestions = successor.report.visitors;
  await assertCurrent();
  return { revision, contentHash: coverage.contentHash, manifestHash: manifestHash ?? "", readyQuestions: coverage.readyQuestions,
    explainedQuestions: coverage.readyQuestions - coverage.missingExplanations, visitorQuestions, problems };
}

/** Release a checked copy. Refuses anything the check did not clear. */
export async function releaseVisitorSuccessor(course: AcademicCourse, check: VisitorReleaseCheck, accountId: string, rationaleReviewed: boolean): Promise<void> {
  if (check.problems.length) throw new Error("This copy has problems that must be fixed before it can be released.");
  if (check.visitorQuestions < 1) throw new Error("This copy has no questions for visitors.");
  await releaseCourseToVisitors({ collection: course.id, revision: check.revision, contentHash: check.contentHash, observedReady: check.readyQuestions,
    observedExplained: check.explainedQuestions, rationaleReviewed, manifestHash: check.manifestHash, visitorQuestions: check.visitorQuestions }, accountId);
}
