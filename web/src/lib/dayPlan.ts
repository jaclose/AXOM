// ===========================================================================
// A plan for today that fits the time the learner has. It reads the next-step
// engine (studyPlan.ts) and the shared study record, adds the reviews that are
// due, and fits blocks to a time budget in priority order. The plan is kept
// on this device for the study day, so answering questions moves it forward
// instead of reshuffling it. A question waits in one block at a time: it comes
// back the same day only after it was answered wrong, as a retry.
// The plan names the learner's own questions and weak areas, so it is saved
// per workspace owner, the same owner identity saved quiz copies use, and is
// read back only by that owner. The chosen time is a separate device
// preference. Everything here is pure apart from the storage helpers at the
// end; nothing is written to the workspace.
// ===========================================================================
import type { NoctyriumState, TrackerItem } from "./types";
import { buildStudyPlan, type ActiveRun, type StudyActionKind } from "./studyPlan";
import { countedTime, revisitQueue, STUDY_BLOCK_LIMIT, type StudyRecord } from "./studyRecord";
import { median } from "./learning-intelligence/attempts";
import { quizRecoveryOwnerSuffix, sameQuizRecoveryOwner, type QuizRecoveryOwner } from "./quizRecovery";

/** Saved plans: one per workspace owner on this device. */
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
  actionLabel: string;
}

/** A block in today's plan, with the moment it joined, so only later answers count toward it. */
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
  return typical ? { seconds: Math.round(typical), measured: true } : { seconds: ASSUMED_SECONDS_PER_QUESTION, measured: false };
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
      route: action.launch.route,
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

const toPlanned = (block: DayBlock, at: number): PlannedBlock => ({ ...block, id: `${block.id}@${at}`, addedAt: at });

/** A fresh plan for the study day: the candidates fitted to the budget. */
export function createDayPlan(candidates: readonly DayBlock[], budget: number, dayKey: string, at: number, owner: DayPlanOwner): DayPlanSnapshot {
  return { version: 2, owner, dayKey, budget, blocks: fitToBudget(candidates, budget).planned.map(block => toPlanned(block, at)), skipped: [] };
}

export type BlockStatus = "open" | "done" | "skipped";

export interface BlockProgress {
  status: BlockStatus;
  /** Questions answered since the block joined the plan. */
  answered: number;
  total: number;
  /** Questions still ready and not answered since the block joined, in block order. */
  remainingIds: string[];
  /** Questions whose latest answer since the block joined was wrong: free for a retry block. */
  missedIds: string[];
}

export interface ProgressContext {
  skipped: ReadonlySet<string>;
  activeRun: ActiveRun | null;
  /** Course passes recorded at or after a moment. */
  passesSince: (at: number) => number;
}

/**
 * Where a block stands, read from the record: a practice block is done when
 * none of its questions is left to answer, an unfinished run when no run is
 * saved any more, and course work when a course pass is recorded after the
 * block joined the plan.
 */
export function blockProgress(block: PlannedBlock, record: StudyRecord, context: ProgressContext): BlockProgress {
  if (block.questionIds) {
    const since = (id: string) => record.byId.get(id)?.answers.filter(answer => answer.at >= block.addedAt) ?? [];
    const answered = block.questionIds.filter(id => since(id).length > 0).length;
    const remainingIds = block.questionIds.filter(id => record.byId.get(id)?.ready && !since(id).length);
    const missedIds = block.questionIds.filter(id => since(id).at(-1)?.correct === false);
    const status: BlockStatus = context.skipped.has(block.id) ? "skipped" : remainingIds.length ? "open" : "done";
    return { status, answered, total: block.questionIds.length, remainingIds, missedIds };
  }
  const finished = block.kind === "resume-run" ? !context.activeRun : context.passesSince(block.addedAt) > 0;
  return { status: context.skipped.has(block.id) ? "skipped" : finished ? "done" : "open", answered: 0, total: 0, remainingIds: [], missedIds: [] };
}

/** Course passes recorded at or after `at`, across the whole tracker, by the study record's time rule (never after now). */
export function trackerPassesSince(tracker: readonly Pick<TrackerItem, "passEvents">[], at: number, nowMs: number): number {
  return tracker.reduce((count, item) => count + (item.passEvents ?? []).filter(event => (countedTime(event.at, nowMs) ?? -Infinity) >= at).length, 0);
}

/**
 * The plan rebuilt for a new budget or on request. Finished and skipped
 * blocks stay as they were; open blocks are replaced by a fresh fit of what
 * the record supports now, in the minutes the finished blocks left.
 */
