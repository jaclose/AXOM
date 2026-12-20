import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSeed } from "./seed";
import { localDateKey } from "./dailyRollover";
import { quizPracticeLogId } from "./quizPracticeProgress";
import type { NoctyriumState, StudyLog, TrackerItem } from "./types";
import type { QuestionAttempt, QuestionRecord } from "./questions";
import type { QuestionSet } from "./library";
import { buildStudyPlan, observedDay, readSavedRun, type SavedRun } from "./studyPlan";
import { STORAGE_KEYS } from "./brand";
import { ACTIVE_QUIZ_RUN_ID_KEY, activeQuizOwnerKey, activeQuizRunKey, quizRecoveryOwner, quizRecoveryOwnerSuffix, readActiveQuiz, type QuizRecoveryOwner } from "./quizRecovery";
import { resetQuestionAttachmentScopeForTests, setQuestionAttachmentAccount } from "./questionAttachmentScope";
import { buildModuleWeeks } from "./course-engine/weekView";
import { questionsWithUnambiguousCourse } from "../components/tracker/legacyCourseQuestionScope";
import { buildStudyRecord, studyPeriod, summarizePeriod } from "./studyRecord";

const NOW = new Date("2026-11-15T15:00:00");
const daysAgo = (days: number, hour = 10) => new Date(NOW.getTime() - days * 86_400_000 + (hour - 15) * 3_600_000).toISOString();

function question(id: string, patch: Partial<QuestionRecord> = {}, attempts: QuestionAttempt[] = []): QuestionRecord {
  return { id, source: "imported", stem: `Synthetic stem ${id}`, options: [{ key: "A", text: "One" }, { key: "B", text: "Two" }], correctKey: "A",
    status: "unseen", tags: [], attempts, createdAt: daysAgo(30), updatedAt: daysAgo(30), module: "GOER", ...patch };
}
const wrong = (days: number, patch: Partial<QuestionAttempt> = {}): QuestionAttempt => ({ at: daysAgo(days), status: "incorrect", answerKey: "B", ...patch });
const right = (days: number, patch: Partial<QuestionAttempt> = {}): QuestionAttempt => ({ at: daysAgo(days), status: "correct", answerKey: "A", ...patch });
function row(id: string, path: string, patch: Partial<TrackerItem> = {}): TrackerItem {
  return { id, path, label: `Lecture ${id}`, kind: "Lecture", passes: 0, ankiPasses: 0, yield: "none", updated: daysAgo(20), ...patch } as TrackerItem;
}
function workspace(patch: Partial<NoctyriumState>): NoctyriumState {
  return { ...makeSeed(), questions: [], tracker: [], logs: [], quizSessions: [], cardReviews: [], questionSets: [],
    activeDayKey: localDateKey(NOW), ...patch };
}
const ids = (plan: ReturnType<typeof buildStudyPlan>, index: number) => {
  const launch = plan.actions[index].launch;
  return launch.type === "practice" ? launch.questionIds : [];
};
/** The day as the plan reads it, from a record taken at NOW, as Plan for today passes its own. */
const seen = (state: NoctyriumState) => observedDay(state, state.activeDayKey, buildStudyRecord(state.questions ?? [], NOW, state.questionSets ?? []));

