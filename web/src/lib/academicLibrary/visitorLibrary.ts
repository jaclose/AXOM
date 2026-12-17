// ===========================================================================
// The visitor's side of an offered course (decision 004, D1): a reader that
// downloads exactly the released visitor copy, without an account, and an
// install of it into the local workspace. The server lists the files and the
// Storage rule allows only those objects; this module checks every byte and
// refuses anything that does not match the released hash.
// ===========================================================================
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadSupabase } from "../account/supabase";
import { useAccount } from "../account/accountStore";
import type { SourceDocument } from "../library";
import { assertVaultWritesSince, flushLocalVaultWrites, getVaultWriteCheckpoint } from "../localVault";
import { installPrivateLibrary, safeLibraryPath, type LibraryReader } from "../privateLibrary/install";
import { sha256 } from "../question-content/assets";
import { questionPracticeReadiness } from "../questionFilters";
import type { QuestionRecord } from "../questions";
import { useStore } from "../store";
import type { NoctyriumState } from "../types";
import type { PublicCoursePreview } from "./publicCatalog";
import { visitorManifestHash, VISITOR_PREFIX } from "./visitorProjection";

export const VISITOR_REFERENCE_TYPE = "axom-visitor-course-reference";
const PAGE = 500;
const MAX_FILES = 1500;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const FILE_TIMEOUT_MS = 120_000;
const MIME = new Set(["application/json", "image/png", "image/jpeg", "image/webp", "image/gif"]);

interface VisitorFile { path: string; object_path: string; sha256: string; byte_size: number; mime_type: string }

