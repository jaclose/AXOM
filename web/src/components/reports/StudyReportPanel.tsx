import { useMemo, useState } from "react";
import {
  ArrowDownRight, ArrowUpRight, BookOpenCheck, CircleHelp, Clock3, Flag, Gauge, Minus, Play, RotateCcw, Sparkles, Timer, TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { useStore } from "../../lib/store";
import { useClockNow } from "../../lib/clock";
import { ICON_SIZE } from "../../lib/iconSize";
import {
  buildStudyRecord, groupPerformance, REVISIT_REASONS, revisitBlock, revisitQueue, STUDY_GROUPINGS, STUDY_MIN_RANKED, STUDY_PERIODS,
  studyPeriod, summarizePeriod, type PeriodSummary, type RevisitReason, type StudyGroupBy, type StudyGroupRow, type StudyPeriodKind, type StudyTally,
} from "../../lib/studyRecord";
import { capturePracticeLaunchContext, launchRecommendedPractice } from "../../lib/exam/practiceLaunch";
import { GlassCard, Tag } from "../ui/primitives";
import "../../styles/study-report.css";

/** Per-device view choice, not workspace data. */
const VIEW_KEY = "axom.studyReport.v1";
const GROUPS_SHOWN = 6;
/** A change is only shown when both windows have at least this many scored answers. */
const MIN_COMPARED = 5;

const REASON_ICON: Record<RevisitReason, LucideIcon> = {
  "sure-wrong": TriangleAlert, missed: RotateCcw, due: Clock3, shaky: CircleHelp, flagged: Flag,
};

interface View { period: StudyPeriodKind; groupBy: StudyGroupBy }

function readView(): View {
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}") as Partial<View>;
    return {
      period: STUDY_PERIODS.some(option => option.kind === saved.period) ? saved.period! : "week",
      groupBy: STUDY_GROUPINGS.some(option => option.by === saved.groupBy) ? saved.groupBy! : "module",
    };
  } catch {
    return { period: "week", groupBy: "module" };
  }
}