describe("study plan", () => {
  it("says so when there is nothing to plan from, and invents no action", () => {
    const state = workspace({});
    expect(buildStudyPlan(state, NOW)).toEqual({ actions: [], empty: true });
    expect(seen(state)).toEqual({ answered: 0, scored: 0, correct: 0, accuracy: null, trackerPasses: 0, cardReviews: 0, observedMinutes: 0, reportedMinutes: 0 });
  });

  it("puts an unfinished block first and sends the learner back to it", () => {
    const plan = buildStudyPlan(workspace({ questions: [question("q1", {}, [wrong(1)])] }), NOW, { total: 12 });
    expect(plan.actions[0]).toMatchObject({ kind: "resume-run", actionLabel: "Resume", launch: { type: "route", route: "questions" } });
    expect(plan.actions[0].reason).toContain("12 questions");
    expect(plan.actions[1].kind).toBe("retry-missed");
  });

  it("rechecks recent confident misses before ordinary misses and never repeats a question", () => {
    const plan = buildStudyPlan(workspace({ questions: [
      question("sure-recent", {}, [wrong(2, { certainty: "sure" })]),
      question("sure-old", {}, [wrong(30, { certainty: "sure" })]),
      question("plain", {}, [wrong(3)]),
      question("fixed", {}, [wrong(5, { certainty: "sure" }), right(1)]),
    ] }), NOW);
    expect(plan.actions.map((action) => action.kind)).toEqual(["sure-and-wrong", "retry-missed"]);
    expect(ids(plan, 0)).toEqual(["sure-recent"]);
    // A confident miss older than the window is still a miss; a question answered right since is not.
    expect(ids(plan, 1)).toEqual(["plain", "sure-old"]);
    expect(plan.actions[1].title).toBe("Retry 2 missed questions in GOER");
    expect(plan.actions[1].reason).toContain("oldest miss is 30 days old");
  });

  it("retries the module with the most misses, capped at twenty most recent, with exact ids and its real term", () => {
    const state = workspace({ questions: [
      ...Array.from({ length: 23 }, (_, index) => question(`goer-${String(index).padStart(2, "0")}`, {}, [wrong(index + 1)])),
      question("ftm-1", { module: "FTM 1" }, [wrong(1)]),
      question("held", { needsReview: true }, [wrong(1)]),
    ] });
    const plan = buildStudyPlan(state, NOW);
    const action = plan.actions[0];
    expect(action.title).toBe("Retry 20 missed questions in GOER");
    expect(action.reason).toContain("each of 23 questions");
    expect(action.reason).toContain("the 20 most recent");
    expect(action.launch.type).toBe("practice");
    expect(ids(plan, 0)).toEqual(Array.from({ length: 20 }, (_, index) => `goer-${String(index).padStart(2, "0")}`));
    // A question held for answer review can never enter a block.
    expect(plan.actions.flatMap((_, index) => ids(plan, index))).not.toContain("held");
  });

  it("continues the course last worked in at its earliest unfinished week, and claims no course for questions it cannot prove", () => {
    const plan = buildStudyPlan(workspace({
      tracker: [
        row("done", "T5/GOER/Week 1", { passes: 1, updated: daysAgo(1), passEvents: [{ id: "p1", method: "study", at: daysAgo(1) }] }),
        row("w2a", "T5/GOER/Week 2"), row("w2b", "T5/GOER/Week 2"), row("w3", "T5/GOER/Week 3"),
        row("snoozed", "T5/GOER/Week 2", { recommendationSnoozedUntil: new Date(NOW.getTime() + 86_400_000).toISOString() }),
        row("archived", "T5/GOER/Week 2", { archivedAt: daysAgo(2) }),
        row("other", "T1/FTM 1/Week 1"),
      ],
      questions: [question("new-1"), question("new-2"), question("seen", {}, [right(4)]), question("elsewhere", { module: "FTM 1" })],
    }), NOW);
    expect(plan.actions.map((action) => action.kind)).toEqual(["continue-course", "new-questions"]);
    expect(plan.actions[0]).toMatchObject({ title: "Continue GOER, Week 2", launch: { type: "route", route: "tracker" }, trackerIds: ["w2a", "w2b"] });
    expect(plan.actions[0].reason).toContain("2 activities are not started in the earliest unfinished week");
    expect(plan.actions[1].title).toBe("Meet 2 new questions in GOER");
    // No catalog course teaches T5/GOER, so these come from the module answered most recently, and say so.
    expect(plan.actions[1].reason).toBe("2 answer-ready questions in GOER have never been answered. It is the module you practised most recently.");
    expect(ids(plan, 1)).toEqual(["new-1", "new-2"]);
  });

  describe("the course step stays in the term and course last worked in", () => {
    const passedYesterday = { passes: 1, updated: daysAgo(1), passEvents: [{ id: "p1", method: "study" as const, at: daysAgo(1) }] };
    const courseStep = (tracker: TrackerItem[]) => buildStudyPlan(workspace({ tracker }), NOW).actions.find((action) => action.kind === "continue-course");

    it("never offers a module of the same name in another course or term, even at an earlier week", () => {
      const action = courseStep([
        row("done", "T1/Course A/GOER/Week 1", passedYesterday),
        row("foreign-course", "T1/Course B/GOER/Week 1", { label: "Foreign course" }),
        row("foreign-term", "T2/Course A/GOER/Week 1", { label: "Foreign term" }),
        row("local", "T1/Course A/GOER/Week 2/Lectures", { label: "Local lecture" }),
      ]);
      expect(action?.title).toBe("Continue GOER, Week 2");
      expect(action?.reason).toContain("1 activity is not started");
      expect(action?.reason).toContain("Local lecture");
      expect(action?.reason).not.toContain("Foreign");
    });

    it("offers nothing when only the same module elsewhere is unfinished", () => {
      expect(courseStep([
        row("done", "T1/Course A/GOER/Week 1", passedYesterday),
        row("foreign-course", "T1/Course B/GOER/Week 2"),
        row("foreign-term", "T2/Course A/GOER/Week 1"),
      ])).toBeUndefined();
    });

    it("keeps rows filed under a term or course apart from rows filed under the module alone", () => {
      expect(courseStep([
        row("done", "GOER/Week 1", passedYesterday),
        row("filed", "T1/Course A/GOER/Week 1", { label: "Filed" }),
        row("plain", "GOER/Week 2", { label: "Plain" }),
      ])?.reason).toMatch(/^1 activity is not started in the earliest unfinished week: Plain\./);
      expect(courseStep([
        row("done", "T1/Course A/GOER/Week 1", passedYesterday),
        row("plain", "GOER/Week 1"),
      ])).toBeUndefined();
    });

    it("names the rows it offers, leaving out a blank id and any id another row shares", () => {
      expect(courseStep([
        row("done", "T1/Course A/GOER/Week 1", passedYesterday),
        row("local", "T1/Course A/GOER/Week 2"), row("  ", "T1/Course A/GOER/Week 2"),
        row("twice", "T1/Course A/GOER/Week 2"), row("twice", "T1/Course B/GOER/Week 9", { archivedAt: daysAgo(3) }),
        row("later", "T1/Course A/GOER/Week 3"), row("foreign", "T1/Course B/GOER/Week 2"),
      ])).toMatchObject({ title: "Continue GOER, Week 2", reason: expect.stringContaining("3 activities are not started"), trackerIds: ["local"] });
      // When no row it offers has an id of its own, it names none, and Plan for today asks for a replan instead of guessing.
      const unnamed = courseStep([row("done", "T1/Course A/GOER/Week 1", passedYesterday), row("twice", "T1/Course A/GOER/Week 2"), row("twice", "T1/Course A/GOER/Week 2")]);
      expect(unnamed?.title).toBe("Continue GOER, Week 2");
      expect(unnamed).not.toHaveProperty("trackerIds");
    });

    it("reads the same course whatever the letter case or the module's spelling", () => {
      expect(courseStep([
        row("done", "T1/Course A/FTM 1/Week 1", passedYesterday),
        row("variant", "t1/course a/ftm-1/Week 2", { label: "Same course" }),
        row("other-week", "T1/Course A/FTM1/Wk 3", { label: "Later week" }),
      ])).toMatchObject({ title: "Continue FTM 1, Week 2", reason: expect.stringContaining("Same course") });
    });
  });

  describe("new questions come only from the course that owns them", () => {
    // Courses A and B of Term 1 both teach GOER, and so does course A of Term 2, the only one teaching DERS.
    const catalog: Pick<NoctyriumState, "terms" | "courses"> = {
      terms: [{ id: "t1", name: "Term 1" }, { id: "t2", name: "Term 2" }],
      courses: [
        { id: "1a", termId: "t1", code: "AAA 100", name: "Invented A", files: 0, modules: [{ id: "m1", name: "GOER" }] },
        { id: "1b", termId: "t1", code: "BBB 100", name: "Invented B", files: 0, modules: [{ id: "m2", name: "GOER" }] },
        { id: "2a", termId: "t2", code: "AAA 100", name: "Invented A", files: 0, modules: [{ id: "m3", name: "GOER" }, { id: "m4", name: "DERS" }] },
      ],
    };
    const bank = [
      question("a1", { courseId: "1a" }), question("a2", { courseId: "1a" }), question("b1", { courseId: "1b" }),
      question("c1", { courseId: "2a" }), question("loose"),
    ];
    const passedYesterday = { passes: 1, updated: daysAgo(1), passEvents: [{ id: "p1", method: "study" as const, at: daysAgo(1) }] };
    /** The new-question step when the learner last worked on a row filed at this path. */
    const newQuestions = (path: string, questions: QuestionRecord[] = bank, patch: Partial<NoctyriumState> = catalog) =>
      buildStudyPlan(workspace({ ...patch, tracker: [row("worked", path, passedYesterday)], questions }), NOW)
        .actions.find((action) => action.kind === "new-questions");
    const launched = (action: ReturnType<typeof newQuestions>) => action?.launch.type === "practice" ? action.launch.questionIds : [];

    it.each([
      ["its course code", "Term 1/AAA 100/GOER/Week 1", ["a1", "a2"]],
      ["an activity folder after the week", "Term 1/AAA 100/GOER/Week 1/Lectures", ["a1", "a2"]],
      ["another letter case and spelling of the week", "term 1/aaa 100/goer/Wk 1", ["a1", "a2"]],
      ["the other course of its term", "Term 1/BBB 100/GOER/Week 1", ["b1"]],
      ["the same course code in another term", "Term 2/AAA 100/GOER/Week 1", ["c1"]],
      ["only its term, which one course teaching the module proves", "Term 2/GOER/Week 1", ["c1"]],
    ])("offers only the course's own new questions for a row filed with %s", (_, path, expected) => {
      const action = newQuestions(path);
      expect(launched(action)).toEqual(expected);
      expect(action?.reason).toBe(`${expected.length === 1 ? "1 answer-ready question in GOER has" : `${expected.length} answer-ready questions in GOER have`} never been answered. It is the course you are working in.`);
    });

    it.each([
      ["only its term, which two courses teaching the module leave open", "Term 1/GOER/Week 1", catalog],
      ["a course code its term does not have", "Term 1/CCC 100/GOER/Week 1", catalog],
      ["an unknown term", "Term 9/AAA 100/GOER/Week 1", catalog],
      ["no term", "GOER/Week 1", catalog],
      ["no readable week", "Term 1/AAA 100/GOER/Week 00", catalog],
      ["no catalog at all", "Term 1/AAA 100/GOER/Week 1", { terms: [], courses: [] }],
      ["a term name the catalog holds twice", "Term 1/AAA 100/GOER/Week 1", { ...catalog, terms: [...catalog.terms, { id: "t3", name: "term 1" }] }],
      ["a term id the catalog holds twice", "Term 1/AAA 100/GOER/Week 1", { ...catalog, terms: [...catalog.terms, { id: "t1", name: "Term 3" }] }],
      ["a course id the catalog holds twice", "Term 1/AAA 100/GOER/Week 1", { ...catalog, courses: [...catalog.courses, { ...catalog.courses[2], id: "1a" }] }],
    ])("claims no course for a row filed with %s, and offers nothing new before any answer", (_, path, patch) => {
      expect(newQuestions(path, bank, patch)).toBeUndefined();
    });

    it("offers the module answered most recently instead, within that answer's own course, and says so", () => {
      // Two courses of Term 1 teach GOER, so the row proves none. The latest answer was to course B's question.
      const action = newQuestions("Term 1/GOER/Week 1", [...bank, question("b0", { courseId: "1b" }, [right(2)]), question("a0", { courseId: "1a" }, [right(3)])]);
      expect(launched(action)).toEqual(["b1"]);
      expect(action?.reason).toBe("1 answer-ready question in GOER has never been answered. It is the module you practised most recently.");
      // An answer to a question no course owns keeps to the questions no course owns.
      expect(launched(newQuestions("Term 1/GOER/Week 1", [...bank, question("loose-seen", {}, [right(1)])]))).toEqual(["loose"]);
    });

    it("offers the module answered most recently when the course in progress has nothing new", () => {
      const done = [question("a1", { courseId: "1a" }, [right(3)]), question("a2", { courseId: "1a" }, [right(3)])];
      const action = newQuestions("Term 1/AAA 100/GOER/Week 1", [...done, question("b1", { courseId: "1b" }), question("b0", { courseId: "1b" }, [right(1)])]);
      expect(launched(action)).toEqual(["b1"]);
      expect(action?.reason).toContain("It is the module you practised most recently.");
      // When the latest answer was in that course itself, nothing of it is new, so there is no step.
      expect(newQuestions("Term 1/AAA 100/GOER/Week 1", [...done, question("b1", { courseId: "1b" })])).toBeUndefined();
    });

    it("counts a question no course owns toward the one course teaching its module, exactly as the Course Tracker does", () => {
      const questions = [
        question("d1", { module: "DERS", week: 1 }), question("d2", { module: "DERS", week: 1, courseId: "2a" }),
        question("d3", { module: "DERS", week: 1, courseId: "1b" }), ...bank,
      ];
      const action = newQuestions("Term 2/AAA 100/DERS/Week 1", questions);
      expect(launched(action)).toEqual(["d1", "d2"]);
      expect(action?.reason).toContain("It is the course you are working in.");
      // The very questions the Course Tracker's week view counts in that week.
      const week = buildModuleWeeks([row("worked", "Term 2/AAA 100/DERS/Week 1")], questionsWithUnambiguousCourse(questions, catalog.courses), undefined, catalog)[0].weeks[0];
      expect(week.questions.questionIds).toEqual(["d1", "d2"]);
      // A question no course owns, in a module three courses teach, counts toward none of them.
      expect(launched(newQuestions("Term 1/AAA 100/GOER/Week 1"))).toEqual(["a1", "a2"]);
    });

    it("counts a question toward its collection's course when it names none itself", () => {
      const set = (id: string, courseId: string, questionIds: string[]): QuestionSet => ({ id, title: `Invented ${id}`, sourceDocumentIds: [], createdAt: daysAgo(30),
        questionIds, tags: [], aiEnhanced: false, parserWarnings: [], scope: { module: "GOER", courseId } });
      const action = newQuestions("Term 1/AAA 100/GOER/Week 1",
        [...bank, question("in-a", { module: undefined, setId: "set-a" }), question("in-b", { module: undefined, setId: "set-b" })],
        { ...catalog, questionSets: [set("set-a", "1a", ["in-a"]), set("set-b", "1b", ["in-b"])] });
      expect(launched(action)).toEqual(["a1", "a2", "in-a"]);
    });

    it("takes twenty of the course's new questions and counts them all", () => {
      const many = Array.from({ length: 25 }, (_, index) => question(`a-${String(index).padStart(2, "0")}`, { courseId: "1a" }));
      const action = newQuestions("Term 1/AAA 100/GOER/Week 1", [question("b1", { courseId: "1b" }), ...many]);
      expect(action?.title).toBe("Meet 20 new questions in GOER");
      expect(launched(action)).toEqual(many.slice(0, 20).map((entry) => entry.id));
      expect(action?.reason).toBe("25 answer-ready questions in GOER have never been answered. It is the course you are working in.");
    });
  });

  it("does not guess a course when no tracker work was ever recorded", () => {
    const plan = buildStudyPlan(workspace({ tracker: [row("a", "T5/GOER/Week 1"), row("b", "T5/GOER/Week 2")], questions: [question("unanswered")] }), NOW);
    expect(plan.actions).toEqual([]);
    expect(plan.empty).toBe(false);
  });

  it("estimates minutes only from the learner's own timed answers, once there are enough", () => {
    const few = buildStudyPlan(workspace({ questions: [question("m", {}, [wrong(1, { timeSpentSeconds: 90 })])] }), NOW);
    expect(few.actions[0].minutes).toBeUndefined();
    const timed = Array.from({ length: 6 }, (_, index) => question(`t-${index}`, {}, [right(index + 2, { timeSpentSeconds: 60 })]));
    const enough = buildStudyPlan(workspace({ questions: [...timed, question("m1", {}, [wrong(1, { timeSpentSeconds: 60 })]), question("m2", {}, [wrong(1, { timeSpentSeconds: 60 })])] }), NOW);
    expect(enough.actions[0]).toMatchObject({ kind: "retry-missed", minutes: 2 });
  });

  it("reads answer times as the study record does, so a stray time never sets or skews the pace", () => {
    const misses = [question("m1", {}, [wrong(1)]), question("m2", {}, [wrong(1)])];
    const retry = (times: unknown[]) => buildStudyPlan(workspace({ questions: [
      ...times.map((seconds, index) => question(`t-${index}`, {}, [right(index + 2, { timeSpentSeconds: seconds as number })])), ...misses,
    ] }), NOW).actions[0];
    // An answer counts for an hour at most: two retries after six very long answers take two hours, not 55.
    expect(retry(Array(6).fill(99_999))).toMatchObject({ kind: "retry-missed", minutes: 120 });
    expect(retry([60, 120, 3600, 7200, 9000, 99_999])).toMatchObject({ kind: "retry-missed", minutes: 120 });
    // A time that is not a finite number of seconds above zero is no time, so six of them never meet the floor of six.
    for (const stray of [Number.POSITIVE_INFINITY, Number.NaN, 0, -60, "60", true, null]) {
      expect(retry(Array(6).fill(stray))).toMatchObject({ kind: "retry-missed", minutes: undefined });
    }
    expect(retry([60, 60, 60, 60, 60, Number.POSITIVE_INFINITY])).toMatchObject({ kind: "retry-missed", minutes: undefined });
    // Six valid times among stray ones set the pace: a median of 135 seconds, so two retries take about 5 minutes.
    expect(retry([60, 0, Number.NaN, Number.POSITIVE_INFINITY, -1, "90", true, null, undefined, 90, 120, 150, 180, 210]))
      .toMatchObject({ kind: "retry-missed", minutes: 5 });
  });

  it("offers flagged questions last and keeps the plan to four actions", () => {
    const plan = buildStudyPlan(workspace({
      tracker: [row("done", "T5/GOER/Week 1", { passes: 1, updated: daysAgo(1) }), row("next", "T5/GOER/Week 2")],
      questions: [question("sure", {}, [wrong(1, { certainty: "sure" })]), question("miss", {}, [wrong(1)]),
        question("new"), question("flag", { marked: true, module: "FTM 1" }, [right(2)])],
    }), NOW, { total: 5 });
    expect(plan.actions.map((action) => action.kind)).toEqual(["resume-run", "sure-and-wrong", "retry-missed", "continue-course"]);
    const withoutRun = buildStudyPlan(workspace({ questions: [question("flag", { marked: true }, [right(2)])] }), NOW);
    expect(withoutRun.actions.map((action) => action.kind)).toEqual(["flagged"]);
  });
});

