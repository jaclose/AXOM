import { useEffect, useRef, useState } from "react";
import { Eye, Square } from "lucide-react";
import { academicAccountScope } from "../../lib/academicLibrary/accountScope";
import type { AcademicCourse } from "../../lib/academicLibrary/client";
import { checkVisitorBatch, releaseVisitorBatch, visitorCandidates, type VisitorBatch, type VisitorBatchOutcome } from "../../lib/academicLibrary/visitorBatch";
import { useAccount } from "../../lib/account/accountStore";
import { ICON_SIZE } from "../../lib/iconSize";
import { GButton, GhostButton } from "../ui/primitives";

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** One decision releases every approved course the owner-reviewer published (decision 004, D1 and D4). */
export function VisitorReleaseBatch({ courses, accountId, onReleased }: { courses: readonly AcademicCourse[]; accountId: string; onReleased: () => void }) {
  const email = useAccount((state) => state.user?.email ?? "");
  const displayName = useAccount((state) => (state.user as { displayName?: string } | null)?.displayName ?? "");
  const controller = useRef<AbortController>();
  const [batch, setBatch] = useState<VisitorBatch>();
  const [outcomes, setOutcomes] = useState<VisitorBatchOutcome[]>([]);
  const [attested, setAttested] = useState(false);
  const [busy, setBusy] = useState<"checking" | "releasing">();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  useEffect(() => () => controller.current?.abort(), []);
  // A check names exact revisions; a refreshed course list needs a fresh check.
  const revisions = courses.map((course) => course.current_revision_id).join(" ");
  useEffect(() => { controller.current?.abort(); setBatch(undefined); setAttested(false); }, [revisions, accountId]);

  const candidates = visitorCandidates(courses);
  if (!candidates.length) return null;
  const forbidden = [email, displayName].filter(Boolean);
  const label = (id: string) => { const course = courses.find((entry) => entry.id === id); return course ? `${course.term} ${course.module}` : "A course"; };
  const releasable = batch?.entries.filter((entry) => !entry.reason) ?? [];
  const visitors = releasable.reduce((sum, entry) => sum + (entry.successor?.report.visitors ?? 0), 0);

  async function run(kind: "checking" | "releasing", work: (options: { assertCurrent: () => void; signal: AbortSignal; onProgress: (message: string) => void }) => Promise<string>) {
    if (busy) return;
    const scope = academicAccountScope(accountId);
    const abort = new AbortController();
    controller.current = abort;
    setBusy(kind); setError(""); setProgress("");
    try { setProgress(await work({ assertCurrent: scope.assertCurrent, signal: abort.signal, onProgress: setProgress })); }
    catch (cause) { setProgress(""); setError(cause instanceof Error ? cause.message : "That step could not be finished. Retry."); }
    finally { scope.dispose(); setBusy(undefined); controller.current = undefined; }
  }
  const check = () => run("checking", async (options) => {
    setBatch(undefined); setAttested(false); setOutcomes([]);
    const result = await checkVisitorBatch(courses, accountId, forbidden, options);
    if (options.signal.aborted) return "Check stopped. Nothing was released.";
    setBatch(result);
    return result.enabled ? "" : "Visitor releases are not enabled on this backend yet.";
  });
  const release = () => run("releasing", async (options) => {
    const result = await releaseVisitorBatch(releasable, accountId, attested, forbidden, options);
    const released = result.filter((outcome) => outcome.released);
    setOutcomes(result); setBatch(undefined); setAttested(false);
    if (result.length) onReleased();
    return `${options.signal.aborted ? "Stopped. " : ""}${plural(released.length, "course")} released to visitors, with ${plural(released.reduce((sum, outcome) => sum + outcome.visitors, 0), "question")}.`;
  });

  return <fieldset className="academic-manager-step">
    <legend>Offer courses to visitors</legend>
    <p>Visitors practice without an account, from a copy that holds no source text, originals or held questions. Checking writes nothing.</p>
    <div className="academic-manager-actions">
      <GButton disabled={Boolean(busy)} onClick={() => void check()}><Eye size={ICON_SIZE.emphasis} /> {busy === "checking" ? "Checking courses…" : `Check ${plural(candidates.length, "course")}`}</GButton>
      {busy && <GhostButton onClick={() => controller.current?.abort()}><Square size={ICON_SIZE.body} /> Stop</GhostButton>}
    </div>
    {batch?.enabled && <>
      <p><b>{plural(releasable.length, "course")} ready</b>, {plural(visitors, "question")} for visitors{batch.offered ? `; ${batch.offered} already offered` : ""}.</p>
      {batch.entries.length > 0 && <details className="academic-manager-list"><summary>What visitors would get</summary>
        <ul>{batch.entries.map(({ course, successor, reason }) => <li key={course.id}>
          <span><b>{course.module}</b><small>{course.term}</small></span>
          <span className="academic-manager-facts">{reason ?? (successor ? `${plural(successor.report.visitors, "question")}, ${successor.report.signedIn} stay with signed-in learners` : "Weekly plan")}</span>
        </li>)}</ul>
      </details>}
      {releasable.length > 0 && <>
        <label><input type="checkbox" checked={attested} disabled={Boolean(busy)} onChange={(event) => setAttested(event.target.checked)} />
          <span>I checked these explanations, and these courses may be shown to everyone.</span></label>
        <GButton variant="primary" disabled={Boolean(busy) || !attested} onClick={() => void release()}>{busy === "releasing" ? "Releasing…" : `Release ${plural(releasable.length, "course")} to visitors`}</GButton>
      </>}
    </>}
    {outcomes.some((outcome) => outcome.error) && <div className="academic-manager-failures" role="alert">
      <ul>{outcomes.filter((outcome) => outcome.error).map((outcome) => <li key={outcome.collectionId}><b>{label(outcome.collectionId)}</b>: {outcome.error}</li>)}</ul>
    </div>}
    {progress && <p role="status" aria-live="polite">{progress}</p>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
