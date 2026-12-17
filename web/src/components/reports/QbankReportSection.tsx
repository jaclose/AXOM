import { useMemo, useState, type CSSProperties } from "react";
import { ArrowDownRight, ArrowUpRight, BookOpenCheck, Minus, Play, Target } from "lucide-react";
import { useStore } from "../../lib/store";
import { useClockNow } from "../../lib/clock";
import { ICON_SIZE } from "../../lib/iconSize";
import { buildQbankReport, QBANK_MIN_RANKED_ANSWERS, type QbankDay, type QbankModuleRow, type QbankTally } from "../../lib/qbankReport";
import { ANSWER_CERTAINTY_LABEL } from "../../lib/questions";
import { capturePracticeLaunchContext, launchRecommendedPractice } from "../../lib/exam/practiceLaunch";
import { GlassCard, Tag } from "../ui/primitives";
import { StudyReportPanel } from "./StudyReportPanel";

const MODULES_SHOWN = 12;
const MODULES_CAPTION = `Modules, weakest first once a module has ${QBANK_MIN_RANKED_ANSWERS} first answers`;
const percent = (part: number, whole: number) => whole ? Math.round((part / whole) * 100) : 0;
const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString()} ${count === 1 ? word : many}`;
const tallyAccuracy = (tally: QbankTally) => tally.answered ? `${percent(tally.correct, tally.answered)}%` : "None yet";
function dateShort(dayKey: string) {
  return new Date(`${dayKey}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * The question bank as a report: the period view first (what was answered,
 * how often it was right, weak areas and what to revisit), then the whole
 * bank by module, the block worth doing next, the last two weeks and
 * calibration. Every block it offers starts from here.
 */