describe("study plan for one surface", () => {
  it("lists a retry for each module with misses and only the kinds a surface asks for", () => {
    const state = workspace({
      tracker: [row("done", "T5/GOER/Week 1", { passes: 1, updated: daysAgo(1) }), row("next", "T5/GOER/Week 2")],
      questions: [question("g1", {}, [wrong(1)]), question("g2", {}, [wrong(2)]), question("f1", { module: "FTM 1" }, [wrong(1)]),
        question("unfiled", { module: undefined }, [wrong(4)]), question("new")],
    });
    const bank = buildStudyPlan(state, NOW, { total: 3 }, { kinds: ["sure-and-wrong", "retry-missed", "new-questions", "flagged"], limit: 6, everyMissedModule: true });
    expect(bank.actions.map((action) => action.title)).toEqual([
      "Retry 2 missed questions in GOER", "Retry 1 missed question in FTM 1", "Retry 1 missed question in Unfiled questions", "Meet 1 new question in GOER",
    ]);
    expect(bank.actions.every((action) => action.launch.type === "practice")).toBe(true);
    expect(bank.actions[2].launch).toEqual({ type: "practice", questionIds: ["unfiled"] });
    // The default plan keeps one retry so that the course itself stays in view.
    expect(buildStudyPlan(state, NOW).actions.map((action) => action.kind)).toEqual(["retry-missed", "continue-course", "new-questions"]);
  });
});

