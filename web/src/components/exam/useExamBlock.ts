// ===========================================================================
// One exam block, running. The React side of lib/exam/engine: it owns the
// block (through the reducer), the wall clock, the store writes (flags and
// highlights live on the question) and the keys every interface shares. Each
// interface (UWorld / NBME in ExamSimulator, Examplify in ExamplifyExam) is a
// renderer over what this returns, so none of them can record an answer, a
// flag or a second differently from the others.
// ===========================================================================
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import type { QuestionRecord } from "../../lib/questions";
import { questionMappingStatus } from "../../lib/questions";
import type { QuizAnswer } from "../../lib/quiz";
import { useStore } from "../../lib/store";
import { readExamSimPrefs, writeExamSimPrefs, type ExamSimPrefs, type ExamSkin, type ReviewFilter, type SuspendedBlock } from "../../lib/examSim";
import {
  blockAnswers, countBlock, elapsedSeconds as blockElapsedSeconds, examReducer, itemSeconds, itemState, navigatorEntries, resumeBlock,
  reviewBlock, shownResult, startBlock, suspendBlock, type BlockCounts, type ExamBlock, type ItemResult, type ItemState, type NavigatorEntry,
} from "../../lib/exam/engine";
import { EXAM_PROFILES, matchesAnyChord, type ExamProfile } from "../../lib/exam/profiles";
import { createTextAnnotationWithIntegrity, removeTextAnnotationById, type QuestionTextAnnotation } from "../../lib/questionAnnotations";
import { getQuestionAttachmentScope, isQuestionAttachmentScopeCurrent, subscribeQuestionAttachmentScope } from "../../lib/questionAttachmentScope";
import { getWorkspaceReplacementVersion, subscribeWorkspaceHydrationReceipt } from "../../lib/workspaceHydrationReceipt";
import { quizRecoveryOwner } from "../../lib/quizRecovery";

/** The key AXOM trusts for scoring: only a question whose answer mapping is confirmed has one. */
export function trustedKey(question: QuestionRecord | undefined): string | undefined {
  return question && questionMappingStatus(question) === "ready" ? question.correctKey : undefined;
}

export interface FinishedBlock {
  answers: readonly QuizAnswer[];
  startedAt: string;
  elapsedSeconds?: number;
}

export interface ExamBlockOptions {
  skin: ExamSkin;
  mode: "exam" | "tutor";
  pool: QuestionRecord[];
  /** Stable id shared by suspend recovery, attempts and the final session. */
  runId?: string;
  timeLimitSeconds?: number;
  resume?: SuspendedBlock;
  /** A finished block to read through: nothing can change and every result is shown. */
  review?: FinishedBlock;
  /** Keep the mounted engine for explicit recovery after its owner changes. */
  recoveryBlocked?: boolean;
  onFinish: (
    answers: QuizAnswer[],
    meta: { startedAt: string; endedAt: string; elapsedSeconds: number },
    recovery: SuspendedBlock,
  ) => void | Promise<void>;
  onSuspend: (block: SuspendedBlock) => void;
}

export type ExamFinishStatus = "idle" | "saving" | "error" | "complete";

export type AnnotationTool = "highlight" | "erase" | null;

export interface ExamBlockApi {
  recoveryBlocked: boolean;
  retainedRecovery: () => { snapshot: SuspendedBlock; questions: QuestionRecord[] };
  profile: ExamProfile;
  block: ExamBlock;
  pool: QuestionRecord[];
  /** True while a finished block is being read through. */
  reviewing: boolean;
  question: QuestionRecord | undefined;
  index: number;
  item: ItemState;
  counts: BlockCounts;
  entries: NavigatorEntry[];
  /** The trusted key of the item on screen, and whether its result may be shown. */
  correctKey: string | undefined;
  revealed: boolean;
  result: ItemResult | undefined;
  /** Whole seconds spent on the item on screen. */
  seconds: number;
  elapsedSeconds: number;
  /** Seconds left in a timed block; undefined when untimed. */
  remaining: number | undefined;
  lowTime: boolean;
  /** The five-minute warning is showing. */
  alarm: boolean;
  dismissAlarm: () => void;

  go: (index: number) => void;
  next: () => void;
  previous: () => void;
  pick: (key: string) => void;
  strike: (key: string) => void;
  mark: () => void;
  reveal: () => void;
  setNotes: (text: string) => void;

