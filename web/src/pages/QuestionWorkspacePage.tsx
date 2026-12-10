import { quizRecoveryOwner, sameQuizRecoveryOwner, readUnownedQuizRecovery, readActiveQuiz } from "../lib/quizRecovery";
import { clearCourseQuizLaunch, COURSE_QUIZ_LAUNCH_EVENT } from "../lib/course-engine/quizLaunch";
import { inspectCourseLaunch } from "../lib/exam/courseLaunchGuard";
import { nextPractice } from "../lib/exam/nextPractice";
import { capturePracticeLaunchContext, launchRecommendedPractice, PRACTICE_LAUNCH_EVENT, takeRecommendedPractice } from "../lib/exam/practiceLaunch";
// ===========================================================================
// Question Bank — the flagship study engine. Import Center → Source Library →
// Question Sets → Block Builder → Results, in one tabbed surface. Uploaded
// files become reusable question ecosystems: parse → review → save → block →
// results → weakness intelligence.
// ===========================================================================
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  AlertTriangle, BarChart3, BookOpen, FileInput, ListFilter,
  Microscope, Play, RotateCcw, Sparkles, HelpCircle, MonitorPlay } from "lucide-react";
import { useStore } from "../lib/store";
import {
  analyzeQuestionStyle, dueQuestions, errorPatterns, questionCollectionMetrics,
  summarizeQuestionMappings, weakTopics,
  ERROR_TYPE_LABEL,
  type QuestionRecord,
  type QuestionMode,
} from "../lib/questions";
import type { QuizBlock, QuizFilters, QuizMode } from "../lib/quiz";
import { questionPracticeReadiness } from "../lib/questionFilters";
import { hasMainExplanation } from "../lib/questionExplanationCoverage";
import { inspectMissingQuestionRecovery, type MissingQuestionRecovery } from "../lib/questionRecovery";
import type { QuestionSet, SourceDocument } from "../lib/library";
import { GlassCard, PanelHeader, EmptyState, GButton, GhostButton } from "../components/ui/primitives";
import { ImportPanel, parseStoredDocument, type ImportSeed } from "../components/questions/ImportPanel";
import { ExamRunner } from "../components/questions/ExamRunner";
import { ExamRunnerMediaNotice } from "../components/questions/ExamRunnerMediaNotice";
import { EXAM_SKINS, blockCounts, readSuspendedBlock, readUnownedSuspendedRecovery } from "../lib/examSim";
import { PerformancePanel } from "../components/questions/PerformancePanel";
import { AnalysisPanel } from "../components/questions/AnalysisPanel";
import { QuestionDetailModal } from "../components/questions/QuestionDetailModal";
import { Modal } from "../components/ui/Modal";
import { useMediaGate } from "../lib/exam/useMediaGate";
import { requiredQuestionMedia } from "../lib/exam/mediaPreflight";
import { SourceLibrary, QuestionSetList } from "../components/questions/LibraryPanels";
import { BlockBuilder } from "../components/questions/BlockBuilder";
import { QuestionBankLibrary } from "../components/questions/QuestionBankLibrary";
import { CommunityUploads } from "../components/questions/CommunityUploads";
import { CommunityPracticeNotice } from "../components/questions/CommunityPracticeNotice";
import { COMMUNITY_REFERENCE_TYPE, communityReviewStatus } from "../lib/academicLibrary/communityReference";
import { useAccount } from "../lib/account/accountStore";
import type { BankLocation } from "../components/questions/CourseBankBrowser";
import { BankBrowser } from "../components/questions/BankBrowser";
import { coachWeakness, resolveActiveProvider } from "../lib/ai";
import { pushToast } from "../lib/toast";
import { ModuleTour, type ModuleTourStep } from "../components/shell/ModuleTour";
import { TechnicalDetails } from "../components/shell/TechnicalDetails";
import { ICON_SIZE } from "../lib/iconSize";
import { TeachingCoveragePanel } from "../components/questions/TeachingCoveragePanel";
import { summarizePrivateReviewBacklog } from "../lib/privateLibrary/reviewBacklog";

const NO_QUESTIONS: QuestionRecord[] = [];
const NO_SETS: QuestionSet[] = [];
const NO_DOCUMENTS: SourceDocument[] = [];

export const QUESTION_BANK_TOUR_STEPS: readonly ModuleTourStep[] = [
  { target: "qb-import", title: "Import", body: "Bring in a supported file or paste question text. Saving a source first is always available when you want to review it later." },
  { target: "qb-mappings", title: "Inspect mappings", body: "AXOM separates supported answers from uncertain ones. Inspect only the mappings that need a decision before trusting them in practice." },
  { target: "qb-practice", title: "Build or start a block", body: "Start the recommended block or open saved sets and Block Builder when you want tighter filters." },
  { target: "qb-feedback", title: "Understand feedback", body: "After an answer, feedback separates the result, explanation, and source evidence so you can repair the question without rewriting attempts." },
] as const;

type BankTab = "overview" | "import" | "sets" | "community" | "library" | "blocks" | "bank" | "insights";

const ALL_TABS: Array<[BankTab, string]> = [
  ["sets", "Library"],
  ["community", "Community"],
  ["overview", "Study"],
  ["blocks", "Build"],
  ["bank", "Questions"],
  ["insights", "Insights"],
  ["library", "Sources"],
  ["import", "Add"],
];

/** Direct question review uses the same image-evidence gate as exam blocks.
 * No alternate scoring path is permitted when a clinical figure is missing. */