export function QbankReportSection() {
  const questions = useStore((s) => s.questions);
  const sets = useStore((s) => s.questionSets);
  const now = useClockNow("minute");
  const report = useMemo(() => buildQbankReport(questions, now, sets ?? []), [questions, now, sets]);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState("");
  const modules = showAll ? report.modules : report.modules.slice(0, MODULES_SHOWN);
  const firstRanked = report.modules.find((row) => row.lowerBound !== undefined);
  const context = capturePracticeLaunchContext(questions);

  function startNext() {
    if (!report.next) return;
    setError("");
    try { launchRecommendedPractice(report.next.ids, context, useStore.getState().questions); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "This block could not be started. Your saved work is unchanged."); }
  }

  return (
    <section className="report-section qbank-report" aria-labelledby="report-qbank-title" data-module-tour="reports-qbank">
      <div className="report-section-heading">
        <div><span>Question bank</span><h2 id="report-qbank-title" tabIndex={-1}>Study report</h2></div>
        <p>What you answered, how often it was right, and what to practice next. Every figure counts the same questions as the Question Bank.</p>
      </div>
      {questions.length === 0 ? (
        <GlassCard pad className="qbank-report-empty">
          <BookOpenCheck size={ICON_SIZE.control} aria-hidden="true" />
          <div><b>No questions yet</b><p>Import a source or install a prepared collection. AXOM will not invent an answer key.</p></div>
          <a className="gbtn sm primary" href="#questions">Open Question Bank <ArrowUpRight size={ICON_SIZE.body} aria-hidden="true" /></a>
        </GlassCard>
      ) : (
        <>
          <StudyReportPanel />

          <div className="qbank-coverage-strip" role="group" aria-labelledby="qbank-coverage-title">
            <b id="qbank-coverage-title">Whole bank</b>
            <dl>
              <div><dt>Ready to practice</dt><dd>{report.ready.toLocaleString()}{report.held > 0 && <small>{report.held.toLocaleString()} waiting for review</small>}</dd></div>
              <div><dt>Answered at least once</dt><dd>{percent(report.seen, report.ready)}%<small>{report.seen.toLocaleString()} of {report.ready.toLocaleString()}</small></dd></div>
              <div><dt>Due for review</dt><dd>{report.due.toLocaleString()}</dd></div>
              <div><dt>New questions a day</dt><dd>{report.pacePerDay ? report.pacePerDay.toFixed(report.pacePerDay < 10 ? 1 : 0) : "None yet"}<small>{report.daysToCover
                ? `About ${plural(report.daysToCover, "day")} to answer the ${report.unseen.toLocaleString()} unseen`
                : report.unseen ? "From new questions over the last 7 days" : "Every ready question answered"}</small></dd></div>
            </dl>
          </div>

          <div className="qbank-subhead">
            <h3>Practice by module</h3>
            <p>Scored by each question's first answer, so repeating a question cannot raise it.</p>
          </div>

          {report.next && (
            <GlassCard pad className="qbank-next-block">
              <Target size={ICON_SIZE.control} aria-hidden="true" />
              <div>
                <b>Next block: {report.next.module}, {plural(report.next.size, "question")}</b>
                <p>{report.next.reason}</p>
                <small>{[report.next.missed && `${report.next.missed} missed`, report.next.due && `${report.next.due} due`, report.next.unseen && `${report.next.unseen} unseen`].filter(Boolean).join(" · ")}</small>
              </div>
              <button type="button" className="gbtn sm" onClick={startNext} aria-label={`Start the next block: ${plural(report.next.size, "question")} in ${report.next.module}`}>
                <Play size={ICON_SIZE.microInline} aria-hidden="true" /> Start block
              </button>
            </GlassCard>
          )}
          {error && <p role="alert" className="study-report-error">{error}</p>}

          <GlassCard pad className="qbank-module-card">
            <div className="qbank-table-scroll">
              <table className="qbank-module-table">
                <caption>{MODULES_CAPTION}</caption>
                <thead>
                  <tr><th scope="col">Module</th><th scope="col">Ready</th><th scope="col">Answered</th><th scope="col">First try</th><th scope="col">Last 14 days</th><th scope="col">Due</th><th scope="col">Missed</th></tr>
                </thead>
                <tbody>{modules.map((row) => <ModuleRow key={row.module} row={row} weakest={row === firstRanked && (row.accuracy ?? 1) < 0.7} />)}</tbody>
              </table>
            </div>
            <div className="qbank-module-list">
              <p>{MODULES_CAPTION}</p>
              <ul>{modules.map((row) => <ModuleItem key={row.module} row={row} weakest={row === firstRanked && (row.accuracy ?? 1) < 0.7} />)}</ul>
            </div>
            {report.modules.length > MODULES_SHOWN && (
              <button type="button" className="gbtn sm" onClick={() => setShowAll((value) => !value)}>
                {showAll ? "Show fewer modules" : `Show all ${report.modules.length} modules`}
              </button>
            )}
          </GlassCard>

          <div className="qbank-report-pair">
            <GlassCard pad className="qbank-days-card">
              <h3>Answers, last 14 days</h3>
              <QbankDaysChart days={report.days} todayKey={report.days.at(-1)?.dayKey ?? ""} />
              <details className="qbank-days-table">
                <summary>Show the days as a table</summary>
                <table>
                  <thead><tr><th scope="col">Day</th><th scope="col">Answered</th><th scope="col">Correct</th><th scope="col">Minutes</th></tr></thead>
                  <tbody>{report.days.map((day) => (
                    <tr key={day.dayKey}><th scope="row">{dateShort(day.dayKey)}</th><td>{day.answered}</td><td>{day.correct}</td><td>{day.minutes}</td></tr>
                  ))}</tbody>
                </table>
              </details>
              {report.futureAnswers > 0 && (
                <p className="qbank-calibration-note">{plural(report.futureAnswers, "answer")} dated later than now {report.futureAnswers === 1 ? "is" : "are"} kept but not counted yet. Check this device's date and time.</p>
              )}
            </GlassCard>
            <GlassCard pad className="qbank-calibration-card">
              <h3>When you say you are sure</h3>
              {report.calibration.length ? (
                <>
                  <ul className="qbank-calibration">
                    {report.calibration.map((entry) => (
                      <li key={entry.certainty}>
                        <span>{ANSWER_CERTAINTY_LABEL[entry.certainty]}</span>
                        <b>{tallyAccuracy(entry)}</b>
                        <small>right, of {plural(entry.answered, "answer")}</small>
                      </li>
                    ))}
                  </ul>
                  <p className="qbank-calibration-note">{calibrationNote(report.calibration)}</p>
                </>
              ) : <p className="qbank-calibration-note">Say how sure you are before checking an answer, and this shows whether that feeling can be trusted.</p>}
              <p className="qbank-calibration-note">{report.answeredLast7 ? `${plural(report.answeredLast7, "answer")} on ${plural(report.activeDaysLast7, "day")} this week${report.minutesLast7 ? `, ${plural(report.minutesLast7, "minute")} measured` : ""}.` : "No answers in the last 7 days."}</p>
            </GlassCard>
          </div>
        </>
      )}
    </section>
  );
}

function calibrationNote(calibration: ReadonlyArray<{ certainty: string } & QbankTally>): string {
  const sure = calibration.find((entry) => entry.certainty === "sure");
  if (!sure || sure.answered < QBANK_MIN_RANKED_ANSWERS) return "A few more answers marked Sure will show how far that feeling can be trusted.";
  const rate = sure.correct / sure.answered;
  if (rate >= 0.9) return "Your sure answers are almost always right. Spend review time on the ones you were unsure about.";
  if (rate >= 0.75) return "Your sure answers are usually right. Check the misses for a pattern before moving on.";
  return "Answers you felt sure about are often wrong. Slow down on those and read every choice.";
}

