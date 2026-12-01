// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildQuestionBankBooks } from "../bookshelf/questionBankBooks";
import { STORAGE_KEYS } from "../brand";
import type { QuestionRecord } from "../questions";
import type { QuestionSet } from "../library";
import { COURSE_QUIZ_LAUNCH_EVENT, COURSE_QUIZ_LAUNCH_KEY, MAX_COURSE_QUIZ_QUESTIONS, clearCourseQuizLaunch, courseQuizSelection, launchCourseQuiz, readCourseQuizLaunch } from "./quizLaunch";

import { activeQuizOwnerKey, activeQuizRunKey, quizRecoveryOwner, writeActiveQuiz, type ActiveQuizSnapshot } from "../quizRecovery";
import { resetQuestionAttachmentScopeForTests } from "../questionAttachmentScope";
vi.mock("../store", () => ({ useStore: { getState: () => ({ profile: { userId: "course-profile" } }) } }));
const owner = () => quizRecoveryOwner("course-profile")!;
const recovery = (): ActiveQuizSnapshot => ({ runId: "run-42", mode: "tutor", poolIds: ["one"], answers: [], filters: { count: 1, status: "all" }, index: 0, revealed: false, timed: false, startedAt: "2026-11-06T23:00:00.000Z" });
const q = (id: string, week: number): QuestionRecord => ({ id, source: "imported", stem: "Synthetic source question", options: [{ key: "A", text: "First" }, { key: "B", text: "Second" }], correctKey: "A", status: "unseen", module: "SAMPLE", week, tags: [], attempts: [], createdAt: "2026-01-01", updatedAt: "2026-01-01" });
const questions = [q("one", 1), q("two", 2)];
const sets: QuestionSet[] = questions.map(question => ({ id: `set-${question.id}`, title: question.id, questionIds: [question.id], sourceDocumentIds: [], createdAt: "2026-01-01", tags: [], aiEnhanced: false, parserWarnings: [], scope: { module: "SAMPLE", week: question.week, term: "Term 1" } }));
const bank = () => buildQuestionBankBooks({ terms: [], courses: [], questions, sets })[0];
beforeEach(() => {
  resetQuestionAttachmentScopeForTests();
  const storage = () => {
    const values = new Map<string, string>();
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key), clear: () => values.clear() };
  };
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
});
afterEach(() => vi.unstubAllGlobals());
describe("course to canonical quiz handoff", () => {
  it("notifies a mounted Question Bank when a week quiz starts on the same route", () => {
    const previous = location.href;
    history.replaceState(null, "", "#questions");
    const signal = vi.fn();
    window.addEventListener(COURSE_QUIZ_LAUNCH_EVENT, signal);
    try {
      launchCourseQuiz(courseQuizSelection(bank(), 2));
      expect(signal).toHaveBeenCalledOnce();
      expect(readCourseQuizLaunch(questions)?.questionIds).toEqual(["two"]);
    } finally {
      window.removeEventListener(COURSE_QUIZ_LAUNCH_EVENT, signal);
      history.replaceState(null, "", previous);
    }
  });
  it("keeps exact week membership and never widens an empty scope", () => {
    expect(courseQuizSelection(bank(), 1).questionIds).toEqual(["one"]);
    expect(courseQuizSelection(bank(), 99).questionIds).toEqual([]);
    expect(() => launchCourseQuiz(courseQuizSelection(bank(), 99))).toThrow("No reviewed questions");
    expect(readCourseQuizLaunch(questions)).toBeNull();
  });
  it("deduplicates mixed sets and survives navigation until consumed", () => {
    const value = bank(); value.weeks[0].collections.push(value.weeks[0].collections[0]);
    const selection = courseQuizSelection(value);
    expect(selection.questionIds).toEqual(["one", "two"]);
    launchCourseQuiz(selection);
    expect(readCourseQuizLaunch(questions)).toEqual(selection);
    expect(readCourseQuizLaunch(questions)).toEqual(selection);
    clearCourseQuizLaunch();
    expect(readCourseQuizLaunch(questions)).toBeNull();
  });
  it("carries an explicitly selected course identity without mixing similarly named modules", () => {
    launchCourseQuiz({ term: "Term 2", module: "NB2", courseId: "bpm-501", week: 3,
      questionIds: ["one"], setIds: ["set-one"] });
    expect(readCourseQuizLaunch(questions)).toMatchObject({
      term: "Term 2", module: "NB2", courseId: "bpm-501", week: 3,
      questionIds: ["one"], setIds: ["set-one"],
    });
  });

  it("does not accept duplicate, invalid or excessive fixed question IDs", () => {
    const base = { term: "Term 1", module: "SAMPLE", setIds: [] };
    expect(() => launchCourseQuiz({ ...base, questionIds: ["one", "one"] }))
      .toThrow(/selection is invalid/);
    expect(() => launchCourseQuiz({
      ...base, questionIds: Array.from({ length: MAX_COURSE_QUIZ_QUESTIONS + 1 }, (_, index) => `question-${index}`),
    })).toThrow(/question limit/);
    for (const malformed of [
      { ...base, questionIds: ["one", "one"] },
      { ...base, questionIds: ["one"], week: -2 },
      { ...base, questionIds: ["one", "missing"] },
    ]) {
      sessionStorage.setItem(COURSE_QUIZ_LAUNCH_KEY, JSON.stringify(malformed));
      expect(readCourseQuizLaunch(questions)).toBeNull();
    }
    sessionStorage.removeItem(COURSE_QUIZ_LAUNCH_KEY);
  });

  it("does not replace an unfinished quiz or admit removed questions", () => {
    writeActiveQuiz(recovery(), owner());
    expect(() => launchCourseQuiz(courseQuizSelection(bank()))).toThrow("Resume or finish");
    localStorage.clear();
    launchCourseQuiz(courseQuizSelection(bank()));
    // Delayed local hydration must never silently truncate the original pool.
    expect(readCourseQuizLaunch([questions[1]])).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(COURSE_QUIZ_LAUNCH_KEY)!)).toMatchObject({ questionIds: ["one", "two"] });
    expect(readCourseQuizLaunch([])).toBeNull();
    expect(readCourseQuizLaunch(questions)?.questionIds).toEqual(["one", "two"]);
  });

  it("rejects malformed or repeated set IDs before replacing the pending handoff", () => {
    const valid = { term: "Term 1", module: "SAMPLE", questionIds: ["one"], setIds: ["set-one"] };
    launchCourseQuiz(valid);
    const pending = sessionStorage.getItem(COURSE_QUIZ_LAUNCH_KEY);
    for (const ids of [["set-one", "set-one"], [" "], [null], [17]]) {
      const malformed = { ...valid, setIds: ids as unknown as string[] };
      expect(() => launchCourseQuiz(malformed)).toThrow(/selection is invalid/);
      expect(sessionStorage.getItem(COURSE_QUIZ_LAUNCH_KEY)).toBe(pending);
      sessionStorage.setItem(COURSE_QUIZ_LAUNCH_KEY, JSON.stringify(malformed));
      expect(readCourseQuizLaunch(questions)).toBeNull();
      // The next legitimate launch is still readable without rewriting question data.
      sessionStorage.setItem(COURSE_QUIZ_LAUNCH_KEY, pending!);
    }
    expect(readCourseQuizLaunch(questions)?.questionIds).toEqual(["one"]);
  });

  it("does not launch when multiple on-device questions claim a requested original ID", () => {
    const selection = { term: "Term 1", module: "SAMPLE", questionIds: ["one"], setIds: ["set-one"] };
    launchCourseQuiz(selection);
    const pending = sessionStorage.getItem(COURSE_QUIZ_LAUNCH_KEY);
    const disputed = { ...questions[0], stem: "Conflicting original with the same saved ID" };
    for (const local of [[questions[0], disputed], [disputed, questions[0]]]) {
      expect(readCourseQuizLaunch(local)).toBeNull();
      expect(sessionStorage.getItem(COURSE_QUIZ_LAUNCH_KEY)).toBe(pending);
    }
    // Duplicate unrelated records must not hold a valid fixed selection.
    const unrelated = { ...questions[1], id: "unrelated" };
    expect(readCourseQuizLaunch([questions[0], unrelated, { ...unrelated, stem: "Different" }])?.questionIds).toEqual(["one"]);
    expect(readCourseQuizLaunch([questions[0]])?.questionIds).toEqual(["one"]);
  });

  it("holds parseable but malformed saved quiz snapshots without changing stored bytes", () => {
    const selection = { term: "Term 1", module: "SAMPLE", questionIds: ["one"], setIds: [] };
    const startHash = location.hash;
    for (const raw of ["{}", "[]", "0", '"unreadable"', '{"poolIds":[]}', '{"poolIds":"one"}', '{"poolIds":[1]}']) {
      localStorage.setItem(activeQuizOwnerKey(owner()), raw);
      expect(() => launchCourseQuiz(selection)).toThrow(/saved Question Bank session cannot be read/);
      expect(localStorage.getItem(activeQuizOwnerKey(owner()))).toBe(raw);
      expect(sessionStorage.getItem(COURSE_QUIZ_LAUNCH_KEY)).toBeNull();
      expect(location.hash).toBe(startHash);
    }
  });

  it("fails closed with recovery guidance when saved storage access is blocked", () => {
    const selection = { term: "Term 1", module: "SAMPLE", questionIds: ["one"], setIds: [] };
    const currentHash = location.hash;
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("storage denied"); } });
    expect(() => launchCourseQuiz(selection)).toThrow(/saved Question Bank session cannot be read/);
    expect(sessionStorage.getItem(COURSE_QUIZ_LAUNCH_KEY)).toBeNull();
    vi.stubGlobal("localStorage", { getItem: () => null });
    vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("storage denied"); } });
    expect(() => launchCourseQuiz(selection)).toThrow(/saved Question Bank session cannot be read/);
    expect(location.hash).toBe(currentHash);
  });

  it("protects a tab-scoped unfinished quiz when the legacy mirror is missing", () => {
    const selection = { term: "Term 1", module: "SAMPLE", questionIds: ["one"], setIds: [] };
    const startHash = location.hash;
    const key = activeQuizRunKey("run-42", owner());
    writeActiveQuiz(recovery(), owner());
    const recoverable = localStorage.getItem(key);
    localStorage.removeItem(STORAGE_KEYS.quizActiveSession);
    localStorage.removeItem(activeQuizOwnerKey(owner()));
    expect(localStorage.getItem(STORAGE_KEYS.quizActiveSession)).toBeNull();
    expect(() => launchCourseQuiz(selection)).toThrow(/Resume or finish/);
    expect(localStorage.getItem(key)).toBe(recoverable);
    expect(sessionStorage.getItem(COURSE_QUIZ_LAUNCH_KEY)).toBeNull();
    expect(location.hash).toBe(startHash);
    localStorage.setItem(key, "{}");
    expect(() => launchCourseQuiz(selection)).toThrow(/saved Question Bank session cannot be read/);
    expect(localStorage.getItem(key)).toBe("{}");
    expect(sessionStorage.getItem(COURSE_QUIZ_LAUNCH_KEY)).toBeNull();
  });

  it("does not overwrite an unreadable saved quiz or navigate away from recovery", () => {
    const currentHash = location.hash;
    localStorage.setItem(activeQuizOwnerKey(owner()), "{damaged session");
    const selection = { term: "Term 1", module: "SAMPLE", questionIds: ["one"], setIds: [] };
    expect(() => launchCourseQuiz(selection)).toThrow(/saved Question Bank session cannot be read/);
    expect(localStorage.getItem(activeQuizOwnerKey(owner()))).toBe("{damaged session");
    expect(sessionStorage.getItem(COURSE_QUIZ_LAUNCH_KEY)).toBeNull();
    expect(location.hash).toBe(currentHash);
  });

});
