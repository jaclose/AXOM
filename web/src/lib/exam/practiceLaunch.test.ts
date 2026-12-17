// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "../brand";
import { COURSE_QUIZ_LAUNCH_KEY } from "../course-engine/quizLaunch";
import { resetQuestionAttachmentScopeForTests, setQuestionAttachmentAccount } from "../questionAttachmentScope";
import type { QuestionRecord } from "../questions";
import { activeQuizOwnerKey, activeQuizRunKey, quizRecoveryOwner, writeActiveQuiz } from "../quizRecovery";
import { useStore } from "../store";
import { capturePracticeLaunchContext, launchRecommendedPractice, takeRecommendedPractice } from "./practiceLaunch";

const question = (id = "one"): QuestionRecord => ({
  id, source: "imported", stem: "Synthetic question", options: [{ key: "A", text: "First" }, { key: "B", text: "Second" }],
  correctKey: "A", status: "unseen", tags: [], attempts: [], createdAt: "2026-11-01", updatedAt: "2026-11-01",
});
beforeEach(() => {
  const storage = () => {
    const values = new Map<string, string>();
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) };
  };
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  resetQuestionAttachmentScopeForTests();
  try { takeRecommendedPractice([]); } catch { /* Clear only the ephemeral prior test request. */ }
});
afterEach(() => vi.unstubAllGlobals());

describe("recommended practice handoff", () => {
  it("opens the exact selection once and tolerates unrelated workspace updates", () => {
    const questions = [question(), question("two")];
    launchRecommendedPractice(["two"], capturePracticeLaunchContext(questions), questions);
    expect(location.hash).toBe("#questions");
    expect(takeRecommendedPractice([...questions])).toEqual(["two"]);
    expect(takeRecommendedPractice(questions)).toBeNull();
  });
  it("rejects A to B to A and workspace replacement even when IDs agree", () => {
    const questions = [question()];
    setQuestionAttachmentAccount("A");
    launchRecommendedPractice(["one"], capturePracticeLaunchContext(questions), questions);
    setQuestionAttachmentAccount("B");
    setQuestionAttachmentAccount("A");
    expect(() => takeRecommendedPractice(questions)).toThrow("account changed");
    launchRecommendedPractice(["one"], capturePracticeLaunchContext(questions), questions);
    expect(() => takeRecommendedPractice([{ ...questions[0] }])).toThrow("workspace changed");
  });
  it("rejects a stale rendered recommendation before navigating or queueing it", () => {
    const questions = [question()];
    setQuestionAttachmentAccount("A");
    const rendered = capturePracticeLaunchContext(questions);
    location.hash = "productivity";
    expect(() => launchRecommendedPractice(["one"], rendered, [{ ...questions[0], stem: "Replacement" }])).toThrow("workspace changed");
    expect(location.hash).toBe("#productivity");
    expect(takeRecommendedPractice(questions)).toBeNull();
    setQuestionAttachmentAccount("B");
    setQuestionAttachmentAccount("A");
    expect(() => launchRecommendedPractice(["one"], rendered, questions)).toThrow("account changed");
    expect(location.hash).toBe("#productivity");
    expect(takeRecommendedPractice(questions)).toBeNull();
  });
  it("preserves active, unreadable and per-tab recovery instead of launching over it", () => {
    const questions = [question()];
    const owner = quizRecoveryOwner(useStore.getState().profile.userId)!;
    expect(writeActiveQuiz({ runId: "run", mode: "tutor", poolIds: ["unfinished"], answers: [], filters: { count: 1, status: "all" },
      index: 0, revealed: false, timed: false, startedAt: "2026-11-06T23:00:00.000Z" }, owner)).toBe(true);
    const active = localStorage.getItem(activeQuizOwnerKey(owner));
    expect(() => launchRecommendedPractice(["one"], capturePracticeLaunchContext(questions), questions)).toThrow("Resume or finish");
    expect(localStorage.getItem(activeQuizOwnerKey(owner))).toBe(active);
    // A tab's own run copy still protects the run when the shared copies are gone.
    localStorage.removeItem(activeQuizOwnerKey(owner));
    localStorage.removeItem(STORAGE_KEYS.quizActiveSession);
    expect(() => launchRecommendedPractice(["one"], capturePracticeLaunchContext(questions), questions)).toThrow("Resume or finish");
    expect(localStorage.getItem(activeQuizRunKey("run", owner))).toBe(active);
    // Unreadable bytes in this owner's copy are held, never replaced.
    localStorage.removeItem(activeQuizRunKey("run", owner));
    localStorage.setItem(activeQuizOwnerKey(owner), "broken");
    expect(() => launchRecommendedPractice(["one"], capturePracticeLaunchContext(questions), questions)).toThrow("cannot be read");
    expect(localStorage.getItem(activeQuizOwnerKey(owner))).toBe("broken");
    expect(takeRecommendedPractice(questions)).toBeNull();
  });
  it("keeps an unassigned legacy copy for download without blocking new practice", () => {
    const questions = [question()];
    const legacy = JSON.stringify({ poolIds: ["unfinished"] });
    localStorage.setItem(STORAGE_KEYS.quizActiveSession, legacy);
    launchRecommendedPractice(["one"], capturePracticeLaunchContext(questions), questions);
    expect(takeRecommendedPractice(questions)).toEqual(["one"]);
    expect(localStorage.getItem(STORAGE_KEYS.quizActiveSession)).toBe(legacy);
  });
  it("holds pending course selection and rejects newly conflicting question identities", () => {
    const questions = [question()];
    sessionStorage.setItem(COURSE_QUIZ_LAUNCH_KEY, "pending");
    expect(() => launchRecommendedPractice(["one"], capturePracticeLaunchContext(questions), questions)).toThrow("pending course selection");
    sessionStorage.setItem(COURSE_QUIZ_LAUNCH_KEY, "");
    expect(() => launchRecommendedPractice(["one"], capturePracticeLaunchContext(questions), questions)).toThrow("pending course selection");
    sessionStorage.removeItem(COURSE_QUIZ_LAUNCH_KEY);
    launchRecommendedPractice(["one"], capturePracticeLaunchContext(questions), questions);
    expect(() => takeRecommendedPractice([...questions, { ...questions[0] }])).toThrow("workspace changed");
  });
});
