import { useEffect, useState } from "react";
import { academicAccountScope } from "../../lib/academicLibrary/accountScope";
import type { AcademicCourse } from "../../lib/academicLibrary/client";
import { offerCoursePublicly, publicOfferState, type PublicOfferState } from "../../lib/academicLibrary/publicCatalog";
import { checkVisitorSuccessor, prepareVisitorSuccessor, releaseVisitorSuccessor, uploadVisitorSuccessor, type VisitorReleaseCheck, type VisitorSuccessor } from "../../lib/academicLibrary/visitorSuccessor";
import { useAccount } from "../../lib/account/accountStore";
import { GButton } from "../ui/primitives";

const REASONS: Readonly<Record<string, string>> = {
  "owner-excluded": "kept back by you", "source-page-figure": "needs a whole source page", "missing-figure": "a figure is missing",
  "projection-not-ready": "would not run without its private material", "share:signed-in": "marked for signed-in learners", "share:owner": "marked private",
};
const reasonText = (code: string) => REASONS[code] ?? (code.startsWith("origin:") ? `from ${code.slice(7)}` : code.startsWith("mention:") ? `cites ${code.slice(8)}` : code);
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * An owner-reviewer releases the questions of an approved course to visitors (decision 004, D1 and D4).
 * Prepare the copy, look at what it offers and what stays private, save it, let the stored result be
 * checked, then approve and offer it in one action.
 */
export function VisitorRelease({ course, accountId, onSaved }: { course: AcademicCourse; accountId: string; onSaved: () => void }) {
  const email = useAccount((state) => state.user?.email ?? "");
  const displayName = useAccount((state) => (state.user as { displayName?: string } | null)?.displayName ?? "");
  const [offer, setOffer] = useState<PublicOfferState | "loading">("loading");
  const [successor, setSuccessor] = useState<VisitorSuccessor>();
  const [sources, setSources] = useState<VisitorSuccessor["report"]["sources"]>([]);
  const [excluded, setExcluded] = useState<readonly string[]>([]);
  const [check, setCheck] = useState<VisitorReleaseCheck>();
  const [attested, setAttested] = useState(false);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setOffer("loading"); setSuccessor(undefined); setSources([]); setExcluded([]); setCheck(undefined); setAttested(false); setError(""); setNote("");
    void publicOfferState(course.id, accountId).then((value) => { if (active) setOffer(value); });
    return () => { active = false; };
  }, [course.id, course.current_revision_id, accountId]);
  // A backend without the visitor catalog offers no control at all.
  if (offer === "loading" || offer === "unavailable") return null;
  const eligible = course.visibility === "shared" && course.review_status !== "rejected";

  async function run(label: string, work: () => Promise<void>) {
    if (busy) return;
    const scope = academicAccountScope(accountId);
    setBusy(label); setError(""); setNote("");
    try { await work(); scope.assertCurrent(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "That step could not be finished. Retry."); }
    finally { scope.dispose(); setBusy(""); }
  }
  const prepare = (skip: readonly string[]) => run("Preparing the visitor copy…", async () => {
    // A changed source selection invalidates the old copy even if preparing its
    // replacement fails. Keep the source list so the owner can correct it.
    setSuccessor(undefined); setCheck(undefined); setAttested(false);
    const prepared = await prepareVisitorSuccessor(course, accountId, skip, [email, displayName].filter(Boolean));
    setSources(prepared.report.sources); setSuccessor(prepared);
  });
  const save = () => run("Saving the visitor copy…", async () => {
    const revision = await uploadVisitorSuccessor(successor!, accountId, setNote);
    setNote("");
    setCheck(await checkVisitorSuccessor(course, revision, successor!, accountId, [email, displayName].filter(Boolean)));
  });
  const release = () => run("Releasing…", async () => {
    await releaseVisitorSuccessor(course, check!, accountId, attested);
    setOffer("offered"); setNote(`Released. Visitors can now practice ${plural(check!.visitorQuestions, "question", "questions")}.`);
    onSaved();
  });
  const end = () => run("Saving decision…", async () => { await offerCoursePublicly(course, false, accountId); setOffer("not-offered"); setNote("The offer has ended."); onSaved(); });

  return <div className="course-review" role="group" aria-label="Visitors without an account">
    <p><b>{offer === "offered" ? "Offered to visitors." : "Not offered to visitors."}</b> Visitors can practice this course's questions without an account, from a copy that holds no source text, originals or held questions.</p>
    {offer === "offered" && <GButton disabled={Boolean(busy)} onClick={() => void end()}>{busy || "Stop offering to visitors"}</GButton>}
    {offer !== "offered" && !eligible && <p>Only a shared course that is not rejected can be released.</p>}
    {offer !== "offered" && eligible && !successor && <GButton disabled={Boolean(busy)} onClick={() => void prepare(excluded)}>{busy || "Prepare a visitor copy"}</GButton>}
    {sources.length > 0 && offer !== "offered" && <>
      {successor && <p><b>{plural(successor.report.visitors, "question", "questions")} for visitors</b>, {successor.report.signedIn} {successor.report.signedIn === 1 ? "stays" : "stay"} with signed-in learners. Saving the copy hides this course from signed-in learners until you release it, which takes a few minutes.</p>}
      <details><summary>What each source offers</summary>
        <ul>{sources.map((source) => <li key={source.sourceId}>
          <label><input type="checkbox" checked={!excluded.includes(source.sourceId)} disabled={Boolean(busy) || Boolean(check)}
            onChange={(event) => { const next = event.target.checked ? excluded.filter((id) => id !== source.sourceId) : [...excluded, source.sourceId]; setExcluded(next); void prepare(next); }} />{" "}
            <b>{source.name}</b>: {source.visitors} of {source.ready}</label>
          {Object.entries(source.kept).map(([code, count]) => <small key={code}> · {count} {reasonText(code)}</small>)}
        </li>)}</ul>
      </details>
      {successor && !check && <GButton variant="primary" disabled={Boolean(busy)} onClick={() => void save()}>{busy || "Save the visitor copy"}</GButton>}
      {check && (check.problems.length
        ? <p role="alert">The stored copy did not pass its checks ({check.problems.length}). It cannot be released. Prepare it again.</p>
        : <>
          <p role="status">The stored copy passed every check: {plural(check.visitorQuestions, "question", "questions")}, {check.explainedQuestions} of {check.readyQuestions} explained.</p>
          <label className="qsl-check"><input type="checkbox" checked={attested} disabled={Boolean(busy)} onChange={(event) => setAttested(event.target.checked)} /> <span>I checked these explanations and this course may be shown to everyone.</span></label>
          <GButton variant="primary" disabled={Boolean(busy) || !attested || check.explainedQuestions !== check.readyQuestions} onClick={() => void release()}>{busy || "Approve and offer to visitors"}</GButton>
        </>)}
    </>}
    {note && <p role="status">{note}</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
