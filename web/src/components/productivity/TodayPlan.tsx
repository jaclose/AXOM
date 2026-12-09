import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, Eye, ListPlus, Minus, PenLine, Play, RefreshCw, Save, Undo2 } from "lucide-react";
import { useStore } from "../../lib/store";
import { useClockNow } from "../../lib/clock";
import { ICON_SIZE } from "../../lib/iconSize";
import { buildStudyRecord } from "../../lib/studyRecord";
import { observedDay, readActiveRun, type ObservedDay } from "../../lib/studyPlan";
import {
  addNextBlock, ASSUMED_SECONDS_PER_QUESTION, blockProgress, candidateBlocks, changeDayPlan, createDayPlan, DAY_BUDGETS, dayPace, dayPlanKey,
  lastDayBudget, MAX_SAVED_DAY_BLOCKS, MIN_TIMED_ANSWERS, planFitsRecord, planIsFull, readDayPlan, replanDay, replayChanges, saveDayBudget,
  saveDayPlan, trackerPassesSince, unclaimedBlocks,
  type BlockProgress, type DayPlanChange, type DayPlanDraft, type DayPlanEdit, type DayPlanOwner, type DayPlanSnapshot, type PlannedBlock,
} from "../../lib/dayPlan";
import { quizRecoveryOwner } from "../../lib/quizRecovery";
import { getQuestionAttachmentScope, subscribeQuestionAttachmentScope, type QuestionAttachmentScope } from "../../lib/questionAttachmentScope";
import { getWorkspaceReplacementVersion, hasWorkspaceHydrationReceipt, subscribeWorkspaceHydrationReceipt } from "../../lib/workspaceHydrationReceipt";
import type { JournalEntry } from "../../lib/types";
import { capturePracticeLaunchContext, launchRecommendedPractice } from "../../lib/exam/practiceLaunch";
import { GlassCard } from "../ui/primitives";
import "../../styles/today-plan.css";

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

