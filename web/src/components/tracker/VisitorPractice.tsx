import { useMemo, useState } from "react";
import { Play } from "lucide-react";
import { installVisitorCourse, readVisitorReference, visitorPracticeQuestions } from "../../lib/academicLibrary/visitorLibrary";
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
  // Read as the launch reads it, so a section offers only questions that can start.
  const practice = useMemo(() => installed ? visitorPracticeQuestions(questions, installed) : undefined, [installed, questions]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState("");
  const [section, setSection] = useState(0);
  const sections = practice ? Math.ceil(practice.ids.length / MAX_COURSE_QUIZ_QUESTIONS) : 0;
  const selectedSection = Math.min(section, Math.max(0, sections - 1));
  const sectionIds = practice?.ids.slice(selectedSection * MAX_COURSE_QUIZ_QUESTIONS,
    (selectedSection + 1) * MAX_COURSE_QUIZ_QUESTIONS) ?? [];
  const practiceIds = sectionIds.filter((id) => practice?.ready.has(id));
  const held = sectionIds.length - practiceIds.length;
  const setIds = installed ? [...new Set(installed.setIds)] : [];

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
    if (!installed || !practiceIds.length) return;
    try {
      launchCourseQuiz({ module: course.module, term: course.term, questionIds: practiceIds,
        // Explicit question IDs define the section even when its source list
        // also exceeds the launch limit.
        setIds: setIds.length <= MAX_COURSE_QUIZ_QUESTIONS ? setIds : [] });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Practice could not be opened."); }
  }

  if (installed) return <div className="visitor-practice">
    {sections > 1 && <label>Practice section
      <select className="field" value={selectedSection} onChange={(event) => setSection(Number(event.target.value))}>
        {Array.from({ length: sections }, (_, index) => {
          const first = index * MAX_COURSE_QUIZ_QUESTIONS + 1;
          const last = Math.min((index + 1) * MAX_COURSE_QUIZ_QUESTIONS, practice?.ids.length ?? 0);
          return <option key={index} value={index}>{first === last ? `Question ${first}` : `Questions ${first}–${last}`}</option>;
        })}
      </select>
    </label>}
    {practiceIds.length > 0 && <GButton variant="primary" onClick={start}><Play size={ICON_SIZE.body} aria-hidden="true" /> Practice {plural(practiceIds.length, "question", "questions")}</GButton>}
    {held > 0 && <p className="sub">{practiceIds.length
      ? `${plural(held, "question in this section is", "questions in this section are")} held for review on this device, so practice leaves ${held === 1 ? "it" : "them"} out. Review ${held === 1 ? "it" : "them"} in Question Bank.`
      : `${sectionIds.length === 1 ? "The question" : "Every question"} in this section is held for review on this device. Review ${sectionIds.length === 1 ? "it" : "them"} in Question Bank.`}</p>}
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
