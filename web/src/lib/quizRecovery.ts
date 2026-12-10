import { STORAGE_KEYS } from "./brand";
import type { QuizAnswer, QuizFilters, QuizMode } from "./quiz";
import type { AnswerCertainty } from "./questions";
import { getQuestionAttachmentScope } from "./questionAttachmentScope";

export interface QuizRecoveryOwner { accountOwner: string; profileUserId: string }
export interface ActiveQuizSnapshot {
  mode: QuizMode; poolIds: string[]; index: number; answers: QuizAnswer[];
  picked?: string; revealed: boolean; startedAt: string; timed: boolean; filters: QuizFilters;
  runId?: string; certainty?: AnswerCertainty; recoveryOwner?: QuizRecoveryOwner;
}
export const ACTIVE_QUIZ_RUN_PREFIX = `${STORAGE_KEYS.quizActiveSession}:run:`;
export const ACTIVE_QUIZ_RUN_ID_KEY = `${STORAGE_KEYS.quizActiveSession}:run-id`;

export function quizRecoveryOwner(profileUserId: unknown): QuizRecoveryOwner | undefined {
  const accountOwner = getQuestionAttachmentScope().owner;
  const profile = typeof profileUserId === "string" ? profileUserId : "";
  return accountOwner !== "device" || profile.trim() ? { accountOwner, profileUserId: profile } : undefined;
}
export function sameQuizRecoveryOwner(left: QuizRecoveryOwner | undefined, right: QuizRecoveryOwner | undefined): boolean {
  return Boolean(left && right && left.accountOwner === right.accountOwner
    && (left.accountOwner !== "device" || left.profileUserId === right.profileUserId));
}
export function quizRecoveryOwnerSuffix(owner: QuizRecoveryOwner): string {
  return owner.accountOwner === "device"
    ? `${encodeURIComponent(owner.accountOwner)}:${encodeURIComponent(owner.profileUserId)}`
    : encodeURIComponent(owner.accountOwner);
}
export function activeQuizOwnerKey(owner: QuizRecoveryOwner): string { return `${STORAGE_KEYS.quizActiveSession}:owner:${quizRecoveryOwnerSuffix(owner)}`; }
export function activeQuizRunKey(runId: string, owner: QuizRecoveryOwner): string { return `${ACTIVE_QUIZ_RUN_PREFIX}${quizRecoveryOwnerSuffix(owner)}:${encodeURIComponent(runId)}`; }
function pointerKey(owner: QuizRecoveryOwner): string { return `${ACTIVE_QUIZ_RUN_ID_KEY}:${quizRecoveryOwnerSuffix(owner)}`; }

function parse(raw: string | null): ActiveQuizSnapshot | undefined {
  try {
    const value = JSON.parse(raw ?? "null") as ActiveQuizSnapshot | null;
    if (!value || (value.mode !== "tutor" && value.mode !== "exam")
      || !Array.isArray(value.poolIds) || !value.poolIds.length
      || value.poolIds.some(id => typeof id !== "string" || !id)
      || new Set(value.poolIds).size !== value.poolIds.length
      || !Array.isArray(value.answers) || !value.filters || typeof value.filters !== "object"
      || (value.runId !== undefined && (typeof value.runId !== "string" || !value.runId))
      || typeof value.startedAt !== "string" || !Number.isFinite(Date.parse(value.startedAt))) return undefined;
    return value;
  } catch { return undefined; }
}
function owned(raw: string | null, owner: QuizRecoveryOwner): ActiveQuizSnapshot | undefined {
  const value = parse(raw);
  return sameQuizRecoveryOwner(value?.recoveryOwner, owner) ? value : undefined;
}
function sessionPointer(key: string): string | null | undefined {
  try { return sessionStorage.getItem(key); } catch { return undefined; }
}
function candidates(owner: QuizRecoveryOwner): { keys: string[]; pointerUnavailable: boolean } {
  const keys: string[] = [];
  const remembered = sessionPointer(pointerKey(owner));
  if (remembered) keys.push(activeQuizRunKey(remembered, owner));
  keys.push(activeQuizOwnerKey(owner));
  // Older owned mirrors remain readable, but unowned copies are never adopted.
  const priorPointer = sessionPointer(ACTIVE_QUIZ_RUN_ID_KEY);
  if (priorPointer) keys.push(`${ACTIVE_QUIZ_RUN_PREFIX}${priorPointer}`);
  keys.push(STORAGE_KEYS.quizActiveSession);
  return { keys, pointerUnavailable: remembered === undefined || priorPointer === undefined };
}
export function readActiveQuiz(owner: QuizRecoveryOwner | undefined): ActiveQuizSnapshot | undefined {
  if (!owner || owner.accountOwner !== getQuestionAttachmentScope().owner) return undefined;
  try {
    for (const key of candidates(owner).keys) {
      const found = owned(localStorage.getItem(key), owner);
      if (found) return found;
    }
  } catch { /* Unreadable copies remain untouched. */ }
  return undefined;
}
export function activeQuizPresence(owner: QuizRecoveryOwner | undefined): "none" | "active" | "corrupt" {
  if (!owner) return "corrupt";
  const { keys, pointerUnavailable } = candidates(owner);
  for (const key of keys) {
    const raw = localStorage.getItem(key);
    if (raw === null || raw === "null") continue;
    if (owned(raw, owner)) return "active";
    // Only this owner's namespace can establish ownership of malformed bytes.
    if (key === activeQuizOwnerKey(owner) || key.startsWith(`${ACTIVE_QUIZ_RUN_PREFIX}${quizRecoveryOwnerSuffix(owner)}:`)) return "corrupt";
  }
  return pointerUnavailable ? "corrupt" : "none";
}
/**
 * The bytes this page stored and read back, per key and storage object. A late
 * save can only cover state this page held, so it may retire only these bytes,
 * never a copy another tab wrote.
 */