  /** How ending is going: nothing, the confirmation, or the item review screen with a filter. */
  confirmEnd: boolean;
  setConfirmEnd: (open: boolean) => void;
  itemReview: ReviewFilter | null;
  setItemReview: (filter: ReviewFilter | null) => void;
  requestEnd: () => void;
  finish: () => Promise<void>;
  suspend: () => void;
  /** Final answers are immutable from the first save attempt onward. */
  finishLocked: boolean;
  finishStatus: ExamFinishStatus;
  finishError: string | undefined;

  prefs: ExamSimPrefs;
  setPrefs: (patch: Partial<ExamSimPrefs>) => void;
  tool: AnnotationTool;
  setTool: (tool: AnnotationTool | ((current: AnnotationTool) => AnnotationTool)) => void;
  allAnnotations: QuestionTextAnnotation[];
  annotations: QuestionTextAnnotation[];
  optionAnnotations: (key: string) => QuestionTextAnnotation[];
  onSelection: (range: { startOffset: number; endOffset: number } | null) => void;
  onOptionSelection: (key: string, range: { startOffset: number; endOffset: number } | null) => void;
  onDeleteAnnotation: (annotationId: string) => void;
  clearAnnotations: () => void;
  suppressOptionPick: (key: string, target: EventTarget | null) => boolean;

  /** Keys every interface shares (move, flag, choose, strike, tutor submit). True when the key was used. */
  handleKey: (event: KeyboardEvent) => boolean;
  rootRef: RefObject<HTMLDivElement>;
  stemRef: RefObject<HTMLDivElement>;
}

