// ===========================================================================
// A plan for today that fits the time the learner has. It reads the next-step
// engine (studyPlan.ts) and the shared study record, adds the reviews that are
// due, and fits blocks to a time budget in priority order. The plan is kept
// on this device for the study day, so answering questions moves it forward
// instead of reshuffling it. A question waits in one block at a time: it comes
// back the same day only after it was answered wrong, as a retry.
// The plan names the learner's own questions and weak areas, so it is saved
// per workspace owner, the same owner identity saved quiz copies use, and is
// read back only by that owner. It is kept in its own browser database
// (dayPlanStore.ts), one copy per owner and study day; the chosen time is a
// separate device preference.
// Everything here is pure apart from the preference, the reader for copies
// the earlier local storage kept, and the token each press takes for the ids
// of the blocks it makes; nothing is written to the workspace.
// ===========================================================================
import type { NoctyriumState, TrackerItem } from "./types";
import { buildStudyPlan, singleTrackerIds, type ActiveRun, type SavedRun, type StudyActionKind } from "./studyPlan";
import { countedTime, revisitQueue, STUDY_BLOCK_LIMIT, type StudyRecord } from "./studyRecord";
import { median } from "./learning-intelligence/attempts";
import { quizRecoveryOwnerSuffix, sameQuizRecoveryOwner, type QuizRecoveryOwner } from "./quizRecovery";

/** Saved plans of a workspace owner: earlier local storage kept one copy under this key; the plan's database keeps one per study day under this key and the day. */
export const DAY_PLAN_PREFIX = "axom.dayPlan.v2:owner:";
/** A device preference, not study data: the time the learner chose last. */
export const DAY_BUDGET_KEY = "axom.dayBudget.v1";
export const DAY_BUDGETS = [30, 60, 90, 120] as const;
export const DEFAULT_DAY_BUDGET = 60;
/** Used only until enough answers are timed, and said on screen whenever it is used. */
export const ASSUMED_SECONDS_PER_QUESTION = 90;
/** The same floor the next-step engine uses before a pace means anything. */
export const MIN_TIMED_ANSWERS = 6;
/** Course work has no measured pace, so it is planned as one focus sprint. */
export const COURSE_BLOCK_MINUTES = 25;
/** Enough to see the day at a glance; more waits behind "Add the next block". */
export const MAX_PLANNED_BLOCKS = 6;
/** The most blocks one day's plan keeps. The reader, every change and every save share it. */
export const MAX_SAVED_DAY_BLOCKS = 24;
const DAY_MS = 86_400_000;

export type DayBlockKind = StudyActionKind | "due-review";
const KINDS: readonly DayBlockKind[] = ["resume-run", "sure-and-wrong", "retry-missed", "due-review", "continue-course", "new-questions", "flagged"];

export interface DayBlock {
  id: string;
  kind: DayBlockKind;
  title: string;
  /** One sentence: the recorded facts this block rests on. */
  reason: string;
  /** Whole minutes at the learner's pace, or the assumed pace until it is measured. */
  minutes: number;
  /** Practice blocks name their exact questions, never more than one block. */
  questionIds?: string[];
  /** Blocks that open a page instead: an unfinished run or course work. */
  route?: "questions" | "tracker";
  /**
   * Course work names its Course Tracker rows, by id: only a pass on one of
   * them finishes it. A block saved without them stays open until replanned.
   */
  trackerIds?: string[];
  actionLabel: string;
}

/**
 * A block in today's plan, with the moment it joined, so only later answers
 * count toward it. A block made by a press that took a token has an id no
 * other block shares; a block saved before keeps the id it was saved with.
 */
export interface PlannedBlock extends DayBlock { addedAt: number }

/** The signed-in account, or this device's local profile: the owner identity saved quiz copies use. */
export type DayPlanOwner = QuizRecoveryOwner;

export interface DayPlanSnapshot {
  version: 2;
  /** Whose plan this is. Only the same owner reads it back. */
  owner: DayPlanOwner;
  dayKey: string;
  budget: number;
  blocks: PlannedBlock[];
  /** Planned block ids the learner chose to skip today. */
  skipped: string[];
}