export function budgetLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} ${hours === 1 ? "hour" : "hours"}`;
}

/** The day's Question Bank answers in the Study report's terms: every answer, then accuracy over the scored ones. */
function answersLine({ answered, scored, accuracy }: Pick<ObservedDay, "answered" | "scored" | "accuracy">): string {
  if (!answered) return "";
  if (accuracy === null) return plural(answered, "answer");
  return `${plural(answered, "answer")}${scored < answered ? `, ${scored.toLocaleString()} scored` : ""}, ${accuracy}% correct`;
}

/** Minutes a block still needs: a practice block shrinks with every question answered. */
function minutesLeft(block: PlannedBlock, progress: BlockProgress | undefined): number {
  if (!progress || progress.status !== "open") return 0;
  if (!block.questionIds?.length) return block.minutes;
  return Math.max(1, Math.round(block.minutes * progress.remainingIds.length / block.questionIds.length));
}

function blockMeta(block: PlannedBlock, progress: BlockProgress): string {
  if (progress.status === "skipped") return "Skipped for today";
  if (block.questionIds) {
    const count = `${progress.answered} of ${progress.total} answered`;
    return progress.status === "done" ? `Done · ${count}` : `About ${minutesLeft(block, progress)} min · ${count}`;
  }
  if (progress.status === "done") return block.kind === "resume-run" ? "Done · no unfinished block is saved" : "Done · a course pass is recorded";
  return block.kind === "continue-course" ? `One ${block.minutes} min focus sprint` : `About ${block.minutes} min`;
}

/** Whose plan this is, and the workspace and study day it was drawn from. */
interface PlanHolder { owner: DayPlanOwner; slot: string }

/** The plan this page shows for its slot, and how it stands on this device. */
interface HeldPlan {
  slot: string | null;
  plan: DayPlanSnapshot | null;
  /**
   * This page's changes that could not be saved, and the plan they were first made on. They last only while the
   * page is open; trying again, or the next change, makes them again on the newest saved copy and saves them with it.
   */
  draft?: DayPlanDraft;
  /** Read because another tab saved it: a fresh plan made in its place stays on this page until the learner changes something. */
  fromOtherTab?: boolean;
}

/**
 * The signed-in account once its workspace is open here (the receipt the
 * Journal waits for too), or this device's local profile; null while an
 * account's workspace has not opened yet. The slot changes with the owner,
 * the account generation, any workspace replacement and the study day, so a
 * plan held in memory never outlives the workspace it was drawn from.
 */
function planHolder(scope: QuestionAttachmentScope, replacementVersion: number, profileUserId: unknown, journal: JournalEntry[], dayKey: string): PlanHolder | null {
  if (scope.accountId !== undefined && !hasWorkspaceHydrationReceipt(scope.accountId, journal)) return null;
  const owner = quizRecoveryOwner(profileUserId);
  if (!owner || owner.accountOwner !== scope.owner) return null;
  return { owner, slot: `${scope.generation}:${replacementVersion}:${dayKey}:${dayPlanKey(owner)}` };
}

/** The slot as it is right now, for writes made after the page was drawn. */
function slotNow(): string | null {
  const state = useStore.getState();
  return planHolder(getQuestionAttachmentScope(), getWorkspaceReplacementVersion(), state.profile?.userId, state.journal, state.activeDayKey)?.slot ?? null;
}

/**
 * The plan for today: the record's next steps and due reviews fitted to the
 * time the learner has, in order, with one clear next step. It is kept for
 * the study day on this device, for its owner only, and moves on as
 * questions are answered.
 */
export function TodayPlan({ fallback = null }: { fallback?: ReactNode }) {
  const state = useStore();
  const clock = useClockNow("minute");
  const dayKey = state.activeDayKey;
  const scope = useSyncExternalStore(subscribeQuestionAttachmentScope, getQuestionAttachmentScope, getQuestionAttachmentScope);
  const replacementVersion = useSyncExternalStore(subscribeWorkspaceHydrationReceipt, getWorkspaceReplacementVersion, getWorkspaceReplacementVersion);
  const profileUserId = state.profile?.userId;
  const holder = useMemo(() => planHolder(scope, replacementVersion, profileUserId, state.journal, dayKey), [scope, replacementVersion, profileUserId, state.journal, dayKey]);
  const slot = holder?.slot ?? null;
  const record = useMemo(() => buildStudyRecord(state.questions ?? [], clock, state.questionSets ?? []), [state.questions, state.questionSets, clock]);
  const runTotal = holder ? readActiveRun(holder.owner)?.total ?? 0 : 0;
  const activeRun = useMemo(() => runTotal ? { total: runTotal } : null, [runTotal]);
  const pace = useMemo(() => dayPace(record), [record]);
  const candidates = useMemo(() => candidateBlocks(state, record, activeRun, pace, clock), [state, record, activeRun, pace, clock]);
  const [held, setHeld] = useState<HeldPlan>(() => ({ slot, plan: holder ? readDayPlan(dayKey, holder.owner) : null }));
  let shown = held;
  if (held.slot !== slot) {
    // Another owner, workspace or day: drop the plan held for the last one before anything is drawn, and read this one's.
    shown = { slot, plan: holder ? readDayPlan(dayKey, holder.owner) : null };
    setHeld(shown);
  }
  const [error, setError] = useState("");
  const usable = shown.plan && shown.plan.dayKey === dayKey && planFitsRecord(shown.plan, record) ? shown.plan : null;
  // No plan for this owner today, or one naming questions this workspace no longer holds, starts a fresh plan at the last chosen time.
  const fromOtherTab = Boolean(shown.fromOtherTab);
  const fresh = useMemo(() => !holder || usable || !candidates.length ? null : {
    slot: holder.slot, owner: holder.owner, record, fromOtherTab,
    plan: createDayPlan(candidates, lastDayBudget(), dayKey, Date.now(), holder.owner),
  }, [holder, usable, candidates, dayKey, record, fromOtherTab]);
  const plan = usable ?? fresh?.plan ?? null;
  useEffect(() => {
    // A plan drawn for a workspace that has since changed is never saved.
    if (!fresh || slotNow() !== fresh.slot) return;
    const latest = readDayPlan(fresh.plan.dayKey, fresh.owner);
    if (latest && planFitsRecord(latest, fresh.record)) {
      // Another tab saved today's plan since this page read it: carry on from that copy instead of replacing it.
      setHeld({ slot: fresh.slot, plan: latest });
      return;
    }
    if (fresh.fromOtherTab) {
      // Another tab's copy does not fit this workspace or day. Keep this page's plan here until the learner
      // changes something, so two tabs never keep replacing each other's plan.
      setHeld({ slot: fresh.slot, plan: fresh.plan, fromOtherTab: true });
      return;
    }
    setHeld(saveDayPlan(fresh.plan) ? { slot: fresh.slot, plan: fresh.plan } : { slot: fresh.slot, plan: fresh.plan, draft: { base: fresh.plan, changes: [] } });
  }, [fresh]);
  useEffect(() => {
    if (!holder) return;
    // Another tab of the same owner saved the plan: carry on from its copy instead of overwriting it.
    const key = dayPlanKey(holder.owner);
    const onStorage = (event: StorageEvent) => {
      if ((event.key !== null && event.key !== key) || slotNow() !== holder.slot) return;
      const incoming = readDayPlan(dayKey, holder.owner);
      setHeld(current => {
        if (current.slot !== holder.slot || !current.draft) return { slot: holder.slot, plan: incoming, fromOtherTab: true };
        // This page holds changes it could not save. Keep them and the note, made on the newer copy when it fits here;
        // a copy that does not fit, or none at all, never replaces them.
        if (!incoming || !planFitsRecord(incoming, record)) return current;
        const plan = replayChanges(incoming, current.draft.changes);
        return plan ? { slot: holder.slot, plan, draft: { base: incoming, changes: current.draft.changes } } : { slot: holder.slot, plan: incoming };
      });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [holder, dayKey, record]);

  const tracker = state.tracker;
  const progressFor = useCallback((target: DayPlanSnapshot | null) => {
    const skipped = new Set(target?.skipped ?? []);
    const passesSince = (at: number) => trackerPassesSince(tracker ?? [], at, record.now);
    return new Map((target?.blocks ?? []).map(block => [block.id, blockProgress(block, record, { skipped, activeRun, passesSince })]));
  }, [record, activeRun, tracker]);
  const progress = useMemo(() => progressFor(plan), [progressFor, plan]);
  // A question answered wrong in the newest block holding it is free again, so the plan can offer it as a retry, once.
  const later = useMemo(() => plan ? unclaimedBlocks(candidates, plan, progress) : [], [plan, candidates, progress]);
  const observed = useMemo(() => observedDay(state, dayKey, record), [state, dayKey, record]);
  const context = capturePracticeLaunchContext(state.questions ?? []);

  /** Shows the plan after a change and, when it could not be saved, keeps every unsaved change for the next try. */
  function keep(result: DayPlanChange | null, changes: readonly DayPlanEdit[]): DayPlanChange | null {
    if (result && slot) setHeld(result.saved ? { slot, plan: result.plan } : { slot, plan: result.plan, draft: { base: result.base, changes } });
    return result;
  }
  /**
   * Makes a change on this page and saves it, unless the owner or workspace changed since it was drawn. The change,
   * after any this page could not save yet, is made on the newest copy saved on this device, so a change made in
   * another tab is kept too and none of this page's is lost.
   */
  function persist(change: DayPlanEdit): boolean {
    if (!plan || !slot || slotNow() !== slot) return false;
    const changes = [...(shown.draft?.changes ?? []), change];
    keep(changeDayPlan({ base: shown.draft?.base ?? plan, changes }, latest => planFitsRecord(latest, record)), changes);
    return true;
  }
  function saveAgain() {
    const draft = shown.draft;
    if (!draft || !slot || slotNow() !== slot) return;
    const result = keep(changeDayPlan(draft, latest => planFitsRecord(latest, record)), draft.changes);
    setError(result && !result.saved ? "Saving still did not work on this device." : "");
  }
  function choose(budget: number) {
    if (!plan || budget === plan.budget) return;
    setError("");
    const at = Date.now();
    if (persist(base => replanDay(base, candidates, budget, progressFor(base), at))) saveDayBudget(budget);
  }
  function replan() {
    setError("");
    const at = Date.now();
    persist(base => replanDay(base, candidates, base.budget, progressFor(base), at));
  }
  function addNext() {
    const at = Date.now();
    persist(base => addNextBlock(base, candidates, at, progressFor(base)));
  }
  function start(block: PlannedBlock, entry: BlockProgress) {
    setError("");
    try {
      if (block.questionIds) launchRecommendedPractice(entry.remainingIds, context, useStore.getState().questions ?? []);
      else if (block.route) window.location.hash = block.route;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "This block could not be started. Your saved work is unchanged.");
    }
  }

  const sawAnything = observed.answered + observed.trackerPasses + observed.cardReviews + observed.observedMinutes + observed.reportedMinutes > 0;
  const today = sawAnything && <dl className="today-plan-observed" aria-label="Recorded today">
    <div><dt><Eye size={ICON_SIZE.microInline} aria-hidden="true" /> Recorded by AXOM today</dt>
      <dd>{[
        answersLine(observed),
        observed.trackerPasses ? `${plural(observed.trackerPasses, "course pass", "course passes")}` : "",
        observed.cardReviews ? `${plural(observed.cardReviews, "card review")}` : "",
        observed.observedMinutes ? `${observed.observedMinutes} min timed` : "",
      ].filter(Boolean).join(" · ") || "Nothing yet"}</dd></div>
    {observed.reportedMinutes > 0 && <div><dt><PenLine size={ICON_SIZE.microInline} aria-hidden="true" /> Logged by you</dt><dd>{observed.reportedMinutes} min</dd></div>}
  </dl>;

  if (!holder) {
    return <div className="today-plan today-plan-quiet" role="status">
      <p className="today-plan-note">Plan for today is waiting for this account's workspace to open on this device.</p>
    </div>;
  }

  if (!plan) {
    const empty = !(state.questions ?? []).length && !(state.tracker ?? []).length;
    return <>
      {fallback}
      {(empty || today) && <div className="today-plan today-plan-quiet">
        {empty && <p className="today-plan-note">AXOM plans your day from what you do in it. Load a course in <a href="#tracker">Course Tracker</a> or add questions in <a href="#questions">Question Bank</a>, and a plan that fits your time appears here.</p>}
        {today}
      </div>}
    </>;
  }

  const counted = plan.blocks.filter(block => progress.get(block.id)?.status !== "skipped");
  const doneCount = counted.filter(block => progress.get(block.id)?.status === "done").length;
  const current = plan.blocks.find(block => progress.get(block.id)?.status === "open");
  const left = plan.blocks.reduce((sum, block) => sum + minutesLeft(block, progress.get(block.id)), 0);
  const laterMinutes = later.reduce((sum, block) => sum + block.minutes, 0);
  const hasPractice = plan.blocks.some(block => block.questionIds);

  return <GlassCard pad className="today-plan" role="region" aria-labelledby="today-plan-title">
    <div className="today-plan-head">
      <div>
        <h2 id="today-plan-title">Plan for today</h2>
        <p>{current
          ? `${doneCount} of ${plural(counted.length, "block")} done · about ${left} min left of your ${budgetLabel(plan.budget)}.`
          : `Done for today: ${plural(doneCount, "block")} finished.`} It moves on as you answer.</p>
      </div>
      <div className="today-plan-tools">
        <div className="report-range" role="group" aria-label="Time you have today">
          {DAY_BUDGETS.map(budget => <button type="button" key={budget} aria-pressed={plan.budget === budget}
            className={plan.budget === budget ? "on" : ""} onClick={() => choose(budget)}>{budgetLabel(budget)}</button>)}
        </div>
        <button type="button" className="gbtn sm icon" onClick={replan}
          aria-label="Replan from your record now" title="Replan from your record now">
          <RefreshCw size={ICON_SIZE.body} aria-hidden="true" />
        </button>
      </div>
    </div>

    <span className="today-plan-meter" aria-hidden="true"><i style={{ width: `${counted.length ? Math.round((doneCount / counted.length) * 100) : 0}%` }} /></span>

    <ol className="today-plan-blocks">
      {plan.blocks.map((block, index) => {
        const entry = progress.get(block.id)!;
        const isNow = block === current;
        return <li key={block.id} className={`today-block ${entry.status}${isNow ? " now" : ""}`} aria-current={isNow ? "step" : undefined}>
          <span className="today-block-mark" aria-hidden="true">
            {entry.status === "done" ? <Check size={ICON_SIZE.microInline} /> : entry.status === "skipped" ? <Minus size={ICON_SIZE.microInline} /> : index + 1}
          </span>
          <div className="today-block-text">
            {isNow && <span className="today-block-now">Next</span>}
            <h3>{block.title}</h3>
            {isNow && <p>{block.reason}</p>}
            <small>{blockMeta(block, entry)}</small>
          </div>
          <div className="today-block-actions">
            {entry.status === "open" && <button type="button" className={`gbtn sm${isNow ? " primary" : ""}`} onClick={() => start(block, entry)}
              aria-label={`${entry.answered ? "Continue" : block.actionLabel}: ${block.title}`}>
              <Play size={ICON_SIZE.microInline} aria-hidden="true" /> {entry.answered ? "Continue" : block.actionLabel}
            </button>}
            {entry.status === "open" && <button type="button" className="gbtn sm" onClick={() => persist(base => base.blocks.some(item => item.id === block.id) && !base.skipped.includes(block.id)
              ? { ...base, skipped: [...base.skipped, block.id] } : null)}
              aria-label={`Skip for today: ${block.title}`}>Skip</button>}
            {entry.status === "skipped" && <button type="button" className="gbtn sm" onClick={() => persist(base => base.skipped.includes(block.id) ? { ...base, skipped: base.skipped.filter(id => id !== block.id) } : null)}
              aria-label={`Put back: ${block.title}`}><Undo2 size={ICON_SIZE.microInline} aria-hidden="true" /> Put back</button>}
          </div>
        </li>;
      })}
    </ol>

    {error && <p role="alert" className="today-plan-error">{error}</p>}
    {shown.draft && <div className="today-plan-more">
      <p role="status">This plan could not be saved on this device, so changes to it last only while this page is open.</p>
      <button type="button" className="gbtn sm" onClick={saveAgain}><Save size={ICON_SIZE.microInline} aria-hidden="true" /> Try saving again</button>
    </div>}

    {later.length > 0 && (planIsFull(plan)
      ? <p className="today-plan-note">Plan for today is full at {MAX_SAVED_DAY_BLOCKS} blocks. Keep going in <a href="#questions">Question Bank</a>.</p>
      : <div className="today-plan-more">
        <p>{current ? "Also ready" : "More is ready"}: {plural(later.length, "block")}, about {laterMinutes} min.</p>
        <button type="button" className={`gbtn sm${current ? "" : " primary"}`} onClick={addNext}>
          <ListPlus size={ICON_SIZE.microInline} aria-hidden="true" /> Add the next block
        </button>
      </div>)}
    {!current && !later.length && <p className="today-plan-note">Nothing else is waiting in your record. New misses, due reviews and course work will appear here.</p>}
    {hasPractice && !pace.measured && <p className="today-plan-note">Times assume {ASSUMED_SECONDS_PER_QUESTION} seconds a question until AXOM has timed {MIN_TIMED_ANSWERS} of your answers.</p>}
    {today}
  </GlassCard>;
}
