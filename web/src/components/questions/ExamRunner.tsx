import { QuestionContent, QuestionSupportingContent } from "./QuestionContent";
import { QuestionSourceIdentity } from "./QuestionSourceIdentity";
import { QuestionViewControls, QuestionViewFrame, useQuestionView } from "./QuestionView";
// ===========================================================================
// Question block runner (pre-beta §7): Tutor mode (immediate feedback, AI
// actions, repair cards) and Exam mode (deferred feedback, optional timer,
// flagging, end-of-block review). Results persist as QuizSession records and
// every answer is recorded on the question for spaced retry.
// ===========================================================================
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { BookOpenCheck, Check, ChevronLeft, Download, Flag, ListPlus, Play, WandSparkles, Sparkles, Minus, RotateCcw, Timer, X } from "lucide-react";
import { useStore } from "../../lib/store";
import { STORAGE_KEYS } from "../../lib/brand";
import { quizRecoveryOwner, readUnownedQuizRecovery, readActiveQuiz, writeActiveQuiz, readActiveQuizRecoveryCopies, clearActiveQuiz, clearActiveQuizIfUnchanged, type ActiveQuizRecoveryCopies, type ActiveQuizSnapshot } from "../../lib/quizRecovery";
import { getQuestionAttachmentScope, isQuestionAttachmentScopeCurrent, subscribeQuestionAttachmentScope } from "../../lib/questionAttachmentScope";
import { getWorkspaceReplacementVersion, subscribeWorkspaceHydrationReceipt } from "../../lib/workspaceHydrationReceipt";
import {
  buildQuizPool, missedQuestionIds, quizPoolCounts, quizSubjectCounts, scoreSession,
  type QuizAnswer, type QuizFilters, type QuizMode, type QuizPoolStatus, type QuizSession,
} from "../../lib/quiz";
import {
  ANSWER_CERTAINTY_LABEL, ERROR_TYPE_LABEL, EXAM_TYPE_LABEL,
  type AnswerCertainty, type QuestionAttempt, type QuestionErrorType, type QuestionExamType, type QuestionRecord,
} from "../../lib/questions";
import { newSchedule } from "../../lib/ankiCards";
import { REVIEW_REASON_LABEL, reviewCandidatesForSession, type ReviewReason } from "../../lib/learning-intelligence";
import { explainSimply, explainWhyWrong, memoryHook, resolveActiveProvider } from "../../lib/ai";
import { Modal, SelectField } from "../ui/Modal";
import { GButton, GhostButton, Tag } from "../ui/primitives";
import { pushToast } from "../../lib/toast";
import { CourseBankBrowser } from "./CourseBankBrowser";
import { questionPracticeReadiness } from "../../lib/questionFilters";
import { QuizFeedback } from "./QuizFeedback";
import { SourceTeaching } from "./SourceTeaching";
import { SessionReviewModal } from "./SessionReviewModal";
import { accuracyTone } from "../../lib/library";
import { ICON_SIZE } from "../../lib/iconSize";
import { reviewTaskInputs } from "../../lib/courseWork";
import { formatSeconds, pacingInsight, summarizePacing } from "../../lib/quizPacing";
import { createTextAnnotationWithIntegrity, removeTextAnnotationById, type QuestionAnnotationTarget, type QuestionAnnotationTone } from "../../lib/questionAnnotations";
import { AnnotatedQuestionText, type QuestionTextSelection } from "./AnnotatedQuestionText";
import { QuestionAttachmentsPanel } from "./QuestionAttachmentsPanel";
import { QuestionExhibits } from "./QuestionExhibits";
import {
  TutorUtilityDock,
  type AnnotationTool,
  type TutorPanel,
} from "./TutorUtilityDock";
import type { QuizCalculatorValue } from "./QuizCalculator";
import { ExamSimulator } from "./ExamSimulator";
import { CommunityPracticeNotice } from "./CommunityPracticeNotice";
import { communityReviewStatus } from "../../lib/academicLibrary/communityReference";
import { ExamRunnerMediaNotice } from "./ExamRunnerMediaNotice";
import {
  assertVaultWrite,
  assertVaultWritesSince,
  flushLocalVaultWrites,
  getVaultWriteCheckpoint,
} from "../../lib/localVault";
import { isVaultWriteTimeout, withSaveCeiling } from "../../lib/saveCeiling";
import { exportSavedWorkCopy } from "../../lib/backup";
import {
  BLOCK_PRESETS, EXAM_SKINS, blockCounts, clearSuspendedBlock, formatClock, readSuspendedBlock, readUnownedSuspendedRecovery, writeSuspendedBlock,
  type BlockPreset, type ExamSkin, type SuspendedBlock,
} from "../../lib/examSim";
import { examReducer, itemState, startBlock, type ExamAction, type ExamBlock } from "../../lib/exam/engine";
import { requiredMediaIdentity } from "../../lib/exam/mediaPreflight";
import { useMediaGate } from "../../lib/exam/useMediaGate";
import { blockFromPlayerSnapshot, certaintiesFromPlayerSnapshot, checkedFromPlayerSnapshot, playerAnswer } from "../../lib/exam/playerBlock";

const ERROR_TYPES = Object.keys(ERROR_TYPE_LABEL) as QuestionErrorType[];
const EXAM_TYPES = Object.keys(EXAM_TYPE_LABEL) as QuestionExamType[];
const QUIZ_POOL_CHOICES: Array<[QuizPoolStatus, string]> = [["all", "All"], ["unused", "Unused"], ["incorrect", "Incorrect"], ["marked", "Marked"]];
const CERTAINTY_LEVELS = Object.keys(ANSWER_CERTAINTY_LABEL) as AnswerCertainty[];
const EMPTY_QUESTIONS: QuestionRecord[] = [];

/** "sim-review": a finished simulation, read back in the interface it was sat in. */
type Stage = "setup" | "running" | "results" | "sim" | "sim-review";
type ExamInterface = "axom" | ExamSkin;
const INTERFACE_KEY = "axom.examSim.interface.v1";
function readInterface(): ExamInterface {
  try {
    const value = localStorage.getItem(INTERFACE_KEY);
    return value === "uworld" || value === "nbme" || value === "examsoft" ? value : "axom";
  } catch { return "axom"; }
}
/** Every preset runs at the USMLE pace of 90 seconds per item. */
const SECONDS_PER_ITEM = 90;
function questionClaims(questions: readonly QuestionRecord[]): Map<string, QuestionRecord[]> {
  const claims = new Map<string, QuestionRecord[]>();
  for (const question of questions) {
    const current = claims.get(question.id);
    if (current) current.push(question);
    else claims.set(question.id, [question]);
  }
  return claims;
}

/** Keep an explicit study request intact: a partially downloaded set must
 * never silently become a smaller (and misleading) exam or review session. */
function completeRequestedPool(ids: readonly string[], questions: readonly QuestionRecord[]): QuestionRecord[] | undefined {
  if (!ids.length || new Set(ids).size !== ids.length) return undefined;
  const claims = questionClaims(questions);
  const ordered = ids.map((id) => {
    const candidates = claims.get(id);
    return candidates?.length === 1 ? candidates[0] : undefined;
  });
  return ordered.every((question) => question && questionPracticeReadiness(question) === "ready")
    ? ordered as QuestionRecord[] : undefined;
}

function completeRestoredPool(snapshot: ActiveQuizSnapshot, questions: readonly QuestionRecord[]): QuestionRecord[] | undefined {
  return completeRequestedPool(snapshot.poolIds, questions);
}

function trustedCorrectKey(question: QuestionRecord): string | undefined {
  return questionPracticeReadiness(question) === "ready" ? question.correctKey : undefined;
}

/** Read only the source content the learner answered. Note-only attachments and
 * learner edits do not affect correctness, but a replaced ECG, clinical table or
 * source answer-evidence revision invalidates the original session's key. */
function sessionSourceContent(question: QuestionRecord): string {
  const content = question.content;
  const sourceAssets = (question.attachments ?? [])
    .filter((attachment) => Boolean(attachment.role))
    .map((attachment) => [attachment.role, attachment.assetId, attachment.blobKey, attachment.byteSize, attachment.updatedAt])
    .sort((a, b) => String(a[1] ?? a[2]).localeCompare(String(b[1] ?? b[2])));
  return JSON.stringify({
    ...(content ? {
      stem: content.stem, choices: content.choices, choiceTable: content.choiceTable,
      answer: content.correctAnswer, assets: content.assets, source: content.source,
    } : {}),
    sourceAssets,
    answerEvidence: question.extraction?.answerEvidence,
    answerEvidenceSnippet: question.extraction?.answerEvidenceSnippet,
  });
}

/** The displayed question is an immutable session snapshot. If its answer,
 * source image or stem/choices changed in the live vault, do not score it. */
function trustedSessionKey(original: QuestionRecord | undefined, current: QuestionRecord | undefined): string | undefined {
  if (!original || !current || trustedCorrectKey(original) !== trustedCorrectKey(current)) return undefined;
  if (original.stem !== current.stem || original.options.length !== current.options.length
    || original.sourceDocumentId !== current.sourceDocumentId
    || original.options.some((option, index) => option.key !== current.options[index]?.key || option.text !== current.options[index]?.text)
    || (original.content !== current.content || original.attachments !== current.attachments || original.extraction !== current.extraction)
      && sessionSourceContent(original) !== sessionSourceContent(current)) return undefined;
  return trustedCorrectKey(current);
}

/** The attempt a run has already saved for a question, read from the live workspace. */
function savedRunAttempt(
  questions: readonly QuestionRecord[],
  questionId: string | undefined,
  runId: string,
): QuestionAttempt | undefined {
  if (!questionId) return undefined;
  return questions.find((item) => item.id === questionId)?.attempts
    .find((attempt) => attempt.quizSessionId === runId);
}

// Device-only reading preference for the quiz player (Q2a). A UI preference,
// never workspace content — persisted like theme.
const READING_SCALE_MIN = 0.9;
const READING_SCALE_MAX = 1.4;
function readReadingScale(): number {
  try {
    const value = Number(localStorage.getItem(STORAGE_KEYS.quizReadingScale));
    return Number.isFinite(value) && value >= READING_SCALE_MIN && value <= READING_SCALE_MAX ? value : 1;
  } catch { return 1; }
}