export interface DayPace { seconds: number; measured: boolean }

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The learner's typical seconds per answer, or the stated assumption until enough answers are timed. */
export function dayPace(record: StudyRecord): DayPace {
  const timed = record.answers.flatMap(answer => answer.seconds ? [answer.seconds] : []);
  const typical = timed.length >= MIN_TIMED_ANSWERS ? median(timed) : undefined;
  // A measured pace is never shown or planned as zero seconds, however short the timed answers were.
  return typical ? { seconds: Math.max(1, Math.round(typical)), measured: true } : { seconds: ASSUMED_SECONDS_PER_QUESTION, measured: false };
}

export const questionMinutes = (count: number, pace: DayPace): number => Math.max(1, Math.ceil((count * pace.seconds) / 60));

/**
 * Every block the record supports now, most pressing first: an unfinished
 * run, sure-but-wrong answers, misses by module, due reviews, the course in
 * progress, new questions there, then flags. Each question is in one block.
 */
export function candidateBlocks(state: NoctyriumState, record: StudyRecord, activeRun: ActiveRun | null, pace: DayPace, now: Date): DayBlock[] {
  const plan = buildStudyPlan(state, now, activeRun, { limit: 12, everyMissedModule: true });
  const blocks: DayBlock[] = plan.actions.map((action): DayBlock => action.launch.type === "practice"
    ? {
      id: action.id, kind: action.kind, title: action.title, reason: action.reason, actionLabel: action.actionLabel,
      minutes: questionMinutes(action.launch.questionIds.length, pace), questionIds: [...action.launch.questionIds],
    }
    : {
      id: action.id, kind: action.kind, title: action.title, reason: action.reason, actionLabel: action.actionLabel,
      minutes: action.kind === "resume-run" ? questionMinutes(activeRun?.total ?? 1, pace) : COURSE_BLOCK_MINUTES,
      route: action.launch.route, ...(action.trackerIds ? { trackerIds: [...action.trackerIds] } : {}),
    });
  // Due reviews are the one kind the next-step engine leaves out. They go after misses and before new work.
  const claimed = new Set(blocks.flatMap(block => block.questionIds ?? []));
  const due = revisitQueue(record).items.filter(item => item.reason === "due" && !claimed.has(item.id)).slice(0, STUDY_BLOCK_LIMIT);
  if (due.length) {
    const overdueDays = Math.floor((record.now - (due[0].at ?? record.now)) / DAY_MS);
    const block: DayBlock = {
      id: "due-review", kind: "due-review", title: `Review ${plural(due.length, "due question")}`,
      reason: `Their spaced review date has passed${overdueDays > 0 ? `; the longest wait is ${plural(overdueDays, "day")}` : ""}. Reviewing on time keeps what you know.`,
      minutes: questionMinutes(due.length, pace), questionIds: due.map(item => item.id), actionLabel: "Start review",
    };
    const at = blocks.findIndex(entry => entry.kind === "continue-course" || entry.kind === "new-questions" || entry.kind === "flagged");
    blocks.splice(at < 0 ? blocks.length : at, 0, block);
  }
  return blocks;
}

/**
 * First fit in priority order: a block joins while it fits the minutes left,
 * and the first block always joins, so the plan always has a next step.
 */
export function fitToBudget<T extends DayBlock>(blocks: readonly T[], minutes: number, room = MAX_PLANNED_BLOCKS): { planned: T[]; later: T[] } {
  const planned: T[] = [];
  const later: T[] = [];
  let left = minutes;
  for (const block of blocks) {
    if (planned.length < room && (!planned.length || block.minutes <= left)) {
      planned.push(block);
      left -= block.minutes;
    } else later.push(block);
  }
  return { planned, later };
}

/** Where each planned block stands, by block id: all that claiming its questions needs. */
export type BlockClaims = ReadonlyMap<string, Pick<BlockProgress, "status" | "missedIds">>;