function TrustedQuestionDetail({ question, onClose, communityQuestion, communityPending }: {
  question: QuestionRecord; onClose: () => void;
  communityQuestion: boolean; communityPending: boolean;
}) {
  const gate = useMediaGate();
  const ready = gate.isReady([question]);
  const phase = gate.state.phase;
  const verify = gate.verify;

  useEffect(() => {
    if (!ready && phase === "idle") verify([question], () => undefined);
  }, [ready, phase, verify, question]);

  const notice = <CommunityPracticeNotice count={communityQuestion ? 1 : 0} pending={communityPending} />;
  if (ready) return <QuestionDetailModal question={question} onClose={onClose} notice={notice} />;
  const display = gate.state.phase === "idle"
    ? { phase: "checking" as const, progress: {
      total: requiredQuestionMedia(question).length, checked: 0, available: 0, blocked: 0,
    } } : gate.state;
  return <Modal title="Verify essential clinical figures" className="qb-media-recovery-modal" onClose={onClose}>
    {notice}
    <ExamRunnerMediaNotice state={display} onRetry={() => gate.verify([question], () => undefined)} />
    <p className="sub">This question cannot record an answer until the necessary clinical image has been restored.</p>
  </Modal>;
}

function timestamp(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

interface RunnerLaunch {
  mode: QuizMode;
  simulate?: boolean;
  retakeIds?: string[];
  presetFilters?: Partial<QuizFilters>;
  presetTimed?: boolean;
  blockId?: string;
  /** Only genuine Course Tracker launches receive a direct return action. */
  fromCourse?: boolean;
}

export function QuestionWorkspacePage() {
  const s = useStore();
  const accountId = useAccount(state => state.user?.id);
  const questions = s.questions ?? NO_QUESTIONS;
  const practiceContext = capturePracticeLaunchContext(questions);
  // sessionStorage has no React subscription; the setter requests a fresh read.
  const [handoffVersion, setHandoffVersion] = useState(0);
  const sameRouteCourseLaunch = useRef(false);
  // Some app shells retain mounted pages across route switches. Refresh the
  // handoff when Course Tracker navigates back without changing question data.
  useEffect(() => {
    const refresh = () => { if (location.hash === "#questions") setHandoffVersion((version) => version + 1); };
    const fromRoute = () => { sameRouteCourseLaunch.current = false; refresh(); };
    const fromQuestionBank = () => { sameRouteCourseLaunch.current = true; refresh(); };
    window.addEventListener("hashchange", fromRoute);
    window.addEventListener(COURSE_QUIZ_LAUNCH_EVENT, fromQuestionBank);
    window.addEventListener(PRACTICE_LAUNCH_EVENT, refresh);
    return () => {
      window.removeEventListener("hashchange", fromRoute);
      window.removeEventListener(COURSE_QUIZ_LAUNCH_EVENT, fromQuestionBank);
      window.removeEventListener(PRACTICE_LAUNCH_EVENT, refresh);
    };
  }, []);
  const courseHandoff = inspectCourseLaunch(questions);
  const [courseLaunch, setCourseLaunch] = useState(() => courseHandoff.state === "ready" ? courseHandoff.launch : null);
  // Only clear a verified *complete* request, never the partial subset that
  // happened to hydrate first. The prior handoff is kept until then.
  useEffect(() => {
    if (!courseLaunch) return;
    clearCourseQuizLaunch();
    setHandoffVersion((version) => version + 1);
  }, [courseLaunch]);
  const unownedRecovery = readUnownedQuizRecovery(quizRecoveryOwner(s.profile?.userId));
  const unownedSimulation = readUnownedSuspendedRecovery(quizRecoveryOwner(s.profile?.userId));
  const questionSets = s.questionSets ?? NO_SETS;
  const allDocuments = s.documents ?? NO_DOCUMENTS;
  const documents = useMemo(() => allDocuments.filter(doc => !["axom-private-library-catalog", "axom-private-bank-review", COMMUNITY_REFERENCE_TYPE].includes(doc.fileType)), [allDocuments]);
  const communityStatus = useMemo(() => communityReviewStatus(allDocuments, accountId), [allDocuments, accountId]);
  const unreviewedLocalCount = questions.filter(question => communityStatus.questionIds.has(question.id)).length;
  // Incomplete Community downloads are retried in their own workflow. A pending-only
  // marker must not label unrelated personal Library or Questions panels as unreviewed.
  // Exact linked questions still show their warning; active quiz warnings are unchanged.
  const privateReview = useMemo(() => summarizePrivateReviewBacklog(allDocuments), [allDocuments]);
  const [tab, setTab] = useState<BankTab>("sets");
  const [bankView, setBankView] = useState<"books" | "weeks">("books");
  const [bankLocation, setBankLocation] = useState<BankLocation>();
  const [open, setOpen] = useState<QuestionRecord | null>(null);
  const [showStyle, setShowStyle] = useState(false);
  const [runner, setRunner] = useState<RunnerLaunch | null>(() => {
    if (courseLaunch) return { mode: "tutor", retakeIds: courseLaunch.questionIds, presetFilters: { setIds: courseLaunch.setIds }, fromCourse: true };
    try {
      const saved = readActiveQuiz(quizRecoveryOwner(s.profile?.userId));
      return saved?.mode && saved.poolIds?.length ? { mode: saved.mode } : null;
    } catch { return null; }
  });
  const [importSeed, setImportSeed] = useState<ImportSeed | null>(null);
  const [importEntry, setImportEntry] = useState<"file" | "paste">("file");
  const [missingRecovery, setMissingRecovery] = useState<MissingQuestionRecovery | null>(null);
  const recovery = useMemo(() => missingRecovery
    ? inspectMissingQuestionRecovery(missingRecovery, questionSets, questions) : null,
  [missingRecovery, questionSets, questions]);
  const [bankReview, setBankReview] = useState<{ ids?: string[]; mode?: QuestionMode | "all"; key: number }>({ key: 0 });
  const [coach, setCoach] = useState<{ diagnosis: string; suggestedBlock: string } | null>(null);
  const [coachBusy, setCoachBusy] = useState(false);
  const [moduleTourOpen, setModuleTourOpen] = useState(false);
  const [suspendedSimRecord, setSuspendedSim] = useState(() => readSuspendedBlock(quizRecoveryOwner(s.profile?.userId)));
  const suspendedSim = sameQuizRecoveryOwner(suspendedSimRecord?.recoveryOwner, quizRecoveryOwner(s.profile?.userId))
    ? suspendedSimRecord : undefined;
  useEffect(() => { setSuspendedSim(readSuspendedBlock(quizRecoveryOwner(s.profile?.userId))); }, [accountId, s.profile?.userId]);
  const entryRef = useRef<HTMLDivElement>(null);
  const provider = useMemo(() => resolveActiveProvider(), []);

  useEffect(() => {
    if (courseLaunch || runner || courseHandoff.state !== "ready") return;
    const verified = courseHandoff.launch;
    setCourseLaunch(verified);
    setRunner({ mode: "tutor", retakeIds: verified.questionIds, presetFilters: { setIds: verified.setIds }, fromCourse: !sameRouteCourseLaunch.current });
  }, [courseLaunch, runner, courseHandoff]);

  useEffect(() => {
    try {
      const ids = takeRecommendedPractice(questions);
      if (ids) setRunner({ mode: "tutor", retakeIds: ids });
    } catch (error) {
      pushToast({ title: "Practice could not start", body: error instanceof Error ? error.message : "Choose a new recommendation.", tone: "warn" });
    }
  }, [questions, accountId, handoffVersion]);

  function cancelPendingCourseLaunch() {
    clearCourseQuizLaunch();
    setHandoffVersion((version) => version + 1);
  }

  function returnToCourseTracker() {
    setRunner(null);
    setCourseLaunch(null);
    setSuspendedSim(readSuspendedBlock(quizRecoveryOwner(s.profile?.userId)));
    location.hash = "tracker";
  }

  const isFirstUse = questionSets.length === 0 && questions.length === 0 && privateReview.held === 0;
  const runnableQuestions = useMemo(() => questions.filter((question) => questionPracticeReadiness(question) === "ready"), [questions]);
  const due = useMemo(() => dueQuestions(runnableQuestions), [runnableQuestions]);
  const recommended = useMemo(() => nextPractice(questions), [questions]);
  const incorrect = runnableQuestions.filter((question) => question.status === "incorrect");
  const weak = useMemo(() => weakTopics(questions, 5), [questions]);
  const patterns = useMemo(() => errorPatterns(questions).slice(0, 5), [questions]);
  const style = useMemo(() => (showStyle ? analyzeQuestionStyle(questions) : null), [showStyle, questions]);
  const collectionMetrics = useMemo(() => questionCollectionMetrics(questions), [questions]);
  const mapping = useMemo(() => summarizeQuestionMappings(questions), [questions]);
  const runnable = runnableQuestions.length;
  const withExplanation = runnableQuestions.filter(hasMainExplanation).length;
  const heldForReview = questions.length - runnable + privateReview.held;
  const lastSession = useMemo(() => (s.quizSessions ?? [])
    .map((session, index) => ({ session, index, time: timestamp(session.startedAt) }))
    .sort((a, b) => {
      if (a.time !== undefined && b.time !== undefined) return b.time - a.time || a.index - b.index;
      if (a.time !== undefined) return -1;
      if (b.time !== undefined) return 1;
      return a.index - b.index;
    })[0]?.session, [s.quizSessions]);
  const highConfidenceMisses = questions.filter((q) =>
    q.status === "incorrect" && (q.confidence ?? 0) >= 4).length;
  const recentImprovement = useMemo(() => {
    const attempts = questions.flatMap((question) => question.attempts)
      .filter((attempt) => attempt.status === "correct" || attempt.status === "incorrect")
      .sort((a, b) => a.at.localeCompare(b.at));
    if (attempts.length < 4) return undefined;
    const size = Math.min(10, Math.floor(attempts.length / 2));
    const recent = attempts.slice(-size);
    const previous = attempts.slice(-size * 2, -size);
    const pct = (items: typeof attempts) => Math.round((items.filter((attempt) => attempt.status === "correct").length / items.length) * 100);
    return pct(recent) - pct(previous);
  }, [questions]);
  const slowest = useMemo(() => {
    const byCategory = new Map<string, { seconds: number; count: number }>();
    for (const question of questions) {
      const category = question.category ?? question.system;
      if (!category) continue;
      for (const attempt of question.attempts) {
        if (!attempt.timeSpentSeconds) continue;
        const value = byCategory.get(category) ?? { seconds: 0, count: 0 };
        value.seconds += attempt.timeSpentSeconds;
        value.count += 1;
        byCategory.set(category, value);
      }
    }
    return [...byCategory.entries()]
      .map(([category, value]) => ({ category, seconds: Math.round(value.seconds / value.count) }))
      .sort((a, b) => b.seconds - a.seconds)[0];
  }, [questions]);

  const visibleTabs = useMemo(() => {
    if (!isFirstUse) return ALL_TABS.map(([id, label]) => [id, tabLabel(id, label, questionSets.length, documents.length, questions.length, s.quizBlocks?.length ?? 0)] as [BankTab, string]);
    const tabs: Array<[BankTab, string]> = [
      ["sets", "Library"],
      ["community", "Community"],
      ["overview", "How it works"],
      ["import", "Add material"],
    ];
    if (documents.length > 0) tabs.push(["library", `Sources (${documents.length})`]);
    return tabs;
  }, [documents.length, isFirstUse, questionSets.length, questions.length, s.quizBlocks?.length]);

  useEffect(() => {
    const scroller = entryRef.current?.closest(".surface-scroll") as HTMLElement | null;
    if (!scroller) return;
    scroller.scrollTop = 0;
  }, []);

  useEffect(() => {
    if (!visibleTabs.some(([id]) => id === tab)) setTab("overview");
  }, [tab, visibleTabs]);

  function runSet(set: QuestionSet) {
    const ids = new Set(set.questionIds);
    const ready = runnableQuestions.filter((question) => ids.has(question.id)).length;
    setRunner({ mode: "tutor", presetFilters: { setIds: [set.id], count: Math.min(ready, 20) } });
  }
  function runBlock(block: QuizBlock) {
    setRunner({ mode: block.mode, presetFilters: block.filters, presetTimed: block.timed, blockId: block.id });
  }
  function generateFrom(doc: SourceDocument) {
    setMissingRecovery(null);
    setImportSeed({ reference: { title: doc.title, text: doc.rawText } });
    setImportEntry("file");
    setTab("import");
  }

  function parseFrom(doc: SourceDocument) {
    setMissingRecovery(null);
    const result = parseStoredDocument(doc);
    setImportSeed({
      drafts: result.drafts,
      warnings: result.warnings,
      rawText: doc.rawText,
      fileName: doc.fileName,
      fileType: doc.fileType,
      title: doc.title,
      sourceDocumentId: doc.id,
      sizeBytes: doc.sizeBytes,
      pageTexts: doc.pageTexts,
      checksum: doc.checksum,
      source: doc.fileType.toLowerCase().includes("pdf") ? "pdf" : "imported",
    });
    setImportEntry("file");
    setTab("import");
  }

  function openImport(entry: "file" | "paste" = "file") {
    setMissingRecovery(null);
    setImportSeed(null);
    setImportEntry(entry);
    setTab("import");
  }

  function openMissingRecovery(request: MissingQuestionRecovery) {
    setMissingRecovery(request);
    setImportSeed(null);
    setImportEntry("file");
    setTab("import");
  }

  function openMappingReview(ids = mapping.issueQuestionIds) {
    setBankReview((current) => ({ ids, mode: "mapping-review", key: current.key + 1 }));
    setTab("bank");
  }

  function openTeachingReview(ids: string[]) {
    setBankReview((current) => ({ ids, mode: "all", key: current.key + 1 }));
    setTab("bank");
  }

  function selectTab(nextTab: BankTab) {
    if (nextTab === "bank") setBankReview((current) => ({ mode: "all", key: current.key + 1 }));
    setTab(nextTab);
  }

  function launchRecommended() {
    if (recommended) {
      try { launchRecommendedPractice(recommended.questionIds, practiceContext, useStore.getState().questions ?? []); }
      catch (error) { pushToast({ title: "Practice could not start", body: error instanceof Error ? error.message : "Choose a new recommendation.", tone: "warn" }); }
    } else if (runnable > 0) {
      setRunner({ mode: "tutor" });
    } else {
      openImport();
    }
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    if (event.key === "ArrowRight") next = (index + 1) % visibleTabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + visibleTabs.length) % visibleTabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = visibleTabs.length - 1;
    else return;
    event.preventDefault();
    const nextTab = visibleTabs[next][0];
    selectTab(nextTab);
    requestAnimationFrame(() => document.getElementById(`question-bank-tab-${nextTab}`)?.focus());
  }

  async function runWeaknessCoach() {
    if (!provider || !incorrect.length) return;
    setCoachBusy(true);
    try {
      setCoach(await coachWeakness(provider, {
        missed: incorrect.map((question) => ({
          stem: question.stem,
          category: question.category ?? question.system,
          errorType: question.errorType,
        })),
      }));
    } catch (error) {
      pushToast({ title: "Weakness coach failed", body: error instanceof Error ? error.message : "Unknown error.", tone: "warn" });
    } finally {
      setCoachBusy(false);
    }
  }

  const stats = [
    {
      label: "Current mastery",
      value: collectionMetrics.currentMasteryPct === null ? "—" : `${collectionMetrics.currentMasteryPct}%`,
      note: `${collectionMetrics.currentMasteryQuestions} latest scored question${collectionMetrics.currentMasteryQuestions === 1 ? "" : "s"}`,
      icon: Microscope,
    },
    {
      label: "Attempt accuracy",
      value: collectionMetrics.historicalAccuracyPct === null ? "—" : `${collectionMetrics.historicalAccuracyPct}%`,
      note: "all scored attempts",
      icon: BarChart3,
    },
    {
      label: "Questions attempted",
      value: collectionMetrics.completed,
      note: `of ${collectionMetrics.total} active`,
      icon: BookOpen,
    },
    {
      label: "Total attempts",
      value: collectionMetrics.historicalAttemptCount,
      note: `${questionSets.length} saved set${questionSets.length === 1 ? "" : "s"}`,
      icon: ListFilter,
    },
  ];

  return (
    <>
      <div
        ref={entryRef}
        className={`qb-hero qb-practice-header tx-marble ${isFirstUse ? "qb-first-use" : "qb-returning-hero"}`}
        data-tour="question-bank-entry"
      >
        <div className="qb-hero-inner">
          <div className="qb-hero-head">
            <div className="stack qb-heading-copy">
              <h1 className="sr-only">Question Bank</h1>
              <span className="qb-eyebrow">Practice workspace</span>
              <h2 className="qb-page-title">Choose the set. Then study.</h2>
              <p className="qb-lede">
                {isFirstUse
                  ? "Start with a course collection below. Add your own material only when you need it."
                  : "Open a course set, practice questions with a mapped answer, and see which still need explanations."}
              </p>
            </div>
            <div className="qb-hero-actions" data-module-tour="qb-import">
              {suspendedSim && <button className="qb-cta primary" onClick={() => setRunner({ mode: suspendedSim.mode, simulate: true })}><Play size={ICON_SIZE.emphasis} /> Continue session</button>}
              <button className="qb-cta primary" disabled={!runnable} onClick={() => setRunner({ mode: "tutor" })}><Play size={ICON_SIZE.emphasis} /> Quick practice</button>
              {courseLaunch && <button className="qb-cta ghost qb-course-return" onClick={returnToCourseTracker} aria-label={`Return to Course Tracker from ${courseLaunch.module}`}><BookOpen size={ICON_SIZE.body} /> Return to Course Tracker · {courseLaunch.module}{courseLaunch.week ? ` / Week ${courseLaunch.week}` : ""}</button>}
              <button className="qb-cta ghost" onClick={() => setModuleTourOpen(true)} aria-label="Open Question Bank help tour">
                <HelpCircle size={ICON_SIZE.body} /> Help
              </button>
            </div>
          </div>
          <dl className="qb-inventory" aria-label="Question Bank inventory">
            <div><dt>Answer-ready</dt><dd>{runnable}</dd></div>
            <div><dt>Main explanation text</dt><dd>{withExplanation}</dd></div>
            <div><dt>Held for review</dt><dd>{heldForReview}</dd></div>
            <div><dt>Saved sets</dt><dd>{questionSets.length}</dd></div>
          </dl>
          {isFirstUse ? (
            <p className="qb-format-note">Library → question set → practice. Every held question stays out of scored blocks until its answer is supported.</p>
          ) : (
            <p className="qb-session-note">
              {lastSession
                ? `Your last ${lastSession.mode} session is saved in results.${mapping.issueCount > 0 ? ` ${mapping.issueCount} mapping issue${mapping.issueCount === 1 ? "" : "s"} also need review.` : ""}`
                : mapping.issueCount > 0
                  ? `${mapping.issueCount} mapping issue${mapping.issueCount === 1 ? "" : "s"} should be checked before the next block.`
                  : "Your most useful next action is ready below."}
            </p>
          )}
        </div>
      </div>

      {!courseLaunch && (courseHandoff.state === "pending" || courseHandoff.state === "invalid") && (
        <section className="qb-course-handoff" aria-labelledby="qb-course-handoff-title" role="status" aria-live="polite">
          <div className="qb-course-handoff-copy">
            <h2 id="qb-course-handoff-title">{courseHandoff.state === "pending"
              ? "Course practice is waiting for its complete question selection"
              : "Course practice needs a valid selection"}</h2>
            {courseHandoff.state === "pending" ? <>
              <p><b>{courseHandoff.term} / {courseHandoff.module}{courseHandoff.week ? ` / Week ${courseHandoff.week}` : ""}</b></p>
              <p>{courseHandoff.ready} of {courseHandoff.total} questions ready on this device
                {courseHandoff.missing ? ` · ${courseHandoff.missing} not downloaded or locally available` : ""}
                {courseHandoff.review ? ` · ${courseHandoff.review} require answer/source review` : ""}.</p>
              <p className="sub">AXOM will not silently shorten this practice block. The original request remains intact and starts only when every question is ready.</p>
            </> : <p>{courseHandoff.reason} AXOM did not start or overwrite a quiz.</p>}
          </div>
          <div className="qb-course-handoff-actions">
            {courseHandoff.state === "pending" && courseHandoff.review > 0 && (
              <button type="button" onClick={() => openMappingReview(courseHandoff.reviewIds)}>Review {courseHandoff.review} question{courseHandoff.review === 1 ? "" : "s"}</button>
            )}
            {courseHandoff.state === "pending" && courseHandoff.missing > 0 && (
              <button type="button" onClick={() => openImport("file")}>Import missing source</button>
            )}
            <button type="button" onClick={cancelPendingCourseLaunch}>Cancel course request</button>
          </div>
        </section>
      )}

      {unownedRecovery && <div className="sub" role="status">
        An earlier block could not be assigned to this workspace. Its answers are kept for recovery.
        <GhostButton onClick={() => setRunner({ mode: unownedRecovery.snapshot.mode })}>Review earlier block recovery</GhostButton>
      </div>}
      {unownedSimulation && <div className="sub" role="status">
        An earlier simulation could not be assigned to this workspace. Its answers are kept for recovery.
        <GhostButton onClick={() => setRunner({ mode: unownedSimulation.snapshot.mode, simulate: true })}>Review earlier simulation recovery</GhostButton>
      </div>}
      <div className="qb-segment" role="tablist" aria-label="Question Bank sections">
        {visibleTabs.map(([id, label], index) => (
          <button
            key={id}
            id={`question-bank-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={tab === id ? `question-bank-panel-${id}` : undefined}
            tabIndex={tab === id ? 0 : -1}
            className={`qb-seg ${tab === id ? "on" : ""}`}
            onClick={() => selectTab(id)}
            onKeyDown={(event) => onTabKeyDown(event, index)}
          >
            {label}
          </button>
        ))}
      </div>

      <section
        id={`question-bank-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`question-bank-tab-${tab}`}
        className="qb-tabpanel"
      >
      {tab === "overview" && (
        isFirstUse ? (
          <section className="qb-first-process" aria-labelledby="question-bank-process-title">
            <div>
              <span className="qb-eyebrow">How it works</span>
              <h2 id="question-bank-process-title">From source to understanding</h2>
            </div>
            <ol>
              <li><b>Import a source</b><span>Use a file or paste existing question text.</span></li>
              <li data-module-tour="qb-mappings"><b>Review uncertain mappings</b><span>Confirm only the answers the importer flags.</span></li>
              <li data-module-tour="qb-practice"><b>Practice the finalized set</b><span>Build mastery from scored attempts and explanations.</span></li>
            </ol>
          </section>
        ) : (
        <div className="stack gap16">
          {questionSets.length > 0 && (
            <QuestionSetList
              recent
              compact
              limit={3}
              onRunSet={runSet}
          onRunSets={(sets) => setRunner({ mode: "tutor", presetFilters: { setIds: sets.map((set) => set.id), count: 20 } })}
              onReviewIssues={openMappingReview}
            />
          )}

          {mapping.issueCount > 0 && (
            <section className="qb-mapping-alert" aria-labelledby="mapping-review-title" aria-live="polite" data-module-tour="qb-mappings">
              <div className="qb-mapping-icon" aria-hidden="true"><AlertTriangle size={ICON_SIZE.emphasis} /></div>
              <div className="grow">
                <h2 id="mapping-review-title">{mapping.issueCount} question{mapping.issueCount === 1 ? "" : "s"} need review</h2>
                <p>
                  <b>{mapping.unresolved} Unresolved</b> · {mapping.reviewSuggested} Review suggested · {mapping.ready} Ready
                </p>
              </div>
              <button className="filter-pill" onClick={() => openMappingReview()}>Review issues</button>
            </section>
          )}

          <section className="qb-next-card glass-liquid" aria-labelledby="recommended-next-title" data-module-tour="qb-practice">
            <div className="qb-next-copy">
              <span className="qb-eyebrow">Recommended next</span>
              <h2 id="recommended-next-title">{recommended?.title ?? (runnable ? "Create a focused practice block" : "Add a question set")}</h2>
              <p>{recommended?.reason ?? (runnable ? "Choose the questions and mode for your next block." : "Add a set and review its answer mappings before practice.")}</p>
            </div>
            <button className="filter-pill on qb-begin-button" onClick={launchRecommended}><Play size={ICON_SIZE.body} /> Begin</button>
          </section>

          <section aria-label="Question Bank performance" className="qb-stats">
            {stats.map((stat) => (
              <div key={stat.label} className="qb-stat glass-liquid">
                <span className="qb-stat-icon"><stat.icon size={ICON_SIZE.body} /></span>
                <span className="qb-stat-value">{stat.value}</span>
                <span className="qb-stat-label">{stat.label}</span>
                <span className="qb-stat-note">{stat.note}</span>
              </div>
            ))}
          </section>

          <div className="qb-loop-grid" aria-label="Today's AXOM study loop">
            <button className="qb-loop-card" disabled={!due.length} onClick={() => setRunner({ mode: "tutor", retakeIds: due.slice(0, 20).map((q) => q.id) })}>
              <ListFilter size={ICON_SIZE.emphasis} /><b>Review due</b><span>{due.length ? `${due.length} ready now` : "Nothing due"}</span>
            </button>
            <button className="qb-loop-card" disabled={!incorrect.length} onClick={() => setRunner({ mode: "tutor", retakeIds: incorrect.slice(0, 20).map((q) => q.id) })}>
              <RotateCcw size={ICON_SIZE.emphasis} /><b>Retry incorrects</b><span>{incorrect.length ? `${incorrect.length} misses to repair` : "No current misses"}</span>
            </button>
            <button className="qb-loop-card" disabled={!weak[0]} onClick={() => weak[0] && setRunner({ mode: "tutor", presetFilters: { status: "all", count: 15, categories: [weak[0].topic] } })}>
              <Microscope size={ICON_SIZE.emphasis} /><b>Weak-topic block</b><span>{weak[0]?.topic ?? "Needs more attempts"}</span>
            </button>
            <button className="qb-loop-card qb-sim-card" disabled={!runnable && !suspendedSim} onClick={() => setRunner({ mode: suspendedSim?.mode ?? "exam", simulate: true })}>
              <MonitorPlay size={ICON_SIZE.emphasis} /><b>{suspendedSim ? "Resume suspended block" : "Exam simulator"}</b>
              <span>{suspendedSim ? `${EXAM_SKINS[suspendedSim.skin].label} · ${blockCounts(suspendedSim.poolIds, suspendedSim.items).answered}/${suspendedSim.poolIds.length} answered` : "UWorld · USMLE/NBME · ExamSoft interfaces"}</span>
            </button>
            <button className="qb-loop-card" onClick={() => openImport("file")}>
              <FileInput size={ICON_SIZE.emphasis} /><b>Import questions</b><span>Review uncertainty, not every line</span>
            </button>
          </div>

          <div className="qb-command-grid qb-secondary-intelligence">
            <GlassCard className="qb-insight-card">
              <span className="qb-eyebrow">Live insight</span>
              <div className="stack gap12" style={{ marginTop: 12 }}>
                <div><b>{weak[0]?.topic ?? "No weak category yet"}</b><div className="sub">Weakest category</div></div>
                <div><b>{patterns[0] ? ERROR_TYPE_LABEL[patterns[0].errorType] : "Classify a miss to begin"}</b><div className="sub">Repeated error pattern</div></div>
                <div><b>{highConfidenceMisses || "None"}</b><div className="sub">High-confidence misses</div></div>
                <div><b>{slowest ? `${slowest.category} · ${slowest.seconds}s` : "No timing data yet"}</b><div className="sub">Slowest category</div></div>
                <div><b>{recentImprovement === undefined ? "Needs more attempts" : `${recentImprovement >= 0 ? "+" : ""}${recentImprovement} points`}</b><div className="sub">Recent improvement</div></div>
                {provider && incorrect.length > 0 && (
                  <button className="filter-pill" disabled={coachBusy} onClick={() => void runWeaknessCoach()}>
                    <Sparkles size={ICON_SIZE.microInline} /> {coachBusy ? "Analyzing misses…" : "Ask weakness coach"}
                  </button>
                )}
              </div>
            </GlassCard>

            <div className="qb-library-strip" aria-label="Question Bank libraries">
              <button className="qb-library-link" onClick={() => setTab("sets")}><b>Question Sets</b><span>{questionSets.length} saved</span></button>
              <button className="qb-library-link" onClick={() => setTab("library")}><b>Source Documents</b><span>{documents.length} available</span></button>
              <button className="qb-library-link" onClick={() => setTab("blocks")}><b>Saved Blocks</b><span>{(s.quizBlocks ?? []).length} reusable</span></button>
            </div>
          </div>

          {coach && (
            <GlassCard className="qb-ai-coach">
              <PanelHeader title="AI weakness coach" sub={`${provider?.info.label} · grounded in your saved misses; suggestion only`} />
              <p>{coach.diagnosis}</p>
              <div className="question-explanation"><b>Suggested next block:</b> {coach.suggestedBlock}</div>
            </GlassCard>
          )}
        </div>
        )
      )}

      {tab === "import" && <>
        {missingRecovery && recovery && <GlassCard>
          <section aria-label="Missing question recovery">
            <h2>Recover {missingRecovery.setTitle}</h2>
            <div role="status" aria-live="polite">
              {recovery.state === "pending" || recovery.state === "complete" ? <>
                <p>{recovery.remainingIds.length === 0
                  ? "All original question records are present in this workspace."
                  : `${recovery.remainingIds.length} of ${missingRecovery.missingQuestionIds.length} original question records still missing.`}</p>
                <p className="sub">{recovery.restoredIds.length} present now. {recovery.ready} ready to practice. {recovery.review} need answer review.</p>
                {recovery.ambiguousIds.length > 0 && <p>Some original question identities have conflicting copies. Review is required before recovery can be confirmed.</p>}
              </> : <p>{recovery.state === "removed"
                ? "The original collection is no longer available. Cancel recovery and select a current collection."
                : recovery.state === "changed"
                  ? "The original collection changed. Cancel recovery and select it again to check its current questions."
                  : "The original collection has conflicting copies. Review is required before recovery can be confirmed."}</p>}
            </div>
            <p className="sub">This checks current workspace presence, not a saved backup or durable recovery.</p>
            <p className="sub">A new import saves separate questions. It does not repair this collection automatically. Only restoring the original records can fill these gaps.</p>
            <TechnicalDetails label="Recovery details">
              <p>Collection: {missingRecovery.setId}</p>
              <p>Original missing question IDs: {missingRecovery.missingQuestionIds.join(", ")}</p>
            </TechnicalDetails>
            <div className="row wrap gap8">
              <GButton variant="primary" onClick={() => {
                if (missingRecovery.scope?.module) setBankLocation({ ...missingRecovery.scope, module: missingRecovery.scope.module });
                setBankView("weeks");
                setTab("sets");
              }}>Back to collection</GButton>
              <GButton onClick={() => setMissingRecovery(null)}>Cancel recovery</GButton>
              <GButton onClick={() => openImport("file")}>Start a separate import</GButton>
            </div>
          </section>
        </GlassCard>}
        <ImportPanel
          key={`${importSeed?.sourceDocumentId ?? importSeed?.reference?.title ?? importSeed?.fileName ?? "plain"}-${importEntry}`}
          seed={importSeed}
          initialTab={importEntry}
          onFinalized={(result) => {
            setImportSeed(null);
            if (!missingRecovery) setTab(result.setId ? "sets" : "library");
          }}
        />
      </>}
      {tab === "sets" && <>
        <CommunityPracticeNotice count={unreviewedLocalCount} pending={false} possible />
        <div className="cb-view-switch" role="group" aria-label="Question bank view">
          <button aria-pressed={bankView === "books"} onClick={() => setBankView("books")}>Courses</button>
          <button aria-pressed={bankView === "weeks"} onClick={() => setBankView("weeks")}>Weeks &amp; sets</button>
        </div>
        {bankView === "books" ? <QuestionBankLibrary heldForReview={heldForReview} onImport={() => openImport("file")} onCreate={() => setRunner({ mode: "tutor" })} onPracticeSet={runSet}
          onOpenBank={(book, week) => { setBankLocation({ module: book.module, courseId: book.courseId, week }); setBankView("weeks"); }}
          onPractice={(selection) => { setBankView("weeks"); setBankLocation(selection); setRunner({ mode: "tutor", presetFilters: { setIds: selection.setIds, questionIds: selection.questionIds, count: selection.count } }); }} /> :
        <QuestionSetList key={JSON.stringify(bankLocation)} initialScope={bankLocation}
          onRunSet={runSet}
          onRunSets={(sets) => {
            const ids = new Set(sets.flatMap((set) => set.questionIds));
            const readyIds = runnableQuestions.filter((question) => ids.has(question.id)).map((question) => question.id);
            setRunner({ mode: "tutor", presetFilters: { setIds: sets.map((set) => set.id), questionIds: readyIds, count: Math.min(readyIds.length, 1000) } });
          }}
          onReviewIssues={openMappingReview}
          onImportMissing={openMissingRecovery}
          onReviewMisses={(ids) => ids.length && setRunner({ mode: "tutor", retakeIds: ids })}
          onOpenInsights={() => setTab("insights")}
        />
      }</>}
      {tab === "community" && <CommunityUploads onOpenLibrary={() => { setBankView("books"); setTab("sets"); }} onPracticeSet={runSet} />}
      {tab === "library" && <SourceLibrary onParseFrom={parseFrom} onGenerateFrom={generateFrom} />}
      {tab === "blocks" && <BlockBuilder onRunBlock={runBlock} onNewBlock={() => setRunner({ mode: "tutor" })} />}

      {tab === "bank" && (
        <>
          <CommunityPracticeNotice count={unreviewedLocalCount} pending={false} possible />
          <BankBrowser
            key={bankReview.key}
            onOpen={setOpen}
            initialMode={bankReview.mode ?? "all"}
            questionIds={bankReview.ids}
          />
        </>
      )}

      {tab === "insights" && (
        <>
          <TeachingCoveragePanel onReview={openTeachingReview} />
          <AnalysisPanel onPractice={(ids) => ids.length && setRunner({ mode: "tutor", retakeIds: ids })} />
          {/* The older breakdowns stay available, one step back from the findings. */}
          <details className="qb-breakdowns">
            <summary>Session history and breakdowns</summary>
          <div className="grid grid-2">
            <PerformancePanel onRetakeMissed={(ids) => setRunner({ mode: "tutor", retakeIds: ids })} />
            <GlassCard>
              <PanelHeader title="Error patterns" sub="Why you miss, not just how often — the taxonomy surfaces repeat behavior." />
              {patterns.length === 0 ? (
                <EmptyState title="No classified errors yet" hint="When you miss a question, pick an error type — patterns appear after a few." />
              ) : (
                <div className="stack gap6">
                  {patterns.map((p) => (
                    <div key={p.errorType} className="row">
                      <span className="grow">{ERROR_TYPE_LABEL[p.errorType]}</span>
                      <span className="dim">{p.count}× · {Math.round(p.share * 100)}%</span>
                    </div>
                  ))}
                  {weak.length > 0 && (
                    <div className="sub" style={{ marginTop: 6 }}>
                      Weakest topics: {weak.map((w) => `${w.topic} (${Math.round(w.missRate * 100)}% missed)`).join(" · ")}
                    </div>
                  )}
                </div>
              )}
            </GlassCard>
          </div>
          <GlassCard>
            <PanelHeader
              title="Faculty style analyzer"
              sub="Broad structural patterns of this question set — hedged observations, never claims about intent."
              action={<button className="filter-pill" onClick={() => setShowStyle((v) => !v)}>{showStyle ? "Hide" : "Analyze"}</button>}
            />
            {!showStyle && <div className="sub">Runs locally over your saved questions.</div>}
            {style && (
              <div className="stack gap6">
                <div className="sub">Sample: {style.sampleSize} questions{style.reliable ? "" : " (small — treat as hints)"}</div>
                {style.findings.map((f, i) => (
                  <div key={i} className="stack" style={{ gap: 2 }}>
                    <b style={{ fontSize: 13 }}>{f.observation}</b>
                    <span className="sub">{f.detail}</span>
                  </div>
                ))}
                <div className="sub">{style.suggestion}</div>
              </div>
            )}
          </GlassCard>
          </details>
        </>
      )}
      </section>

      {open && <TrustedQuestionDetail key={open.id} question={open} onClose={() => setOpen(null)}
        communityQuestion={communityStatus.questionIds.has(open.id)} communityPending={communityStatus.pending} />}
      {runner && (
        <ExamRunner
          mode={runner.mode}
          accountId={accountId}
          retakeIds={runner.retakeIds}
          presetFilters={runner.presetFilters}
          presetTimed={runner.presetTimed}
          blockId={runner.blockId}
          simulate={runner.simulate}
          onReturnToCourse={runner.fromCourse ? returnToCourseTracker : undefined}
          onClose={() => { setRunner(null); setCourseLaunch(null); setSuspendedSim(readSuspendedBlock(quizRecoveryOwner(s.profile?.userId))); }}
        />
      )}
      {moduleTourOpen && (
        <ModuleTour name="Question Bank" route="questions" steps={QUESTION_BANK_TOUR_STEPS} onExit={() => setModuleTourOpen(false)} />
      )}
    </>
  );
}

function tabLabel(
  id: BankTab,
  label: string,
  setCount: number,
  documentCount: number,
  questionCount: number,
  blockCount: number,
): string {
  if (id === "sets") return `${label} (${setCount})`;
  if (id === "library") return `${label} (${documentCount})`;
  if (id === "bank") return `${label} (${questionCount})`;
  if (id === "blocks") return `${label} (${blockCount})`;
  return label;
}
