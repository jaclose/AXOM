import { describe, expect, it } from "vitest";
import { makeDailyRequirement } from "./dailySuccess";
import { makeSeed } from "./seed";
import { formatStudyMinutes, productivityInsight, questionPracticeEvidence, recordedActivityEvidence } from "./productivityInsights";

describe("productivity projections", () => {
  it("formats elapsed minutes without rounding the hour", () => {
    expect(formatStudyMinutes(157)).toBe("2h 37m");
  });
  it("prioritizes an actual save failure over the running timer", () => {
    expect(productivityInsight(makeSeed(), true, true).title).toBe("Check your save");
    expect(productivityInsight(makeSeed(), false, true).title).toBe("Your focus session is running");
  });
  it("plans a weekly target on another day once today is recorded", () => {
    const state = makeSeed();
    state.activeDayKey = "2026-07-13";
    const requirement = makeDailyRequirement({ id: "q", label: "Questions", source: { kind: "practice-questions" }, target: 10, unit: "questions", trackingStartsAt: "2026-07-13", schedule: { kind: "times-per-week", times: 3, weekStartsOn: 1 } }, state.activeDayKey);
    state.profile.dailySuccess = { version: 1, configuredAt: state.activeDayKey, requirements: [requirement] };
    state.logs = [{ id: "qbank-session:1", dayKey: state.activeDayKey, ts: "2026-07-13T12:00:00Z", type: "Question Bank", minutes: 0, cards: 0, quantity: 10, quantityKind: "questions" }];
    expect(productivityInsight(state, false, false).title).toBe("Plan another day");
  });
  it("flags only today's unlinked finished question sessions", () => {
    const state = makeSeed();
    state.activeDayKey = "2026-07-13";
    const session = { id: "quiz", mode: "tutor" as const, timed: false, filters: { count: 1, status: "all" as const }, startedAt: "2026-07-12T12:00:00", endedAt: "2026-07-12T12:30:00", questionIds: ["q"], answers: [{ questionId: "q", answerKey: "A", flagged: false }] };
    state.quizSessions = [session];
    expect(productivityInsight(state, false, true).title).toBe("Your focus session is running");
    state.quizSessions = [{ ...session, endedAt: "2026-07-13T12:30:00" }];
    expect(productivityInsight(state, false, true).href).toBe("#activity");
    state.logs = [{ id: "qbank-session:quiz", dayKey: state.activeDayKey, ts: "2026-07-13T12:30:00", type: "Question Bank", minutes: 0, cards: 0 }];
    expect(productivityInsight(state, false, true).title).toBe("Your focus session is running");
  });
  it("reports dated card and tracker records as separate evidence", () => {
    const state = makeSeed();
    state.cardReviews = [{ id: "review", cardId: "card", at: "2026-07-13T12:00:00", rating: "good" }];
    state.tracker = [{ ...state.tracker[0], passEvents: [{ id: "pass", method: "anki", at: "2026-07-13T12:00:00" }] }];
    expect(recordedActivityEvidence(state, "2026-07-13")).toEqual({ cardReviews: 1, trackerPasses: 1 });
    expect(recordedActivityEvidence(state, "2026-07-14")).toEqual({ cardReviews: 0, trackerPasses: 0 });
  });
  it("resolves repeated evidence identities before choosing the local date", () => {
    const state = makeSeed();
    state.cardReviews = [
      { id: "review", cardId: "card", at: "2026-07-13T12:00:00", rating: "good" },
      { id: "review", cardId: "card", at: "2026-07-14T12:00:00", rating: "good" },
      { id: "invalid", cardId: "card", at: "invalid", rating: "good" },
    ];
    state.tracker = [{ ...state.tracker[0], passEvents: [
      { id: "pass", method: "anki", at: "2026-07-13T12:00:00" },
      { id: "pass", method: "anki", at: "2026-07-14T12:00:00" },
    ] }];
    const original = structuredClone({ cardReviews: state.cardReviews, tracker: state.tracker });
    expect(recordedActivityEvidence(state, "2026-07-13")).toEqual({ cardReviews: 0, trackerPasses: 0 });
    expect(recordedActivityEvidence(state, "2026-07-14")).toEqual({ cardReviews: 1, trackerPasses: 1 });
    expect({ cardReviews: state.cardReviews, tracker: state.tracker }).toEqual(original);
  });
  it("counts Question Bank answers by local day as their own record", () => {
    const base = { source: "manual" as const, stem: "Invented", options: [{ key: "A", text: "x" }, { key: "B", text: "y" }], correctKey: "A", status: "correct" as const, tags: [], createdAt: "2026-07-01T00:00:00", updatedAt: "2026-07-01T00:00:00" };
    const practice = questionPracticeEvidence([
      { ...base, id: "one", attempts: [
        { at: "2026-07-13T09:00:00", status: "correct", timeSpentSeconds: 90 },
        { at: "2026-07-13T10:00:00", status: "incorrect", timeSpentSeconds: 30 },
        { at: "2026-07-13T11:00:00", status: "in-progress" },
        { at: "not a time", status: "correct" },
      ] },
      { ...base, id: "two", attempts: [{ at: "2026-07-14T09:00:00", status: "guessed", timeSpentSeconds: 99_999 }] },
    ], ["2026-07-13", "2026-07-14", "2026-07-15"]);
    expect(practice.get("2026-07-13")).toEqual({ answers: 2, correct: 1, minutes: 2 });
    expect(practice.get("2026-07-14")).toEqual({ answers: 1, correct: 0, minutes: 60 });
    expect(practice.get("2026-07-15")).toEqual({ answers: 0, correct: 0, minutes: 0 });
  });

  it("counts Question Bank answers as of now, like Reports", () => {
    const base = { source: "manual" as const, stem: "Invented", options: [{ key: "A", text: "x" }, { key: "B", text: "y" }], correctKey: "A", status: "correct" as const, tags: [], createdAt: "2026-07-01T00:00:00", updatedAt: "2026-07-01T00:00:00" };
    const questions = [{ ...base, id: "one", attempts: [
      { at: "2026-07-13T09:00:00", status: "correct" as const, timeSpentSeconds: 60 },
      { at: "2026-07-13T18:00:00", status: "incorrect" as const, timeSpentSeconds: 60 },
      { at: "2026-07-14T09:00:00", status: "correct" as const, timeSpentSeconds: 60 },
    ] }];
    const practice = questionPracticeEvidence(questions, ["2026-07-13", "2026-07-14"], new Date("2026-07-13T12:00:00"));
    expect(practice.get("2026-07-13")).toEqual({ answers: 1, correct: 1, minutes: 1 });
    expect(practice.get("2026-07-14")).toEqual({ answers: 0, correct: 0, minutes: 0 });
    expect(questions[0].attempts).toHaveLength(3);
  });
});