/**
 * Questions free for a retry. A question belongs to the newest block that
 * holds it, and is free again only once that block saw it answered wrong, so
 * a question in an open retry block is never offered twice. A skipped block
 * frees nothing today.
 */
export function releasedQuestions(blocks: readonly PlannedBlock[], progress: BlockClaims): Set<string> {
  const newest = new Map<string, PlannedBlock>();
  for (const block of blocks) {
    for (const id of block.questionIds ?? []) {
      const holder = newest.get(id);
      if (!holder || block.addedAt >= holder.addedAt) newest.set(id, block);
    }
  }
  const released = new Set<string>();
  for (const [id, block] of newest) {
    const entry = progress.get(block.id);
    if (entry && entry.status !== "skipped" && entry.missedIds.includes(id)) released.add(id);
  }
  return released;
}

/**
 * Candidates with every question already in today's plan taken out, so a
 * question waits in one block at a time, until the newest block holding it
 * saw it answered wrong: then it may come back as a retry. A practice block
 * left empty drops out; a page block drops out while the same kind is planned.
 */
export function unclaimedBlocks(candidates: readonly DayBlock[], plan: Pick<DayPlanSnapshot, "blocks"> | null, progress: BlockClaims = new Map()): DayBlock[] {
  const blocks = plan?.blocks ?? [];
  const released = releasedQuestions(blocks, progress);
  const claimed = new Set(blocks.flatMap(block => block.questionIds ?? []).filter(id => !released.has(id)));
  const routeKinds = new Set(blocks.filter(block => block.route).map(block => block.kind));
  return candidates.flatMap((block): DayBlock[] => {
    if (block.route) return routeKinds.has(block.kind) ? [] : [block];
    const questionIds = (block.questionIds ?? []).filter(id => !claimed.has(id));
    if (!questionIds.length) return [];
    if (questionIds.length === block.questionIds?.length) return [block];
    return [{ ...block, questionIds, minutes: Math.max(1, Math.round(block.minutes * questionIds.length / block.questionIds!.length)) }];
  });
}

/**
 * A token for one press that makes blocks, taken when the learner presses and
 * before the change is queued, so making the change again on a newer copy
 * names its blocks the same way. Random, so two tabs pressing in the same
 * millisecond still differ.
 */
export function newDayPlanOperationId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, "0")).join("");
}

/**
 * The candidates as one press names them: each takes the press's token and its
 * place in the list the press read, before any is left out, so blocks from two
 * presses never share an id, even in the same millisecond, and the press made
 * again on a newer copy gives each candidate the same id. Without a token a
 * block keeps the earlier form, the candidate's id and the time, which two
 * presses in the same millisecond can share.
 */
const operationCandidates = (candidates: readonly DayBlock[], operationId?: string): readonly DayBlock[] =>
  operationId ? candidates.map((block, index) => ({ ...block, id: `plan:${operationId}:${index}` })) : candidates;
const toPlanned = (block: DayBlock, at: number, operationId?: string): PlannedBlock =>
  ({ ...block, id: operationId ? block.id : `${block.id}@${at}`, addedAt: at });

/** A fresh plan for the study day: the candidates fitted to the budget. */
export function createDayPlan(candidates: readonly DayBlock[], budget: number, dayKey: string, at: number, owner: DayPlanOwner, operationId?: string): DayPlanSnapshot {
  return { version: 2, owner, dayKey, budget, blocks: fitToBudget(operationCandidates(candidates, operationId), budget).planned.map(block => toPlanned(block, at, operationId)), skipped: [] };
}

export type BlockStatus = "open" | "done" | "skipped";

export interface BlockProgress {
  status: BlockStatus;
  /** Questions answered since the block joined the plan. */
  answered: number;
  total: number;
  /** Questions still ready and not answered since the block joined, in block order: what starting the block practices. */
  remainingIds: string[];
  /** Questions not answered since the block joined that are held for review now, so they cannot be started yet. */
  heldIds: string[];
  /** Questions not answered since the block joined that the record no longer holds. */
  missingIds: string[];
  /** Questions whose latest answer since the block joined was wrong: free for a retry block. */
  missedIds: string[];
  /** An unfinished run whose saved copy cannot be read now: open, with nothing to start, until it can be read or is gone. */
  unreadable?: true;
}

