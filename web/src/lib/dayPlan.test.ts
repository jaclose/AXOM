import { describe, expect, it } from "vitest";
import { makeSeed } from "./seed";
import { localDateKey } from "./dailyRollover";
import type { NoctyriumState, TrackerItem } from "./types";
import type { QuestionAttempt, QuestionRecord } from "./questions";
import { buildStudyRecord } from "./studyRecord";
import {
  addNextBlock, ASSUMED_SECONDS_PER_QUESTION, blockProgress, candidateBlocks, canStartBlock, COURSE_BLOCK_MINUTES, courseRows, createDayPlan, DAY_BUDGET_KEY,
  DAY_PLAN_PREFIX, dayPace, dayPlanKey, DEFAULT_DAY_BUDGET, fitToBudget, isReadableDayPlan, lastDayBudget, MAX_PLANNED_BLOCKS, MAX_SAVED_DAY_BLOCKS,
  parseDayPlan, planFitsRecord, planIsFull, readLocalDayPlan, replanDay, saveDayBudget,
  releasedQuestions, replayChanges, trackerPassesSince, unclaimedBlocks, type BlockClaims, type BlockStatus, type DayBlock, type DayPlanEdit, type DayPlanOwner,
  type DayPlanSnapshot, type PlannedBlock, type ProgressContext,
} from "./dayPlan";

