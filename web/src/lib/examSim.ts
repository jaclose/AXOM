// ===========================================================================
// Exam simulation: block presets, per-item state, the block clock, item
// review and suspend/resume. The UI (components/questions/ExamSimulator)
// renders it in one of three faithful skins:
//
//   uworld   — left item navigator, Mark checkbox, Previous/Next in a navy
//              top bar, "Block Time Remaining" with Suspend/End Block below.
//   nbme     — USMLE/NBME (2026 Prometric software): clean top bar, navigator
//              on demand, settings menu (text up to 200%, dark theme, image
//              contrast), searchable lab values, Item Review screen at the end.
//   examsoft — Examplify: question list pane with Unanswered/Flagged filters,
//              flags, eye strike-out, hideable timer and a 5-minute alarm.
//
// Research notes: USMLE moved Step 1 and Step 2 CK to 30-minute blocks of
// 18–20 items in May 2026 (usmle.org, "Test Delivery Software Updates").
// ===========================================================================
import type { QuizAnswer } from "./quiz";
import { ANNOTATION_TONES, type QuestionAnnotationTone } from "./questionAnnotations";
import { getQuestionAttachmentScope } from "./questionAttachmentScope";
import { quizRecoveryOwnerSuffix, sameQuizRecoveryOwner, type QuizRecoveryOwner } from "./quizRecovery";

export type ExamSkin = "uworld" | "nbme" | "examsoft";

export const EXAM_SKINS: Record<ExamSkin, { label: string; description: string }> = {
  uworld: { label: "UWorld-style", description: "Left navigator, Mark, lab values, notes and a block timer with Suspend." },
  nbme: { label: "USMLE / NBME (2026)", description: "The Prometric interface: settings menu, searchable labs, Item Review before you end." },
  examsoft: { label: "ExamSoft (Examplify)", description: "School exams: question list with filters, flags, strike-out and a 5-minute alarm." },
};

export interface BlockPreset {
  id: "usmle-2026" | "classic-40" | "shelf" | "custom";
  label: string;
  items?: number;
  minutes?: number;
  note: string;
}

export const BLOCK_PRESETS: BlockPreset[] = [
  { id: "usmle-2026", label: "USMLE block", items: 20, minutes: 30, note: "20 items · 30 min — Step 1 & 2 CK since May 2026" },
  { id: "classic-40", label: "Classic block", items: 40, minutes: 60, note: "40 items · 60 min — UWorld default, pre-2026 USMLE" },
  { id: "shelf", label: "Shelf pace", items: 50, minutes: 75, note: "50 items · 75 min — NBME subject-exam pace (90 s/item)" },
  { id: "custom", label: "Custom", note: "Your count, 90 s per item when timed" },
];

export interface ExamItemState {
  answerKey?: string;
  marked: boolean;
  struck: string[];
  /** Seconds spent on this item across visits. */
  seconds: number;
  visited: boolean;
  /** Tutor mode: the answer has been submitted and revealed. */
  submitted?: boolean;
}

export function emptyItem(): ExamItemState {
  return { marked: false, struck: [], seconds: 0, visited: false };
}

export type ReviewFilter = "all" | "incomplete" | "marked";

export function reviewIndices(ids: readonly string[], items: Readonly<Record<string, ExamItemState>>, filter: ReviewFilter): number[] {
  return ids.flatMap((id, index) => {
    const item = items[id];
    if (filter === "incomplete" && item?.answerKey) return [];
    if (filter === "marked" && !item?.marked) return [];
    return [index];
  });
}

export function blockCounts(ids: readonly string[], items: Readonly<Record<string, ExamItemState>>) {
  let answered = 0;
  let marked = 0;
  let seen = 0;
  for (const id of ids) {
    const item = items[id];
    if (item?.answerKey) answered += 1;
    if (item?.marked) marked += 1;
    if (item?.visited) seen += 1;
  }
  return { answered, incomplete: ids.length - answered, marked, seen, total: ids.length };
}