export interface ProgressContext {
  skipped: ReadonlySet<string>;
  /** This owner's unfinished run as storage holds it now (readSavedRun). */
  savedRun: SavedRun;
  /** Course passes recorded at or after a moment on the named Course Tracker rows. */
  passesSince: (at: number, rowIds: readonly string[]) => number;
}

/**
 * Where a block stands, read from the record: a practice block is done when
 * every question in it was answered after the block joined the plan, an
 * unfinished run when no run is saved any more (never while a saved copy
 * cannot be read), and course work when a pass on one of its own rows is
 * recorded after the block joined. Course work that names no rows it can use
 * stays open. A practice question not answered yet
 * that is held for review, or that the record no longer holds, keeps its block
 * open with nothing to start for it; an answer it was given in the block
 * counts even when it is held afterwards.
 */
export function blockProgress(block: PlannedBlock, record: StudyRecord, context: ProgressContext): BlockProgress {
  if (block.questionIds) {
    const since = (id: string) => record.byId.get(id)?.answers.filter(answer => answer.at >= block.addedAt) ?? [];
    const unanswered = block.questionIds.filter(id => !since(id).length);
    const remainingIds = unanswered.filter(id => record.byId.get(id)?.ready);
    const heldIds = unanswered.filter(id => record.byId.has(id) && !record.byId.get(id)?.ready);
    const missingIds = unanswered.filter(id => !record.byId.has(id));
    const missedIds = block.questionIds.filter(id => since(id).at(-1)?.correct === false);
    const status: BlockStatus = context.skipped.has(block.id) ? "skipped" : unanswered.length ? "open" : "done";
    return { status, answered: block.questionIds.length - unanswered.length, total: block.questionIds.length, remainingIds, heldIds, missingIds, missedIds };
  }
  const rows = courseRows(block);
  const run = block.kind === "resume-run" ? context.savedRun.state : undefined;
  const finished = run ? run === "none" : rows ? context.passesSince(block.addedAt, rows) > 0 : false;
  const status: BlockStatus = context.skipped.has(block.id) ? "skipped" : finished ? "done" : "open";
  return {
    status,
    answered: 0, total: 0, remainingIds: [], heldIds: [], missingIds: [], missedIds: [],
    ...(status === "open" && run === "unreadable" ? { unreadable: true as const } : {}),
  };
}

/**
 * True when the block has something to start now: course work always does
 * while open, an unfinished run while open and its saved copy can be read,
 * and a practice block only while one of its questions is ready.
 */
export function canStartBlock(block: Pick<PlannedBlock, "questionIds">, progress: Pick<BlockProgress, "status" | "remainingIds" | "unreadable"> | undefined): boolean {
  return progress?.status === "open" && !progress.unreadable && (!block.questionIds || progress.remainingIds.length > 0);
}

/**
 * The rows a course block names, or undefined when it names none the reader
 * can use: a block saved before blocks named their rows, or a damaged list.
 * The saved plan itself is still read, so the rest of the day is kept.
 */
export function courseRows(block: Pick<DayBlock, "trackerIds">): readonly string[] | undefined {
  const ids: unknown = block.trackerIds;
  return Array.isArray(ids) && ids.length > 0 && ids.every(id => typeof id === "string" && id.trim().length > 0) ? ids as string[] : undefined;
}

/**
 * Course passes recorded at or after `at` on the named rows, by the study
 * record's time rule (never after now). A row whose id another row shares is
 * not counted, since the pass cannot be placed.
 */
export function trackerPassesSince(tracker: readonly Pick<TrackerItem, "id" | "passEvents">[], rowIds: readonly string[], at: number, nowMs: number): number {
  const named = new Set(rowIds);
  const single = singleTrackerIds(tracker);
  return tracker.reduce((count, item) => named.has(item.id) && single.has(item.id)
    ? count + (item.passEvents ?? []).filter(event => (countedTime(event.at, nowMs) ?? -Infinity) >= at).length
    : count, 0);
}