describe("a partly restored workspace", () => {
  it("reads absent collections as empty instead of failing", () => {
    const partial = { questions: [question("m", {}, [wrong(1)])], activeDayKey: localDateKey(NOW) } as unknown as NoctyriumState;
    const plan = buildStudyPlan(partial, NOW);
    expect(plan.actions.map((action) => action.kind)).toEqual(["retry-missed"]);
    // Without a record passed in, the day builds its own from whatever the workspace holds.
    expect(observedDay(partial, partial.activeDayKey)).toMatchObject({ trackerPasses: 0, cardReviews: 0, observedMinutes: 0, reportedMinutes: 0 });
  });
});

describe("what AXOM saw today", () => {
  it("counts recorded answers, passes and reviews for the day and keeps timed minutes apart from typed ones", () => {
    const log = (patch: Partial<StudyLog>): StudyLog => ({ id: "l", dayKey: localDateKey(NOW), ts: daysAgo(0), type: "Manual", minutes: 0, cards: 0, ...patch });
    const state = workspace({
      questions: [question("a", {}, [right(0), wrong(3)]), question("b", {}, [wrong(0)]), question("c", {}, [right(0)])],
      tracker: [row("t", "T5/GOER/Week 1", { passes: 1, passEvents: [{ id: "p", method: "study", at: daysAgo(0) }, { id: "old", method: "study", at: daysAgo(2) }] })],
      cardReviews: [{ id: "r1", at: daysAgo(0) }, { id: "r2", at: daysAgo(1) }] as NoctyriumState["cardReviews"],
      quizSessions: [{ id: "run-1" }] as NoctyriumState["quizSessions"],
      logs: [log({ id: "focus", type: "Pomodoro", minutes: 50 }), log({ id: quizPracticeLogId("run-1"), type: "Question Bank", minutes: 18 }),
        log({ id: "typed", type: "Lecture", minutes: 40 }), log({ id: "yesterday", type: "Pomodoro", minutes: 25, dayKey: "2026-11-14" })],
    });
    expect(seen(state)).toEqual({ answered: 3, scored: 3, correct: 2, accuracy: 67, trackerPasses: 1, cardReviews: 1, observedMinutes: 68, reportedMinutes: 40 });
  });
});