const writtenHere = new WeakMap<Storage, Map<string, string>>();
function rememberWrite(key: string, raw: string): void {
  let byKey = writtenHere.get(localStorage);
  if (!byKey) writtenHere.set(localStorage, byKey = new Map());
  byKey.set(key, raw);
}
function forgetWrite(key: string): void { writtenHere.get(localStorage)?.delete(key); }
function sameUnidentifiedRun(previous: ActiveQuizSnapshot, next: ActiveQuizSnapshot): boolean {
  return previous.runId === undefined && previous.mode === next.mode && previous.startedAt === next.startedAt
    && previous.poolIds.length === next.poolIds.length && previous.poolIds.every((id, index) => id === next.poolIds[index]);
}
export function writeActiveQuiz(snapshot: ActiveQuizSnapshot, owner: QuizRecoveryOwner | undefined): boolean {
  if (!owner || owner.accountOwner !== getQuestionAttachmentScope().owner) return false;
  const serialized = JSON.stringify({ ...snapshot, recoveryOwner: owner });
  let ownerSaved = false, runSaved = false, pointerSaved = false, legacySaved = false;
  try {
    const raw = localStorage.getItem(activeQuizOwnerKey(owner));
    const prior = owned(raw, owner);
    if (raw === null || (prior && (prior.runId === snapshot.runId || sameUnidentifiedRun(prior, snapshot)))) {
      localStorage.setItem(activeQuizOwnerKey(owner), serialized);
      ownerSaved = localStorage.getItem(activeQuizOwnerKey(owner)) === serialized;
      if (ownerSaved) rememberWrite(activeQuizOwnerKey(owner), serialized);
    }
  } catch { /* Try the separate run mirror. */ }
  if (snapshot.runId) {
    try {
      const key = activeQuizRunKey(snapshot.runId, owner);
      const raw = localStorage.getItem(key);
      const previous = owned(raw, owner);
      if (raw === null || (previous && (previous.runId === snapshot.runId || sameUnidentifiedRun(previous, snapshot)))) {
        localStorage.setItem(key, serialized);
        runSaved = localStorage.getItem(key) === serialized;
        if (runSaved) rememberWrite(key, serialized);
      }
    } catch { /* Keep any preceding copy. */ }
    try { sessionStorage.setItem(pointerKey(owner), snapshot.runId); pointerSaved = sessionStorage.getItem(pointerKey(owner)) === snapshot.runId; } catch { /* The owner mirror may suffice. */ }
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.quizActiveSession);
    const previous = owned(raw, owner);
    if (raw === null || (previous && (previous.runId === snapshot.runId || sameUnidentifiedRun(previous, snapshot)))) {
      localStorage.setItem(STORAGE_KEYS.quizActiveSession, serialized);
      legacySaved = localStorage.getItem(STORAGE_KEYS.quizActiveSession) === serialized;
      if (legacySaved) rememberWrite(STORAGE_KEYS.quizActiveSession, serialized);
    }
  } catch { /* Never replace a foreign, unknown, or unreadable legacy copy. */ }
  // A retained lower-priority mirror is not recoverable through the normal
  // reader if an older owner/run mirror still wins. Keep both copies, but do
  // not acknowledge the new one until the actual resume path selects it.
  return (ownerSaved || legacySaved || (runSaved && pointerSaved))
    && JSON.stringify(readActiveQuiz(owner)) === serialized;
}
/** The copies a save request covers: raw bytes, read together, of each copy
 * that this page wrote itself. */
export type ActiveQuizRecoveryCopies = Readonly<Record<string, string>>;
function retirableKeys(runId: string, owner: QuizRecoveryOwner): string[] {
  return [activeQuizRunKey(runId, owner), `${ACTIVE_QUIZ_RUN_PREFIX}${runId}`, activeQuizOwnerKey(owner), STORAGE_KEYS.quizActiveSession];
}
/** Read when a save request fixes the run's state. A copy another tab wrote is
 * left out, and a refused read returns nothing, so that save never retires them. */