/**
 * The plan rebuilt for a new budget or on request. Finished and skipped
 * blocks stay as they were; open blocks are replaced by a fresh fit of what
 * the record supports now, in the minutes the finished blocks left.
 */
export function replanDay(plan: DayPlanSnapshot, candidates: readonly DayBlock[], budget: number, progress: BlockClaims, at: number, operationId?: string): DayPlanSnapshot {
  const status = (block: PlannedBlock): BlockStatus | undefined => progress.get(block.id)?.status;
  const kept = plan.blocks.filter(block => status(block) === "done" || status(block) === "skipped");
  const used = kept.filter(block => status(block) === "done").reduce((sum, block) => sum + block.minutes, 0);
  // Open blocks go, so a question is claimed only by the finished and skipped blocks that stay.
  // Nothing new joins once the kept blocks fill the day: they are never dropped to make room.
  const room = Math.min(MAX_SAVED_DAY_BLOCKS - kept.length, Math.max(1, MAX_PLANNED_BLOCKS - kept.length));
  const fresh = fitToBudget(unclaimedBlocks(operationCandidates(candidates, operationId), { blocks: kept }, progress), Math.max(0, budget - used), room);
  return {
    ...plan, budget,
    blocks: [...kept, ...fresh.planned.map(block => toPlanned(block, at, operationId))],
    skipped: plan.skipped.filter(id => kept.some(block => block.id === id)),
  };
}

/** True when the plan holds as many blocks as a day keeps, so nothing more can be added today. */
export const planIsFull = (plan: Pick<DayPlanSnapshot, "blocks">): boolean => plan.blocks.length >= MAX_SAVED_DAY_BLOCKS;

/** One more block at the end of the plan: the most pressing one not already in it, while the day has room. */
export function addNextBlock(plan: DayPlanSnapshot, candidates: readonly DayBlock[], at: number, progress: BlockClaims = new Map(), operationId?: string): DayPlanSnapshot | null {
  if (planIsFull(plan)) return null;
  const next = unclaimedBlocks(operationCandidates(candidates, operationId), plan, progress)[0];
  return next ? { ...plan, blocks: [...plan.blocks, toPlanned(next, at, operationId)] } : null;
}

function validBlock(value: unknown): value is PlannedBlock {
  if (!value || typeof value !== "object") return false;
  const block = value as Partial<PlannedBlock>;
  const text = (field: unknown, max: number) => typeof field === "string" && field.length > 0 && field.length <= max;
  const ids = block.questionIds;
  return text(block.id, 200) && text(block.title, 300) && text(block.reason, 1000) && text(block.actionLabel, 60)
    && KINDS.includes(block.kind as DayBlockKind)
    && typeof block.minutes === "number" && Number.isFinite(block.minutes) && block.minutes > 0 && block.minutes <= 24 * 60
    && typeof block.addedAt === "number" && Number.isFinite(block.addedAt)
    && (ids === undefined
      ? block.route === "questions" || block.route === "tracker"
      : Array.isArray(ids) && ids.length > 0 && ids.length <= STUDY_BLOCK_LIMIT && ids.every(id => typeof id === "string" && id.length > 0) && block.route === undefined);
}

const validOwner = (value: unknown): value is DayPlanOwner => Boolean(value) && typeof value === "object"
  && typeof (value as DayPlanOwner).accountOwner === "string" && typeof (value as DayPlanOwner).profileUserId === "string";

/** Where this owner's plan is kept on this device. */
export const dayPlanKey = (owner: DayPlanOwner): string => `${DAY_PLAN_PREFIX}${quizRecoveryOwnerSuffix(owner)}`;

/**
 * This owner's plan for the study day from a saved copy, or null when there
 * is none, it is for another day or another owner, or it cannot be read.
 * Plans from earlier builds carry no owner and are never read.
 */