describe("the day reads the Study report's own numbers", () => {
  // Maintenance's parity cases: the plan's day line and the Study report's Today must agree, held keys and shared IDs included.
  const later = new Date(NOW.getTime() + 3_600_000).toISOString();
  const cases: Array<[string, QuestionRecord[], [number, number, number, number | null]]> = [
    ["questions with their own ID", [question("u1", {}, [right(0)]), question("u2", {}, [wrong(0)])], [2, 2, 1, 50]],
    ["a shared ID", [question("dup", {}, [right(0)]), question("dup", {}, [wrong(0)])], [0, 0, 0, null]],
    ["a blank ID", [question("", {}, [right(0)])], [0, 0, 0, null]],
    ["a whitespace ID", [question("  ", {}, [wrong(0)])], [0, 0, 0, null]],
    ["a held key answered wrong beside a ready right", [question("held", { correctKey: undefined }, [wrong(0)]), question("ready", {}, [right(0)])], [2, 1, 1, 100]],
    ["a question under review answered wrong beside a ready right", [question("review", { needsReview: true }, [wrong(0)]), question("ready", {}, [right(0)])], [2, 1, 1, 100]],
    ["an answer dated later than now", [question("f", {}, [right(0), wrong(0, { at: later })])], [1, 1, 1, 100]],
    ["an unreadable time", [question("i", {}, [wrong(0, { at: "not-a-date" })])], [0, 0, 0, null]],
  ];

  it.each(cases)("%s", (_name, questions, [answered, scored, correct, accuracy]) => {
    const state = workspace({ questions });
    const report = summarizePeriod(buildStudyRecord(questions, NOW), studyPeriod("today", NOW));
    const reportAccuracy = report.overall.accuracy === undefined ? null : Math.round(report.overall.accuracy * 100);
    expect(seen(state)).toMatchObject({ answered, scored, correct, accuracy });
    expect([report.answers, report.overall.scored, report.overall.correct, reportAccuracy]).toEqual([answered, scored, correct, accuracy]);
  });

  it("times its blocks only from answers the record counts", () => {
    // Six timed answers make a pace. Five on questions with their own ID fall one short, and answers on a shared ID must not complete it.
    const timed = (id: string) => question(id, {}, [wrong(1, { timeSpentSeconds: 60 })]);
    const retryMinutes = (questions: QuestionRecord[]) => buildStudyPlan(workspace({ questions }), NOW).actions
      .find((action) => action.kind === "retry-missed")?.minutes;
    expect(retryMinutes(["a", "b", "c", "d", "e"].map(timed).concat(timed("dup"), timed("dup"), timed("dup")))).toBeUndefined();
    expect(retryMinutes(["a", "b", "c", "d", "e", "f"].map(timed))).toBe(6);
  });
});