/** The released file list, complete, in order, and bound to the released hash. */
export async function listVisitorFiles(client: SupabaseClient, course: Pick<PublicCoursePreview, "id" | "current_revision_id" | "visitor_manifest_hash">): Promise<VisitorFile[]> {
  const files: VisitorFile[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  for (;;) {
    const { data, error } = await client.rpc("academic_public_files", { collection: course.id, revision: course.current_revision_id, after_path: after });
    if (error || !Array.isArray(data) || data.length > PAGE) throw new Error("The course files could not be listed. Check your connection and retry.");
    for (const row of data as VisitorFile[]) {
      if (!row || typeof row.path !== "string" || !row.path.startsWith(VISITOR_PREFIX) || seen.has(row.path)
        || !/^[a-f0-9]{64}$/.test(row.sha256) || !Number.isSafeInteger(row.byte_size) || row.byte_size < 1 || row.byte_size > MAX_FILE_BYTES
        || row.object_path !== `${course.id}/${row.sha256}` || !MIME.has(row.mime_type)) throw new Error("The course file list is invalid.");
      safeLibraryPath(row.path);
      seen.add(row.path);
      files.push(row);
    }
    if (data.length < PAGE) break;
    after = files.at(-1)!.path;
    if (files.length > MAX_FILES) throw new Error("The course file list is too long.");
  }
  if (!files.some((file) => file.path === `${VISITOR_PREFIX}catalog.json`) || files.reduce((sum, file) => sum + file.byte_size, 0) > MAX_TOTAL_BYTES
    || await visitorManifestHash(files, course.id) !== course.visitor_manifest_hash) {
    throw new Error("This course changed while it was being opened. Refresh the page and retry.");
  }
  return files;
}

/** A library reader over the visitor copy: logical paths in, verified bytes out. */
export async function visitorLibraryReader(client: SupabaseClient, course: Pick<PublicCoursePreview, "id" | "current_revision_id" | "visitor_manifest_hash">): Promise<LibraryReader> {
  const files = new Map((await listVisitorFiles(client, course)).map((file) => [file.path, file]));
  return async (path) => {
    const file = files.get(`${VISITOR_PREFIX}${safeLibraryPath(path)}`);
    if (!file) throw new Error("A required course file is missing from this release.");
    const result = await client.storage.from("academic-content").download(file.object_path, undefined, { signal: AbortSignal.timeout(FILE_TIMEOUT_MS) });
    if (result.error || !result.data) throw new Error("A course file could not be downloaded. Check your connection and retry.");
    const bytes = new Uint8Array(await result.data.arrayBuffer());
    if (bytes.length !== file.byte_size || await sha256(bytes) !== `sha256:${file.sha256}`) throw new Error("A course file failed its integrity check. Your local work is unchanged.");
    return bytes;
  };
}

/** The local record of a visitor's downloaded copy. Kept apart from account receipts by its id and type. */
export interface VisitorReference {
  collectionId: string;
  revisionId: string;
  manifestHash: string;
  term: string;
  module: string;
  questionIds: string[];
  setIds: string[];
  documentIds: string[];
}

const referenceId = (revisionId: string) => `academic-visitor-${revisionId}`;

/** A visitor course is on this device only when every question of its receipt still is. */
export function readVisitorReference(state: Pick<NoctyriumState, "documents" | "questions">, course: Pick<PublicCoursePreview, "id" | "current_revision_id" | "visitor_manifest_hash">): VisitorReference | undefined {
  const document = state.documents.find((entry) => entry.id === referenceId(course.current_revision_id) && entry.fileType === VISITOR_REFERENCE_TYPE);
  if (!document) return undefined;
  try {
    const value = JSON.parse(document.rawText) as VisitorReference;
    const strings = (list: unknown): list is string[] => Array.isArray(list) && list.every((item) => typeof item === "string" && item.trim().length > 0);
    if (value.collectionId !== course.id || value.revisionId !== course.current_revision_id || value.manifestHash !== course.visitor_manifest_hash
      || !strings(value.questionIds) || !strings(value.setIds) || !strings(value.documentIds) || !value.questionIds.length) return undefined;
    const present = new Set((state.questions ?? []).map((question) => question.id));
    return value.questionIds.every((id) => present.has(id)) ? value : undefined;
  } catch { return undefined; }
}

/**
 * The receipt's questions as the course launch reads them: each once, in the
 * receipt's order, and those that can start now. A question is held when this
 * device has it more than once or it is not practice-ready, for example after
 * the learner marked its answer wrong, so the visitor page never offers a
 * question the launch would refuse. Nothing saved is changed.
 */
export function visitorPracticeQuestions(questions: readonly QuestionRecord[], reference: Pick<VisitorReference, "questionIds">): { ids: string[]; ready: Set<string> } {
  const ids = [...new Set(reference.questionIds)];
  const wanted = new Set(ids);
  const byId = new Map<string, QuestionRecord>();
  const repeated = new Set<string>();
  for (const question of questions) {
    if (!wanted.has(question.id)) continue;
    if (byId.has(question.id)) repeated.add(question.id);
    else byId.set(question.id, question);
  }
  return { ids, ready: new Set(ids.filter((id) => {
    const question = byId.get(id);
    return question !== undefined && !repeated.has(id) && questionPracticeReadiness(question) === "ready";
  })) };
}

async function saveVisitorReference(value: VisitorReference): Promise<void> {
  const checkpoint = getVaultWriteCheckpoint();
  const rawText = JSON.stringify(value);
  const document: SourceDocument = { id: referenceId(value.revisionId), fileType: VISITOR_REFERENCE_TYPE, title: "Visitor course reference",
    fileName: "visitor-course-reference.json", uploadedAt: new Date().toISOString(), rawText, sizeBytes: new TextEncoder().encode(rawText).length,
    tags: [], linkedQuestionSetIds: value.setIds, libraryOnly: true };
  useStore.getState().addDocument(document);
  await flushLocalVaultWrites();
  assertVaultWritesSince(checkpoint);
}

/**
 * Download the released copy to this device and remember it, without an account. Nothing is
 * uploaded or enrolled. Throws with a plain message and no receipt when any file fails its check.
 */
export async function installVisitorCourse(course: PublicCoursePreview, progress: (message: string) => void): Promise<VisitorReference> {
  if (!course.visitor_manifest_hash) throw new Error("This course has no practice questions to download.");
  if (useAccount.getState().user) throw new Error("You are signed in. Open this course from your account to download it.");
  const client = await loadSupabase();
  if (!client) throw new Error("The course catalog is unavailable on this device.");
  const read = await visitorLibraryReader(client, course);
  // A sign-in in the middle of a download belongs to a different workspace.
  const assertCurrent = () => {
    if (useAccount.getState().user) throw new Error("You signed in while this was downloading. Open the course from your account.");
  };
  const installation = await installPrivateLibrary(async (path) => { assertCurrent(); const bytes = await read(path); assertCurrent(); return bytes; },
    progress, { key: `visitor:${course.current_revision_id}`, reviewNamespace: `visitor:${course.current_revision_id}`, assertCurrent }, { cacheOriginals: false });
  if (installation.status === "partial") throw new Error(`The download is incomplete. ${installation.warnings.slice(0, 2).join(" ")} Retry to finish it.`);
  assertCurrent();
  const reference: VisitorReference = { collectionId: course.id, revisionId: course.current_revision_id, manifestHash: course.visitor_manifest_hash,
    term: course.term, module: course.module, questionIds: installation.questionIds, setIds: installation.setIds, documentIds: installation.documentIds };
  await saveVisitorReference(reference);
  return reference;
}