const pct = (value: number | undefined) => value === undefined ? undefined : Math.round(value * 100);
const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString()} ${count === 1 ? word : many}`;

export function formatSeconds(seconds: number | undefined): string {
  if (seconds === undefined) return "No timing yet";
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

function sinceLabel(at: number | undefined, now: number): string {
  if (at === undefined) return "Answer a block to start your record.";
  const days = Math.floor((now - at) / 86_400_000);
  return days <= 0 ? "Your last answer was earlier today." : `Your last answer was ${plural(days, "day")} ago.`;
}

/** The change in accuracy against the window just before, in whole points, when both windows hold enough answers. */
function Change({ now, before, label }: { now: StudyTally; before?: StudyTally; label?: string }) {
  if (!before || now.scored < MIN_COMPARED || before.scored < MIN_COMPARED || now.accuracy === undefined || before.accuracy === undefined) return null;
  const points = Math.round((now.accuracy - before.accuracy) * 100);
  const Icon = points > 0 ? ArrowUpRight : points < 0 ? ArrowDownRight : Minus;
  const words = points === 0 ? `Same as ${label}` : `${points > 0 ? "+" : ""}${points} points vs ${label}`;
  return <span className={`study-change ${points > 0 ? "up" : points < 0 ? "down" : "flat"}`}><Icon size={ICON_SIZE.microInline} aria-hidden="true" />{words}</span>;
}

function Tiles({ summary, now }: { summary: PeriodSummary; now: number }) {
  const overall = pct(summary.overall.accuracy);
  const first = pct(summary.firstTry.accuracy);
  const label = summary.period.previous?.label;
  return <div className="study-tiles">
    <GlassCard pad className="study-tile">
      <span><BookOpenCheck size={ICON_SIZE.emphasis} aria-hidden="true" /> Answered</span>
      <b>{summary.answers ? summary.answers.toLocaleString() : "None yet"}</b>
      <small>{summary.answers
        ? `${plural(summary.distinct, "question")}, ${summary.firstAnswers.toLocaleString()} new`
        : sinceLabel(summary.lastAnswerAt, now)}</small>
    </GlassCard>
    <GlassCard pad className="study-tile">
      <span><Gauge size={ICON_SIZE.emphasis} aria-hidden="true" /> Correct</span>
      <b>{overall === undefined ? "None yet" : `${overall}%`}</b>
      <small>{summary.overall.scored ? `${summary.overall.correct.toLocaleString()} of ${summary.overall.scored.toLocaleString()} scored, repeats included` : "Scored answers appear here."}</small>
      <Change now={summary.overall} before={summary.previous?.overall} label={label} />
    </GlassCard>
    <GlassCard pad className="study-tile">
      <span><Sparkles size={ICON_SIZE.emphasis} aria-hidden="true" /> First try</span>
      <b>{first === undefined ? "None yet" : `${first}%`}</b>
      <small>{summary.firstTry.scored ? `${plural(summary.firstTry.scored, "new question")}. Repeats cannot raise it.` : "Your first answer to each new question."}</small>
      <Change now={summary.firstTry} before={summary.previous?.firstTry} label={label} />
    </GlassCard>
    <GlassCard pad className="study-tile">
      <span><Timer size={ICON_SIZE.emphasis} aria-hidden="true" /> Time per answer</span>
      <b>{formatSeconds(summary.medianSeconds)}</b>
      <small>{summary.medianSeconds !== undefined ? `Typical answer. ${plural(summary.minutes, "minute")} over ${plural(summary.activeDays, "day")}.` : "Timed answers appear here."}</small>
    </GlassCard>
  </div>;
}

/** Says which window "weakest" means, so it never reads as a contradiction of the all-time module table. */
function weakestLabel(kind: StudyPeriodKind): string {
  if (kind === "all") return "Weakest";
  if (kind === "today") return "Weakest today";
  return `Weakest in ${STUDY_PERIODS.find(option => option.kind === kind)?.short ?? "this period"}`;
}

function GroupRow({ row, weakest, onPractice }: { row: StudyGroupRow; weakest?: string; onPractice: (ids: string[]) => void }) {
  const accuracy = pct(row.period.accuracy);
  const ranked = row.lowerBound !== undefined;
  return <li className={`study-group${ranked ? "" : " unranked"}`}>
    <div className="study-group-head">
      <b>{row.label}</b>
      {weakest && <Tag tone="orange">{weakest}</Tag>}
    </div>
    <div className="study-group-score">
      <span className="study-meter" aria-hidden="true"><i style={{ width: `${accuracy ?? 0}%` }} /></span>
      <span>{accuracy === undefined ? "No answers in this period" : `${accuracy}% of ${row.period.scored}`}</span>
      {!ranked && accuracy !== undefined && <small>Ranked after {STUDY_MIN_RANKED} answers</small>}
    </div>
    <p className="study-group-meta">{[
      `${Math.round((row.covered / Math.max(1, row.ready)) * 100)}% of ${row.ready.toLocaleString()} answered`,
      row.missed ? `${row.missed} missed` : "",
      row.due ? `${row.due} due` : "",
    ].filter(Boolean).join(" · ")}</p>
    {row.practiceIds.length > 0 && <button type="button" className="gbtn sm" onClick={() => onPractice(row.practiceIds)} aria-label={`Practice ${plural(row.practiceIds.length, "question")} in ${row.label}`}>
      <Play size={ICON_SIZE.microInline} aria-hidden="true" /> Practice {row.practiceIds.length}
    </button>}
  </li>;
}

/**
 * The period view of the question bank: how much was answered, how often it
 * was right, where the learner is weakest, and what to revisit now, each with
 * the control that starts it. Every number reads the shared study record.
 */
export function StudyReportPanel() {
  const questions = useStore(state => state.questions);
  const sets = useStore(state => state.questionSets);
  const clock = useClockNow("minute");
  const [view, setView] = useState<View>(readView);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState("");
  const record = useMemo(() => buildStudyRecord(questions ?? [], clock, sets ?? []), [questions, sets, clock]);
  const period = useMemo(() => studyPeriod(view.period, clock), [view.period, clock]);
  const summary = useMemo(() => summarizePeriod(record, period), [record, period]);
  const groups = useMemo(() => groupPerformance(record, period, view.groupBy), [record, period, view.groupBy]);
  const queue = useMemo(() => revisitQueue(record), [record]);
  const context = capturePracticeLaunchContext(questions ?? []);
  const firstRanked = groups.find(row => row.lowerBound !== undefined);
  const shown = showAll ? groups : groups.slice(0, GROUPS_SHOWN);
  const groupLabel = STUDY_GROUPINGS.find(option => option.by === view.groupBy)?.label.toLowerCase() ?? "group";
  const pressing = revisitBlock(queue);

  function choose(next: Partial<View>) {
    const merged = { ...view, ...next };
    setView(merged);
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(merged)); } catch { /* the view still changes for this visit */ }
  }
  function practice(ids: string[]) {
    setError("");
    try { launchRecommendedPractice(ids, context, useStore.getState().questions ?? []); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "This block could not be started. Your saved work is unchanged."); }
  }

  return <div className="study-report">
    <div className="study-report-bar">
      <div className="report-range" role="group" aria-label="Period">
        {STUDY_PERIODS.map(option => <button type="button" key={option.kind} aria-pressed={view.period === option.kind}
          className={view.period === option.kind ? "on" : ""} onClick={() => choose({ period: option.kind })}>{option.short}</button>)}
      </div>
      <p>{period.label}{period.days ? `, ${new Date(`${period.days[0]}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })} to now` : ""}. Days follow this device's clock.</p>
    </div>

    <Tiles summary={summary} now={record.now} />

    {error && <p role="alert" className="study-report-error">{error}</p>}

    <div className="study-report-pair">
      <GlassCard pad className="study-weak">
        <div className="study-card-head">
          <div><h3>Weak areas</h3><p>Weakest first by a fair lower bound, from each question's first answer in this period.</p></div>
          <label className="study-select"><span>Group by</span>
            <select value={view.groupBy} onChange={event => choose({ groupBy: event.target.value as StudyGroupBy })}>
              {STUDY_GROUPINGS.map(option => <option key={option.by} value={option.by}>{option.label}</option>)}
            </select>
          </label>
        </div>
        {groups.length === 0
          ? <p className="study-empty">{record.ready.length ? `No ready question has a ${groupLabel} yet. Try grouping by module.` : "Ready questions appear here once a source is imported."}</p>
          : <>
            <ul className="study-groups">{shown.map(row => <GroupRow key={row.key} row={row} onPractice={practice}
              weakest={row === firstRanked && (row.period.accuracy ?? 1) < 0.7 ? weakestLabel(view.period) : undefined} />)}</ul>
            {groups.length > GROUPS_SHOWN && <button type="button" className="gbtn sm" onClick={() => setShowAll(value => !value)}>
              {showAll ? "Show fewer" : `Show all ${groups.length}`}
            </button>}
          </>}
      </GlassCard>

      <GlassCard pad className="study-revisit">
        <div className="study-card-head">
          <div><h3>Revisit now</h3><p>Each question once, under its most pressing reason.</p></div>
        </div>
        {queue.items.length === 0
          ? <p className="study-empty">Nothing to revisit. No answer is wrong, unsure or due, and nothing is flagged.</p>
          : <>
            <button type="button" className="gbtn primary study-revisit-main" onClick={() => practice(pressing)}>
              <Play size={ICON_SIZE.body} aria-hidden="true" /> Practice the {plural(pressing.length, "most pressing question", "most pressing questions")}
            </button>
            <ul className="study-reasons">{REVISIT_REASONS.filter(({ reason }) => queue.counts[reason] > 0).map(({ reason, label, note }) => {
              const Icon = REASON_ICON[reason];
              const ids = revisitBlock(queue, reason);
              return <li key={reason} className={`study-reason ${reason}`}>
                <Icon size={ICON_SIZE.control} aria-hidden="true" />
                <div><b>{label} <span>{queue.counts[reason].toLocaleString()}</span></b><p>{note}</p></div>
                <button type="button" className="gbtn sm" onClick={() => practice(ids)} aria-label={`Practice ${plural(ids.length, "question")}: ${label}`}>
                  Practice {ids.length}
                </button>
              </li>;
            })}</ul>
          </>}
      </GlassCard>
    </div>

    {record.unidentified > 0 && <p className="study-report-note">{plural(record.unidentified, "question")} {record.unidentified === 1 ? "is" : "are"} left out because {record.unidentified === 1 ? "its" : "their"} ID is blank or shared with another question. Reimporting the source fixes this.</p>}
  </div>;
}