describe("answers dated later than now or unreadable", () => {
  // The study record's rule: such answers stay stored but are not read, and order is by time, not by text.
  const at = (hoursFromNow: number) => new Date(NOW.getTime() + hoursFromNow * 3_600_000).toISOString();
  const retryIds = (plan: ReturnType<typeof buildStudyPlan>) => plan.actions
    .filter((action) => action.kind === "retry-missed" || action.kind === "sure-and-wrong")
    .flatMap((action) => action.launch.type === "practice" ? action.launch.questionIds : []);

  it("keeps a real miss when a later-dated answer would hide it, and counts only today's past answers", () => {
    const state = workspace({ questions: [question("q", {}, [wrong(0, { at: at(-3) }), right(0, { at: at(1) })])] });
    const plan = buildStudyPlan(state, NOW);
    expect(retryIds(plan)).toEqual(["q"]);
    expect(seen(state)).toMatchObject({ answered: 1, correct: 0 });
  });

  it("does not invent a retry from a later-dated or unreadable miss", () => {
    const laterState = workspace({ questions: [question("q", {}, [right(0, { at: at(-3) }), wrong(0, { at: at(1), certainty: "sure" })])] });
    expect(retryIds(buildStudyPlan(laterState, NOW))).toEqual([]);
    expect(seen(laterState)).toMatchObject({ answered: 1, correct: 1 });
    const unreadableState = workspace({ questions: [question("q", {}, [right(0, { at: at(-3) }), wrong(0, { at: "not-a-date" })])] });
    expect(retryIds(buildStudyPlan(unreadableState, NOW))).toEqual([]);
    expect(seen(unreadableState)).toMatchObject({ answered: 1, correct: 1 });
  });

  it("still offers a question as new when its only answer is dated later", () => {
    const plan = buildStudyPlan(workspace({ questions: [question("anchor", {}, [right(0, { at: at(-3) })]), question("q", {}, [right(0, { at: at(1) })])] }), NOW);
    expect(plan.actions.find((action) => action.kind === "new-questions")?.launch).toMatchObject({ questionIds: ["q"] });
  });

  it("orders misses by time even when they are written with different offsets", () => {
    // Two misses an hour apart, the earlier written at +02:00: its text sorts later, its time does not. Built from NOW, so any time zone reads the same.
    const laterMiss = new Date(NOW.getTime() - 2 * 3_600_000);
    const earlierAtPlusTwo = new Date(laterMiss.getTime() + 3_600_000).toISOString().replace("Z", "+02:00");
    const plan = buildStudyPlan(workspace({ questions: [
      question("earlier", {}, [wrong(0, { at: earlierAtPlusTwo })]),
      question("later", {}, [wrong(0, { at: laterMiss.toISOString() })]),
    ] }), NOW);
    expect(retryIds(plan)).toEqual(["later", "earlier"]);
  });
});