export function parseDayPlan(raw: string | null, dayKey: string, owner: DayPlanOwner): DayPlanSnapshot | null {
  try {
    const value = JSON.parse(raw ?? "null") as Partial<DayPlanSnapshot> | null;
    if (!value || value.version !== 2 || !validOwner(value.owner) || !sameQuizRecoveryOwner(value.owner, owner)) return null;
    if (value.dayKey !== dayKey || !(DAY_BUDGETS as readonly number[]).includes(value.budget ?? -1)) return null;
    if (!Array.isArray(value.blocks) || value.blocks.length > MAX_SAVED_DAY_BLOCKS || !value.blocks.every(validBlock)) return null;
    const ids = new Set(value.blocks.map(block => block.id));
    const skipped = Array.isArray(value.skipped) ? value.skipped.filter((id): id is string => typeof id === "string" && ids.has(id)) : [];
    return { version: 2, owner, dayKey, budget: value.budget!, blocks: value.blocks, skipped };
  } catch {
    return null;
  }
}

/** True when the reader would take this plan back as it is: nothing else is ever saved. */
export const isReadableDayPlan = (plan: DayPlanSnapshot): boolean => parseDayPlan(JSON.stringify(plan), plan.dayKey, plan.owner) !== null;

/**
 * This owner's plan for the study day as the earlier local storage kept it,
 * or null. The plan's database starts from it once, when it holds no plan
 * that fits; it is only ever read.
 */
export function readLocalDayPlan(dayKey: string, owner: DayPlanOwner, storage?: Pick<Storage, "getItem">): DayPlanSnapshot | null {
  try {
    // Reaching local storage can itself be refused, so it is reached inside the guard.
    return parseDayPlan((storage ?? localStorage).getItem(dayPlanKey(owner)), dayKey, owner);
  } catch {
    return null;
  }
}

/** One change the learner made to today's plan, made on whichever copy is newest. Null when it changes nothing there. */
export type DayPlanEdit = (base: DayPlanSnapshot) => DayPlanSnapshot | null;

/**
 * Changes made on this page, oldest first, and the plan they were first made
 * on. While a save fails they stay here, so none of them is lost and each
 * can be made again on a newer saved copy.
 */
export interface DayPlanDraft { base: DayPlanSnapshot; changes: readonly DayPlanEdit[] }

/** Makes the changes in order. Null when none of them changes anything. */
export function replayChanges(base: DayPlanSnapshot, changes: readonly DayPlanEdit[]): DayPlanSnapshot | null {
  let plan = base;
  for (const change of changes) plan = change(plan) ?? plan;
  return plan === base ? null : plan;
}

/**
 * The plan after a change made on this page, whether it is saved on this
 * device, and the copy the changes were made on.
 */
export interface DayPlanChange { plan: DayPlanSnapshot; saved: boolean; base: DayPlanSnapshot }

/** The time the learner chose last, on any day, so tomorrow starts from it. */
export function lastDayBudget(storage?: Pick<Storage, "getItem">): number {
  try {
    const budget = Number((storage ?? localStorage).getItem(DAY_BUDGET_KEY));
    return (DAY_BUDGETS as readonly number[]).includes(budget) ? budget : DEFAULT_DAY_BUDGET;
  } catch {
    return DEFAULT_DAY_BUDGET;
  }
}

/** Remembers the chosen time. A refused write only means the next plan starts from the default. */
export function saveDayBudget(budget: number, storage?: Pick<Storage, "setItem">): boolean {
  if (!(DAY_BUDGETS as readonly number[]).includes(budget)) return false;
  try {
    (storage ?? localStorage).setItem(DAY_BUDGET_KEY, String(budget));
    return true;
  } catch {
    return false;
  }
}

/**
 * False when this owner's saved plan names questions the workspace no longer
 * holds, as after restoring an older backup, so a fresh plan is made. This is
 * about staleness only: whose plan it is was settled when it was read.
 */
export function planFitsRecord(plan: DayPlanSnapshot, record: StudyRecord): boolean {
  const ids = plan.blocks.flatMap(block => block.questionIds ?? []);
  return !ids.length || ids.some(id => record.byId.has(id));
}
