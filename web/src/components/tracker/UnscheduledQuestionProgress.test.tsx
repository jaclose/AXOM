// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuestionSet, SourceDocument } from "../../lib/library";
import type { DownloadReference } from "../../lib/academicLibrary/downloadReference";
import type { QuestionRecord } from "../../lib/questions";
import type { Course, Term } from "../../lib/types";
import { UnscheduledQuestionProgress, unscheduledQuestionProgress } from "./UnscheduledQuestionProgress";

const mocks = vi.hoisted(() => ({ state: {} as Record<string, unknown>, accountId: "account", launch: vi.fn() }));
vi.mock("../../lib/store", () => ({ useStore: () => mocks.state }));
vi.mock("../../lib/account/accountStore", () => ({ useAccount: (select: (state: { user: { id: string } }) => unknown) => select({ user: { id: mocks.accountId } }) }));
vi.mock("../../lib/academicLibrary/client", () => ({ downloadAcademicCourse: vi.fn() }));
vi.mock("../../lib/sync/contentDownloads", () => ({ downloadAccountContent: vi.fn() }));
vi.mock("../../lib/localVault", () => ({ getVaultWriteCheckpoint: vi.fn(), flushLocalVaultWrites: vi.fn(), assertVaultWritesSince: vi.fn() }));
vi.mock("../../lib/course-engine/quizLaunch", () => ({ MAX_COURSE_QUIZ_QUESTIONS: 2000, launchCourseQuiz: (...args: unknown[]) => mocks.launch(...args) }));

const at = "2026-11-30T10:00:00Z";
const course = (id: string): Course => ({
  id, code: `academic:${id}`, name: "BPM", termId: "term", files: 0,
  modules: [{ id: `${id}-module`, name: "BPM" }],
});
const terms: Term[] = [{ id: "term", name: "Term 1" }];
const question = (id: string, courseId = "questions"): QuestionRecord => ({
  id, courseId, module: "BPM", setId: `set-${courseId}`, source: "imported", stem: "Synthetic source question",
  options: [{ key: "A", text: "First" }, { key: "B", text: "Second" }], correctKey: "A",
  status: "correct", tags: [], createdAt: at, updatedAt: at,
  attempts: [{ at, answerKey: "A", status: "correct", mode: "tutor" }],
});
const source = (courseId: string, questionIds: string[]): QuestionSet => ({
  id: `set-${courseId}`, title: `${courseId} source set`, questionIds, sourceDocumentIds: [],
  tags: [], aiEnhanced: false, parserWarnings: [], createdAt: at,
  scope: { courseId, module: "BPM" },
});
const fixture = () => ({
  courses: [course("template"), course("questions")], terms,
  questions: [question("q1"), { ...question("q2"), status: "unseen" as const, attempts: [] }],
  questionSets: [source("questions", ["q1", "q2"])],
});
const receipt = (patch: Partial<DownloadReference> = {}): SourceDocument => {
  const reference: DownloadReference = { collectionId: "source-collection", revisionId: "source-revision", accountId: "account",
    status: "complete", warnings: [], term: "Term 3", module: "BPM", questionIds: ["q1", "q2"], setIds: ["set-questions"],
    documentIds: [], templateIds: [], ...patch };
  return { id: `academic-${reference.revisionId}`, rawText: JSON.stringify(reference), fileType: "axom-academic-reference",
    title: "Downloaded course reference", fileName: "course-reference.json", uploadedAt: at, sizeBytes: 1, tags: [], linkedQuestionSetIds: reference.setIds, libraryOnly: true };
};
const unlinkedFixture = () => ({ ...fixture(), accountId: "account", courses: [course("template")], documents: [receipt()],
  questions: fixture().questions.map(item => ({ ...item, courseId: undefined })),
  questionSets: [{ ...source("questions", ["q1", "q2"]), scope: { module: "BPM" } }],
});

beforeEach(() => { mocks.state = fixture(); mocks.accountId = "account"; mocks.launch.mockReset(); });
afterEach(cleanup);