/** The figures one module row shows, shared by the table and the phone list. */
function moduleFigures(row: QbankModuleRow) {
  const covered = percent(row.seen, row.ready);
  const recent = row.recent.answered ? row.recent.correct / row.recent.answered : undefined;
  const previous = row.previous.answered ? row.previous.correct / row.previous.answered : undefined;
  const change = recent !== undefined && previous !== undefined ? Math.round((recent - previous) * 100) : undefined;
  const Icon = change === undefined || change === 0 ? Minus : change > 0 ? ArrowUpRight : ArrowDownRight;
  return {
    coverage: (
      <>
        <span className="qbank-meter" role="img" aria-label={`${covered}% answered`} style={{ "--fill": `${covered}%` } as CSSProperties}><i /></span>
        <small>{covered}%</small>
      </>
    ),
    firstTry: (
      <>
        {row.accuracy === undefined ? "None yet" : <>{Math.round(row.accuracy * 100)}%<small> of {row.first.answered}</small></>}
        {row.accuracy !== undefined && row.lowerBound === undefined && <small className="qbank-few">few answers</small>}
      </>
    ),
    recent: (
      <>
        {recent === undefined ? "None" : <>{Math.round(recent * 100)}%<small> of {row.recent.answered}</small></>}
        {change !== undefined && <span className="qbank-change"><Icon size={ICON_SIZE.microInline} aria-hidden="true" />{change > 0 ? `up ${change}` : change < 0 ? `down ${-change}` : "level"}</span>}
      </>
    ),
  };
}

function ModuleRow({ row, weakest }: { row: QbankModuleRow; weakest: boolean }) {
  const figures = moduleFigures(row);
  return (
    <tr>
      <th scope="row">
        <span className="qbank-module-name">{row.module}</span>
        {weakest && <Tag tone="orange">Weakest</Tag>}
        {row.held > 0 && <small>{row.held} waiting for review</small>}
      </th>
      <td>{row.ready.toLocaleString()}</td>
      <td>{figures.coverage}</td>
      <td>{figures.firstTry}</td>
      <td>{figures.recent}</td>
      <td>{row.due}</td>
      <td>{row.missed}</td>
    </tr>
  );
}

/** Phones get one block per module instead of a seven-column table. */
function ModuleItem({ row, weakest }: { row: QbankModuleRow; weakest: boolean }) {
  const figures = moduleFigures(row);
  return (
    <li>
      <div className="qbank-module-item-head">
        <b>{row.module}</b>
        {weakest && <Tag tone="orange">Weakest</Tag>}
        <small>{plural(row.ready, "ready question")}{row.held > 0 ? `, ${row.held} waiting for review` : ""}</small>
      </div>
      <dl>
        <div><dt>Answered</dt><dd>{figures.coverage}</dd></div>
        <div><dt>First try</dt><dd>{figures.firstTry}</dd></div>
        <div><dt>Last 14 days</dt><dd>{figures.recent}</dd></div>
        <div><dt>Due</dt><dd>{row.due}</dd></div>
        <div><dt>Missed</dt><dd>{row.missed}</dd></div>
      </dl>
    </li>
  );
}

/** One series, so no legend: the card title names it. Each bar explains itself on hover or focus. */
function QbankDaysChart({ days, todayKey }: { days: readonly QbankDay[]; todayKey: string }) {
  const ceiling = Math.max(1, ...days.map((day) => day.answered)) * 1.12;
  return (
    <div className="trend-week dense qbank-days" role="group" aria-label="Answers for the last 14 days">
      <div className="trend-week-plot">
        {[50, 100].map((line) => (
          <span key={line} className="trend-gridline" style={{ bottom: `${line}%` }} aria-hidden="true"><em>{Math.round((ceiling * line) / 100)}</em></span>
        ))}
        <div className="trend-week-bars" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
          {days.map((day) => {
            const label = `${dateShort(day.dayKey)}: ${plural(day.answered, "answer")}${day.answered ? `, ${day.correct} correct` : ""}`;
            return (
              <div key={day.dayKey} className={`trend-week-col qbank-day ${day.dayKey === todayKey ? "today" : ""}`} tabIndex={0} role="img" aria-label={label}
                style={{ "--bar": "rgb(var(--accent-rgb))" } as CSSProperties}>
                <span className="trend-week-track">
                  <i className="trend-bar" style={{ height: `${day.answered ? Math.max(3, (day.answered / ceiling) * 100) : 0}%` }} />
                </span>
                <span className="trend-week-label"><b>{Number(day.dayKey.slice(-2))}</b></span>
                <span className="trend-tip" role="presentation">
                  <b>{dateShort(day.dayKey)}</b>
                  <span>{plural(day.answered, "answer")}{day.answered ? `, ${percent(day.correct, day.answered)}% correct` : ""}</span>
                  {day.minutes > 0 && <span>{plural(day.minutes, "minute")} measured</span>}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