export function readActiveQuizRecoveryCopies(runId: string, owner: QuizRecoveryOwner | undefined): ActiveQuizRecoveryCopies | undefined {
  if (!owner) return undefined;
  try {
    const byKey = writtenHere.get(localStorage);
    return Object.fromEntries(retirableKeys(runId, owner).flatMap((key): Array<[string, string]> => {
      const raw = localStorage.getItem(key);
      return raw !== null && byKey?.get(key) === raw ? [[key, raw]] : [];
    }));
  } catch { return undefined; }
}
/** Remove or replace this owner's copies of one run that `mayRetire` allows.
 * A run copy that stays keeps its session pointer. */
function retireRun(runId: string, owner: QuizRecoveryOwner | undefined, mayRetire: (key: string, raw: string) => boolean): void {
  if (!owner || owner.accountOwner !== getQuestionAttachmentScope().owner) return;
  const runKey = activeQuizRunKey(runId, owner);
  try {
    let runCopyKept = false;
    for (const key of [runKey, `${ACTIVE_QUIZ_RUN_PREFIX}${runId}`]) {
      const raw = localStorage.getItem(key);
      if (raw === null || owned(raw, owner)?.runId !== runId) continue;
      if (mayRetire(key, raw)) { localStorage.removeItem(key); forgetWrite(key); }
      else if (key === runKey) runCopyKept = true;
    }
    try {
      if (!runCopyKept && sessionPointer(pointerKey(owner)) === runId) sessionStorage.removeItem(pointerKey(owner));
    } catch { /* An optional pointer cannot prevent retiring confirmed owner mirrors. */ }
    let replacement: ActiveQuizSnapshot | undefined;
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(ACTIVE_QUIZ_RUN_PREFIX) || key === runKey) continue;
      const candidate = owned(localStorage.getItem(key), owner);
      if (candidate?.runId !== runId && candidate) { replacement = candidate; break; }
    }
    for (const key of [activeQuizOwnerKey(owner), STORAGE_KEYS.quizActiveSession]) {
      const raw = localStorage.getItem(key);
      if (raw === null || owned(raw, owner)?.runId !== runId || !mayRetire(key, raw)) continue;
      if (replacement) localStorage.setItem(key, JSON.stringify(replacement));
      else localStorage.removeItem(key);
      // A replacement copies another run's bytes; this page did not write them.
      forgetWrite(key);
    }
  } catch { /* Keep recovery bytes whenever ownership or storage is uncertain. */ }
}
export function clearActiveQuiz(runId: string, owner: QuizRecoveryOwner | undefined): void {
  retireRun(runId, owner, () => true);
}
/**
 * A save that lands after an unconfirmed exit covers only the state this page
 * held when it was requested. Retire just the copies this page wrote itself
 * whose bytes are exactly those read at that request. Another tab's copy, a copy
 * rewritten since the request (a resumed block), a copy that cannot be read, and
 * a run that had no copy at the request all stay.
 */
export function clearActiveQuizIfUnchanged(runId: string, expected: ActiveQuizRecoveryCopies | undefined, owner: QuizRecoveryOwner | undefined): void {
  if (!owner || !expected || !Object.values(expected).some(raw => owned(raw, owner)?.runId === runId)) return;
  retireRun(runId, owner, (key, raw) => expected[key] === raw);
}

/** Upgrade copies have no proven owner. Offer their bytes for explicit recovery,
 * never infer ownership from question IDs or from whichever account is open. */
export function readUnownedQuizRecovery(owner?: QuizRecoveryOwner): { raw: string; snapshot: ActiveQuizSnapshot; reason: "unassigned" | "local-profile" } | undefined {
  try {
    const keys: string[] = [STORAGE_KEYS.quizActiveSession];
    const pointer = sessionPointer(ACTIVE_QUIZ_RUN_ID_KEY);
    if (pointer) keys.push(`${ACTIVE_QUIZ_RUN_PREFIX}${pointer}`);
    if (owner?.accountOwner === "device") {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key?.startsWith(`${STORAGE_KEYS.quizActiveSession}:owner:device:`)) keys.push(key);
      }
    }
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      const snapshot = parse(raw);
      if (raw && snapshot) {
        if (snapshot.recoveryOwner === undefined) return { raw, snapshot, reason: "unassigned" };
        if (owner?.accountOwner === "device" && snapshot.recoveryOwner.accountOwner === "device"
          && !sameQuizRecoveryOwner(snapshot.recoveryOwner, owner)) return { raw, snapshot, reason: "local-profile" };
      }
    }
  } catch { /* Keep unreadable bytes unchanged. */ }
  return undefined;
}