export function replanDay(plan: DayPlanSnapshot, candidates: readonly DayBlock[], budget: number, progress: BlockClaims, at: number): DayPlanSnapshot {
  const status = (block: PlannedBlock): BlockStatus | undefined => progress.get(block.id)?.status;
  const kept = plan.blocks.filter(block => status(block) === "done" || status(block) === "skipped");
  const used = kept.filter(block => status(block) === "done").reduce((sum, block) => sum + block.minutes, 0);
  // Open blocks go, so a question is claimed only by the finished and skipped blocks that stay.
  // Nothing new joins once the kept blocks fill the day: they are never dropped to make room.
  const room = Math.min(MAX_SAVED_DAY_BLOCKS - kept.length, Math.max(1, MAX_PLANNED_BLOCKS - kept.length));
  const fresh = fitToBudget(unclaimedBlocks(candidates, { blocks: kept }, progress), Math.max(0, budget - used), room);
  return {
    ...plan, budget,
    blocks: [...kept, ...fresh.planned.map(block => toPlanned(block, at))],
    skipped: plan.skipped.filter(id => kept.some(block => block.id === id)),
  };
}

/** True when the plan holds as many blocks as a day keeps, so nothing more can be added today. */
export const planIsFull = (plan: Pick<DayPlanSnapshot, "blocks">): boolean => plan.blocks.length >= MAX_SAVED_DAY_BLOCKS;

/** One more block at the end of the plan: the most pressing one not already in it, while the day has room. */
export function addNextBlock(plan: DayPlanSnapshot, candidates: readonly DayBlock[], at: number, progress: BlockClaims = new Map()): DayPlanSnapshot | null {
  if (planIsFull(plan)) return null;
  const next = unclaimedBlocks(candidates, plan, progress)[0];
  return next ? { ...plan, blocks: [...plan.blocks, toPlanned(next, at)] } : null;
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
 * This owner's saved plan for the study day, or null when there is none, it
 * is for another day or another owner, or it cannot be read. Plans from
 * earlier builds carry no owner and are never read.
 */
export function readDayPlan(dayKey: string, owner: DayPlanOwner, storage: Pick<Storage, "getItem"> = localStorage): DayPlanSnapshot | null {
  try {
    const value = JSON.parse(storage.getItem(dayPlanKey(owner)) ?? "null") as Partial<DayPlanSnapshot> | null;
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

/**
 * Keeps the plan for the rest of the day, under its own owner. True only when
 * this owner's copy now reads back as exactly this plan: a plan the reader
 * would refuse is never written over a readable one, and a write the browser
 * refused or dropped is reported, never assumed.
 */
export function saveDayPlan(plan: DayPlanSnapshot, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): boolean {
  try {
    const key = dayPlanKey(plan.owner);
    const raw = JSON.stringify(plan);
    if (!readDayPlan(plan.dayKey, plan.owner, { getItem: () => raw })) return false;
    storage.setItem(key, raw);
    return storage.getItem(key) === raw;
  } catch {
    return false;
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

/**
 * Makes this page's changes on the newest copy of this owner's plan saved on
 * this device, when that copy is for the same day and fits this workspace,
 * and saves the result. The draft holds every change this page has not saved
 * yet and the new one, so a change another tab saved meanwhile is kept, even
 * before its storage event arrives here, and none of this page's is lost or
 * written over it. Without changes it saves the draft's own plan unless a
 * saved copy that fits is there. Null when the changes change nothing and no
 * saved copy fits.
 */
export function changeDayPlan(
  draft: DayPlanDraft,
  fits: (plan: DayPlanSnapshot) => boolean,
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): DayPlanChange | null {
  const latest = readDayPlan(draft.base.dayKey, draft.base.owner, storage);
  const base = latest && fits(latest) ? latest : draft.base;
  const next = replayChanges(base, draft.changes);
  if (next) return { plan: next, saved: saveDayPlan(next, storage), base };
  if (base === latest) return { plan: latest, saved: true, base };
  return draft.changes.length ? null : { plan: base, saved: saveDayPlan(base, storage), base };
}

/** The time the learner chose last, on any day, so tomorrow starts from it. */
export function lastDayBudget(storage: Pick<Storage, "getItem"> = localStorage): number {
  try {
    const budget = Number(storage.getItem(DAY_BUDGET_KEY));
    return (DAY_BUDGETS as readonly number[]).includes(budget) ? budget : DEFAULT_DAY_BUDGET;
  } catch {
    return DEFAULT_DAY_BUDGET;
  }
}

/** Remembers the chosen time. A refused write only means the next plan starts from the default. */
export function saveDayBudget(budget: number, storage: Pick<Storage, "setItem"> = localStorage): boolean {
  if (!(DAY_BUDGETS as readonly number[]).includes(budget)) return false;
  try {
    storage.setItem(DAY_BUDGET_KEY, String(budget));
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