export function ExamRunner({ mode: initialMode, retakeIds, presetFilters, presetTimed = false, blockId, simulate = false, sessionId, accountId, onClose, onReturnToCourse }: {
  mode: QuizMode;
  /** Optional stable identity for a persisted external quiz launch. */
  sessionId?: string;
  /** Restrict downloaded community status to this signed-in account. */
  accountId?: string;
  /** When set, skips setup and runs exactly these questions (retake missed). */
  retakeIds?: string[];
  /** Pre-fill the setup (run-from-set, saved blocks). */
  presetFilters?: Partial<QuizFilters>;
  /** Preserve the timer setting when reopening a saved block/session. */
  presetTimed?: boolean;
  /** Saved block whose last-run timestamp advances only when the run begins. */
  blockId?: string;
  /** Open straight into exam-interface simulation (UWorld / NBME / ExamSoft). */
  simulate?: boolean;
  onClose: () => void;
  /** Set only when the block originated from a verified Course Tracker selection. */
  onReturnToCourse?: () => void;
}) {
  const s = useStore();
  const attachmentScope = useSyncExternalStore(subscribeQuestionAttachmentScope, getQuestionAttachmentScope);
  const replacementVersion = useSyncExternalStore(subscribeWorkspaceHydrationReceipt, getWorkspaceReplacementVersion);
  const workspaceContext = useRef({ scope: attachmentScope, replacementVersion, profileUserId: s.profile?.userId });
  const workspaceIsCurrent = useCallback(() => isQuestionAttachmentScopeCurrent(workspaceContext.current.scope)
    && getWorkspaceReplacementVersion() === workspaceContext.current.replacementVersion
    && (workspaceContext.current.scope.accountId !== undefined
      || useStore.getState().profile?.userId === workspaceContext.current.profileUserId), []);
  const workspaceChanged = attachmentScope !== workspaceContext.current.scope
    || replacementVersion !== workspaceContext.current.replacementVersion
    || (workspaceContext.current.scope.accountId === undefined && s.profile?.userId !== workspaceContext.current.profileUserId);
  const [recoveryCopyNote, setRecoveryCopyNote] = useState<string>();
  const questions = s.questions ?? EMPTY_QUESTIONS;
  const community = useMemo(() => communityReviewStatus(s.documents ?? [], accountId), [s.documents, accountId]);
  const questionsById = useMemo(() => new Map(questions.map((question) => [question.id, question])), [questions]);
  const questionSets = s.questionSets ?? [];
  const recoveryOwner = useRef(quizRecoveryOwner(s.profile?.userId));
  const restored = useMemo(() => readActiveQuiz(recoveryOwner.current), []);
  const [unownedRecovery] = useState(() => readUnownedQuizRecovery(recoveryOwner.current));
  const requestedRetakeIds = useMemo(() => [...new Set((retakeIds ?? []).filter((id) => typeof id === "string" && id))], [retakeIds]);
  // A resumed block keeps the mode it was started in, whichever button reopened it.
  const [mode, setMode] = useState<QuizMode>(restored?.mode ?? initialMode);
  const presentation = useQuestionView();
  const [stage, setStage] = useState<Stage>(restored || retakeIds?.length ? "running" : "setup");
  const [restorePending, setRestorePending] = useState(() => Boolean(restored && !completeRestoredPool(restored, questions)));
  const [retakePending, setRetakePending] = useState(() => Boolean(!restored && requestedRetakeIds.length
    && !completeRequestedPool(requestedRetakeIds, questions)));
  /** Identifies this run on every attempt it saves, and becomes its session id. */
  const [runId, setRunId] = useState<string>(() => restored?.runId ?? sessionId ?? crypto.randomUUID());

  // --- setup state
  const [count, setCount] = useState(presetFilters?.count ?? (simulate ? 20 : 10));
  const [status, setStatus] = useState<QuizFilters["status"]>(presetFilters?.status ?? "all");
  const [categories, setCategories] = useState<string[]>(presetFilters?.categories ?? []);
  const [showAllSubjects, setShowAllSubjects] = useState(false);
  const [examType, setExamType] = useState<QuestionExamType | "">(presetFilters?.examTypes?.[0] ?? "");
  const [choosingSources, setChoosingSources] = useState(false);
  const [wholeBank, setWholeBank] = useState(!presetFilters?.setIds?.length);
  const [setIds, setSetIds] = useState<string[]>(presetFilters?.setIds ?? []);
  const [questionIds, setQuestionIds] = useState<string[] | undefined>(() => presetFilters?.questionIds ?? restored?.filters.questionIds);
  const [ordered, setOrdered] = useState(presetFilters?.ordered ?? false);
  const [timed, setTimed] = useState(restored?.timed ?? (simulate || presetTimed));
  const [runBlockId, setRunBlockId] = useState(blockId);
  const [minutesPerQ] = useState(1.5);
  const [examInterface, setExamInterface] = useState<ExamInterface>(() => {
    if (retakeIds?.length) return "axom";
    const stored = readInterface();
    return simulate && stored === "axom" ? "nbme" : stored;
  });
  const [presetId, setPresetId] = useState<BlockPreset["id"]>("usmle-2026");
  const [suspended, setSuspended] = useState<SuspendedBlock | undefined>(() => readSuspendedBlock(recoveryOwner.current));
  const [unownedSimulation] = useState(() => readUnownedSuspendedRecovery(recoveryOwner.current));
  const [simRun, setSimRun] = useState<{ runId: string; skin: ExamSkin; pool: QuestionRecord[]; timeLimitSeconds?: number; resume?: SuspendedBlock } | null>(null);

  // --- run state
  const [pool, setPool] = useState<QuestionRecord[]>(() => restored
    ? completeRestoredPool(restored, questions) ?? []
    : requestedRetakeIds.length
      ? completeRequestedPool(requestedRetakeIds, questions) ?? []
      : []);
  const poolById = useMemo(() => new Map(pool.map((question) => [question.id, question])), [pool]);
  const unreviewedInPool = pool.filter(question => community.questionIds.has(question.id)).length;
  const media = useMediaGate();
  // Clinical figure fingerprints depend on the pool, not on every keystroke
  // or answer selection. Avoid resurveying 1000 questions on each render.
  const mediaSignature = useMemo(() => requiredMediaIdentity(pool), [pool]);
  const mediaReady = media.isReadyIdentity(mediaSignature);
  const retryMediaStartRef = useRef<(() => void) | null>(null);
  const cancelMedia = media.cancel;
  // useMediaGate provides stable methods; destructure before effects so
  // hydration re-renders never capture a stale aggregate hook object.
  const verifyMedia = media.verify;
  const mediaPhase = media.state.phase;
  /**
   * The block on screen, held by the engine every exam interface uses
   * (lib/exam/engine): the position, each question's pick, flag, strike-outs
   * and checked state, and the time spent on each (visits add up, a checked
   * answer stops counting, time while AXOM is hidden is not counted). A resumed
   * block is rebuilt from the snapshot this player writes.
   */
  const [block, setBlock] = useState<ExamBlock>(() => {
    const ids = pool.map((item) => item.id);
    return restored
      ? blockFromPlayerSnapshot(restored, ids, Date.now())
      : startBlock({ ids, mode: initialMode, now: Date.now() });
  });
  const blockRef = useRef(block);
  const answerRevisionRef = useRef(0);
  const finalizingRef = useRef(false);
  const recoveryAvailableRef = useRef(Boolean(restored));
  const restoredTutorReplayRef = useRef(false);
  function openBlock(next: ExamBlock) {
    blockRef.current = next;
    setBlock(next);
  }
  const index = block.index;
  const picked = itemState(block, pool[index]?.id).answerKey;
  /** Tutor mode: the question on screen has been checked and its result is showing. */
  const revealed = mode === "tutor" && itemState(block, pool[index]?.id).revealed;
  // A resumed, already-checked question shows the classification it was saved with.
  const [errorType, setErrorType] = useState<QuestionErrorType | "">(() => (
    revealed ? savedRunAttempt(questions, pool[index]?.id, runId)?.errorType ?? "" : ""
  ));
  const [confidence, setConfidence] = useState<1 | 2 | 3 | 4 | 5 | undefined>(() => (
    revealed ? savedRunAttempt(questions, pool[index]?.id, runId)?.confidence : undefined
  ));
  /** How sure the learner said they were, by question. Optional, and only ever set before the answer is checked. */
  const [certainties, setCertainties] = useState<Record<string, AnswerCertainty>>(() => (
    restored ? certaintiesFromPlayerSnapshot(restored, pool.map((item) => item.id)) : {}
  ));
  const certainty = pool[index] ? certainties[pool[index].id] : undefined;
  /**
   * Tutor mode: each answer as it was when it was checked and saved. Its
   * verdict stands for the rest of the block, even if the learner then marks
   * the answer key as wrong.
   */
  const [checked, setChecked] = useState<Record<string, QuizAnswer>>(() => (restored ? checkedFromPlayerSnapshot(restored) : {}));
  const [startedAt, setStartedAt] = useState<string>(() => restored?.startedAt ?? new Date().toISOString());
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [annotationTool, setAnnotationTool] = useState<AnnotationTool>(null);
  const [annotationSelection, setAnnotationSelection] = useState<{
    target: QuestionAnnotationTarget;
    optionKey?: string;
    range: QuestionTextSelection;
  } | null>(null);
  const suppressOptionPickRef = useRef<string | null>(null);
  const [localAnnotations, setLocalAnnotations] = useState(() => pool[index]?.annotations ?? []);
  const localAnnotationsRef = useRef(localAnnotations);
  const [annotationStatus, setAnnotationStatus] = useState<string>();
  const [session, setSession] = useState<QuizSession | null>(null);
  const [reviewingAnswers, setReviewingAnswers] = useState(false);
  const [reviewSetCreated, setReviewSetCreated] = useState(false);
  /** Also put answers that were right but unsure or slow into the review set. */
  const [includeShaky, setIncludeShaky] = useState(false);
  const [trackerReviewAdded, setTrackerReviewAdded] = useState(false);
  const [aiText, setAiText] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [editingMapping, setEditingMapping] = useState(false);
  /** True only while a finish or exit waits for its save, never longer than UI_SAVE_CEILING_MS. */
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeError, setFinalizeError] = useState<string>();
  /** The unconfirmed final save is still running (slow), not refused. */
  const [finalizePending, setFinalizePending] = useState(false);
  /** The final save landed after the ceiling had already given the block back. */
  const [lateSaved, setLateSaved] = useState(false);
  /** Leaving with unsaved work asks once: keep studying, download a copy, or exit anyway. */
  const [leavePrompt, setLeavePrompt] = useState<{ durable?: Promise<void>; recoverable: boolean; recovery?: ActiveQuizRecoveryCopies; copyNote?: string } | null>(null);
  const finalGenerationRef = useRef(0);
  const finalAttemptRunRef = useRef<string | null>(null);
  const currentRunRef = useRef(runId);
  currentRunRef.current = runId;
  const lastFinalActionRef = useRef<"finish" | "exit">("finish");
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    // Retakes reuse this component, but never its previous run's save receipt.
    // Keep generations increasing so abandoned callbacks cannot match a retry.
    finalGenerationRef.current += 1;
    finalAttemptRunRef.current = null;
    finalizingRef.current = false;
    lastFinalActionRef.current = "finish";
    setFinalizing(false);
    setFinalizeError(undefined);
    setFinalizePending(false);
    setLateSaved(false);
    setLeavePrompt(null);
  }, [runId]);

  const invalidateFinalSave = useCallback(() => {
    answerRevisionRef.current += 1;
    if (finalAttemptRunRef.current !== runId) return;
    setLateSaved(false);
    setFinalizePending(false);
    setFinalizeError("This block changed after its last save request. Finish or exit again to store your latest answers.");
  }, [runId]);

  /** Answer changes invalidate a receipt immediately, before an older save can
   * settle. Navigation and display preferences do not change saved answers. */
  const act = useCallback((action: ExamAction): ExamBlock => {
    if (!workspaceIsCurrent() || finalizingRef.current) return blockRef.current;
    const next = examReducer(blockRef.current, action);
    if (next !== blockRef.current) {
      if (action.type === "pick" || action.type === "mark" || action.type === "reveal") invalidateFinalSave();
      blockRef.current = next;
      setBlock(next);
    }
    return next;
  }, [invalidateFinalSave, workspaceIsCurrent]);

  // --- Q2a player toolkit: reading scale (persisted device pref), calculator,
  // and scroll-to-top on advance. Strike-outs live in the block, per question.
  const [activePanel, setActivePanel] = useState<TutorPanel | null>(null);
  const [calculatorValue, setCalculatorValue] = useState<QuizCalculatorValue>({ expression: "", result: "" });
  const [readingScale, setReadingScale] = useState(() => readReadingScale());
  const [tipVisible, setTipVisible] = useState(() => {
    try { return localStorage.getItem(STORAGE_KEYS.quizTutorTips) !== "dismissed"; } catch { return true; }
  });
  const stemRef = useRef<HTMLDivElement>(null);
  const setupSignature = JSON.stringify({ mode, examInterface, count, status, categories, examType,
    setIds, questionIds, ordered, timed, presetId, wholeBank });
  const setupSignatureRef = useRef(setupSignature);
  setupSignatureRef.current = setupSignature;
  const lastSetupSignatureRef = useRef(setupSignature);

  useEffect(() => {
    if (stage !== "setup" || lastSetupSignatureRef.current === setupSignature) return;
    lastSetupSignatureRef.current = setupSignature;
    retryMediaStartRef.current = null;
    cancelMedia();
  }, [setupSignature, stage, cancelMedia]);

  // Active sessions and restored retakes must validate the actual image bytes
  // before the question becomes answerable. The pool identity, not learner
  // annotations or notes, controls whether a new check is necessary.
  useEffect(() => {
    if (stage !== "running" || restorePending || retakePending || !pool.length || mediaReady || mediaPhase !== "idle") return;
    verifyMedia(pool, () => undefined);
  }, [stage, restorePending, retakePending, pool, mediaReady, mediaPhase, verifyMedia]);

  function chooseCertainty(level: AnswerCertainty) {
    if (finalizingRef.current) return;
    const id = pool[index]?.id;
    if (!id) return;
    invalidateFinalSave();
    setCertainties((all) => {
      const { [id]: current, ...rest } = all;
      return current === level ? rest : { ...rest, [id]: level };
    });
  }
  function adjustReadingScale(direction: 1 | -1) {
    setReadingScale((value) => {
      const next = Math.min(READING_SCALE_MAX, Math.max(READING_SCALE_MIN, Math.round((value + direction * 0.1) * 10) / 10));
      try { localStorage.setItem(STORAGE_KEYS.quizReadingScale, String(next)); } catch { /* device pref only */ }
      return next;
    });
  }
  function resetReadingScale() {
    setReadingScale(1);
    try { localStorage.setItem(STORAGE_KEYS.quizReadingScale, "1"); } catch { /* device pref only */ }
  }
  function dismissTip() {
    setTipVisible(false);
    try { localStorage.setItem(STORAGE_KEYS.quizTutorTips, "dismissed"); } catch { /* device guidance only */ }
  }
  function resetTips() {
    setTipVisible(true);
    try { localStorage.removeItem(STORAGE_KEYS.quizTutorTips); } catch { /* device guidance only */ }
  }

  const timeLimitSeconds = timed ? Math.round(pool.length * minutesPerQ * 60) : undefined;
  const question = pool[index];
  // Why each answered question of the finished block is worth another look,
  // read from the saved attempts rather than asked of the learner.
  const review = useMemo(
    () => (session ? reviewCandidatesForSession(session.id, s.questions ?? []) : []),
    [s.questions, session],
  );
  const provider = useMemo(() => resolveActiveProvider(), []);

  // An account/device restore can mount the player before the local vault has
  // loaded every saved question. Reconstruct the original block atomically;
  // never truncate it to the IDs that happened to arrive first.
  useEffect(() => {
    if (!workspaceIsCurrent() || !restored || !restorePending) return;
    const recovered = completeRestoredPool(restored, questions);
    if (!recovered) return;
    const ids = recovered.map((item) => item.id);
    const recoveredBlock = blockFromPlayerSnapshot(restored, ids, Date.now());
    const currentId = ids[recoveredBlock.index];
    const priorAttempt = itemState(recoveredBlock, currentId).revealed
      ? savedRunAttempt(questions, currentId, runId) : undefined;
    setPool(recovered);
    openBlock(recoveredBlock);
    setCertainties(certaintiesFromPlayerSnapshot(restored, ids));
    setChecked(checkedFromPlayerSnapshot(restored));
    setErrorType(priorAttempt?.errorType ?? "");
    setConfidence(priorAttempt?.confidence);
    const annotations = recovered[recoveredBlock.index]?.annotations ?? [];
    setLocalAnnotations(annotations);
    localAnnotationsRef.current = annotations;
    setStartedAt(restored.startedAt);
    setNowTick(Date.now());
    setRestorePending(false);
  }, [restored, restorePending, questions, runId, workspaceIsCurrent]);

  // An explicit retake is a fixed list too. Wait for all of its questions
  // rather than starting a shortened review because the vault hydrated late.
  useEffect(() => {
    if (!workspaceIsCurrent() || restored || !retakePending) return;
    const ready = completeRequestedPool(requestedRetakeIds, questions);
    if (!ready) return;
    const now = Date.now();
    const started = new Date(now).toISOString();
    setPool(ready);
    openBlock(startBlock({ ids: ready.map((question) => question.id), mode: initialMode, now, startedAt: started }));
    setStartedAt(started);
    setNowTick(now);
    setCertainties({});
    setChecked({});
    const annotations = ready[0]?.annotations ?? [];
    setLocalAnnotations(annotations);
    localAnnotationsRef.current = annotations;
    setRetakePending(false);
  }, [initialMode, questions, requestedRetakeIds, restored, retakePending, workspaceIsCurrent]);

  useEffect(() => {
    if (!workspaceIsCurrent() || stage !== "running" || pool.length === 0 || restorePending || retakePending || !mediaReady) return;
    const filters: QuizFilters = { count, status, categories: categories.length ? categories : undefined, examTypes: examType ? [examType] : undefined, setIds: setIds.length ? setIds : undefined, questionIds, ordered: ordered || undefined };
    // The snapshot keeps the shape it had before the engine: answered or flagged questions, and the pick on screen.
    const at = Date.now();
    // Unvisited/unanswered questions are not in the sparse resume payload.
    // Do not repeatedly score large clinical stems/asset records on each pick.
    const answers = pool.flatMap((item) => {
      const current = itemState(block, item.id);
      if (!current.answerKey && !current.marked) return [];
      const saved = answerIn(block, item.id, at);
      return saved.answerKey || saved.flagged ? [saved] : [];
    });
    const snapshot: ActiveQuizSnapshot = { mode, poolIds: pool.map((item) => item.id), index, answers, picked, revealed, startedAt, timed, filters, runId, certainty };
    recoveryAvailableRef.current = writeActiveQuiz(snapshot, recoveryOwner.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block, categories, certainties, checked, count, examType, mode, ordered, pool, restorePending, retakePending, mediaReady, runId, setIds, questionIds, stage, startedAt, status, timed]);

  // The resume snapshot is written synchronously; the workspace save is not. If
  // the page closed between "Check answer" and that save, the snapshot knows an
  // answer the workspace never received. Write only what is missing, so a
  // classification saved for an earlier question is never replaced.
  useEffect(() => {
    if (!workspaceIsCurrent() || !restored?.runId || restored.mode !== "tutor" || restorePending || !mediaReady || restoredTutorReplayRef.current) return;
    restoredTutorReplayRef.current = true;
    const missing = restored.answers.filter((answer) => (
      answer.answerKey && !savedRunAttempt(questions, answer.questionId, restored.runId!)
    ));
    if (missing.length) {
      s.commitQuizRun({ attempts: missing.map((answer) => ({ questionId: answer.questionId, attempt: attemptFor(answer) })) });
    }
    // Replay only after complete hydration; never rerun on subsequent store updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restorePending, mediaReady]);

  // A question's time only runs while it can be seen: AXOM going behind another
  // tab or app stops it, and coming back starts it again.
  useEffect(() => {
    if (stage !== "running" || !mediaReady) return;
    const onVisibility = () => act({ type: document.hidden ? "hide" : "show", now: Date.now() });
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [act, stage, mediaReady]);

  // Timer display tick (display only — limits derive from timestamps).
  useEffect(() => {
    if (stage !== "running" || !timed || !mediaReady) return;
    const t = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [stage, timed, mediaReady]);

  const elapsedSeconds = Math.floor((nowTick - Date.parse(startedAt)) / 1000);
  const timeLeft = timeLimitSeconds !== undefined ? Math.max(0, timeLimitSeconds - elapsedSeconds) : undefined;
  useEffect(() => {
    if (stage === "running" && mediaReady && !restorePending && !retakePending && pool.length > 0 && timeLeft === 0 && timed) void finishBlock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeLeft, stage, timed, restorePending, retakePending, mediaReady, pool.length]);

  // Answer shortcuts match the actual A–J options. M flags; F also flags only
  // when this question does not contain an F answer choice (legacy shortcut).
  useEffect(() => {
    if (stage !== "running" || !question || !mediaReady || finalizing) return;
    function onKey(e: KeyboardEvent) {
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest('input, textarea, select, button, a, [contenteditable="true"], [role="button"]')) return;
      const letter = e.key.toUpperCase();
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const optionExists = question!.options.some((o) => o.key === letter);
      if (letter === "M" || (letter === "F" && !optionExists)) {
        if (!e.repeat) toggleFlag();
        e.preventDefault();
      } else if (/^[A-J]$/.test(letter) && optionExists) {
        // Shift+letter eliminates/restores a choice; plain letter picks it.
        if (e.shiftKey) act({ type: "strike", key: letter });
        else act({ type: "pick", key: letter });
        e.preventDefault();
      } else if (e.key === "Enter") {
        if (mode === "tutor") { if (!revealed && picked) submitTutor(); else if (revealed) nextQuestion(); }
        else if (picked) submitExamAndNext();
        e.preventDefault();
      } else if (/^[1-5]$/.test(e.key) && mode === "tutor" && revealed) {
        // 1–5 sets confidence once the answer is revealed.
        classifyTutorAttempt({ confidence: Number(e.key) as 1 | 2 | 3 | 4 | 5 });
        e.preventDefault();
      } else if (/^[1-3]$/.test(e.key)) {
        // Before the answer is checked, 1–3 says how sure the learner is.
        chooseCertainty(CERTAINTY_LEVELS[Number(e.key) - 1]);
        e.preventDefault();
      } else if (e.key === "ArrowLeft" && index > 0) {
        goPrevious();
        e.preventDefault();
      } else if (e.key === "ArrowRight") {
        if (mode === "tutor" && revealed) nextQuestion();
        else if (mode === "exam" && picked) submitExamAndNext();
        e.preventDefault();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, question?.id, revealed, picked, mode, errorType, confidence, certainty, mediaReady, finalizing]);

  // Tutor tools consume Escape before the containing modal. The first press
  // closes the utility/mode; a later press retains the established leave-block
  // confirmation behavior.
  useEffect(() => {
    if (stage !== "running") return;
    function onToolEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || (!activePanel && !annotationTool)) return;
      const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
      // A nested blocking dialog owns Escape before the underlying tutor tools.
      if (dialogs.length && dialogs[dialogs.length - 1] !== stemRef.current?.closest('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (activePanel) {
        const label = activePanel === "highlight" ? "Highlight tools"
          : activePanel === "notes" ? "Question notes"
            : activePanel === "text" ? "Text settings"
              : activePanel === "help" ? "Tutor tips" : "Calculator";
        setActivePanel(null);
        window.setTimeout(() => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.focus(), 0);
      } else {
        setAnnotationTool(null);
        setAnnotationStatus("Annotation tool off.");
      }
    }
    window.addEventListener("keydown", onToolEscape, true);
    return () => window.removeEventListener("keydown", onToolEscape, true);
  }, [activePanel, annotationTool, stage]);

  // On advancing to a new question, reset the reading surface to the top of the
  // stem, moving focus there so assistive tech announces the new question.
  // Instant (no smooth scroll) respects reduced-motion by construction.
  useEffect(() => {
    setLocalAnnotations(question?.annotations ?? []);
    localAnnotationsRef.current = question?.annotations ?? [];
    setAnnotationSelection(null);
    setAnnotationStatus(undefined);
    if (stage !== "running") return;
    const stem = stemRef.current;
    const body = stem?.closest<HTMLElement>(".modal-body");
    if (body) body.scrollTop = 0;
    stem?.focus({ preventScroll: true });
  }, [index, stage, question?.id, question?.annotations]);

  function currentFilters(): QuizFilters {
    return {
      count,
      status,
      categories: categories.length ? categories : undefined,
      examTypes: examType ? [examType] : undefined,
      setIds: setIds.length ? setIds : undefined,
      questionIds,
      ordered: ordered || undefined,
    };
  }

  function saveAsBlock() {
    if (!workspaceIsCurrent()) return;
    const title = prompt("Name this block (it appears in Block Builder):", "");
    if (!title?.trim()) return;
    const id = crypto.randomUUID();
    s.saveQuizBlock({
      id,
      title: title.trim(),
      mode,
      timed,
      filters: currentFilters(),
      createdAt: new Date().toISOString(),
    });
    setRunBlockId(id);
    pushToast({ title: "Block saved", body: "Rerun it any time from Block Builder.", tone: "success" });
  }

  function chooseInterface(value: ExamInterface) {
    setExamInterface(value);
    try { localStorage.setItem(INTERFACE_KEY, value); } catch { /* device pref only */ }
    if (value !== "axom") {
      const preset = BLOCK_PRESETS.find((item) => item.id === presetId);
      if (preset?.items) setCount(preset.items);
    }
  }

  function choosePreset(preset: BlockPreset) {
    setPresetId(preset.id);
    if (preset.items) { setCount(preset.items); setTimed(true); }
  }

  function begin() {
    if (!workspaceIsCurrent()) return;
    const filters = currentFilters();
    const built = buildQuizPool(questions, filters, questionSets);
    if (built.length === 0) {
      pushToast({ title: "No questions match", body: "Loosen the filters or import more questions first.", tone: "warn" });
      return;
    }
    const selectedConfig = setupSignatureRef.current;
    // Retry the original pool, never reroll random questions after a missing
    // medical figure is detected. Changing setup cancels the stale launch.
    retryMediaStartRef.current = () => media.verify(built, () => {
      if (setupSignatureRef.current === selectedConfig) startBuiltBlock(built);
    }, { fresh: true });
    retryMediaStartRef.current();
  }

  function startBuiltBlock(built: QuestionRecord[]) {
    if (!workspaceIsCurrent()) return;
    if (examInterface !== "axom") {
      if (suspended && !confirm("Starting a new block discards your suspended block. Continue?")) return;
      if (suspended?.runId) clearSuspendedBlock(suspended.runId, recoveryOwner.current);
      else writeSuspendedBlock(null, recoveryOwner.current);
      setSuspended(undefined);
      clearActiveQuiz(runId, recoveryOwner.current);
      setSimRun({ runId, skin: examInterface, pool: built, timeLimitSeconds: timed ? built.length * SECONDS_PER_ITEM : undefined });
      if (runBlockId) {
        const savedBlock = (s.quizBlocks ?? []).find((block) => block.id === runBlockId);
        if (savedBlock) s.saveQuizBlock({ ...savedBlock, lastRunAt: new Date().toISOString() });
      }
      setStage("sim");
      return;
    }
    const runStartedAt = new Date().toISOString();
    setPool(built);
    setStartedAt(runStartedAt);
    openBlock(startBlock({ ids: built.map((item) => item.id), mode, now: Date.now(), startedAt: runStartedAt }));
    setCertainties({});
    setChecked({});
    if (runBlockId) {
      const savedBlock = (s.quizBlocks ?? []).find((block) => block.id === runBlockId);
      if (savedBlock) s.saveQuizBlock({ ...savedBlock, lastRunAt: runStartedAt });
    }
    setStage("running");
  }

  /** One question's record as this player counts it (lib/exam/playerBlock), read from a block. */
  function answerIn(source: ExamBlock, id: string, at: number): QuizAnswer {
    const key = trustedSessionKey(poolById.get(id), questionsById.get(id));
    return playerAnswer(source, id, at, key, { certainty: certainties[id], checked: checked[id] });
  }

  /**
   * The saved form of one answer in this run. Every write carries the run id,
   * so writing the same question again amends its attempt instead of adding one.
   */
  function attemptFor(
    answer: QuizAnswer,
    review: { errorType?: QuestionErrorType | ""; confidence?: 1 | 2 | 3 | 4 | 5 } = {},
    attemptMode: QuestionAttempt["mode"] = mode,
    sessionId: string = runId,
  ): Omit<QuestionAttempt, "at"> {
    return {
      answerKey: answer.answerKey,
      status: answer.correct === undefined ? "needs-review" : answer.correct ? "correct" : "incorrect",
      timeSpentSeconds: answer.seconds,
      confidence: review.confidence,
      errorType: answer.correct === false ? (review.errorType || undefined) : undefined,
      ...(answer.certainty ? { certainty: answer.certainty } : {}),
      quizSessionId: sessionId,
      mode: attemptMode,
    };
  }

  function submitTutor() {
    if (!workspaceIsCurrent()) return;
    if (finalizingRef.current || !picked || !question || revealed) return;
    // Checking the answer seals the question: reading the explanation is not time spent answering.
    const record = answerIn(act({ type: "reveal", now: Date.now() }), question.id, Date.now());
    setChecked((all) => ({ ...all, [question.id]: record }));
    // Saved when it is checked, not when the learner moves on: leaving the
    // block from the explanation used to drop the answer altogether.
    s.recordQuestionAttempt(question.id, attemptFor(record, { errorType, confidence }));
  }

  /** The reason for a miss and the confidence afterwards are saved as they are chosen. */
  function classifyTutorAttempt(patch: { errorType?: QuestionErrorType | ""; confidence?: 1 | 2 | 3 | 4 | 5 }) {
    if (!workspaceIsCurrent()) return;
    if (finalizingRef.current) return;
    const review = {
      errorType: patch.errorType !== undefined ? patch.errorType : errorType,
      confidence: patch.confidence !== undefined ? patch.confidence : confidence,
    };
    if (review.errorType !== errorType || review.confidence !== confidence) invalidateFinalSave();
    setErrorType(review.errorType);
    setConfidence(review.confidence);
    const record = question ? answerIn(blockRef.current, question.id, Date.now()) : undefined;
    if (question && record?.answerKey) s.recordQuestionAttempt(question.id, attemptFor(record, review));
  }

  /**
   * Put another question on screen. The engine keeps what was done on each
   * (its pick, strike-outs and checked state), so coming back to a question
   * shows it as it was left. The time on the question being left is banked.
   */
  function showQuestion(target: number) {
    if (finalizingRef.current) return;
    const moved = act({ type: "go", index: target, now: Date.now() });
    const id = moved.ids[moved.index];
    // Show what this run saved for a checked question, so changing one field cannot blank the other.
    const savedAttempt = mode === "tutor" && itemState(moved, id).revealed ? savedRunAttempt(questions, id, runId) : undefined;
    setErrorType(savedAttempt?.errorType ?? "");
    setConfidence(savedAttempt?.confidence);
    setAiText(null);
    setEditingMapping(false);
  }

  function nextQuestion() {
    if (index + 1 >= pool.length) void finishBlock();
    else showQuestion(index + 1);
  }

  /** In an exam the pick is the answer: moving on keeps it, and there is nothing else to record. */
  function submitExamAndNext() {
    if (!picked) return;
    if (index + 1 >= pool.length) void finishBlock();
    else showQuestion(index + 1);
  }

  function goPrevious() {
    if (index > 0) showQuestion(index - 1);
  }

  function finalSaveFailure(error: unknown): string {
    const detail = error instanceof Error ? error.message : "The local workspace write could not be confirmed.";
    return recoveryAvailableRef.current
      ? `Your answers are still open and recoverable. AXOM could not confirm the final save. ${detail}`
      : `Your answers remain open in this window, but AXOM could not create or update browser recovery. Keep this window open and retry. ${detail}`;
  }

  /**
   * Save a finish or an exit, then move on. Saving never blocks studying (D13):
   * the controls wait for the save for at most UI_SAVE_CEILING_MS. A save that
   * fails or is still running then gives every control back with an honest
   * "Not saved yet · Retry". The answers stay open here and in the recovery
   * copy, and a save that lands later turns the label into "Saved".
   */
  async function confirmFinalWorkspaceWrite(write: () => void, onDurable: () => void, action: "finish" | "exit"): Promise<void> {
    if (!workspaceIsCurrent()) return;
    if (finalizingRef.current) return;
    finalizingRef.current = true;
    setFinalizing(true);
    setFinalizeError(undefined);
    setFinalizePending(false);
    setLateSaved(false);
    setLeavePrompt(null);
    lastFinalActionRef.current = action;
    finalAttemptRunRef.current = runId;
    const generation = ++finalGenerationRef.current;
    const answerRevision = answerRevisionRef.current;
    const current = () => workspaceIsCurrent() && mountedRef.current && currentRunRef.current === runId
      && finalGenerationRef.current === generation && answerRevisionRef.current === answerRevision;
    const checkpoint = getVaultWriteCheckpoint();
    // The copies this page wrote for the state this save fixes: a late landing
    // may retire only these exact bytes, never another tab's copy or anything
    // written after them.
    const recoveryAtSave = action === "exit" ? readActiveQuizRecoveryCopies(runId, recoveryOwner.current) : undefined;
    let durable: Promise<void> | undefined;
    try {
      // Both finalization actions below are one Zustand set(), so persist queues
      // one serialized workspace. Flush it, prove that exact next adapter write
      // started, then reject any failed write coalesced after the checkpoint.
      write();
      durable = flushLocalVaultWrites().then(() => {
        if (!workspaceIsCurrent()) throw new Error("The workspace changed before this save was confirmed.");
        assertVaultWrite(checkpoint + 1);
        assertVaultWritesSince(checkpoint);
      });
      await withSaveCeiling(durable);
    } catch (error) {
      if (!current()) return;
      const stillSaving = isVaultWriteTimeout(error);
      setFinalizePending(stillSaving);
      if (stillSaving) {
        // Slow, not failed: say so calmly, once.
        setFinalizeError(recoveryAvailableRef.current
          ? "Your answers are still open here and in this device's recovery copy. AXOM keeps trying in the background."
          : "Your answers are open in this window only. Keep it open; AXOM keeps trying in the background.");
      } else {
        setFinalizeError(finalSaveFailure(error));
      }
      if (action === "finish") {
        pushToast({
          title: "Block is still open",
          body: recoveryAvailableRef.current
            ? "AXOM kept the recovery copy. Keep studying, or use the same finish action again."
            : "Browser recovery is unavailable. Keep this window open, free browser storage if needed, then retry the same finish action.",
          tone: "warn",
        });
      }
      finalizingRef.current = false;
      setFinalizing(false);
      if (stillSaving && durable) {
        void durable.then(() => {
          if (!current()) return;
          setFinalizeError(undefined);
          setFinalizePending(false);
          setLateSaved(true);
        }, (lateError: unknown) => {
          if (!current()) return;
          setFinalizePending(false);
          setFinalizeError(finalSaveFailure(lateError));
        });
      }
      if (action === "exit") setLeavePrompt({ durable, recoverable: recoveryAvailableRef.current, recovery: recoveryAtSave });
      return;
    }
    if (!current()) return;
    finalizingRef.current = false;
    setFinalizing(false);
    onDurable();
  }

  /** Retry the finish or exit whose save is not confirmed. */
  function retryFinalSave() {
    if (!workspaceIsCurrent()) return;
    if (lastFinalActionRef.current === "exit") void leaveBlock();
    else void finishBlock();
  }

  function keepStudying() {
    setLeavePrompt(null);
  }

  /** A copy from memory: it does not depend on the storage that did not confirm. */
  function downloadWorkCopy() {
    if (!workspaceIsCurrent()) return;
    try {
      exportSavedWorkCopy(s);
      setLeavePrompt((current) => current && { ...current, copyNote: "A copy of your work was downloaded. Images and source files are not included. Keep this window open until saving succeeds; this copy may need recovery help." });
    } catch {
      setLeavePrompt((current) => current && { ...current, copyNote: "The copy could not be downloaded. Keep this window open and keep studying." });
    }
  }

  /** Leave without a confirmed save. The recovery copy stays so the block can
   * be resumed after a reload. A save that lands later retires only this page's
   * copies as they were when it was requested; another tab's copy and anything
   * written since then stay. */
  function exitAnyway() {
    if (!workspaceIsCurrent()) return;
    const durable = leavePrompt?.durable;
    const id = runId;
    const recovery = leavePrompt?.recovery;
    setLeavePrompt(null);
    void durable?.then(() => { if (workspaceIsCurrent()) clearActiveQuizIfUnchanged(id, recovery, recoveryOwner.current); }, () => { /* keep the recovery copy */ });
    onClose();
  }

  async function finishBlock() {
    if (!workspaceIsCurrent()) return;
    if (finalizingRef.current) return;
    const result = runSession(blockRef.current);
    // Exam mode records attempts at the END so nothing leaks mid-block. They go
    // in with the session as one save. Tutor answers were saved as each was
    // checked, so a tutor block only adds its result here.
    await confirmFinalWorkspaceWrite(() => {
      if (mode === "exam") {
        s.commitQuizRun({
          attempts: result.answers
            .filter((a) => a.answerKey || a.flagged)
            .map((a) => ({ questionId: a.questionId, attempt: attemptFor(a) })),
          session: result,
        });
      } else {
        s.saveQuizSession(result);
      }
    }, () => {
      clearActiveQuiz(runId, recoveryOwner.current);
      setSession(result);
      setStage("results");
    }, "finish");
  }

  /** This run's session record: every pool question, answered or not. */
  function runSession(source: ExamBlock, endedEarly = false): QuizSession {
    const at = Date.now();
    const answerList = pool.map((q) => answerIn(source, q.id, at));
    return {
      id: runId,
      mode,
      startedAt,
      endedAt: new Date().toISOString(),
      timed,
      timeLimitSeconds,
      filters: currentFilters(),
      questionIds: pool.map((q) => q.id),
      answers: answerList,
      score: scoreSession(answerList),
      ...(endedEarly ? { endedEarly: true } : {}),
    };
  }

  /**
   * Leaving a block keeps what was answered. The dialog has always said only
   * unanswered questions are discarded; an exam block used to discard the lot.
   */
  async function leaveBlock() {
    if (!workspaceIsCurrent()) return;
    if (finalizingRef.current) return;
    if (!confirm("Leave this block? Answered questions are saved. Unanswered ones are not scored.")) return;
    const left = runSession(blockRef.current, true);
    const answered = left.answers.filter((a) => a.answerKey);
    if (answered.length) {
      await confirmFinalWorkspaceWrite(() => {
        s.commitQuizRun({
          attempts: mode === "exam"
            ? answered.map((a) => ({ questionId: a.questionId, attempt: attemptFor(a) }))
            : [],
          session: left,
        });
      }, () => {
        clearActiveQuiz(runId, recoveryOwner.current);
        onClose();
      }, "exit");
      return;
    }
    clearActiveQuiz(runId, recoveryOwner.current);
    onClose();
  }

  function resumeSuspended() {
    if (!workspaceIsCurrent()) return;
    if (!suspended) return;
    const ready = completeRequestedPool(suspended.poolIds, questions);
    if (!ready) {
      const claims = questionClaims(questions);
      const available = suspended.poolIds.filter((id) => {
        const candidates = claims.get(id);
        return candidates?.length === 1 && questionPracticeReadiness(candidates[0]) === "ready";
      }).length;
      pushToast({
        title: "Suspended exam needs its questions",
        body: `${available} of ${suspended.poolIds.length} questions are uniquely ready on this device. Restore or review missing, uncertain or duplicate records before resuming. Your saved answers were not discarded.`,
        tone: "warn",
      });
      return;
    }
    const resumed = { ...suspended, runId: suspended.runId ?? crypto.randomUUID() };
    try {
      writeSuspendedBlock(resumed, recoveryOwner.current);
      setSuspended(resumed);
    } catch (error) {
      pushToast({ title: "Exam is still suspended", body: error instanceof Error ? error.message : "Could not prepare recovery for this exam.", tone: "warn" });
      return;
    }
    const continueSuspended = () => media.verify(ready, () => {
      if (!workspaceIsCurrent() || !readSuspendedBlock(recoveryOwner.current)) return;
      setMode(resumed.mode);
      setSimRun({ runId: resumed.runId!, skin: resumed.skin, pool: ready, timeLimitSeconds: resumed.timeLimitSeconds, resume: resumed });
      setStage("sim");
    }, { fresh: true });
    retryMediaStartRef.current = continueSuspended;
    continueSuspended();
  }

  function discardSuspended() {
    if (!workspaceIsCurrent()) return;
    if (!confirm("Discard the suspended block? Its answers will not be scored.")) return;
    if (suspended?.runId) clearSuspendedBlock(suspended.runId, recoveryOwner.current);
    else writeSuspendedBlock(null, recoveryOwner.current);
    setSuspended(undefined);
  }

  async function finishSimulation(
    answerList: QuizAnswer[],
    meta: { startedAt: string; endedAt: string; elapsedSeconds: number },
    recovery: SuspendedBlock,
  ): Promise<void> {
    if (!workspaceIsCurrent()) throw new Error("The workspace changed. This exam cannot be saved here.");
    if (!simRun) throw new Error("This exam run is no longer open.");
    const durableRecovery = { ...recovery, runId: simRun.runId };
    try {
      writeSuspendedBlock(durableRecovery, recoveryOwner.current);
      setSuspended(durableRecovery);
    } catch {
      throw new Error("AXOM could not create a browser recovery copy. Keep this exam window open and retry. No score was saved.");
    }
    const originalById = new Map(simRun.pool.map((question) => [question.id, question]));
    // A changed/missing key must not be scored from a stale simulation snapshot.
    const validatedAnswers = answerList.map((answer) => {
      const key = trustedSessionKey(originalById.get(answer.questionId), questionsById.get(answer.questionId));
      return { ...answer, correct: key ? answer.answerKey === key : undefined };
    });
    const result: QuizSession = {
      id: simRun.runId,
      mode,
      startedAt: meta.startedAt,
      endedAt: meta.endedAt,
      timed: simRun.timeLimitSeconds !== undefined,
      timeLimitSeconds: simRun.timeLimitSeconds,
      filters: currentFilters(),
      questionIds: simRun.pool.map((q) => q.id),
      answers: validatedAnswers,
      score: scoreSession(validatedAnswers),
      simulation: { skin: simRun.skin, preset: simRun.resume ? undefined : presetId, elapsedSeconds: meta.elapsedSeconds },
    };
    const checkpoint = getVaultWriteCheckpoint();
    try {
      s.commitQuizRun({
        attempts: validatedAnswers
          .filter((a) => a.answerKey || a.flagged)
          .map((a) => ({ questionId: a.questionId, attempt: attemptFor(a, {}, "simulation", result.id) })),
        session: result,
      });
      // Saving never blocks studying (D13): the exam waits five seconds at most.
      await withSaveCeiling(flushLocalVaultWrites());
      if (!workspaceIsCurrent()) throw new Error("The workspace changed before this exam save was confirmed.");
      // commitQuizRun is one synchronous Zustand set(), which schedules the
      // next single local-vault adapter write before any await can interleave.
      assertVaultWrite(checkpoint + 1);
      assertVaultWritesSince(checkpoint);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "The local workspace write could not be confirmed.";
      throw new Error(`AXOM could not confirm the final save. Your exam recovery is still on this device. Retry save. ${detail}`, { cause: error });
    }
    clearSuspendedBlock(simRun.runId, recoveryOwner.current);
    setSuspended(undefined);
    setPool(simRun.pool);
    setSession(result);
    setSimRun(null);
    setStage("results");
  }

  function suspendSimulation(block: SuspendedBlock) {
    if (!workspaceIsCurrent()) throw new Error("The workspace changed. This exam cannot be saved here.");
    try {
      writeSuspendedBlock(block, recoveryOwner.current);
    } catch (error) {
      pushToast({ title: "Exam is still open", body: error instanceof Error ? error.message : "Could not save the exam. Try again.", tone: "warn" });
      throw error;
    }
    setSuspended(block);
    const counts = blockCounts(block.poolIds, block.items);
    pushToast({
      title: "Exam saved",
      body: `${counts.answered}/${counts.total} answered${block.timeLimitSeconds ? ` · ${formatClock(block.timeLimitSeconds - block.elapsedMs / 1000)} left` : ""}. Resume it from block setup.`,
      tone: "success",
    });
    onClose();
  }

  function toggleFlag() {
    if (!workspaceIsCurrent()) return;
    if (finalizingRef.current || !question) return;
    const flagged = itemState(act({ type: "mark" }), question.id).marked;
    // A flag belongs to the question, so it is there in the bank after the block.
    s.updateQuestion(question.id, { marked: flagged });
  }

  function makeRepairCard(q: QuestionRecord) {
    if (!workspaceIsCurrent()) return;
    const correctKey = trustedSessionKey(poolById.get(q.id) ?? q, questionsById.get(q.id));
    if (!correctKey) {
      pushToast({ title: "Review answer before creating a card", body: "This answer changed or needs evidence review. No repair card was created.", tone: "warn" });
      return;
    }
    const correct = q.options.find((o) => o.key === correctKey);
    const result = s.addAnkiCards([{
      type: "error-repair",
      front: `You missed this: ${q.stem.slice(0, 300)}${q.stem.length > 300 ? "…" : ""}`,
      back: [
        correct ? `Correct: ${correct.key}. ${correct.text}` : "Set the correct answer on the question first.",
        q.explanation ?? "",
      ].filter(Boolean).join("\n\n"),
      source: q.citation ?? q.bank ?? "Question bank",
      tags: ["error-repair", ...(q.category ? [q.category] : []), ...(q.topic ? [q.topic] : [])],
      questionId: q.id,
      aiGenerated: false,
      schedule: newSchedule(),
    }]);
    pushToast(result.saved
      ? { title: "Repair card created", body: "Due now in the Anki Lab review queue.", tone: "success" }
      : { title: "Couldn't create card", body: result.errors.join(" "), tone: "warn" });
  }

  function createMissedReviewSet(questionIds: string[]) {
    if (!workspaceIsCurrent()) return;
    if (!questionIds.length || reviewSetCreated) return;
    const createdAt = new Date().toISOString();
    // A block drawn from one set keeps that set's place in the course, so the
    // review set files itself under the same module and week.
    const parent = setIds.length === 1 ? questionSets.find((item) => item.id === setIds[0]) : undefined;
    s.addQuestionSet({
      id: crypto.randomUUID(),
      title: `Missed review — ${new Date(createdAt).toLocaleDateString()}`,
      sourceDocumentIds: [],
      createdAt,
      // Ids only: the questions and their attempts stay where they are.
      questionIds: [...questionIds],
      tags: ["missed-review"],
      aiEnhanced: false,
      parserWarnings: [],
      ordering: "import",
      kind: "review",
      ...(parent ? { parentSetId: parent.id } : {}),
      ...(parent?.scope ? { scope: parent.scope } : {}),
    });
    setReviewSetCreated(true);
    pushToast({ title: "Review set created", body: `${questionIds.length} missed question${questionIds.length === 1 ? "" : "s"} saved as a fixed Question Set.`, tone: "success" });
  }

  function addMissedTopicsToTracker(questionIds: string[]) {
    if (!workspaceIsCurrent()) return;
    if (!questionIds.length || trackerReviewAdded) return;
    const topics = [...new Set(questionIds.flatMap((id) => {
      const item = questions.find((candidate) => candidate.id === id);
      return item ? [item.topic, item.category].filter((value): value is string => Boolean(value?.trim())) : [];
    }))];
    const items = reviewTaskInputs(topics, "Question Bank/Review", { source: "question-results", sourceId: session?.id }, s.tracker);
    if (!items.length) {
      pushToast({ title: topics.length ? "Review topics already tracked" : "No topic labels available", body: topics.length ? "Nothing new was added." : "Add a topic or category to these questions before creating Tracker review work.", tone: "warn" });
      return;
    }
    s.bulkAddTrackerItems(items);
    setTrackerReviewAdded(true);
    pushToast({ title: "Review work added", body: `${items.length} weak topic${items.length === 1 ? "" : "s"} added under Question Bank/Review.`, tone: "success" });
  }

  async function runAi(kind: "simple" | "why-wrong" | "hook") {
    if (!workspaceIsCurrent()) return;
    if (!provider || !question) return;
    const reliableKey = trustedSessionKey(question, questionsById.get(question.id));
    if (!reliableKey) {
      pushToast({ title: "Answer review required", body: "The saved answer changed or is unresolved. Reconfirm it before generating an explanation.", tone: "warn" });
      return;
    }
    setAiBusy(true);
    setAiText(null);
    try {
      const correct = question.options.find((o) => o.key === reliableKey)?.text;
      const text = kind === "simple"
        ? await explainSimply(provider, { stem: question.stem, correct, explanation: question.explanation })
        : kind === "why-wrong"
          ? await explainWhyWrong(provider, { stem: question.stem, picked: picked ?? "?", correct })
          : await memoryHook(provider, { stem: question.stem, correct });
      setAiText(`${provider.info.local ? "" : ""}${text}`);
    } catch (err) {
      pushToast({ title: "AI request failed", body: err instanceof Error ? err.message : "Unknown error.", tone: "warn" });
    } finally {
      setAiBusy(false);
    }
  }

  function flagExtractionIssue(kind: "answer" | "explanation") {
    if (!workspaceIsCurrent()) return;
    if (!question) return;
    const warning = kind === "answer"
      ? "User marked the mapped answer as wrong."
      : "User marked the extracted explanation as wrong.";
    const previous = question.extraction;
    s.updateQuestion(question.id, {
      needsReview: true,
      status: "needs-review",
      extraction: {
        confidence: "low",
        reviewed: false,
        ...previous,
        answerDetectionConfidence: kind === "answer" ? 0 : previous?.answerDetectionConfidence,
        explanationDetectionConfidence: kind === "explanation" ? 0 : previous?.explanationDetectionConfidence,
        overallImportConfidence: Math.min(previous?.overallImportConfidence ?? 0.35, 0.35),
        warnings: [...new Set([...(previous?.warnings ?? []), warning])],
      },
    });
    pushToast({ title: "Added to mapping review", body: warning, tone: "warn" });
  }

  function downloadUnownedBlock() {
    if (!workspaceIsCurrent() || !unownedRecovery) return;
    try {
      const url = URL.createObjectURL(new Blob([unownedRecovery.raw], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "axom-unassigned-block-recovery.json";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setRecoveryCopyNote("Downloaded the earlier block's saved answers and question IDs. This is a recovery copy only; restoring it may need help. The original copy is unchanged.");
    } catch { setRecoveryCopyNote("The copy could not be downloaded. The original recovery bytes are unchanged."); }
  }

  function downloadEarlierSimulation() {
    if (!workspaceIsCurrent() || !unownedSimulation) return;
    try {
      const url = URL.createObjectURL(new Blob([unownedSimulation.raw], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "axom-earlier-simulation-recovery.json";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setRecoveryCopyNote("Downloaded the earlier simulation's saved answers and question IDs. Restoring this copy may need help. The original copy is unchanged.");
    } catch { setRecoveryCopyNote("The copy could not be downloaded. The original recovery bytes are unchanged."); }
  }

  function downloadRetainedBlock() {
    try {
      const recovery = {
        format: "axom-quiz-block-recovery", version: 1, exportedAt: new Date().toISOString(),
        owner: recoveryOwner.current,
        runId, mode, startedAt, timed, filters: currentFilters(),
        block: blockRef.current, checked, certainties, questions: pool,
        ...(simRun ? { simulation: { ...simRun, recovery: suspended } } : {}),
      };
      const url = URL.createObjectURL(new Blob([JSON.stringify(recovery, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `axom-block-recovery-${runId}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setRecoveryCopyNote("Downloaded this block's answers and question text. Images and source files are not included; this copy may need recovery help.");
    } catch {
      setRecoveryCopyNote("The copy could not be downloaded. Keep this block open.");
    }
  }

  // ------------------------------------------------------------------ render

  // A simulation owns unsuspended answers inside its child reducer. Keep that
  // same child and its original pool mounted so its recovery view can retain them.
  const retainsSimulation = stage === "sim" && simRun !== null;
  if (workspaceChanged && !retainsSimulation) return <Modal title="This block belongs to an earlier workspace" onClose={onClose}
    footer={<><GButton variant="primary" style={{ minHeight: 44 }} onClick={downloadRetainedBlock}>Download block recovery</GButton><GButton style={{ minHeight: 44 }} onClick={onClose}>Close block</GButton></>}>
    <p role="alert">The account or workspace changed. This block cannot save answers or a result here. Its retained answers remain available to download from this window.</p>
    <p>Download this block's retained answers before closing if you need recovery help. The current workspace is not included.</p>
    {recoveryCopyNote && <p role="status">{recoveryCopyNote}</p>}
  </Modal>;

  if (stage === "setup") {
    const availableQuestions = buildQuizPool(questions, { ...currentFilters(), count: questions.length, ordered: true }, questionSets);
    const available = availableQuestions.length;
    const poolCounts = quizPoolCounts(questions, currentFilters(), questionSets);
    const fullCount = Math.min(available, 1000);
    const subjects = quizSubjectCounts(questions, currentFilters(), questionSets);
    const picked = (name: string) => categories.some((value) => value.toLowerCase() === name.toLowerCase());
    // Keep a saved block's missing subject visible so the learner can remove it.
    const subjectChoices = [...subjects, ...categories.filter((name) => !subjects.some((subject) => subject.name.toLowerCase() === name.toLowerCase()))
      .map((name) => ({ name, count: 0 }))];
    const shownSubjects = showAllSubjects ? subjectChoices : subjectChoices.filter((subject, position) => position < 12 || picked(subject.name));
    const selectedSets = questionSets.filter((set) => setIds.includes(set.id));
    const sourceTitle = wholeBank ? "Whole question bank" : selectedSets.length === 1 ? selectedSets[0].title : `${selectedSets.length} selected sets`;
    const canStart = count <= 1000 && available > 0 && (wholeBank || selectedSets.length > 0) && Number.isInteger(count) && count > 0;
    return <Modal title={mode === "exam" ? "Set up an exam block" : "Set up a tutor block"} onClose={onClose}
      footer={<><GhostButton disabled={!canStart} onClick={saveAsBlock}>Save as block</GhostButton>
        <GButton variant="primary" disabled={!canStart || media.state.phase !== "idle"} onClick={begin}><Play size={ICON_SIZE.body} /> Start {mode} block</GButton></>}>
        {unownedRecovery && <div role="status" className="sub">
          <p>{unownedRecovery.reason === "local-profile"
            ? "An earlier block was saved under another device profile. Its original copy is kept."
            : "An earlier block was kept, but its account was not recorded."} It will not be applied to this workspace.</p>
          <GhostButton onClick={downloadUnownedBlock}>Download earlier block</GhostButton>
          {recoveryCopyNote && <p>{recoveryCopyNote}</p>}
        </div>}
        {unownedSimulation && <div role="status" className="sub">
          <p>{unownedSimulation.reason === "local-profile"
            ? "An earlier simulation was saved under another device profile."
            : "An earlier simulation has no recorded account."} It will not be applied to this workspace.</p>
          <GhostButton onClick={downloadEarlierSimulation}>Download earlier simulation</GhostButton>
          {recoveryCopyNote && <p>{recoveryCopyNote}</p>}
        </div>}
        <ExamRunnerMediaNotice state={media.state} onRetry={retryMediaStartRef.current ?? undefined} />
        <CommunityPracticeNotice count={availableQuestions.filter(question => community.questionIds.has(question.id)).length} pending={community.pending} possible />
        {suspended && (
          <div className="sim-suspended-banner" role="status">
            <div>
              <b>Suspended block · {EXAM_SKINS[suspended.skin].label}</b>
              <span className="sub">
                {(() => { const c = blockCounts(suspended.poolIds, suspended.items); return `${c.answered}/${c.total} answered · ${c.marked} marked`; })()}
                {suspended.timeLimitSeconds ? ` · ${formatClock(suspended.timeLimitSeconds - suspended.elapsedMs / 1000)} left` : ""}
                {` · suspended ${new Date(suspended.suspendedAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`}
              </span>
            </div>
            <div className="row gap6">
              <GhostButton disabled={media.state.phase === "checking"} onClick={discardSuspended}>Discard</GhostButton>
              <GButton size="sm" variant="primary" disabled={media.state.phase !== "idle"} onClick={resumeSuspended}><Play size={ICON_SIZE.body} /> Resume</GButton>
            </div>
          </div>
        )}
      <div className="block-setup">
        <section className="block-source-summary" aria-label="Practice source">
          <span className="field-label">Your practice</span><h3>{sourceTitle}</h3>
          <p>{canStart ? `${Math.min(count, available)} ${Math.min(count, available) === 1 ? "question" : "questions"} in this block · ${available} ${available === 1 ? "matches" : "match"} your filters` : "Choose a source with ready questions to continue."}</p>
          <GhostButton onClick={() => setChoosingSources((value) => !value)} aria-expanded={choosingSources}>{choosingSources ? "Done choosing" : "Change sources"}</GhostButton>
        </section>
        {choosingSources && <div className="stack gap12">
          <label className="row gap8"><input type="checkbox" checked={wholeBank} onChange={(event) => { setWholeBank(event.target.checked); setSetIds([]); setQuestionIds(undefined); }} />Use the whole bank</label>
          <CourseBankBrowser selectedIds={setIds} onSelectionChange={(ids) => { setWholeBank(false); setSetIds(ids); setQuestionIds(undefined); }} />
        </div>}
        <div className="stack gap6"><span className="field-label">How do you want to practice?</span>
          <QuestionViewControls view={presentation.view} onChange={presentation.choose} notice={presentation.notice} mode={mode} onModeChange={setMode} />
        </div>
        <div className="stack gap6">
          <span className="field-label">Practice interface</span>
          <div className="sim-interface-grid" role="radiogroup" aria-label="Exam interface">
            {([["axom", "AXOM native", "Tutor tools, explanations, and study annotations."], ...Object.entries(EXAM_SKINS).map(([id, meta]) => [id, meta.label, meta.description])] as Array<[ExamInterface, string, string]>).map(([id, label, description]) => (
              <button type="button" key={id} role="radio" aria-checked={examInterface === id} className={`sim-interface-option skin-${id} ${examInterface === id ? "on" : ""}`} onClick={() => chooseInterface(id)}>
                <b>{label}</b><small>{description}</small>
              </button>
            ))}
          </div>
          <span className="sub">Presentation only — all interfaces use the same verified questions and saved session history.</span>
        </div>
        {examInterface !== "axom" && (
          <div className="stack gap6">
            <span className="field-label">Simulation preset</span>
            <div className="row" style={{ flexWrap: "wrap", gap: 6 }} role="group" aria-label="Block preset">
              {BLOCK_PRESETS.map((preset) => (
                <button type="button" key={preset.id} className={`filter-pill ${presetId === preset.id ? "on" : ""}`} aria-pressed={presetId === preset.id}
                  onClick={() => choosePreset(preset)} title={preset.note}>{preset.label}{preset.items ? ` · ${preset.items}` : ""}</button>
              ))}
            </div>
            <span className="sub">{BLOCK_PRESETS.find((preset) => preset.id === presetId)?.note}</span>
          </div>
        )}
        <div className="stack gap6"><span className="field-label">How many questions?</span>
          <div className="block-count-row" role="group" aria-label="Question count">
            {[10, 20, 40].map((value) => <button type="button" key={value} className={`filter-pill ${count === value ? "on" : ""}`} aria-pressed={count === value} onClick={() => setCount(value)}>{value}</button>)}
            {fullCount > 0 && ![10, 20, 40].includes(fullCount) && (
              <button type="button" className={`filter-pill ${count === fullCount ? "on" : ""}`} aria-pressed={count === fullCount} onClick={() => setCount(fullCount)}>
                {available > 1000 ? "Max" : "All"} {fullCount.toLocaleString()}
              </button>
            )}
            <label className="row gap6"><span className="sub">Custom</span><input className="field" aria-label="Custom question count" type="number" min="1" max="1000" value={count} onChange={(event) => setCount(Number(event.target.value))} /></label>
          </div>
        </div>
        <div className="stack gap6"><span className="field-label">Question pool</span>
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }} role="radiogroup" aria-label="Question pool"
            onKeyDown={(event) => {
              const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
              if (!direction && event.key !== "Home" && event.key !== "End") return;
              event.preventDefault();
              const choices = QUIZ_POOL_CHOICES.filter(([value]) => value === "all" || value === status || poolCounts[value] > 0);
              const current = choices.findIndex(([value]) => value === status);
              const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 : (current + direction + choices.length) % choices.length;
              setStatus(choices[next][0]);
              const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)');
              buttons[next]?.focus();
            }}>
            {QUIZ_POOL_CHOICES.map(([value, label]) => (
              <button type="button" key={value} role="radio" aria-checked={status === value} tabIndex={status === value ? 0 : -1} className={`filter-pill ${status === value ? "on" : ""}`}
                disabled={value !== "all" && value !== status && poolCounts[value] === 0} onClick={() => setStatus(value)}>
                {label} · {poolCounts[value].toLocaleString()}
              </button>
            ))}
          </div>
        </div>
        {subjectChoices.length > 0 && (
          <div className="stack gap6"><span className="field-label">Subjects and systems</span>
            <div className="row" style={{ flexWrap: "wrap", gap: 6 }} role="group" aria-label="Subjects and systems">
              {shownSubjects.map((subject) => (
                <button type="button" key={subject.name} className={`filter-pill ${picked(subject.name) ? "on" : ""}`} aria-pressed={picked(subject.name)}
                  onClick={() => setCategories((current) => current.some((value) => value.toLowerCase() === subject.name.toLowerCase())
                    ? current.filter((value) => value.toLowerCase() !== subject.name.toLowerCase())
                    : [...current, subject.name])}>
                  {subject.name} · {subject.count.toLocaleString()}
                </button>
              ))}
              {subjectChoices.length > shownSubjects.length && <GhostButton onClick={() => setShowAllSubjects(true)}>Show all {subjectChoices.length}</GhostButton>}
            </div>
            <span className="sub">{categories.length ? "Questions come from any picked subject." : "Every subject is included. Pick some to narrow the block."}</span>
          </div>
        )}
        <details className="block-advanced"><summary>Advanced: order, exam style and timing</summary><div className="stack gap12">
        <div className="grid grid-2">
          <SelectField label="Exam style" value={examType} onChange={(e) => setExamType(e.target.value as QuestionExamType | "")}>
            <option value="">Any</option>
            {EXAM_TYPES.map((t) => <option key={t} value={t}>{EXAM_TYPE_LABEL[t]}</option>)}
          </SelectField>
        </div>
        <label className="row" style={{ gap: 8, cursor: "pointer" }}>
          <input type="checkbox" checked={ordered} onChange={() => setOrdered((v) => !v)} />
          <span>Keep document order (instead of shuffling)</span>
        </label>
        {(mode === "exam" || examInterface !== "axom") && (
          <label className="row" style={{ gap: 8, cursor: "pointer" }}>
            <input type="checkbox" checked={timed} onChange={() => setTimed((v) => !v)} />
            <span>Timed · {minutesPerQ} min per question{examInterface !== "axom" && timed ? ` (${Math.round(count * minutesPerQ)} min block)` : ""}</span>
          </label>
        )}
        </div></details>
      </div>
    </Modal>;
  }

  if (stage === "sim" && simRun) {
    return (
      <ExamSimulator
        skin={simRun.skin}
        mode={mode}
        pool={simRun.pool}
        unreviewedCount={simRun.pool.filter(question => community.questionIds.has(question.id)).length}
        communityPending={community.pending}
        runId={simRun.runId}
        timeLimitSeconds={simRun.timeLimitSeconds}
        resume={simRun.resume}
        recoveryBlocked={workspaceChanged}
        onFinish={finishSimulation}
        onSuspend={suspendSimulation}
        onClose={onClose}
      />
    );
  }

  if (stage === "sim-review" && session?.simulation && session.simulation.skin in EXAM_SKINS) {
    return (
      <ExamSimulator
        skin={session.simulation.skin as ExamSkin}
        mode={session.mode}
        pool={pool}
        unreviewedCount={unreviewedInPool}
        communityPending={community.pending}
        review={{ answers: session.answers, startedAt: session.startedAt, elapsedSeconds: session.simulation.elapsedSeconds }}
        onFinish={() => undefined}
        onSuspend={() => undefined}
        onClose={() => setStage("results")}
      />
    );
  }

  if (stage === "results" && session) {
    if (reviewingAnswers) return <SessionReviewModal session={session} onClose={() => setReviewingAnswers(false)} onPractice={(ids) => {
      const retry = buildQuizPool(questions.filter((entry) => ids.includes(entry.id)), { count: ids.length, status: "all", ordered: true });
      if (!retry.length) return;
      setPool(retry);
      setMode("tutor");
      openBlock(startBlock({ ids: retry.map((entry) => entry.id), mode: "tutor", now: Date.now() }));
      setCertainties({});
      setChecked({});
      setErrorType("");
      setConfidence(undefined);
      setSession(null);
      setRunId(crypto.randomUUID());
      setStartedAt(new Date().toISOString());
      setReviewingAnswers(false);
      setStage("running");
    }} />;
    const missed = missedQuestionIds(session);
    const byId = new Map(questions.map((q) => [q.id, q]));
    const retakePool = buildQuizPool(
      questions.filter((question) => missed.includes(question.id)),
      { count: Math.max(1, missed.length), status: "all", ordered: true },
    );
    const reasonCounts = new Map<ReviewReason, number>();
    for (const candidate of review) for (const reason of candidate.reasons) reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    const reviewReasons = [...reasonCounts.entries()].filter(([reason]) => reason !== "unscored");
    const shaky = review
      .filter((candidate) => candidate.reasons.some((reason) => reason === "unsure-right" || reason === "slow-right"))
      .map((candidate) => candidate.questionId);
    return (
      <Modal title="Block results" onClose={onClose}
        footer={
          <>
            <GhostButton onClick={() => setReviewingAnswers(true)}>Review answers and Decode</GhostButton>
            {retakePool.length > 0 && (
              <GhostButton onClick={() => {
                setPool(retakePool);
                openBlock(startBlock({ ids: retakePool.map((item) => item.id), mode, now: Date.now() }));
                setCertainties({});
                setChecked({});
                setErrorType("");
                setConfidence(undefined);
                setSession(null);
                // A retake is its own run: its answers are new attempts.
                setRunId(crypto.randomUUID());
                setStartedAt(new Date().toISOString());
                setStage("running");
              }}>Retake {retakePool.length} missed</GhostButton>
            )}
            {session.simulation && session.simulation.skin in EXAM_SKINS && (
              <GhostButton onClick={() => setStage("sim-review")}>Review in the exam interface</GhostButton>
            )}
            {onReturnToCourse && <GhostButton onClick={onReturnToCourse}>Return to Course Tracker</GhostButton>}
            <GButton variant="primary" onClick={onClose}>Done</GButton>
          </>
        }>
        <CommunityPracticeNotice count={unreviewedInPool} pending={community.pending} />
        <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
          <Tag tone={accuracyTone(session.score?.pct ?? null)}>
            {session.score?.correct}/{session.score?.scored} correct ({session.score?.pct}%)
          </Tag>
          <Tag tone="neutral">{session.mode} mode</Tag>
          {session.simulation && <Tag tone="neutral">{EXAM_SKINS[session.simulation.skin as ExamSkin]?.label ?? "Simulation"}</Tag>}
          {session.simulation?.elapsedSeconds !== undefined
            ? <Tag tone="neutral">{formatClock(session.simulation.elapsedSeconds).replace(/^00:/, "")}{session.timeLimitSeconds ? ` of ${Math.round(session.timeLimitSeconds / 60)} min` : ""}</Tag>
            : session.timed && <Tag tone="neutral">{Math.round((Date.parse(session.endedAt!) - Date.parse(session.startedAt)) / 60000)} min</Tag>}
          {session.score && session.score.total > session.score.scored && (
            <span className="sub">{session.score.total - session.score.scored} unscored (answer mapping unavailable or changed during the block)</span>
          )}
        </div>
        <PacingPanel session={session} />
        <section className="quiz-results-next" aria-labelledby="quiz-results-next-heading">
          <div><b id="quiz-results-next-heading">What next?</b><span className="sub">Continue with the missed material without rebuilding the session.</span></div>
          {reviewReasons.length > 0 && (
            <div className="row gap6" style={{ flexWrap: "wrap" }} aria-label="Why these are worth another look">
              {reviewReasons.map(([reason, count]) => (
                <Tag key={reason} tone={reason === "sure-and-wrong" || reason === "repeat-miss" ? "red" : reason === "wrong" ? "orange" : "neutral"}>
                  {count} {REVIEW_REASON_LABEL[reason].toLowerCase()}
                </Tag>
              ))}
            </div>
          )}
          {shaky.length > 0 && !reviewSetCreated && (
            <label className="row" style={{ gap: 6, cursor: "pointer" }}>
              <input type="checkbox" checked={includeShaky} onChange={() => setIncludeShaky((value) => !value)} />
              <span className="sub">Also include {shaky.length} you got right but were unsure of or slow on</span>
            </label>
          )}
          {missed.length > 0 || (includeShaky && shaky.length > 0) ? <div className="row gap8" style={{ flexWrap: "wrap" }}>
            <GButton size="sm" onClick={() => createMissedReviewSet(includeShaky ? [...new Set([...missed, ...shaky])] : missed)} disabled={reviewSetCreated}><ListPlus size={ICON_SIZE.body} /> {reviewSetCreated ? "Review set created" : "Create set from missed"}</GButton>
            <GButton size="sm" onClick={() => addMissedTopicsToTracker(missed)} disabled={trackerReviewAdded}><BookOpenCheck size={ICON_SIZE.body} /> {trackerReviewAdded ? "Topics added to Tracker" : "Add weak topics to Tracker"}</GButton>
          </div> : <span className="sub">You cleared this block. Close results or start another filtered block when ready.</span>}
        </section>
        {missed.length > 0 && (
          <div className="stack gap6">
            <span className="field-label">Missed — review and repair</span>
            {missed.map((id) => {
              const q = byId.get(id);
              if (!q) return null;
              const a = session.answers.find((x) => x.questionId === id);
              return (
                <div key={id} className="import-draft">
                  <div className="stack" style={{ gap: 4 }}>
                    <span style={{ fontWeight: 600 }}>{q.stem}</span>
                    <span className="sub">You picked {a?.answerKey ?? "nothing"} · correct {trustedCorrectKey(q) ?? "unresolved"}</span>
                    {/* Import owns cleanup; display must preserve legitimate user edits. */}
                    {q.explanation && <span className="sub">{q.explanation.trim()}</span>}
                    <div className="row">
                      <GhostButton onClick={() => makeRepairCard(q)}><WandSparkles size={ICON_SIZE.body} /> Repair card</GhostButton>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {missed.length === 0 && <div className="sub">Nothing missed in this block. The pool filters decide what comes next.</div>}
      </Modal>
    );
  }

  if (stage === "running" && ((restorePending && restored) || (retakePending && requestedRetakeIds.length))) {
    const pendingIds = restorePending && restored ? restored.poolIds : requestedRetakeIds;
    const claims = questionClaims(questions);
    const missing = pendingIds.filter((id) => !claims.has(id)).length;
    const duplicate = pendingIds.filter((id) => (claims.get(id)?.length ?? 0) > 1).length;
    const needsReview = pendingIds.filter((id) => {
      const candidates = claims.get(id);
      return candidates?.length === 1 && questionPracticeReadiness(candidates[0]) !== "ready";
    }).length;
    const available = pendingIds.length - missing - duplicate - needsReview;
    const savedSession = Boolean(restorePending && restored);
    return (
      <Modal title={savedSession ? "Recover your saved question block" : "Prepare your requested questions"} onClose={onClose}
        footer={<GButton variant="primary" onClick={onClose}>Return to Question Bank</GButton>}>
        <div className="stack gap12" role="status" aria-live="polite">
          <b>{available} of {pendingIds.length} questions are ready on this device</b>
          <p>
            {missing > 0 ? `${missing} question record${missing === 1 ? " is" : "s are"} not available locally. ` : ""}
            {duplicate > 0 ? `${duplicate} question ID${duplicate === 1 ? " is" : "s are"} claimed by multiple records. ` : ""}
            {needsReview > 0 ? `${needsReview} question${needsReview === 1 ? " needs" : "s need"} answer or source review. ` : ""}
            Restore missing collections or resolve uncertain mappings to practice this exact selection.
          </p>
          <p className="sub">
            {savedSession
              ? "Your original question order, selected answers, flags and session snapshot have not been changed or scored."
              : "AXOM will not omit requested questions or start a partial retake. No answers have been scored."}
            {" "}Practice will resume automatically once every question is ready.
          </p>
        </div>
      </Modal>
    );
  }

  // No answer controls are mounted until the original question images have
  // been decoded/read back. Missing figures cannot silently become a scored
  // medical question, including after reload or an exact missed-question retake.
  if (stage === "running" && !mediaReady) {
    const currentGate = media.state.phase === "idle"
      ? { phase: "checking" as const, progress: {
        total: mediaSignature.split("|").length, checked: 0, available: 0, blocked: 0,
      } }
      : media.state;
    return <Modal title="Verify essential clinical figures" className="qb-media-recovery-modal" onClose={onClose}
      footer={<GhostButton onClick={onClose}>Return to Question Bank</GhostButton>}>
      <ExamRunnerMediaNotice state={currentGate} onRetry={() => media.verify(pool, () => undefined)} />
    </Modal>;
  }

  if (!question) return null;
  const item = itemState(block, question.id);
  const correctKey = trustedCorrectKey(question);
  // The question's source and the other questions imported from it, for what the source teaches (lib/decode).
  const sourceDocument = question.sourceDocumentId ? (s.documents ?? []).find((entry) => entry.id === question.sourceDocumentId) : undefined;
  const sourceSiblings = sourceDocument ? questions.filter((entry) => entry.sourceDocumentId === sourceDocument.id) : undefined;
  const isCorrect = revealed && correctKey && picked === correctKey;
  const annotations = localAnnotations;
  const stemAnnotations = annotations.filter((annotation) => annotation.target === "stem");
  const explanationAnnotations = annotations.filter((annotation) => annotation.target === "explanation");
  /** Images that are part of the question itself, shown with the stem. */
  const exhibits = (question.attachments ?? []).filter((attachment) => attachment.role === "exhibit");

  function saveAnnotation(
    selection = annotationSelection,
    tone: QuestionAnnotationTone = annotationTool?.kind === "highlight" ? annotationTool.tone : "yellow",
  ) {
    if (!workspaceIsCurrent() || !selection) return;
    const sourceText = selection.target === "stem" ? question.stem
      : selection.target === "option" ? question.options.find((option) => option.key === selection.optionKey)?.text ?? ""
      : question.explanation ?? "";
    const now = new Date().toISOString();
    const result = createTextAnnotationWithIntegrity({
      id: `annotation-${crypto.randomUUID()}`,
      target: selection.target,
      optionKey: selection.optionKey,
      sourceText,
      startOffset: selection.range.startOffset,
      endOffset: selection.range.endOffset,
      tone,
      now,
      existingAnnotations: localAnnotationsRef.current,
    });
    if (result.status !== "created") {
      setAnnotationStatus(result.status === "overlap" ? result.reason : undefined);
      return;
    }
    const next = result.annotations;
    localAnnotationsRef.current = next;
    setLocalAnnotations(next);
    setPool((current) => current.map((item) => item.id === question.id ? { ...item, annotations: next } : item));
    s.updateQuestion(question.id, { annotations: next });
    setAnnotationSelection(null);
    setAnnotationStatus("Highlight saved.");
    window.getSelection()?.removeAllRanges();
  }

  function handleAnnotationSelection(target: QuestionAnnotationTarget, range: QuestionTextSelection | null, optionKey?: string) {
    // A text drag ends with a click on the answer button in some browsers.
    if (target === "option" && range && optionKey) suppressOptionPickRef.current = optionKey;
    const selection = range ? { target, optionKey, range } : null;
    setAnnotationSelection(selection);
    if (selection && annotationTool?.kind === "highlight") {
      saveAnnotation(selection, annotationTool.tone);
      dismissTip();
    }
  }

  function clearAnnotations() {
    if (!workspaceIsCurrent()) return;
    if (!annotations.length) return;
    if (annotations.length > 1 && !confirm(`Clear all ${annotations.length} highlights from this question?`)) return;
    localAnnotationsRef.current = [];
    setLocalAnnotations([]);
    setPool((current) => current.map((item) => item.id === question.id ? { ...item, annotations: [] } : item));
    s.updateQuestion(question.id, { annotations: [] });
    setAnnotationSelection(null);
    setAnnotationStatus("All highlights cleared.");
  }

  function deleteAnnotation(annotationId: string) {
    if (!workspaceIsCurrent()) return;
    const next = removeTextAnnotationById(localAnnotationsRef.current, annotationId);
    if (next.length === localAnnotationsRef.current.length) return;
    localAnnotationsRef.current = next;
    setLocalAnnotations(next);
    setPool((current) => current.map((item) => item.id === question.id ? { ...item, annotations: next } : item));
    s.updateQuestion(question.id, { annotations: next });
    setAnnotationStatus("One highlight erased.");
    dismissTip();
  }

  return (
    <Modal
      title={`${mode === "exam" ? "Exam" : "Tutor"} · ${index + 1} of ${pool.length}`}
      className="quiz-player-modal"
      bodyClassName="quiz-player-body"
      onClose={leaveBlock}
      footer={
        mode === "tutor"
          ? (
            <>
              <GhostButton disabled={finalizing} onClick={leaveBlock}><X size={ICON_SIZE.body} /> {finalizing ? "Saving…" : finalizeError ? "Retry save & exit" : "Exit block"}</GhostButton>
              <GhostButton disabled={finalizing || index === 0} onClick={goPrevious}><ChevronLeft size={ICON_SIZE.body} /> Previous</GhostButton>
              <GhostButton disabled={finalizing} onClick={toggleFlag} aria-label="Flag question" aria-pressed={item.marked}>
                <Flag size={ICON_SIZE.body} /> {item.marked ? "Flagged" : "Mark review"}
              </GhostButton>
              {!revealed
                ? <GButton variant="primary" disabled={finalizing || !picked} onClick={submitTutor}>Check answer</GButton>
                : <GButton variant="primary" disabled={finalizing} onClick={nextQuestion}>{finalizing ? "Saving…" : index + 1 >= pool.length ? (finalizeError ? "Retry finish" : "Finish block") : "Next question"}</GButton>}
            </>
          )
          : (
            <>
              <GhostButton disabled={finalizing} onClick={leaveBlock}><X size={ICON_SIZE.body} /> {finalizing ? "Saving…" : finalizeError ? "Retry save & exit" : "Exit block"}</GhostButton>
              <GhostButton disabled={finalizing || index === 0} onClick={goPrevious}><ChevronLeft size={ICON_SIZE.body} /> Previous</GhostButton>
              <GhostButton disabled={finalizing} onClick={toggleFlag} aria-label="Flag question" aria-pressed={item.marked}>
                <Flag size={ICON_SIZE.body} /> {item.marked ? "Flagged" : "Mark review"}
              </GhostButton>
              <GhostButton disabled={finalizing} onClick={finishBlock}>{finalizing ? "Saving…" : finalizeError ? "Retry end block" : "End block"}</GhostButton>
              <GButton variant="primary" disabled={finalizing || !picked} onClick={submitExamAndNext}>
                {finalizing ? "Saving…" : index + 1 >= pool.length ? (finalizeError ? "Retry submit & finish" : "Submit & finish") : "Submit & next"}
              </GButton>
            </>
          )
      }
    >
      {finalizeError && <div className={`form-warning ${finalizePending ? "" : "danger "}quiz-save-state`} role="alert">
        <b>{finalizePending ? "Not saved yet." : "Final save not confirmed."}</b> {finalizeError}{" "}
        <GButton size="sm" onClick={retryFinalSave}>Not saved yet · Retry</GButton>
      </div>}
      {lateSaved && <div className="form-warning quiz-save-state" role="status"><b>Saved.</b> This block is stored on this device now.</div>}
      {leavePrompt && <Modal title="Not saved yet" className="quiz-leave-prompt" onClose={keepStudying} footer={<>
        <GhostButton onClick={downloadWorkCopy}><Download size={ICON_SIZE.body} /> Download a copy</GhostButton>
        <GhostButton onClick={exitAnyway}>Exit anyway</GhostButton>
        <GButton variant="primary" onClick={keepStudying}>Keep studying</GButton>
      </>}>
        <p>AXOM could not confirm that this block is saved on this device yet. {leavePrompt.recoverable
          ? "Your answers are still open here and in this device's recovery copy, so you can resume the block after a reload."
          : "Your answers are open in this window only. Download a copy before you leave."}</p>
        {leavePrompt.copyNote && <p role="status">{leavePrompt.copyNote}</p>}
      </Modal>}
      <CommunityPracticeNotice count={unreviewedInPool} pending={community.pending} />
      <div className="quiz-progress" aria-hidden="true">
        <span className="quiz-progress-fill" style={{ width: `${Math.round(((index + (revealed ? 1 : 0)) / pool.length) * 100)}%` }} />
      </div>
      <QuestionViewControls view={presentation.view} onChange={presentation.choose} notice={presentation.notice} mode={mode} />
      <main className={`tutor-workspace-shell ${activePanel ? "panel-open" : ""}`} aria-label="Tutor question workspace">
      <section className="tutor-question-region" aria-labelledby="tutor-question-heading"
        data-study-question data-question-id={question.id}>
      <h2 id="tutor-question-heading" className="sr-only">Question {index + 1} of {pool.length}</h2>
      <div className="tutor-question-meta">
        {timed && timeLeft !== undefined && (
          <Tag tone={timeLeft < 60 ? "red" : "neutral"}>{Math.floor(timeLeft / 60)}:{String(timeLeft % 60).padStart(2, "0")} left</Tag>
        )}
        {question.category && <Tag tone="neutral">{question.category}</Tag>}
        {question.examType && <Tag tone="neutral">{EXAM_TYPE_LABEL[question.examType]}</Tag>}
        {item.struck.length > 0 && !revealed && (
          <GhostButton disabled={finalizing} className="quiz-tool" onClick={() => item.struck.forEach((key) => act({ type: "strike", key }))} aria-label="Reset eliminations">
            <RotateCcw size={ICON_SIZE.microInline} /> Reset eliminations
          </GhostButton>
        )}
      </div>

      <QuestionSourceIdentity question={question} />
      <div className="quiz-reading" style={{ "--quiz-reading-scale": readingScale } as CSSProperties}>
        <QuestionViewFrame view={presentation.view}>
        <div aria-label={question.content ? "Question stem" : undefined} tabIndex={question.content ? -1 : undefined}
          ref={question.content ? stemRef : undefined} data-study-part="stem">
        <QuestionContent question={question} part="stem" mode={revealed ? "answered" : "question"}
          annotations={stemAnnotations} onSelection={(range) => handleAnnotationSelection("stem", range)}
          onDeleteAnnotation={deleteAnnotation} eraseMode={annotationTool?.kind === "eraser"} fallback={
          <AnnotatedQuestionText
          text={question.stem}
          annotations={stemAnnotations}
          className="question-stem"
          label="Question stem"
          onDelete={deleteAnnotation}
          eraseMode={annotationTool?.kind === "eraser"}
          focusRef={stemRef}
          onSelection={(range) => handleAnnotationSelection("stem", range)}
        />} annotate={{
          annotations: stemAnnotations,
          onSelection: (range) => handleAnnotationSelection("stem", range),
          onDelete: deleteAnnotation,
          eraseMode: annotationTool?.kind === "eraser",
        }} />
        </div>
        <QuestionSupportingContent question={question} mode="question" />
        {!question.content && <QuestionExhibits attachments={exhibits} />}

        <div className="tutor-answer-options">
          {question.options.map((opt) => {
            const isPicked = picked === opt.key;
            const showCorrect = revealed && correctKey === opt.key;
            const showWrong = revealed && isPicked && Boolean(correctKey) && correctKey !== opt.key;
            const isStruck = item.struck.includes(opt.key);
            const optionAnnotations = annotations.filter((annotation) => annotation.target === "option" && annotation.optionKey === opt.key);
            return (
              <div key={opt.key} data-study-part="choice" data-choice-key={opt.key}
                className={`option-row ${isPicked ? "picked" : ""} ${showCorrect ? "correct" : ""} ${showWrong ? "wrong" : ""} ${isStruck ? "struck" : ""}`}>
                <button type="button" className="option-pick"
                  aria-label={`${opt.key}. ${opt.text}`}
                  aria-pressed={isPicked}
                  disabled={finalizing || revealed}
                  onPointerDownCapture={() => { suppressOptionPickRef.current = null; }}
                  onClickCapture={(event) => {
                    if (annotationTool?.kind === "eraser" && (event.target as Element).closest("mark[data-annotation-id]")) event.preventDefault();
                  }}
                  onClick={(event) => {
                    const suppress = event.defaultPrevented || window.getSelection()?.isCollapsed === false
                      || (event.detail !== 0 && suppressOptionPickRef.current === opt.key);
                    suppressOptionPickRef.current = null;
                    if (!suppress) act({ type: "pick", key: opt.key });
                  }}>
                  <span className="mono option-key">{opt.key}</span>
                  <span className="option-text"><QuestionContent question={question} part="choice" choice={opt.key} mode={revealed ? "answered" : "question"}
                    annotations={optionAnnotations} onSelection={(range) => handleAnnotationSelection("option", range, opt.key)}
                    onDeleteAnnotation={deleteAnnotation} eraseMode={annotationTool?.kind === "eraser"} fallback={
                    <AnnotatedQuestionText text={opt.text} annotations={optionAnnotations} inline label={`Choice ${opt.key} text`}
                      onSelection={(range) => handleAnnotationSelection("option", range, opt.key)}
                      onDelete={deleteAnnotation} eraseMode={annotationTool?.kind === "eraser"} />
                  } /></span>
                </button>
                {/* Once revealed: a tick on the right answer, a cross on a wrong pick. Never a tick on the pick itself. */}
                {showCorrect ? <span className="option-result ok" role="img" aria-label="Correct answer"><Check size={ICON_SIZE.emphasis} /></span>
                  : showWrong ? <span className="option-result bad" role="img" aria-label="Your answer (incorrect)"><X size={ICON_SIZE.emphasis} /></span>
                  : (
                    <button type="button" className="option-strike"
                      aria-label={`${isStruck ? "Restore" : "Eliminate"} option ${opt.key}`}
                      aria-pressed={isStruck}
                      disabled={finalizing || revealed}
                      onClick={() => act({ type: "strike", key: opt.key })}>
                      <Minus size={ICON_SIZE.body} />
                    </button>
                  )}
              </div>
            );
          })}
        </div>

        </QuestionViewFrame>
        {!(mode === "tutor" && revealed) && (
          <div className="quiz-certainty" role="group" aria-label="How sure are you?">
            <span className="field-label">How sure are you? Optional (press 1–3)</span>
            <div className="row gap6">
              {CERTAINTY_LEVELS.map((level) => (
                <button type="button" key={level} className={`filter-pill ${certainty === level ? "on" : ""}`}
                  aria-pressed={certainty === level}
                  disabled={finalizing}
                  onClick={() => chooseCertainty(level)}>
                  {ANSWER_CERTAINTY_LABEL[level]}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {mode === "tutor" && revealed && (
        <>
          <QuizFeedback
            question={question}
            pickedKey={picked}
            onRepairCard={!isCorrect ? () => makeRepairCard(question) : undefined}
            onAddReview={() => { if (workspaceIsCurrent()) s.updateQuestion(question.id, { marked: true }); }}
            onMarkExplanationWrong={() => flagExtractionIssue("explanation")}
            onMarkAnswerWrong={() => flagExtractionIssue("answer")}
            onEditMapping={() => setEditingMapping((value) => !value)}
            explanationContent={question.explanation ? (<QuestionContent question={question} part="explanation" mode="answered"
              annotations={explanationAnnotations} onSelection={(range) => handleAnnotationSelection("explanation", range)}
              onDeleteAnnotation={deleteAnnotation} eraseMode={annotationTool?.kind === "eraser"} fallback={
              <AnnotatedQuestionText
                text={question.explanation.trim()}
                annotations={explanationAnnotations}
                className="question-explanation-text"
                label="Question explanation"
                onDelete={deleteAnnotation}
                eraseMode={annotationTool?.kind === "eraser"}
                inline
                onSelection={(range) => handleAnnotationSelection("explanation", range)}
              />
            } />) : undefined}
          />
          <QuestionSupportingContent question={question} mode="answered" />
          {editingMapping && (
            <SelectField label="Repair correct-answer mapping" value={question.correctKey ?? ""}
              onChange={(event) => {
                if (!workspaceIsCurrent()) return;
                s.updateQuestion(question.id, {
                  correctKey: event.target.value || undefined,
                  needsReview: !event.target.value,
                  extraction: question.extraction ? {
                    ...question.extraction,
                    reviewed: Boolean(event.target.value),
                    reviewedAt: event.target.value ? new Date().toISOString() : undefined,
                    answerDetectionConfidence: event.target.value ? 1 : 0,
                  } : undefined,
                });
                setEditingMapping(false);
              }}>
              <option value="">No reliable answer</option>
              {question.options.map((option) => <option key={option.key} value={option.key}>{option.key}. {option.text}</option>)}
            </SelectField>
          )}
          <SourceTeaching
            key={question.id}
            compact
            question={question}
            document={sourceDocument}
            siblings={sourceSiblings}
            provider={provider}
            onChange={(analyses) => {
              if (!workspaceIsCurrent()) return;
              setPool((current) => current.map((item) => item.id === question.id ? { ...item, analyses } : item));
              s.updateQuestion(question.id, { analyses });
            }}
          />
          {!isCorrect && correctKey && (
            <>
              <SelectField label="Why did this go wrong?" value={errorType}
                onChange={(e) => classifyTutorAttempt({ errorType: e.target.value as QuestionErrorType | "" })}>
                <option value="">Pick an error type (recommended)</option>
                {ERROR_TYPES.map((t) => <option key={t} value={t}>{ERROR_TYPE_LABEL[t]}</option>)}
              </SelectField>
              <div className="stack gap6">
                <span className="field-label">Confidence in this material now (press 1–5)</span>
                <div className="row" role="group" aria-label="Confidence in this material">
                  {([1, 2, 3, 4, 5] as const).map((n) => (
                    <button type="button" key={n} className={`filter-pill ${confidence === n ? "on" : ""}`}
                      aria-label={`Confidence ${n} of 5`} aria-pressed={confidence === n}
                      onClick={() => classifyTutorAttempt({ confidence: n })}>{n}</button>
                  ))}
                </div>
              </div>
            </>
          )}
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            {provider && (
              <>
                <GhostButton disabled={aiBusy} onClick={() => runAi("simple")}><Sparkles size={ICON_SIZE.body} /> Explain simply</GhostButton>
                {!isCorrect && picked && <GhostButton disabled={aiBusy} onClick={() => runAi("why-wrong")}><Sparkles size={ICON_SIZE.body} /> Why was I wrong?</GhostButton>}
                <GhostButton disabled={aiBusy} onClick={() => runAi("hook")}><Sparkles size={ICON_SIZE.body} /> Memory hook</GhostButton>
              </>
            )}
          </div>
          {aiBusy && <div className="sub">Thinking locally…</div>}
          {aiText && (
            <div className="question-explanation">
              <b>{provider?.info.label}:</b> {aiText}
            </div>
          )}
          <QuestionAttachmentsPanel
            questionId={question.id}
            attachments={(question.attachments ?? []).filter((attachment) => !attachment.role)}
            onChange={(noteImages) => {
              if (!workspaceIsCurrent()) return;
              // The question's own exhibits stay with the stem; this panel manages note images only.
              const next = [...(question.attachments ?? []).filter((attachment) => attachment.role), ...noteImages];
              const value = next.length ? next : undefined;
              setPool((current) => current.map((item) => item.id === question.id ? { ...item, attachments: value } : item));
              s.updateQuestion(question.id, { attachments: value });
            }}
          />
        </>
      )}
      </section>
      <TutorUtilityDock
        activePanel={activePanel}
        setActivePanel={(panel) => {
          setActivePanel(panel);
          if (panel && panel !== "help") dismissTip();
        }}
        annotationTool={annotationTool}
        setAnnotationTool={(tool) => {
          setAnnotationTool(tool);
          if (tool) dismissTip();
          setAnnotationStatus(tool?.kind === "highlight" ? `${tool.tone} highlight mode active.` : tool?.kind === "eraser" ? "Eraser mode active." : "Annotation tool off.");
        }}
        annotationStatus={annotationStatus}
        hasAnnotations={annotations.length > 0}
        onClearAnnotations={clearAnnotations}
        questionId={question.id}
        note={question.notes}
        onSaveNote={(notesValue) => {
          if (!workspaceIsCurrent()) return;
          const trimmed = notesValue.trim() || undefined;
          setPool((current) => current.map((item) => item.id === question.id ? { ...item, notes: trimmed } : item));
          s.updateQuestion(question.id, { notes: trimmed });
        }}
        calculator={calculatorValue}
        onCalculatorChange={setCalculatorValue}
        readingScale={readingScale}
        readingScaleMin={READING_SCALE_MIN}
        readingScaleMax={READING_SCALE_MAX}
        onReadingScale={adjustReadingScale}
        onResetReadingScale={resetReadingScale}
        tipVisible={tipVisible}
        onDismissTip={dismissTip}
        onResetTips={resetTips}
      />
      </main>
    </Modal>
  );
}

/** Per-question pacing from the seconds recorded while answering. */
function PacingPanel({ session }: { session: QuizSession }) {
  const summary = summarizePacing(session);
  if (!summary) return null;
  const max = Math.max(summary.targetSeconds, ...summary.questions.map((question) => question.seconds));
  return (
    <section className="quiz-pacing" aria-labelledby="quiz-pacing-heading">
      <div className="quiz-pacing-head">
        <b id="quiz-pacing-heading"><Timer size={ICON_SIZE.body} aria-hidden="true" /> Pacing</b>
        <span className="sub">{pacingInsight(summary)}</span>
      </div>
      <div className="quiz-pacing-stats">
        <span><b>{formatSeconds(summary.averageSeconds)}</b><small>average</small></span>
        <span><b>{formatSeconds(summary.medianSeconds)}</b><small>median</small></span>
        <span><b>{summary.overTarget}/{summary.measured}</b><small>over {formatSeconds(summary.targetSeconds)}{summary.timed ? "" : " (typical exam pace)"}</small></span>
        <span><b>{summary.slowest.map((question) => `Q${question.position}`).join(", ")}</b><small>slowest</small></span>
      </div>
      <div className="quiz-pacing-strip" role="img" aria-label={`Seconds per question: ${summary.questions.map((question) => `Q${question.position} ${question.seconds}s`).join(", ")}`}>
        <i className="quiz-pacing-target" style={{ bottom: `${(summary.targetSeconds / max) * 100}%` }} />
        {summary.questions.map((question) => (
          <span
            key={question.questionId}
            className={`${question.overTarget ? "over" : ""} ${question.correct === false ? "wrong" : question.correct ? "right" : ""}`}
            style={{ height: `${Math.max(4, (question.seconds / max) * 100)}%` }}
            title={`Q${question.position}: ${formatSeconds(question.seconds)}${question.correct === undefined ? "" : question.correct ? " · correct" : " · missed"}`}
          />
        ))}
      </div>
    </section>
  );
}