describe("course passes and card reviews follow the study record's time rule", () => {
  // Local times on NOW's day (15:00), so the cases hold in any time zone.
  const today = (hour: number, minute = 0) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), hour, minute).getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  /** The same instant written with a +14:00 offset: its text sorts after the Z text of a later instant. */
  const eastern = (ms: number) => new Date(ms + 14 * 3_600_000).toISOString().replace("Z", "+14:00");
  const T = iso(today(12)), F = iso(today(20)), P = iso(today(12) - 86_400_000);
  const pass = (id: string, at: string) => ({ id, method: "study" as const, at });
  const asPasses = (events: Array<[string, string]>) => workspace({ tracker: [row("passed", "T5/GOER/Week 1", { passes: 1, passEvents: events.map(([id, at]) => pass(id, at)) })] });
  const asReviews = (events: Array<[string, string]>) => workspace({ cardReviews: events.map(([id, at]) => ({ id, cardId: `card-${id}`, at, rating: "good" as const })) });

  it.each([
    ["one earlier today", [["e", T]], 1],
    ["one dated later today than now", [["e", F]], 0],
    ["exactly now", [["e", NOW.toISOString()]], 1],
    ["yesterday's, with a later-dated duplicate", [["e", P], ["e", F]], 0],
    ["today's, with an unreadable duplicate", [["e", T], ["e", "zz-invalid"]], 1],
    ["two events, one dated later than now", [["e", T], ["f", F]], 1],
    ["a duplicate whose text sorts later but whose instant is yesterday", [["e", eastern(today(0, 30) - 2 * 3_600_000)], ["e", iso(today(0, 30))]], 1],
  ] as Array<[string, Array<[string, string]>, number]>)("%s", (_label, events, expected) => {
    expect(seen(asPasses(events)).trackerPasses).toBe(expected);
    expect(seen(asReviews(events)).cardReviews).toBe(expected);
  });

  it("takes the course in progress from the latest pass or update that is not dated later than now", () => {
    const continueTitle = (tracker: TrackerItem[]) => buildStudyPlan(workspace({ tracker }), NOW).actions.find((action) => action.kind === "continue-course")?.title;
    const goer = [row("g1", "T5/GOER/Week 1", { passes: 1, updated: T, passEvents: [pass("g", T)] }), row("g2", "T5/GOER/Week 2")];
    const ftmWeek2 = row("f2", "T1/FTM 1/Week 2");
    expect(continueTitle([...goer, row("f1", "T1/FTM 1/Week 1", { passes: 1, updated: T, passEvents: [pass("f", F)] }), ftmWeek2])).toBe("Continue GOER, Week 2");
    expect(continueTitle([...goer, row("f1", "T1/FTM 1/Week 1", { passes: 1, updated: F }), ftmWeek2])).toBe("Continue GOER, Week 2");
    expect(continueTitle([...goer, row("f1", "T1/FTM 1/Week 1", { ankiPasses: 1, updated: "zz-invalid" }), ftmWeek2])).toBe("Continue GOER, Week 2");
    // A valid later touch still moves the course on.
    expect(continueTitle([...goer, row("f1", "T1/FTM 1/Week 1", { passes: 1, updated: T, passEvents: [pass("f", NOW.toISOString())] }), ftmWeek2])).toBe("Continue FTM 1, Week 2");
  });
});