// --- Clock ------------------------------------------------------------------
// Elapsed time accumulates only while the block runs, so Suspend pauses it
// (as UWorld does) and a reload never counts time the learner was away.

export interface BlockClock {
  elapsedMs: number;
  runningSince?: number;
}

export function clockElapsedMs(clock: BlockClock, now = Date.now()): number {
  return clock.elapsedMs + (clock.runningSince !== undefined ? Math.max(0, now - clock.runningSince) : 0);
}

export function pauseClock(clock: BlockClock, now = Date.now()): BlockClock {
  return { elapsedMs: clockElapsedMs(clock, now) };
}

export function resumeClock(clock: BlockClock, now = Date.now()): BlockClock {
  return clock.runningSince !== undefined ? clock : { elapsedMs: clock.elapsedMs, runningSince: now };
}

export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(rest)}`;
}

// --- Suspend / resume ---------------------------------------------------------

export const EXAM_SIM_SUSPENDED_KEY = "axom.examSim.suspended.v1";
export const EXAM_SIM_PREFS_KEY = "axom.examSim.prefs.v1";
const EXAM_SIM_RUN_ID_KEY = `${EXAM_SIM_SUSPENDED_KEY}:run-id`;
const EXAM_SIM_RUN_PREFIX = `${EXAM_SIM_SUSPENDED_KEY}:run:`;

export interface SuspendedBlock {
  version: 1;
  /** Stable identity for durable finalization. Absent on legacy snapshots. */
  runId?: string;
  skin: ExamSkin;
  mode: "exam" | "tutor";
  poolIds: string[];
  index: number;
  items: Record<string, ExamItemState>;
  elapsedMs: number;
  timeLimitSeconds?: number;
  notes: string;
  startedAt: string;
  suspendedAt: string;
  recoveryOwner?: QuizRecoveryOwner;
}

function parseSuspendedBlock(raw: string | null): SuspendedBlock | undefined {
  try {
    const value = JSON.parse(raw ?? "null") as SuspendedBlock | null;
    if (!value || value.version !== 1 || !Array.isArray(value.poolIds) || !value.poolIds.length
      || value.poolIds.some((id) => typeof id !== "string" || !id)
      || (value.runId !== undefined && (typeof value.runId !== "string" || !value.runId))
      || !(value.skin in EXAM_SKINS)) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

export function suspendedBlockOwnerKey(owner: QuizRecoveryOwner): string {
  return `${EXAM_SIM_SUSPENDED_KEY}:owner:${quizRecoveryOwnerSuffix(owner)}`;
}
export function suspendedBlockRunKey(runId: string, owner: QuizRecoveryOwner): string {
  return `${EXAM_SIM_RUN_PREFIX}${quizRecoveryOwnerSuffix(owner)}:${encodeURIComponent(runId)}`;
}
function suspendedPointerKey(owner: QuizRecoveryOwner): string {
  return `${EXAM_SIM_RUN_ID_KEY}:${quizRecoveryOwnerSuffix(owner)}`;
}
function sessionPointer(key: string): string | null {
  try { return sessionStorage.getItem(key); } catch { return null; }
}
function ownedSuspendedBlock(raw: string | null, owner: QuizRecoveryOwner): SuspendedBlock | undefined {
  const value = parseSuspendedBlock(raw);
  return sameQuizRecoveryOwner(value?.recoveryOwner, owner) ? value : undefined;
}

function sameLegacySuspendedRun(left: SuspendedBlock, right: SuspendedBlock): boolean {
  return left.mode === right.mode && left.skin === right.skin && left.startedAt === right.startedAt
    && left.poolIds.length === right.poolIds.length
    && left.poolIds.every((id, index) => id === right.poolIds[index]);
}

function anotherSuspendedBlock(runId: string, owner: QuizRecoveryOwner): SuspendedBlock | undefined {
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(EXAM_SIM_RUN_PREFIX)) continue;
      const candidate = ownedSuspendedBlock(localStorage.getItem(key), owner);
      if (candidate && candidate.runId !== runId) return candidate;
    }
  } catch { /* no replacement is available */ }
  return undefined;
}

export function readSuspendedBlock(owner: QuizRecoveryOwner | undefined): SuspendedBlock | undefined {
  if (!owner || owner.accountOwner !== getQuestionAttachmentScope().owner) return undefined;
  try {
    const remembered = sessionPointer(suspendedPointerKey(owner));
    const priorPointer = sessionPointer(EXAM_SIM_RUN_ID_KEY);
    const keys = [
      ...(remembered ? [suspendedBlockRunKey(remembered, owner)] : []), suspendedBlockOwnerKey(owner),
      ...(priorPointer ? [`${EXAM_SIM_RUN_PREFIX}${priorPointer}`] : []), EXAM_SIM_SUSPENDED_KEY,
    ];
    for (const key of keys) {
      const current = ownedSuspendedBlock(localStorage.getItem(key), owner);
      if (current) return current;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function writeSuspendedBlock(block: SuspendedBlock | null, owner: QuizRecoveryOwner | undefined): void {
  if (!block) {
    const current = readSuspendedBlock(owner);
    if (current?.runId) clearSuspendedBlock(current.runId, owner);
    // A copy without a run identity cannot be safely retired by inference.
    return;
  }

  try {
    if (!owner || owner.accountOwner !== getQuestionAttachmentScope().owner
      || (block.recoveryOwner && !sameQuizRecoveryOwner(block.recoveryOwner, owner))) throw new Error("Exam owner changed");
    const serialized = JSON.stringify({ ...block, recoveryOwner: owner });
    const retain = (key: string): boolean => {
      try {
        const raw = localStorage.getItem(key);
        const previous = ownedSuspendedBlock(raw, owner);
        const sameRun = previous && (previous.runId ? previous.runId === block.runId : sameLegacySuspendedRun(previous, block));
        // Neither a matching question set nor a matching run id grants
        // ownership over a foreign, unknown, or unreadable recovery copy.
        if (raw !== null && !sameRun) return false;
        localStorage.setItem(key, serialized);
        return localStorage.getItem(key) === serialized;
      } catch { return false; }
    };
    const ownerSaved = retain(suspendedBlockOwnerKey(owner));
    let runSaved = false, pointerSaved = false;
    if (block.runId) {
      runSaved = retain(suspendedBlockRunKey(block.runId, owner));
      try {
        const key = suspendedPointerKey(owner);
        sessionStorage.setItem(key, block.runId);
        pointerSaved = sessionStorage.getItem(key) === block.runId;
      } catch { /* The readable owner mirror does not require session storage. */ }
    }
    const legacySaved = retain(EXAM_SIM_SUSPENDED_KEY);
    // A retained mirror is not a usable receipt if an older head or pointer
    // still wins normal recovery. Preserve every copy, but keep this exam open.
    if ((ownerSaved || legacySaved || (runSaved && pointerSaved))
      && JSON.stringify(readSuspendedBlock(owner)) === serialized) return;
    throw new Error("The browser did not retain the suspended exam.");
  } catch {
    throw new Error("Your exam could not be saved. Keep this window open and try again, or finish the block to save your answers.");
  }
}

/** Clear only the run whose durable workspace save was confirmed. A legacy
 * snapshot with no id, or a different tab's id, is deliberately preserved. */
export function clearSuspendedBlock(runId: string, owner: QuizRecoveryOwner | undefined): void {
  if (!owner || owner.accountOwner !== getQuestionAttachmentScope().owner) return;
  try {
    for (const key of [suspendedBlockRunKey(runId, owner), `${EXAM_SIM_RUN_PREFIX}${runId}`]) {
      if (ownedSuspendedBlock(localStorage.getItem(key), owner)?.runId === runId) localStorage.removeItem(key);
    }
    try {
      const key = suspendedPointerKey(owner);
      if (sessionPointer(key) === runId) sessionStorage.removeItem(key);
    } catch { /* Optional tab pointer cannot prevent retiring owned mirrors. */ }
    const replacement = anotherSuspendedBlock(runId, owner);
    for (const key of [suspendedBlockOwnerKey(owner), EXAM_SIM_SUSPENDED_KEY]) {
      if (ownedSuspendedBlock(localStorage.getItem(key), owner)?.runId !== runId) continue;
      if (replacement) localStorage.setItem(key, JSON.stringify(replacement));
      else localStorage.removeItem(key);
    }
  } catch { /* Preserve bytes whenever storage or ownership is uncertain. */ }
}

/** Upgrade and previous local-profile copies are download-only. Never infer
 * ownership from shared question identities or the currently signed-in user. */
export function readUnownedSuspendedRecovery(owner?: QuizRecoveryOwner): {
  raw: string; snapshot: SuspendedBlock; reason: "unassigned" | "local-profile";
} | undefined {
  try {
    const keys = [EXAM_SIM_SUSPENDED_KEY];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(EXAM_SIM_RUN_PREFIX)
        || (owner?.accountOwner === "device" && key?.startsWith(`${EXAM_SIM_SUSPENDED_KEY}:owner:device:`))) keys.push(key);
    }
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      const snapshot = parseSuspendedBlock(raw);
      if (!raw || !snapshot) continue;
      if (snapshot.recoveryOwner === undefined) return { raw, snapshot, reason: "unassigned" };
      if (owner?.accountOwner === "device" && snapshot.recoveryOwner.accountOwner === "device"
        && !sameQuizRecoveryOwner(snapshot.recoveryOwner, owner)) return { raw, snapshot, reason: "local-profile" };
    }
  } catch { /* Unreadable bytes remain untouched. */ }
  return undefined;
}

export interface ExamSimPrefs {
  /** 1–2 (USMLE 2026 allows text up to 200%). */
  textScale: number;
  theme: "light" | "dark";
  highlightColor: QuestionAnnotationTone;
  showTimer: boolean;
  fiveMinuteAlert: boolean;
}

export const DEFAULT_EXAM_SIM_PREFS: ExamSimPrefs = { textScale: 1, theme: "light", highlightColor: "yellow", showTimer: true, fiveMinuteAlert: true };

export function readExamSimPrefs(): ExamSimPrefs {
  try {
    const value = JSON.parse(localStorage.getItem(EXAM_SIM_PREFS_KEY) ?? "null") as Partial<ExamSimPrefs> | null;
    const prefs = { ...DEFAULT_EXAM_SIM_PREFS, ...(value ?? {}) };
    prefs.textScale = Math.min(2, Math.max(1, Number(prefs.textScale) || 1));
    if (prefs.theme !== "dark") prefs.theme = "light";
    if (!ANNOTATION_TONES.includes(prefs.highlightColor)) prefs.highlightColor = "yellow";
    return prefs;
  } catch {
    return DEFAULT_EXAM_SIM_PREFS;
  }
}

export function writeExamSimPrefs(prefs: ExamSimPrefs): void {
  try { localStorage.setItem(EXAM_SIM_PREFS_KEY, JSON.stringify(prefs)); } catch { /* device pref only */ }
}

/** Answers in pool order, scored only where the answer mapping is trusted. */
export function answersFromItems(
  ids: readonly string[],
  items: Readonly<Record<string, ExamItemState>>,
  correctKeyFor: (id: string) => string | undefined,
): QuizAnswer[] {
  return ids.map((id) => {
    const item = items[id] ?? emptyItem();
    const correctKey = correctKeyFor(id);
    return {
      questionId: id,
      answerKey: item.answerKey,
      correct: correctKey ? item.answerKey === correctKey : undefined,
      flagged: item.marked,
      seconds: Math.round(item.seconds),
    };
  });
}