export function useExamBlock({ skin, mode, pool, runId, timeLimitSeconds, resume, review, recoveryBlocked = false, onFinish, onSuspend }: ExamBlockOptions): ExamBlockApi {
  const scope = useSyncExternalStore(subscribeQuestionAttachmentScope, getQuestionAttachmentScope);
  const replacementVersion = useSyncExternalStore(subscribeWorkspaceHydrationReceipt, getWorkspaceReplacementVersion);
  const profileUserId = useStore(s => s.profile.userId);
  const context = useRef({ scope, replacementVersion, profileUserId, owner: quizRecoveryOwner(profileUserId) });
  const originalPool = useRef(pool);
  const blockedAt = useRef<number>();
  if (recoveryBlocked || scope !== context.current.scope || replacementVersion !== context.current.replacementVersion
    || (context.current.scope.accountId === undefined && profileUserId !== context.current.profileUserId)) {
    blockedAt.current ??= Date.now();
  }
  const blocked = blockedAt.current !== undefined;
  const ownsWorkspace = useCallback(() => blockedAt.current === undefined && !recoveryBlocked
    && isQuestionAttachmentScopeCurrent(context.current.scope)
    && getWorkspaceReplacementVersion() === context.current.replacementVersion
    && (context.current.scope.accountId !== undefined || useStore.getState().profile.userId === context.current.profileUserId), [recoveryBlocked]);
  if (blocked) pool = originalPool.current;
  const profile = EXAM_PROFILES[skin];
  const updateQuestion = useStore((s) => s.updateQuestion);
  const ids = useMemo(() => pool.map((question) => question.id), [pool]);
  const byId = useMemo(() => new Map(pool.map((question) => [question.id, question])), [pool]);
  const correctKeyFor = useCallback((id: string) => trustedKey(byId.get(id)), [byId]);

  const [block, dispatch] = useReducer(examReducer, undefined, () => {
    if (review) return reviewBlock({ ids, answers: review.answers, mode, startedAt: review.startedAt, elapsedSeconds: review.elapsedSeconds });
    return resume ? resumeBlock(resume, ids, Date.now()) : startBlock({ ids, mode, now: Date.now() });
  });
  const [now, setNow] = useState(() => Date.now());
  const [prefs, setPrefsState] = useState<ExamSimPrefs>(() => readExamSimPrefs());
  const [tool, setTool] = useState<AnnotationTool>(profile.highlighter === "always" ? "highlight" : null);
  const [confirmEnd, setConfirmEndState] = useState(false);
  const [itemReview, setItemReviewState] = useState<ReviewFilter | null>(null);
  const [alarm, setAlarm] = useState(false);
  const [finishStatus, setFinishStatus] = useState<ExamFinishStatus>("idle");
  const [finishError, setFinishError] = useState<string>();
  const [annotationsById, setAnnotationsById] = useState<Record<string, QuestionTextAnnotation[]>>(() => Object.fromEntries(pool.map((q) => [q.id, q.annotations ?? []])));
  const alerted = useRef(false);
  const finished = useRef(false);
  const finishing = useRef(false);
  const finishPayload = useRef<{
    answers: QuizAnswer[];
    meta: { startedAt: string; endedAt: string; elapsedSeconds: number };
    recovery: SuspendedBlock;
  }>();
  const mounted = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const stemRef = useRef<HTMLDivElement | null>(null);
  const optionSelectionGuard = useRef<string | null>(null);

  const reviewing = block.phase === "review";
  const index = block.index;
  const question = pool[index];
  const item = itemState(block, question?.id);
  const counts = countBlock(block);
  const entries = useMemo(() => navigatorEntries(block, correctKeyFor), [block, correctKeyFor]);
  const correctKey = trustedKey(question);
  const result = question ? shownResult(block, question.id, correctKey) : undefined;
  const revealed = result !== undefined;
  const effectiveNow = blockedAt.current ?? now;
  const elapsed = blockElapsedSeconds(block, effectiveNow);
  const remaining = timeLimitSeconds !== undefined && !reviewing ? Math.max(0, timeLimitSeconds - elapsed) : undefined;
  const lowTime = remaining !== undefined && remaining <= 300;
  const finishLocked = blocked || (!reviewing && (remaining === 0 || finishStatus !== "idle" || finished.current));
  const interactionLocked = useCallback(() => (
    !ownsWorkspace() || finished.current || finishing.current || finishPayload.current !== undefined || remaining === 0
  ), [ownsWorkspace, remaining]);

  const setPrefs = useCallback((patch: Partial<ExamSimPrefs>) => setPrefsState((current) => {
    const next = { ...current, ...patch };
    writeExamSimPrefs(next);
    return next;
  }), []);

  // Exam focus: hide AXOM's own overlays (dock, toasts, check-ins) while the block is open.
  useEffect(() => {
    mounted.current = true;
    document.body.classList.add("exam-sim-active");
    rootRef.current?.focus();
    return () => {
      mounted.current = false;
      document.body.classList.remove("exam-sim-active");
    };
  }, []);

  useEffect(() => {
    if (reviewing || blocked) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [reviewing, blocked]);

  // An item's time only runs while it can be seen (lib/exam/questionTime, rule 4).
  useEffect(() => {
    const onVisibility = () => {
      if (!interactionLocked()) dispatch({ type: document.hidden ? "hide" : "show", now: Date.now() });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [interactionLocked]);

  // A new item on screen: read from its top, with the stem in focus.
  useEffect(() => {
    stemRef.current?.focus({ preventScroll: true });
    const body = rootRef.current?.querySelector<HTMLElement>("[data-exam-scroll]");
    if (body) body.scrollTop = 0;
  }, [index]);

  const finish = useCallback(async () => {
    if (!ownsWorkspace() || finished.current || finishing.current || reviewing) return;
    const at = Date.now();
    const payload = finishPayload.current ?? {
      answers: blockAnswers(block, at, correctKeyFor),
      meta: {
        startedAt: block.startedAt,
        endedAt: new Date(at).toISOString(),
        elapsedSeconds: blockElapsedSeconds(block, at),
      },
      recovery: { ...suspendBlock(block, at, { skin, timeLimitSeconds, runId }), recoveryOwner: context.current.owner },
    };
    finishPayload.current = payload;
    finishing.current = true;
    setFinishError(undefined);
    setFinishStatus("saving");
    try {
      const pending = onFinish(payload.answers, payload.meta, payload.recovery);
      if (pending && typeof pending.then === "function") await pending;
      if (!ownsWorkspace()) return;
      finished.current = true;
      if (mounted.current) setFinishStatus("complete");
    } catch (error) {
      if (mounted.current && ownsWorkspace()) {
        setFinishError(error instanceof Error ? error.message : "AXOM could not confirm the final save. Keep this window open and retry.");
        setFinishStatus("error");
      }
    } finally {
      finishing.current = false;
    }
  }, [block, correctKeyFor, onFinish, ownsWorkspace, reviewing, runId, skin, timeLimitSeconds]);

  const suspend = useCallback(() => {
    if (reviewing || interactionLocked()) return;
    try {
      onSuspend({ ...suspendBlock(block, Date.now(), { skin, timeLimitSeconds, runId }), recoveryOwner: context.current.owner });
      finished.current = true;
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    } catch { /* The parent explains the failed save; the exam remains editable. */ }
  }, [block, interactionLocked, onSuspend, reviewing, runId, skin, timeLimitSeconds]);

  // Time is up: the block ends, exactly like the real thing.
  useEffect(() => {
    if (blocked) return;
    if (remaining === 0 && finishStatus === "idle" && finishPayload.current === undefined) void finish();
    if (remaining !== undefined && remaining <= 300 && remaining > 0 && prefs.fiveMinuteAlert && !alerted.current && (timeLimitSeconds ?? 0) > 600) {
      alerted.current = true;
      setAlarm(true);
    }
  }, [blocked, remaining, finish, finishStatus, prefs.fiveMinuteAlert, timeLimitSeconds]);

  const requestEnd = useCallback(() => {
    if (reviewing || interactionLocked()) return;
    if (profile.ending === "item-review") setItemReviewState("all");
    else setConfirmEndState(true);
  }, [interactionLocked, profile.ending, reviewing]);

  const setConfirmEnd = useCallback((open: boolean) => {
    if (!interactionLocked()) setConfirmEndState(open);
  }, [interactionLocked]);
  const setItemReview = useCallback((filter: ReviewFilter | null) => {
    if (!interactionLocked()) setItemReviewState(filter);
  }, [interactionLocked]);

  const go = useCallback((target: number) => {
    if (!interactionLocked()) dispatch({ type: "go", index: target, now: Date.now() });
  }, [interactionLocked]);
  const next = useCallback(() => {
    if (index + 1 < ids.length) go(index + 1);
    else requestEnd();
  }, [go, ids.length, index, requestEnd]);
  const previous = useCallback(() => go(index - 1), [go, index]);
  const pick = useCallback((key: string) => {
    if (!interactionLocked()) dispatch({ type: "pick", key, toggle: profile.repickClears });
  }, [interactionLocked, profile.repickClears]);
  const strike = useCallback((key: string) => {
    if (!interactionLocked()) dispatch({ type: "strike", key });
  }, [interactionLocked]);
  const reveal = useCallback(() => {
    if (!interactionLocked()) dispatch({ type: "reveal", now: Date.now() });
  }, [interactionLocked]);
  const setNotes = useCallback((text: string) => {
    if (!interactionLocked()) dispatch({ type: "note", text });
  }, [interactionLocked]);
  const mark = useCallback(() => {
    if (!question || reviewing || interactionLocked()) return;
    dispatch({ type: "mark" });
    // A flag belongs to the question, so it is there in the bank after the block.
    updateQuestion(question.id, { marked: !item.marked });
  }, [interactionLocked, item.marked, question, reviewing, updateQuestion]);

  // --- highlighting (persists on the question, like the rest of AXOM) -----------
  const allAnnotations = useMemo(() => (question ? annotationsById[question.id] ?? [] : []), [annotationsById, question]);
  const annotations = useMemo(() => allAnnotations.filter((annotation) => annotation.target === "stem"), [allAnnotations]);
  const optionAnnotations = useCallback((key: string) => allAnnotations.filter((annotation) => annotation.target === "option" && annotation.optionKey === key), [allAnnotations]);
  const onSelection = useCallback((range: { startOffset: number; endOffset: number } | null) => {
    if (!question || !range || tool !== "highlight" || reviewing || interactionLocked()) return;
    const created = createTextAnnotationWithIntegrity({
      id: `annotation-${crypto.randomUUID()}`,
      target: "stem",
      sourceText: question.stem,
      startOffset: range.startOffset,
      endOffset: range.endOffset,
      tone: prefs.highlightColor,
      now: new Date().toISOString(),
      existingAnnotations: annotationsById[question.id] ?? [],
    });
    if (created.status !== "created") return;
    setAnnotationsById((current) => ({ ...current, [question.id]: created.annotations }));
    updateQuestion(question.id, { annotations: created.annotations });
    window.getSelection()?.removeAllRanges();
  }, [annotationsById, interactionLocked, prefs.highlightColor, question, reviewing, tool, updateQuestion]);
  const onOptionSelection = useCallback((key: string, range: { startOffset: number; endOffset: number } | null) => {
    if (!question || !range || tool !== "highlight" || reviewing || interactionLocked()) return;
    const option = question.options.find((entry) => entry.key === key);
    if (!option) return;
    // A drag inside a label or answer button must not also submit that choice.
    optionSelectionGuard.current = key;
    window.setTimeout(() => { optionSelectionGuard.current = null; window.getSelection()?.removeAllRanges(); }, 0);
    const created = createTextAnnotationWithIntegrity({
      id: `annotation-${crypto.randomUUID()}`,
      target: "option", optionKey: key, sourceText: option.text,
      startOffset: range.startOffset, endOffset: range.endOffset,
      tone: prefs.highlightColor, now: new Date().toISOString(),
      existingAnnotations: annotationsById[question.id] ?? [],
    });
    if (created.status !== "created") return;
    setAnnotationsById((current) => ({ ...current, [question.id]: created.annotations }));
    updateQuestion(question.id, { annotations: created.annotations });
  }, [annotationsById, interactionLocked, prefs.highlightColor, question, reviewing, tool, updateQuestion]);
  const onDeleteAnnotation = useCallback((annotationId: string) => {
    if (!question || reviewing || interactionLocked()) return;
    const remaining = removeTextAnnotationById(annotationsById[question.id] ?? [], annotationId);
    setAnnotationsById((current) => ({ ...current, [question.id]: remaining }));
    updateQuestion(question.id, { annotations: remaining });
  }, [annotationsById, interactionLocked, question, reviewing, updateQuestion]);
  const clearAnnotations = useCallback(() => {
    if (!question || reviewing || interactionLocked()) return;
    setAnnotationsById((current) => ({ ...current, [question.id]: [] }));
    updateQuestion(question.id, { annotations: [] });
  }, [interactionLocked, question, reviewing, updateQuestion]);
  const suppressOptionPick = useCallback((key: string, target: EventTarget | null) => {
    const selected = optionSelectionGuard.current === key;
    return selected || (tool === "highlight" && window.getSelection()?.isCollapsed === false)
      || (tool === "erase" && target instanceof Element && Boolean(target.closest("mark.question-highlight")));
  }, [tool]);

  const handleKey = useCallback((event: KeyboardEvent): boolean => {
    if (interactionLocked()) return false;
    if (matchesAnyChord(event, profile.keys.next)) { next(); return true; }
    if (matchesAnyChord(event, profile.keys.previous)) { previous(); return true; }
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    const letter = event.key.toUpperCase();
    const choiceExists = question?.options.some((option) => option.key === letter) ?? false;
    // Examplify's legacy F-to-flag shortcut must not intercept an actual F
    // answer. M remains available to flag questions with any option count.
    if (matchesAnyChord(event, profile.keys.flag) && !(letter === "F" && choiceExists)) {
      if (!event.repeat) mark();
      return true;
    }
    if (event.key === "Enter" && mode === "tutor" && !reviewing) {
      if (revealed) next(); else reveal();
      return true;
    }
    if (/^[A-J]$/.test(letter) && choiceExists) {
      if (event.shiftKey) strike(letter); else pick(letter);
      return true;
    }
    return false;
  }, [interactionLocked, mark, mode, next, pick, previous, profile.keys, question, reveal, revealed, reviewing, strike]);

  return {
    recoveryBlocked: blocked,
    retainedRecovery: () => ({
      snapshot: finishPayload.current?.recovery ?? {
        ...suspendBlock(block, blockedAt.current ?? Date.now(), { skin, timeLimitSeconds, runId }), recoveryOwner: context.current.owner,
      },
      questions: originalPool.current.map(question => ({ ...question, annotations: annotationsById[question.id] ?? question.annotations })),
    }),
    profile, block, pool, reviewing, question, index, item, counts, entries, correctKey, revealed, result,
    seconds: question ? itemSeconds(block, question.id, effectiveNow) : 0,
    elapsedSeconds: elapsed, remaining, lowTime,
    alarm, dismissAlarm: () => setAlarm(false),
    go, next, previous, pick, strike, mark, reveal, setNotes,
    confirmEnd, setConfirmEnd, itemReview, setItemReview, requestEnd, finish, suspend,
    finishLocked, finishStatus, finishError,
    prefs, setPrefs, tool, setTool, allAnnotations, annotations, optionAnnotations,
    onSelection, onOptionSelection, onDeleteAnnotation, clearAnnotations, suppressOptionPick,
    handleKey, rootRef, stemRef,
  };
}