describe("the unfinished run, read without taking an unreadable copy as finished", () => {
  /** A storage that refuses to read the keys in `refused`, as a browser may, and records any write. */
  function memoryStorage(refused: ReadonlySet<string>) {
    const values = new Map<string, string>();
    return {
      values,
      get length() { return values.size; },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => {
        if (refused.has(key)) throw new DOMException("Invented refusal", "SecurityError");
        return values.get(key) ?? null;
      },
      setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
      removeItem: vi.fn((key: string) => { values.delete(key); }),
      clear: vi.fn(() => values.clear()),
    };
  }
  // Invented runs and owners only.
  const copy = (recoveryOwner: QuizRecoveryOwner | undefined, runId = "invented-run") => JSON.stringify({
    mode: "tutor", poolIds: ["run-q1", "run-q2", "run-q3"], index: 0, answers: [], revealed: false,
    startedAt: "2026-11-15T12:00:00.000Z", timed: false, filters: {}, runId, ...(recoveryOwner ? { recoveryOwner } : {}),
  });
  const OWNER: QuizRecoveryOwner = { accountOwner: "device", profileUserId: "invented-profile" };
  const OTHER: QuizRecoveryOwner = { accountOwner: "device", profileUserId: "other-profile" };
  const POINTER = `${ACTIVE_QUIZ_RUN_ID_KEY}:${quizRecoveryOwnerSuffix(OWNER)}`;
  const ACTIVE: SavedRun = { state: "active", run: { total: 3 } };
  const NONE: SavedRun = { state: "none" };
  const UNREADABLE: SavedRun = { state: "unreadable" };

  let local: ReturnType<typeof memoryStorage>;
  let session: ReturnType<typeof memoryStorage>;
  let refusedLocal: Set<string>;
  let refusedSession: Set<string>;
  beforeEach(() => {
    resetQuestionAttachmentScopeForTests();
    refusedLocal = new Set();
    refusedSession = new Set();
    local = memoryStorage(refusedLocal);
    session = memoryStorage(refusedSession);
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    resetQuestionAttachmentScopeForTests();
  });

  const cases: Array<[string, () => QuizRecoveryOwner | undefined, SavedRun]> = [
    ["nothing is saved", () => OWNER, NONE],
    ["this owner's copy", () => { local.values.set(activeQuizOwnerKey(OWNER), copy(OWNER)); return OWNER; }, ACTIVE],
    ["the run copy this tab points to", () => {
      session.values.set(POINTER, "invented-run");
      local.values.set(activeQuizRunKey("invented-run", OWNER), copy(OWNER));
      return OWNER;
    }, ACTIVE],
    ["this owner's copy in the older single key", () => { local.values.set(STORAGE_KEYS.quizActiveSession, copy(OWNER)); return OWNER; }, ACTIVE],
    ["an empty marker", () => { local.values.set(activeQuizOwnerKey(OWNER), "null"); return OWNER; }, NONE],
    ["another local profile's copies only", () => {
      local.values.set(activeQuizOwnerKey(OTHER), copy(OTHER));
      local.values.set(STORAGE_KEYS.quizActiveSession, copy(OTHER));
      return OWNER;
    }, NONE],
    ["a copy no owner claims", () => { local.values.set(STORAGE_KEYS.quizActiveSession, copy(undefined)); return OWNER; }, NONE],
    ["a damaged copy of this owner's", () => { local.values.set(activeQuizOwnerKey(OWNER), "{damaged"); return OWNER; }, UNREADABLE],
    ["an empty copy of this owner's", () => { local.values.set(activeQuizOwnerKey(OWNER), ""); return OWNER; }, UNREADABLE],
    ["another owner's record under this owner's key", () => { local.values.set(activeQuizOwnerKey(OWNER), copy(OTHER)); return OWNER; }, UNREADABLE],
    ["a damaged run copy this tab points to", () => {
      session.values.set(POINTER, "invented-run");
      local.values.set(activeQuizRunKey("invented-run", OWNER), "{damaged");
      return OWNER;
    }, UNREADABLE],
    ["a damaged run copy this tab points to, while this owner's own copy reads", () => {
      session.values.set(POINTER, "invented-run");
      local.values.set(activeQuizRunKey("invented-run", OWNER), "{damaged");
      local.values.set(activeQuizOwnerKey(OWNER), copy(OWNER, "owner-run"));
      return OWNER;
    }, UNREADABLE],
    ["a refused read of this owner's copy", () => {
      local.values.set(activeQuizOwnerKey(OWNER), copy(OWNER));
      refusedLocal.add(activeQuizOwnerKey(OWNER));
      return OWNER;
    }, UNREADABLE],
    ["a refused read of the run this tab points to, while this owner's copy reads", () => {
      session.values.set(POINTER, "invented-run");
      local.values.set(activeQuizRunKey("invented-run", OWNER), copy(OWNER));
      local.values.set(activeQuizOwnerKey(OWNER), copy(OWNER));
      refusedLocal.add(activeQuizRunKey("invented-run", OWNER));
      return OWNER;
    }, UNREADABLE],
    ["a refused read of this tab's pointer, with no copy", () => { refusedSession.add(POINTER); return OWNER; }, UNREADABLE],
    ["a refused read of this tab's pointer, with this owner's copy", () => {
      local.values.set(activeQuizOwnerKey(OWNER), copy(OWNER));
      refusedSession.add(POINTER);
      return OWNER;
    }, ACTIVE],
    ["a refused read of the older pointer, with no copy", () => { refusedSession.add(ACTIVE_QUIZ_RUN_ID_KEY); return OWNER; }, UNREADABLE],
    ["an owner from an account that is no longer open", () => {
      setQuestionAttachmentAccount("invented-a");
      const owner = quizRecoveryOwner("invented-profile")!;
      local.values.set(activeQuizOwnerKey(owner), copy(owner));
      setQuestionAttachmentAccount("invented-b");
      return owner;
    }, UNREADABLE],
    ["no owner", () => undefined, UNREADABLE],
  ];

  it.each(cases)("%s", (_label, arrange, expected) => {
    const owner = arrange();
    const before = [new Map(local.values), new Map(session.values)];
    expect(readSavedRun(owner)).toEqual(expected);
    // Reading changes nothing: no copy is written, replaced or removed.
    expect([local.values, session.values]).toEqual(before);
    for (const storage of [local, session]) {
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.removeItem).not.toHaveBeenCalled();
      expect(storage.clear).not.toHaveBeenCalled();
    }
  });

  it("reads a run again once its copy can be read, and none once it is gone", () => {
    local.values.set(activeQuizOwnerKey(OWNER), copy(OWNER));
    refusedLocal.add(activeQuizOwnerKey(OWNER));
    expect(readSavedRun(OWNER)).toEqual(UNREADABLE);
    refusedLocal.clear();
    expect(readSavedRun(OWNER)).toEqual(ACTIVE);
    local.values.delete(activeQuizOwnerKey(OWNER));
    expect(readSavedRun(OWNER)).toEqual(NONE);
  });

  // The shared reader as it stands (FORGE R592): the plan holds back where Question Bank still resumes.
  it("reads a damaged copy this tab points to as unreadable, while Question Bank resumes this owner's own copy", () => {
    session.values.set(POINTER, "invented-run");
    local.values.set(activeQuizRunKey("invented-run", OWNER), "{damaged");
    local.values.set(activeQuizOwnerKey(OWNER), copy(OWNER, "owner-run"));
    expect(readSavedRun(OWNER)).toEqual(UNREADABLE);
    expect(readActiveQuiz(OWNER)).toEqual(expect.objectContaining({ runId: "owner-run" }));
    expect(local.values.get(activeQuizRunKey("invented-run", OWNER))).toBe("{damaged");
    expect(local.setItem).not.toHaveBeenCalled();
    expect(local.removeItem).not.toHaveBeenCalled();
  });
});