describe("unscheduled question evidence in Course Tracker", () => {
  it("shows actual answers for the question owner without crediting a same-named template", () => {
    const input = fixture();
    const before = structuredClone(input);
    const groups = unscheduledQuestionProgress(input);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ courseId: "questions", module: "BPM", term: "Term 1", total: 2, answered: 1,
      scored: { attempts: 1, correct: 1 }, sources: ["questions source set"] });
    expect(input).toEqual(before);
    const { container } = render(<UnscheduledQuestionProgress />);
    expect(screen.getByText("Week unassigned · 1 of 2 questions answered")).toBeTruthy();
    expect(screen.getByText("1 of 1 scored answers correct")).toBeTruthy();
    expect(container.querySelector('[data-course-id="template"]')).toBeNull();
    expect(screen.getByText(/Scheduled activity progress stays separate/)).toBeTruthy();
  });

  it("updates from attempts and rehydrates with the same evidence after reload", () => {
    const { rerender, unmount } = render(<UnscheduledQuestionProgress />);
    const state = fixture();
    state.questions[1] = { ...state.questions[1], status: "incorrect", attempts: [{ at, answerKey: "B", status: "incorrect", mode: "tutor" }] };
    act(() => { mocks.state = state; });
    rerender(<UnscheduledQuestionProgress />);
    expect(screen.getByText("Week unassigned · 2 of 2 questions answered")).toBeTruthy();
    expect(screen.getByText("1 of 2 scored answers correct")).toBeTruthy();
    unmount();
    mocks.state = JSON.parse(JSON.stringify(state));
    render(<UnscheduledQuestionProgress />);
    expect(screen.getByText("Week unassigned · 2 of 2 questions answered")).toBeTruthy();
  });

  it("keeps same-label question owners separate and launches only the selected exact scope", () => {
    mocks.state = {
      courses: [course("template"), course("questions"), course("other")], terms,
      questions: [question("one"), question("two", "other")],
      questionSets: [source("questions", ["one"]), source("other", ["two"])],
    };
    const { container } = render(<UnscheduledQuestionProgress />);
    expect(screen.getAllByText("Week unassigned · 1 of 1 questions answered")).toHaveLength(2);
    const row = container.querySelector('[data-course-id="other"]') as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Practice" }));
    expect(mocks.launch).toHaveBeenCalledWith({ term: "Term 1", module: "BPM", courseId: "other", questionIds: ["two"], setIds: ["set-other"] });
    expect(mocks.launch.mock.calls[0][0]).not.toHaveProperty("week");
  });

  it("holds duplicate identities, contradictory primary filing and unspecified owners", () => {
    const input = fixture();
    expect(unscheduledQuestionProgress({ ...input, questions: [question("q1"), { ...question("q1") }] })).toEqual([]);
    expect(unscheduledQuestionProgress({ ...input, courses: [...input.courses, course("questions")] })).toEqual([]);
    expect(unscheduledQuestionProgress({ ...input, questionSets: [...input.questionSets, source("questions", ["q1"])] })).toEqual([]);
    expect(unscheduledQuestionProgress({ ...input, questions: [{ ...question("q1"), courseId: "template" }] })).toEqual([]);
    expect(unscheduledQuestionProgress({ ...input, questions: [{ ...question("q1"), courseId: undefined, setId: undefined }] })).toEqual([]);
  });

  it("does not relabel known or malformed weeks as unassigned", () => {
    const input = fixture();
    expect(unscheduledQuestionProgress({ ...input, questions: [{ ...question("q1"), week: 2 }] })).toEqual([]);
    expect(unscheduledQuestionProgress({ ...input, questions: [{ ...question("q1"), week: 0 }] })).toEqual([]);
    expect(unscheduledQuestionProgress({ ...input, questionSets: [{ ...input.questionSets[0], scope: { courseId: "questions", module: "BPM", week: 2 } }] })).toEqual([]);
  });

  it("does not count manual flags as answers or score held answer mappings", () => {
    const input = fixture();
    input.questions[0] = { ...input.questions[0], attempts: [{ at, status: "flagged" }] };
    input.questions[1] = { ...question("q2"), correctKey: undefined, needsReview: true };
    expect(unscheduledQuestionProgress(input)[0]).toMatchObject({ answered: 1, scored: { attempts: 0, correct: 0, accuracy: null }, readyIds: ["q1"] });
  });

  it("removes prior account evidence when the active workspace is replaced", () => {
    const { rerender } = render(<UnscheduledQuestionProgress />);
    mocks.state = { courses: [], terms: [], questions: [], questionSets: [] };
    rerender(<UnscheduledQuestionProgress />);
    expect(screen.queryByRole("region", { name: "Question practice without assigned weeks" })).toBeNull();
  });

  it("reports a blocked practice launch without changing evidence", () => {
    mocks.launch.mockImplementation(() => { throw new Error("Resume your current quiz first."); });
    render(<UnscheduledQuestionProgress />);
    fireEvent.click(screen.getByRole("button", { name: "Practice" }));
    expect(screen.getByRole("alert").textContent).toBe("Resume your current quiz first.");
    expect(screen.getByText("Week unassigned · 1 of 2 questions answered")).toBeTruthy();
  });

  it("opens the question selector when an exact scope exceeds the launch limit", () => {
    const questions = Array.from({ length: 2001 }, (_, index) => question(`q${index}`));
    mocks.state = { ...fixture(), questions, questionSets: [source("questions", questions.map(item => item.id))] };
    render(<UnscheduledQuestionProgress />);
    expect(screen.queryByRole("button", { name: "Practice" })).toBeNull();
    expect(screen.getByRole("link", { name: "Choose questions" }).getAttribute("href")).toBe("#questions");
    expect(screen.getByText("Week unassigned · 2001 of 2001 questions answered")).toBeTruthy();
    expect(mocks.launch).not.toHaveBeenCalled();
  });

  it("uses the downloaded source term without linking questions to a same-module template", () => {
    const input = unlinkedFixture();
    const before = structuredClone(input);
    expect(unscheduledQuestionProgress(input)[0]).toMatchObject({ courseId: undefined, collectionId: "source-collection",
      term: "Term 3", module: "BPM", total: 2, answered: 1 });
    expect(input).toEqual(before);
    mocks.state = input;
    const { container } = render(<UnscheduledQuestionProgress />);
    expect(screen.getByText("Term 3 · BPM")).toBeTruthy();
    expect(screen.getByText("Not linked to a course plan")).toBeTruthy();
    expect(screen.getByText("Week unassigned · 1 of 2 questions answered")).toBeTruthy();
    expect(container.querySelector("[data-course-id]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Practice" }));
    expect(mocks.launch).toHaveBeenCalledWith({ term: "Term 3", module: "BPM", questionIds: ["q1", "q2"], setIds: ["set-questions"] });
  });

  it("requires one valid same-account source receipt and exact source membership", () => {
    const input = unlinkedFixture();
    for (const documents of [[receipt({ accountId: "other" })], [receipt({ status: "partial" })], [receipt({ term: undefined })],
      [receipt({ module: "Other module" })], [receipt({ setIds: [] })], [receipt({ questionIds: [] })],
      [receipt(), receipt()], [receipt(), receipt({ revisionId: "competing-revision" })]]) {
      expect(unscheduledQuestionProgress({ ...input, documents })).toEqual([]);
    }
    expect(unscheduledQuestionProgress({ ...input, accountId: undefined })).toEqual([]);
    expect(unscheduledQuestionProgress({ ...input, questionSets: [{ ...input.questionSets[0], questionIds: [] }] })).toEqual([]);
    expect(unscheduledQuestionProgress({ ...input, documents: [receipt({ questionIds: ["q1"] })] })[0]).toMatchObject({ total: 1, answered: 1 });
  });

  it("hides source evidence immediately on account switch even before workspace replacement", () => {
    mocks.state = unlinkedFixture();
    const { rerender } = render(<UnscheduledQuestionProgress />);
    expect(screen.getByText("Term 3 · BPM")).toBeTruthy();
    mocks.accountId = "other";
    rerender(<UnscheduledQuestionProgress />);
    expect(screen.queryByRole("region", { name: "Question practice without assigned weeks" })).toBeNull();
    mocks.accountId = "account";
    rerender(<UnscheduledQuestionProgress />);
    expect(screen.getByText("Term 3 · BPM")).toBeTruthy();
  });
});