// Invented questions only.
const NOW = new Date("2026-12-09T15:00:00");
const at = (days: number, hours = 0) => new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000).toISOString();
function question(id: string, attempts: QuestionAttempt[] = [], patch: Partial<QuestionRecord> = {}): QuestionRecord {
  return { id, source: "imported", stem: `Invented stem ${id}`, options: [{ key: "A", text: "One" }, { key: "B", text: "Two" }], correctKey: "A",
    status: attempts.at(-1)?.status ?? "unseen", tags: [], attempts, createdAt: at(40), updatedAt: at(40), module: "Invented Renal", ...patch };
}
const wrong = (days: number, patch: Partial<QuestionAttempt> = {}): QuestionAttempt => ({ at: at(days), status: "incorrect", answerKey: "B", ...patch });
const right = (days: number, patch: Partial<QuestionAttempt> = {}): QuestionAttempt => ({ at: at(days), status: "correct", answerKey: "A", ...patch });
function workspace(patch: Partial<NoctyriumState>): NoctyriumState {
  return { ...makeSeed(), questions: [], tracker: [], logs: [], quizSessions: [], cardReviews: [], questionSets: [], activeDayKey: localDateKey(NOW), ...patch };
}
const assumed = { seconds: ASSUMED_SECONDS_PER_QUESTION, measured: false };
const block = (id: string, minutes: number, patch: Partial<DayBlock> = {}): DayBlock => ({
  id, kind: "retry-missed", title: `Invented ${id}`, reason: "Invented reason.", minutes, questionIds: [`${id}-q`], actionLabel: "Start", ...patch,
});
const context = (patch: Partial<ProgressContext> = {}): ProgressContext => ({ skipped: new Set(), savedRun: { state: "none" }, passesSince: () => 0, ...patch });
// Invented owners: two accounts, and two local profiles on one device.
const GUEST: DayPlanOwner = { accountOwner: "device", profileUserId: "invented-guest" };
const OTHER_GUEST: DayPlanOwner = { accountOwner: "device", profileUserId: "other-guest" };
const ACCOUNT_A: DayPlanOwner = { accountOwner: "account:invented-a", profileUserId: "invented-guest" };
const ACCOUNT_B: DayPlanOwner = { accountOwner: "account:invented-b", profileUserId: "invented-guest" };
/** Block progress for claiming, by block id: [id, status, questions answered wrong since it joined]. */
function claims(...entries: Array<[string, BlockStatus, string[]?]>): BlockClaims {
  return new Map(entries.map(([id, status, missedIds = []]) => [id, { status, missedIds }]));
}
function memoryStorage() {
  const store = new Map<string, string>();
  return { store, getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
}

describe("plan for today", () => {
  it("uses the learner's typical answer time once six answers are timed, and a stated assumption before", () => {
    const five = buildStudyRecord(Array.from({ length: 5 }, (_, index) => question(`t${index}`, [right(1, { timeSpentSeconds: 40 })])), NOW);
    expect(dayPace(five)).toEqual(assumed);
    const six = buildStudyRecord(Array.from({ length: 6 }, (_, index) => question(`t${index}`, [right(1, { timeSpentSeconds: 40 + index * 10 })])), NOW);
    expect(dayPace(six)).toEqual({ seconds: 65, measured: true });
  });

  it("takes the day's pace from times the record can count, at most an hour an answer", () => {
    const timedAs = (times: unknown[]) => buildStudyRecord(times.map((seconds, index) => question(`t${index}`, [right(1, { timeSpentSeconds: seconds as number })])), NOW);
    expect(dayPace(timedAs(Array(6).fill(99_999)))).toEqual({ seconds: 3600, measured: true });
    for (const stray of [Number.POSITIVE_INFINITY, Number.NaN, 0, -60, "60", true, null]) expect(dayPace(timedAs(Array(6).fill(stray)))).toEqual(assumed);
    expect(dayPace(timedAs([60, 60, 60, 60, 60, "60"]))).toEqual(assumed);
    // Six very quick answers still give a measured pace, never one of zero seconds.
    expect(dayPace(timedAs(Array(6).fill(0.25)))).toEqual({ seconds: 1, measured: true });
    expect(dayPace(timedAs(Array(6).fill(0.6)))).toEqual({ seconds: 1, measured: true });
    expect(dayPace(timedAs(Array(6).fill(1.4)))).toEqual({ seconds: 1, measured: true });
  });

  it("orders blocks by what matters most and adds due reviews after misses, each question once", () => {
    const state = workspace({ questions: [
      question("sure", [wrong(2, { certainty: "sure" })]),
      question("miss", [wrong(3)]),
      question("due-1", [right(10)], { reviewDueAt: at(3) }),
      question("due-2", [right(10)], { reviewDueAt: at(1) }),
      question("missed-and-due", [wrong(4)], { reviewDueAt: at(1) }),
      question("new"),
      question("flag", [], { marked: true, module: "Invented Cardio" }),
    ] });
    const record = buildStudyRecord(state.questions, NOW);
    const blocks = candidateBlocks(state, record, { total: 7 }, assumed, NOW);
    expect(blocks.map(entry => entry.kind)).toEqual(["resume-run", "sure-and-wrong", "retry-missed", "due-review", "new-questions", "flagged"]);
    expect(blocks.find(entry => entry.kind === "due-review")).toMatchObject({ title: "Review 2 due questions", questionIds: ["due-1", "due-2"], minutes: 3 });
    expect(blocks.find(entry => entry.kind === "due-review")!.reason).toContain("the longest wait is 3 days");
    expect(blocks[0]).toMatchObject({ route: "questions", minutes: questionMinutesFor(7) });
    const all = blocks.flatMap(entry => entry.questionIds ?? []);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toContain("missed-and-due");
  });

  it("plans course work as one focus sprint", () => {
    const tracker = [
      { id: "done", path: "Invented Course/Week 1/Done", label: "Done", kind: "Lecture", passes: 1, ankiPasses: 0, yield: "none", updated: at(1), passEvents: [{ id: "p", method: "study", at: at(1) }] },
      { id: "next", path: "Invented Course/Week 2/Next", label: "Next", kind: "Lecture", passes: 0, ankiPasses: 0, yield: "none", updated: at(20) },
    ] as TrackerItem[];
    const state = workspace({ tracker });
    const blocks = candidateBlocks(state, buildStudyRecord([], NOW), null, assumed, NOW);
    expect(blocks).toEqual([expect.objectContaining({ kind: "continue-course", route: "tracker", minutes: COURSE_BLOCK_MINUTES, trackerIds: ["next"] })]);
  });

  it("fits blocks to the time in priority order, always keeps a first step, and stops at a readable size", () => {
    expect(fitToBudget([block("a", 50), block("b", 20), block("c", 8)], 60)).toMatchObject({
      planned: [{ id: "a" }, { id: "c" }], later: [{ id: "b" }],
    });
    expect(fitToBudget([block("big", 90)], 30).planned.map(entry => entry.id)).toEqual(["big"]);
    const many = Array.from({ length: MAX_PLANNED_BLOCKS + 2 }, (_, index) => block(`m${index}`, 1));
    expect(fitToBudget(many, 120).planned).toHaveLength(MAX_PLANNED_BLOCKS);
  });

  it("counts only answers given after a block joined the plan, and keeps the questions still left in order", () => {
    const joined = NOW.getTime() - 3_600_000;
    const record = buildStudyRecord([
      question("before", [wrong(0, { at: new Date(joined - 60_000).toISOString() })]),
      question("after", [right(0, { at: new Date(joined + 60_000).toISOString() })]),
      question("left"),
      question("missed", [wrong(0, { at: new Date(joined + 120_000).toISOString() })]),
    ], NOW);
    const planned = { ...block("p", 5, { questionIds: ["before", "after", "left", "gone", "missed"] }), id: "p@1", addedAt: joined };
    expect(blockProgress(planned, record, context())).toEqual({
      status: "open", answered: 2, total: 5, remainingIds: ["before", "left"], heldIds: [], missingIds: ["gone"], missedIds: ["missed"],
    });
    expect(blockProgress(planned, record, context({ skipped: new Set(["p@1"]) })).status).toBe("skipped");
    const finished = { ...planned, questionIds: ["after", "missed"] };
    expect(blockProgress(finished, record, context())).toEqual({
      status: "done", answered: 2, total: 2, remainingIds: [], heldIds: [], missingIds: [], missedIds: ["missed"],
    });
  });

  describe("a practice block is done only once every question in it was answered", () => {
    // Invented questions: a block joins the plan an hour ago; answers come a minute either side of that.
    const JOINED = NOW.getTime() - 3_600_000;
    const answer = (offset: number, correct = true): QuestionAttempt => (correct ? right : wrong)(0, { at: new Date(JOINED + offset).toISOString() });
    const held = (id: string, attempts: QuestionAttempt[] = []) => question(id, attempts, { needsReview: true });
    const practice = (...ids: string[]): PlannedBlock => ({ ...block("p", 6, { questionIds: ids }), id: "p@1", addedAt: JOINED });
    const progressOf = (ids: string[], questions: QuestionRecord[], patch: Partial<ProgressContext> = {}) =>
      blockProgress(practice(...ids), buildStudyRecord(questions, NOW), context(patch));

    it("stays open while a question it has not answered waits for review, with nothing to start", () => {
      expect(progressOf(["h"], [held("h")])).toEqual({ status: "open", answered: 0, total: 1, remainingIds: [], heldIds: ["h"], missingIds: [], missedIds: [] });
      expect(progressOf(["a", "h"], [question("a", [answer(60_000)]), held("h")]))
        .toMatchObject({ status: "open", answered: 1, total: 2, remainingIds: [], heldIds: ["h"] });
      expect(progressOf(["h1", "h2"], [held("h1"), held("h2")])).toMatchObject({ status: "open", answered: 0, remainingIds: [], heldIds: ["h1", "h2"] });
      // An answer before the block joined does not count, held or not.
      expect(progressOf(["h"], [held("h", [answer(-60_000)])])).toMatchObject({ status: "open", answered: 0, heldIds: ["h"] });
    });

    it("starts only the questions that are ready, and names the rest", () => {
      expect(progressOf(["h", "r", "a"], [held("h"), question("r"), question("a", [answer(60_000)])]))
        .toEqual({ status: "open", answered: 1, total: 3, remainingIds: ["r"], heldIds: ["h"], missingIds: [], missedIds: [] });
      // Once its key is trusted again, a held question can be started from the same block.
      expect(progressOf(["h", "a"], [question("h"), question("a", [answer(60_000)])]))
        .toMatchObject({ status: "open", remainingIds: ["h"], heldIds: [] });
    });

    it("stays open while a question it has not answered is no longer in the record", () => {
      expect(progressOf(["a", "gone"], [question("a", [answer(60_000)])]))
        .toEqual({ status: "open", answered: 1, total: 2, remainingIds: [], heldIds: [], missingIds: ["gone"], missedIds: [] });
      expect(progressOf(["gone"], [question("other")])).toMatchObject({ status: "open", answered: 0, missingIds: ["gone"] });
    });

    it("keeps an answer given after the block joined, right or wrong, when the question is held afterwards", () => {
      expect(progressOf(["h"], [held("h", [answer(60_000)])])).toEqual({ status: "done", answered: 1, total: 1, remainingIds: [], heldIds: [], missingIds: [], missedIds: [] });
      expect(progressOf(["h"], [held("h", [answer(60_000, false)])])).toMatchObject({ status: "done", answered: 1, missedIds: ["h"] });
      // An answer at the moment the block joined counts.
      expect(progressOf(["h"], [held("h", [answer(0)])])).toMatchObject({ status: "done", answered: 1 });
    });

    it("shows a block skipped whatever its questions are", () => {
      const skipped = { skipped: new Set(["p@1"]) };
      expect(progressOf(["h"], [held("h")], skipped).status).toBe("skipped");
      expect(progressOf(["h", "r"], [held("h"), question("r")], skipped).status).toBe("skipped");
      expect(progressOf(["a"], [question("a", [answer(60_000)])], skipped).status).toBe("skipped");
    });

    it("keeps a held question in its block, so it comes back there once ready instead of in a new block, until a replan", () => {
      const waiting = practice("h", "a");
      const plan = { ...createDayPlan([], 60, "2026-12-09", JOINED, GUEST), blocks: [waiting] };
      const record = buildStudyRecord([question("h"), question("a", [answer(60_000)])], NOW);
      const progress = new Map([[waiting.id, blockProgress(waiting, record, context())]]);
      expect(unclaimedBlocks([block("new", 3, { questionIds: ["h", "z"] })], plan, progress)).toEqual([expect.objectContaining({ id: "new", questionIds: ["z"] })]);
      // A replan replaces blocks still open, this one too, and keeps finished ones, as for any open block.
      const heldProgress = new Map([[waiting.id, blockProgress(waiting, buildStudyRecord([held("h"), question("a", [answer(60_000)])], NOW), context())]]);
      expect(replanDay(plan, [], 60, heldProgress, JOINED + 120_000).blocks).toEqual([]);
    });
  });

  it("finishes an unfinished run when no run is saved, and course work when a pass on its rows is recorded after it joined", () => {
    const record = buildStudyRecord([], NOW);
    const run = { ...block("run", 5, { kind: "resume-run", questionIds: undefined, route: "questions" }), id: "run@1", addedAt: 1 };
    expect(blockProgress(run, record, context({ savedRun: { state: "active", run: { total: 3 } } })).status).toBe("open");
    expect(blockProgress(run, record, context()).status).toBe("done");
    const course = { ...block("course", 25, { kind: "continue-course", questionIds: undefined, route: "tracker", trackerIds: ["row-a"] }), id: "course@1", addedAt: 100 };
    const asked: Array<[number, readonly string[]]> = [];
    expect(blockProgress(course, record, context({ passesSince: (since, rows) => { asked.push([since, rows]); return since <= 100 ? 0 : 1; } })).status).toBe("open");
    expect(asked).toEqual([[100, ["row-a"]]]);
    expect(blockProgress(course, record, context({ passesSince: () => 1 })).status).toBe("done");
    const pass = (id: string, at: string) => ({ id, method: "study" as const, at });
    const tracker = [{ id: "row-a", passEvents: [pass("a", "2026-12-09T10:00:00.000Z"), pass("b", "2026-12-08T10:00:00.000Z")] }];
    expect(trackerPassesSince(tracker, ["row-a"], Date.parse("2026-12-09T00:00:00.000Z"), NOW.getTime())).toBe(1);
    // A pass dated after now, or with no readable time, never finishes a course block.
    const later = [{ id: "row-a", passEvents: [pass("future", new Date(NOW.getTime() + 3_600_000).toISOString()), pass("unreadable", "zz-invalid")] }];
    expect(trackerPassesSince(later, ["row-a"], NOW.getTime() - 3_600_000, NOW.getTime())).toBe(0);
    expect(trackerPassesSince([{ id: "row-a", passEvents: [pass("now", NOW.toISOString())] }], ["row-a"], NOW.getTime() - 1, NOW.getTime())).toBe(1);
  });

  it("never finishes an unfinished run while a saved copy of it cannot be read, and starts nothing for it", () => {
    const record = buildStudyRecord([], NOW);
    const run = { ...block("run", 5, { kind: "resume-run", questionIds: undefined, route: "questions" }), id: "run@1", addedAt: 1 };
    const unreadable = context({ savedRun: { state: "unreadable" } });
    expect(blockProgress(run, record, unreadable)).toEqual({ status: "open", unreadable: true, answered: 0, total: 0, remainingIds: [], heldIds: [], missingIds: [], missedIds: [] });
    expect(canStartBlock(run, blockProgress(run, record, unreadable))).toBe(false);
    // A readable run starts again, and only a run no longer saved is done.
    const readable = blockProgress(run, record, context({ savedRun: { state: "active", run: { total: 3 } } }));
    expect(readable).not.toHaveProperty("unreadable");
    expect(canStartBlock(run, readable)).toBe(true);
    expect(blockProgress(run, record, context())).not.toHaveProperty("unreadable");
    // Skipping still wins, and the learner can put it back.
    expect(blockProgress(run, record, context({ savedRun: { state: "unreadable" }, skipped: new Set([run.id]) }))).toEqual(expect.objectContaining({ status: "skipped" }));
    expect(blockProgress(run, record, context({ savedRun: { state: "unreadable" }, skipped: new Set([run.id]) }))).not.toHaveProperty("unreadable");
    // Course work and practice are read as before: an unreadable run holds back only its own block.
    const course = { ...block("course", 25, { kind: "continue-course", questionIds: undefined, route: "tracker", trackerIds: ["row-a"] }), id: "course@1", addedAt: 100 };
    expect(blockProgress(course, record, context({ savedRun: { state: "unreadable" }, passesSince: () => 1 })).status).toBe("done");
    const open = blockProgress(course, record, context({ savedRun: { state: "unreadable" } }));
    expect(open).toEqual(expect.objectContaining({ status: "open" }));
    expect(open).not.toHaveProperty("unreadable");
    expect(canStartBlock(course, open)).toBe(true);
    const practice = { ...block("retry", 2, { questionIds: ["ready"] }), id: "retry@1", addedAt: 1 };
    const ready = blockProgress(practice, buildStudyRecord([question("ready")], NOW), context({ savedRun: { state: "unreadable" } }));
    expect(canStartBlock(practice, ready)).toBe(true);
  });

  describe("course work counts a pass on its own rows only", () => {
    // Invented rows: the block names a1 and a2, the course's Week 2. Every other row is another week, course or term.
    const JOINED = NOW.getTime() - 3_600_000;
    const pass = (id: string, when: string | number = JOINED + 1_000) => ({ id, method: "study" as const, at: typeof when === "number" ? new Date(when).toISOString() : when });
    const row = (id: string, path: string, passEvents: Array<ReturnType<typeof pass>> = []): TrackerItem => ({
      id, path, label: `Invented ${id}`, kind: "Lecture", passes: passEvents.length, ankiPasses: 0, yield: "none", updated: at(2), passEvents,
    } as TrackerItem);
    const rows = (patch: Record<string, Array<ReturnType<typeof pass>>> = {}, extra: TrackerItem[] = []): TrackerItem[] => [
      row("a1", "Term 1/AAA 100/GOER/Week 2", patch.a1), row("a2", "Term 1/AAA 100/GOER/Week 2", patch.a2),
      row("a3", "Term 1/AAA 100/GOER/Week 2", patch.a3), row("week-3", "Term 1/AAA 100/GOER/Week 3", patch["week-3"]),
      row("course-b", "Term 1/BBB 100/GOER/Week 2", patch["course-b"]), row("term-2", "Term 2/AAA 100/GOER/Week 2", patch["term-2"]),
      ...extra,
    ];
    const course = (trackerIds?: unknown): PlannedBlock => ({
      ...block("course", 25, { kind: "continue-course", questionIds: undefined, route: "tracker" }),
      ...(trackerIds === undefined ? {} : { trackerIds: trackerIds as string[] }), id: "course@1", addedAt: JOINED,
    });
    const status = (tracker: TrackerItem[], planned: PlannedBlock = course(["a1", "a2"])) => blockProgress(planned, buildStudyRecord([], NOW),
      context({ passesSince: (since, ids) => trackerPassesSince(tracker, ids, since, NOW.getTime()) })).status;

    it("is done once one of its rows is passed, at or after it joined", () => {
      expect(status(rows())).toBe("open");
      expect(status(rows({ a1: [pass("p")] }))).toBe("done");
      expect(status(rows({ a2: [pass("p", JOINED)] }))).toBe("done");
      // The same instant, written with another offset.
      expect(status(rows({ a2: [pass("p", new Date(JOINED).toISOString().replace("Z", "+00:00"))] }))).toBe("done");
      expect(status(rows({ a1: [pass("p")], a2: [pass("q")] }))).toBe("done");
    });

    it("stays open for a pass anywhere else, or one it cannot place", () => {
      for (const elsewhere of ["a3", "week-3", "course-b", "term-2"]) expect(status(rows({ [elsewhere]: [pass("p")] })), elsewhere).toBe("open");
      expect(status(rows({ a1: [pass("p", JOINED - 1)] }))).toBe("open");
      expect(status(rows({ a1: [pass("p", NOW.getTime() + 60_000)] }))).toBe("open");
      expect(status(rows({ a1: [pass("p", "zz-invalid")] }))).toBe("open");
      // A row that is gone, or whose id another row now shares, cannot be told apart.
      expect(status(rows().filter(item => item.id !== "a1"), course(["a1"]))).toBe("open");
      expect(status(rows({ a1: [pass("p")] }, [row("a1", "Term 1/AAA 100/GOER/Week 2")]), course(["a1"]))).toBe("open");
      expect(status(rows({ a1: [pass("p")] }, [row("a1", "Term 2/CCC 100/DERS/Week 1")]), course(["a1"]))).toBe("open");
    });

    it("stays open when it names no rows it can use, while the rest of the saved day is still read", () => {
      const everywhere = rows(Object.fromEntries(["a1", "a2", "a3", "week-3", "course-b", "term-2"].map(id => [id, [pass(`p-${id}`)]])));
      for (const unusable of [undefined, "a1", [], [""], ["  "], [1], [null], [{ id: "a1" }], { 0: "a1" }]) {
        expect(courseRows(course(unusable)), JSON.stringify(unusable)).toBeUndefined();
        expect(status(everywhere, course(unusable)), JSON.stringify(unusable)).toBe("open");
        const saved = { ...createDayPlan([], 60, "2026-12-09", JOINED, GUEST), blocks: [course(unusable), { ...block("p", 5), id: "p@1", addedAt: JOINED }] };
        expect(parseDayPlan(JSON.stringify(saved), "2026-12-09", GUEST)?.blocks.map(entry => entry.id)).toEqual(["course@1", "p@1"]);
      }
    });

    it("keeps its rows through saving, replanning and adding a block", () => {
      const tracker = [
        row("worked", "Term 1/AAA 100/GOER/Week 1", [pass("w", at(1))]),
        ...rows(),
        // Two rows share this id, so neither is named.
        row("shared", "Term 1/AAA 100/GOER/Week 2"), row("shared", "Term 1/AAA 100/GOER/Week 9"),
      ];
      const candidates = candidateBlocks(workspace({ tracker }), buildStudyRecord([], NOW), null, assumed, NOW);
      expect(candidates).toEqual([expect.objectContaining({ kind: "continue-course", title: "Continue GOER, Week 2", trackerIds: ["a1", "a2", "a3"] })]);
      const plan = createDayPlan(candidates, 60, "2026-12-09", JOINED, GUEST);
      const read = parseDayPlan(JSON.stringify(plan), "2026-12-09", GUEST)!;
      expect(read.blocks[0]).toMatchObject({ id: `${candidates[0].id}@${JOINED}`, trackerIds: ["a1", "a2", "a3"] });
      const passed = [...tracker.filter(item => item.id !== "a2"), row("a2", "Term 1/AAA 100/GOER/Week 2", [pass("p")])];
      const progress = new Map(read.blocks.map(entry => [entry.id, blockProgress(entry, buildStudyRecord([], NOW),
        context({ passesSince: (since, ids) => trackerPassesSince(passed, ids, since, NOW.getTime()) }))]));
      expect(progress.get(read.blocks[0].id)?.status).toBe("done");
      const replanned = replanDay(read, candidates, 60, progress, JOINED + 5_000);
      expect(replanned.blocks[0]).toEqual(read.blocks[0]);
      const added = addNextBlock({ ...read, blocks: [] }, candidates, JOINED + 6_000);
      expect(added?.blocks[0]).toMatchObject({ trackerIds: ["a1", "a2", "a3"] });
    });
  });

  it("takes questions already in today's plan out of new blocks, until one is answered wrong", () => {
    const plan = createDayPlan([block("a", 5, { questionIds: ["q1", "q2"] })], 60, "2026-12-09", 10, GUEST);
    expect(plan.blocks[0]).toMatchObject({ id: "a@10", addedAt: 10 });
    const fresh = unclaimedBlocks([block("b", 4, { questionIds: ["q2", "q3"] }), block("c", 2, { questionIds: ["q1"] })], plan);
    expect(fresh).toEqual([expect.objectContaining({ id: "b", questionIds: ["q3"], minutes: 2 })]);
    // A question missed in its block may come back as a retry.
    const missed = claims(["a@10", "done", ["q1"]]);
    expect(unclaimedBlocks([block("c", 2, { questionIds: ["q1"] })], plan, missed)).toEqual([expect.objectContaining({ id: "c", questionIds: ["q1"] })]);
    expect(addNextBlock(plan, [block("c", 2, { questionIds: ["q1"] })], 20, missed)?.blocks.map(entry => entry.id)).toEqual(["a@10", "c@20"]);
    expect(addNextBlock(plan, [block("c", 2, { questionIds: ["q1"] })], 20)).toBeNull();
    expect(unclaimedBlocks([block("run", 5, { kind: "resume-run", questionIds: undefined, route: "questions" })],
      { blocks: [{ ...block("run", 5, { kind: "resume-run", questionIds: undefined, route: "questions" }), id: "run@1", addedAt: 1 }] })).toEqual([]);
  });

  it("replans open blocks for a new budget and keeps what was finished or skipped", () => {
    const plan: DayPlanSnapshot = { ...createDayPlan([block("done", 30, { questionIds: ["d1"] }), block("skip", 10, { questionIds: ["s1"] }), block("open", 10, { questionIds: ["o1"] })], 60, "2026-12-09", 10, GUEST), skipped: ["skip@10"] };
    const progress = claims(["done@10", "done"], ["skip@10", "skipped"], ["open@10", "open"]);
    const next = replanDay(plan, [block("fresh", 20, { questionIds: ["o1", "f1"] }), block("again", 5, { questionIds: ["d1"] })], 90, progress, 20);
    expect(next.budget).toBe(90);
    expect(next.blocks.map(entry => entry.id)).toEqual(["done@10", "skip@10", "fresh@20"]);
    expect(next.blocks[2].questionIds).toEqual(["o1", "f1"]);
    expect(next.skipped).toEqual(["skip@10"]);
  });

  it("keeps a missed question in the newest block that holds it, so a retry is offered once", () => {
    const retryQ1 = [block("r", 2, { questionIds: ["q1"] })];
    const plan = createDayPlan([block("a", 5, { questionIds: ["q1", "q2"] })], 60, "2026-12-09", 10, GUEST);
    const withRetry = addNextBlock(plan, retryQ1, 20, claims(["a@10", "done", ["q1"]]))!;
    expect(withRetry.blocks.map(entry => entry.id)).toEqual(["a@10", "r@20"]);
    // While the retry is open, the older miss no longer frees the question.
    const open = claims(["a@10", "done", ["q1"]], ["r@20", "open"]);
    expect(releasedQuestions(withRetry.blocks, open)).toEqual(new Set());
    expect(unclaimedBlocks(retryQ1, withRetry, open)).toEqual([]);
    expect(addNextBlock(withRetry, retryQ1, 30, open)).toBeNull();
    // Missed again in the retry, it may come back once more; a skipped retry frees nothing today.
    expect(addNextBlock(withRetry, retryQ1, 30, claims(["a@10", "done", ["q1"]], ["r@20", "done", ["q1"]]))?.blocks.map(entry => entry.id)).toEqual(["a@10", "r@20", "r@30"]);
    expect(unclaimedBlocks(retryQ1, withRetry, claims(["a@10", "done", ["q1"]], ["r@20", "skipped"]))).toEqual([]);
    // A replan drops the open retry, so the miss in the block that stays frees the question for the new plan, once.
    const replanned = replanDay(withRetry, [...retryQ1, block("n", 3, { questionIds: ["q3"] })], 60, open, 40);
    expect(replanned.blocks.map(entry => entry.id)).toEqual(["a@10", "r@40", "n@40"]);
    expect(replanned.blocks.filter(entry => entry.questionIds?.includes("q1") && entry.addedAt === 40)).toHaveLength(1);
  });

  it("adds the most pressing block not yet in the plan, or says there is none", () => {
    const plan = createDayPlan([block("a", 5)], 30, "2026-12-09", 10, GUEST);
    expect(addNextBlock(plan, [block("a", 5), block("b", 5)], 20)!.blocks.map(entry => entry.id)).toEqual(["a@10", "b@20"]);
    expect(addNextBlock(plan, [block("a", 5)], 20)).toBeNull();
  });

  it("reads a saved copy back for its own day only, and refuses anything it cannot trust", () => {
    const plan = { ...createDayPlan([block("a", 5)], 60, "2026-12-09", 10, GUEST), skipped: ["a@10", "unknown"] };
    expect(dayPlanKey(GUEST)).toBe(`${DAY_PLAN_PREFIX}device:invented-guest`);
    const raw = JSON.stringify(plan);
    expect(parseDayPlan(raw, "2026-12-09", GUEST)).toEqual({ ...plan, skipped: ["a@10"] });
    expect(parseDayPlan(raw, "2026-12-10", GUEST)).toBeNull();
    const tampered = (patch: object) => parseDayPlan(JSON.stringify({ ...plan, ...patch }), "2026-12-09", GUEST);
    expect(tampered({ budget: 45 })).toBeNull();
    expect(tampered({ blocks: [{ ...plan.blocks[0], kind: "invented" }] })).toBeNull();
    expect(tampered({ blocks: [{ ...plan.blocks[0], questionIds: Array.from({ length: 21 }, (_, index) => `q${index}`) }] })).toBeNull();
    expect(tampered({ blocks: [{ ...plan.blocks[0], questionIds: undefined }] })).toBeNull();
    // A plan from an earlier build has no owner and is never read.
    expect(tampered({ version: 1, owner: undefined })).toBeNull();
    expect(tampered({ owner: "device" })).toBeNull();
    expect(parseDayPlan("{not json", "2026-12-09", GUEST)).toBeNull();
    expect(parseDayPlan(null, "2026-12-09", GUEST)).toBeNull();
    // A copy the earlier local storage kept reads the same way; a storage that does not answer reads as none.
    const storage = memoryStorage();
    storage.store.set(dayPlanKey(GUEST), raw);
    expect(readLocalDayPlan("2026-12-09", GUEST, storage)).toEqual({ ...plan, skipped: ["a@10"] });
    expect(readLocalDayPlan("2026-12-09", OTHER_GUEST, storage)).toBeNull();
    expect(readLocalDayPlan("2026-12-09", GUEST, { getItem: () => { throw new Error("blocked"); } })).toBeNull();
  });

  it("remembers the chosen time as a device preference, apart from any plan", () => {
    const storage = memoryStorage();
    expect(lastDayBudget(storage)).toBe(DEFAULT_DAY_BUDGET);
    // The preference holds only the number.
    expect(saveDayBudget(90, storage)).toBe(true);
    expect(storage.store.get(DAY_BUDGET_KEY)).toBe("90");
    expect(lastDayBudget(storage)).toBe(90);
    expect(saveDayBudget(45, storage)).toBe(false);
    storage.store.set(DAY_BUDGET_KEY, "45");
    expect(lastDayBudget(storage)).toBe(DEFAULT_DAY_BUDGET);
    storage.store.set(DAY_BUDGET_KEY, "{not a number");
    expect(lastDayBudget(storage)).toBe(DEFAULT_DAY_BUDGET);
    expect(saveDayBudget(30, { setItem: () => { throw new Error("quota"); } })).toBe(false);
    expect(lastDayBudget({ getItem: () => { throw new Error("blocked"); } })).toBe(DEFAULT_DAY_BUDGET);
  });

  it("notices a saved plan naming questions this workspace no longer holds", () => {
    const plan = createDayPlan([block("a", 5, { questionIds: ["elsewhere"] })], 60, "2026-12-09", 10, GUEST);
    expect(planFitsRecord(plan, buildStudyRecord([question("here")], NOW))).toBe(false);
    expect(planFitsRecord(plan, buildStudyRecord([question("elsewhere")], NOW))).toBe(true);
    expect(planFitsRecord(createDayPlan([block("c", 25, { kind: "continue-course", questionIds: undefined, route: "tracker" })], 60, "2026-12-09", 10, GUEST), buildStudyRecord([], NOW))).toBe(true);
  });
});

describe("a saved plan is read back only by its owner", () => {
  /** Keeps a copy where its owner's plan is kept, as the plan's database does. */
  const keep = (storage: ReturnType<typeof memoryStorage>, plan: DayPlanSnapshot) => storage.store.set(dayPlanKey(plan.owner), JSON.stringify(plan));

  // Question IDs say nothing about whose plan it is: shared collections give every owner the same ones.
  it.each([
    ["the same question IDs", [block("a", 5, { questionIds: ["shared-1", "shared-2"] })]],
    ["partly the same question IDs", [block("a", 5, { questionIds: ["shared-1", "only-a"] })]],
    ["no question IDs, only a page", [block("c", 25, { kind: "continue-course", questionIds: undefined, route: "tracker" })]],
  ])("with %s, another owner never reads it and both plans are kept", (_label, blocks) => {
    const storage = memoryStorage();
    const planA = createDayPlan(blocks, 60, "2026-12-09", 10, ACCOUNT_A);
    keep(storage, planA);
    for (const other of [ACCOUNT_B, GUEST, OTHER_GUEST]) expect(readLocalDayPlan("2026-12-09", other, storage)).toBeNull();
    const planB = createDayPlan([block("b", 5, { questionIds: ["shared-1"] })], 30, "2026-12-09", 20, ACCOUNT_B);
    keep(storage, planB);
    expect(readLocalDayPlan("2026-12-09", ACCOUNT_B, storage)).toEqual(planB);
    expect(readLocalDayPlan("2026-12-09", ACCOUNT_A, storage)).toEqual(planA);
  });

  it("refuses a copy whose owner does not match the place it is kept", () => {
    const storage = memoryStorage();
    const planA = createDayPlan([block("a", 5, { questionIds: ["shared-1"] })], 60, "2026-12-09", 10, ACCOUNT_A);
    storage.store.set(dayPlanKey(ACCOUNT_B), JSON.stringify(planA));
    expect(readLocalDayPlan("2026-12-09", ACCOUNT_B, storage)).toBeNull();
    storage.store.set(dayPlanKey(GUEST), JSON.stringify({ ...planA, owner: OTHER_GUEST }));
    expect(readLocalDayPlan("2026-12-09", GUEST, storage)).toBeNull();
  });

  it("keeps local profiles on one device apart, and an account's plan through a profile rename", () => {
    const storage = memoryStorage();
    keep(storage, createDayPlan([block("a", 5)], 60, "2026-12-09", 10, GUEST));
    expect(readLocalDayPlan("2026-12-09", OTHER_GUEST, storage)).toBeNull();
    const planA = createDayPlan([block("a", 5)], 60, "2026-12-09", 10, ACCOUNT_A);
    keep(storage, planA);
    expect(readLocalDayPlan("2026-12-09", { ...ACCOUNT_A, profileUserId: "renamed" }, storage)?.blocks).toEqual(planA.blocks);
  });
});

function questionMinutesFor(count: number): number {
  return Math.max(1, Math.ceil((count * ASSUMED_SECONDS_PER_QUESTION) / 60));
}

describe("a day's plan stays readable", () => {
  const DAY = "2026-12-09";
  /** A plan of `count` blocks, each with its own invented question. */
  const planOf = (count: number): DayPlanSnapshot => ({
    ...createDayPlan([], 60, DAY, 1, GUEST),
    blocks: Array.from({ length: count }, (_, index) => ({ ...block(`b${index}`, 1, { questionIds: [`q${index}`] }), id: `b${index}@${index}`, addedAt: index })),
  });
  const allDone = (plan: DayPlanSnapshot): BlockClaims => new Map(plan.blocks.map(entry => [entry.id, { status: "done" as const, missedIds: [] }]));
  const more = [block("more", 1, { questionIds: ["q-more"] })];

  it("adds blocks up to the day's limit, refuses one more, and a replan at the limit keeps every finished block", () => {
    expect(MAX_SAVED_DAY_BLOCKS).toBe(24);
    const almost = planOf(23);
    expect(planIsFull(almost)).toBe(false);
    const full = addNextBlock(almost, [block("next", 1, { questionIds: ["q-next"] })], 100)!;
    expect(full.blocks).toHaveLength(24);
    expect(planIsFull(full)).toBe(true);
    expect(isReadableDayPlan(full)).toBe(true);
    expect(parseDayPlan(JSON.stringify(full), DAY, GUEST)?.blocks).toHaveLength(24);
    expect(addNextBlock(full, more, 200)).toBeNull();
    // Finished blocks are never dropped to make room, so the replanned day stays readable.
    const replanned = replanDay(full, more, 120, allDone(full), 200);
    expect(replanned.blocks).toEqual(full.blocks);
    expect(isReadableDayPlan(replanned)).toBe(true);
    // An open block at the limit makes room for exactly one new block.
    const oneOpen: BlockClaims = new Map([...allDone(full), [full.blocks[23].id, { status: "open", missedIds: [] }]]);
    const refilled = replanDay(full, more, 120, oneOpen, 200);
    expect(refilled.blocks).toHaveLength(24);
    expect(refilled.blocks.at(-1)?.id).toBe("more@200");
  });

  it("knows which plans its own reader would refuse, so none of them is ever saved", () => {
    const plan = planOf(1);
    expect(isReadableDayPlan(plan)).toBe(true);
    expect(isReadableDayPlan(planOf(25))).toBe(false);
    expect(isReadableDayPlan({ ...plan, blocks: [{ ...plan.blocks[0], minutes: -1 }] })).toBe(false);
    expect(isReadableDayPlan({ ...plan, budget: 45 })).toBe(false);
  });
});

describe("changes made on a plan", () => {
  const skip = (id: string): DayPlanEdit => base => base.blocks.some(entry => entry.id === id) && !base.skipped.includes(id)
    ? { ...base, skipped: [...base.skipped, id] } : null;

  it("makes changes in order and reports when none of them changes anything", () => {
    const plan = createDayPlan([block("a", 5), block("b", 5), block("c", 5)], 60, "2026-12-09", 10, GUEST);
    expect(replayChanges(plan, [skip("a@10"), skip("a@10"), skip("b@10")])?.skipped).toEqual(["a@10", "b@10"]);
    expect(replayChanges(plan, [skip("missing")])).toBeNull();
    expect(replayChanges(plan, [])).toBeNull();
  });
});

describe("operation identity across identical timestamps", () => {
  const DAY = "2026-12-09";
  it("does not conflate two additions from the same action in the same millisecond", () => {
    const base = createDayPlan([], 60, DAY, 10, GUEST);
    const first = addNextBlock(base, [block("action", 5, { questionIds: ["x"] })], 10, new Map(), "op-a")!;
    const second = addNextBlock(first, [block("action", 5, { questionIds: ["y"] })], 10, new Map(), "op-b")!;
    expect(new Set(second.blocks.map(b => b.id)).size).toBe(2);
    const read = parseDayPlan(JSON.stringify({...second, skipped: [second.blocks[0].id]}), DAY, GUEST)!;
    const record = buildStudyRecord([question("x"), question("y")], NOW);
    expect(read.blocks.map(b => blockProgress(b, record, context({skipped: new Set(read.skipped)})).status)).toEqual(["skipped", "open"]);
  });
  it("does not reuse an open block identity when replanning in the same millisecond", () => {
    const candidates = [block("action", 5)];
    const base = createDayPlan(candidates, 60, DAY, 10, GUEST, "op-a");
    const next = replanDay(base, candidates, 60, new Map(), 10, "op-b");
    expect(next.blocks[0].id).not.toBe(base.blocks[0].id);
    expect(next.blocks[0].addedAt).toBe(10);
  });
  it("keeps candidate identity across rebase and handles duplicate candidate action IDs", () => {
    const candidates = [block("action", 5, {questionIds: ["x"]}), block("action", 5, {questionIds: ["y"]})];
    const base = createDayPlan([], 60, DAY, 10, GUEST);
    const before = createDayPlan(candidates, 60, DAY, 10, GUEST, "op");
    expect(new Set(before.blocks.map(b => b.id)).size).toBe(2);
    const other = addNextBlock(base, [candidates[0]], 10, new Map(), "other")!;
    const rebased = addNextBlock(other, candidates, 10, new Map(), "op")!;
    expect(rebased.blocks[1].id).toBe(before.blocks[1].id);
    expect(rebased.blocks[1].questionIds).toEqual(["y"]);
    expect(addNextBlock(other, candidates, 10, new Map(), "op")).toEqual(rebased);
  });
});
