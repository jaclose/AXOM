import { useMemo, useState } from "react";
import { Play } from "lucide-react";
import { installVisitorCourse, readVisitorReference } from "../../lib/academicLibrary/visitorLibrary";
import type { PublicCoursePreview } from "../../lib/academicLibrary/publicCatalog";
import { launchCourseQuiz, MAX_COURSE_QUIZ_QUESTIONS } from "../../lib/course-engine/quizLaunch";
import { ICON_SIZE } from "../../lib/iconSize";
import { settleWithinCeiling } from "../../lib/saveCeiling";
import { useStore } from "../../lib/store";
import { GButton } from "../ui/primitives";

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * Practice an offered course without an account (decision 004, D1). The questions are
 * downloaded to this device once; answers stay here. The page stays usable while it runs.
 */
export function VisitorPractice({ course }: { course: PublicCoursePreview }) {
  const documents = useStore((state) => state.documents);
  const questions = useStore((state) => state.questions);
  const installed = useMemo(() => readVisitorReference({ documents, questions }, course), [documents, questions, course]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState("");
  const [section, setSection] = useState(0);
  const sections = installed ? Math.ceil(installed.questionIds.length / MAX_COURSE_QUIZ_QUESTIONS) : 0;
  const selectedSection = Math.min(section, Math.max(0, sections - 1));
  const practiceIds = installed?.questionIds.slice(selectedSection * MAX_COURSE_QUIZ_QUESTIONS,
    (selectedSection + 1) * MAX_COURSE_QUIZ_QUESTIONS) ?? [];

  async function download() {
    if (busy) return;
    setBusy(true); setSlow(false); setError(""); setProgress("Starting the download…");
    const work = installVisitorCourse(course, (message) => setProgress(message));
    try {
      if (await settleWithinCeiling(work) === "late") { setSlow(true); await work; }
      setProgress("");
    } catch (cause) {
      setProgress("");
      setError(cause instanceof Error ? cause.message : "The download could not be finished. Check your connection and retry.");
    } finally { setBusy(false); setSlow(false); }
  }
  function start() {
    if (!installed) return;
    try {
      launchCourseQuiz({ module: course.module, term: course.term, questionIds: practiceIds,
        // Explicit question IDs define the section even when its source list
        // also exceeds the launch limit.
        setIds: installed.setIds.length <= MAX_COURSE_QUIZ_QUESTIONS ? installed.setIds : [] });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Practice could not be opened."); }
  }

  if (installed) return <div className="visitor-practice">
    {sections > 1 && <label>Practice section
      <select className="field" value={selectedSection} onChange={(event) => setSection(Number(event.target.value))}>
        {Array.from({ length: sections }, (_, index) => {
          const first = index * MAX_COURSE_QUIZ_QUESTIONS + 1;
          const last = Math.min((index + 1) * MAX_COURSE_QUIZ_QUESTIONS, installed.questionIds.length);
          return <option key={index} value={index}>{first === last ? `Question ${first}` : `Questions ${first}–${last}`}</option>;
        })}
      </select>
    </label>}
    <GButton variant="primary" onClick={start}><Play size={ICON_SIZE.body} aria-hidden="true" /> Practice {plural(practiceIds.length, "question", "questions")}</GButton>
    <p className="sub">On this device. Your answers stay here unless you sign in.</p>
    {error && <p role="alert">{error}</p>}
  </div>;
  return <div className="visitor-practice">
    <GButton variant="primary" disabled={busy} onClick={() => void download()}><Play size={ICON_SIZE.body} aria-hidden="true" /> {busy ? "Downloading…" : `Practice ${plural(course.ready_questions, "question", "questions")}`}</GButton>
    {busy && <p role="status">{progress}{slow ? " This is taking a moment; you can keep browsing." : ""}</p>}
    {!busy && <p className="sub">Free, without an account. The questions are saved on this device.</p>}
    {error && <div role="alert"><p>{error}</p><GButton size="sm" onClick={() => void download()}>Retry</GButton></div>}
  </div>;
}
