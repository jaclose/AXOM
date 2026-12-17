// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const library = vi.hoisted(() => ({
  install: vi.fn(), launch: vi.fn(), installed: undefined as { questionIds: string[]; setIds: string[] } | undefined,
  /** The questions that can start; all of them unless a test says otherwise. */
  ready: undefined as string[] | undefined,
}));
vi.mock("../../lib/academicLibrary/visitorLibrary", () => ({
  installVisitorCourse: library.install, readVisitorReference: () => library.installed,
  visitorPracticeQuestions: (_questions: unknown, reference: { questionIds: string[] }) => ({ ids: [...new Set(reference.questionIds)], ready: new Set(library.ready ?? reference.questionIds) }),
}));
vi.mock("../../lib/course-engine/quizLaunch", () => ({ launchCourseQuiz: library.launch, MAX_COURSE_QUIZ_QUESTIONS: 2000 }));
import { VisitorPractice } from "./VisitorPractice";

const course = { id: "c", title: "T", module: "GOER", term: "Term 5", current_revision_id: "r", ready_questions: 3, template_text: "", visitor_manifest_hash: "a".repeat(64) };
beforeEach(() => { library.installed = undefined; library.ready = undefined; library.install.mockReset(); library.launch.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("visitor practice", () => {
  it("downloads once, keeps the page usable past five seconds, and then starts practice", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let finish!: () => void;
    library.install.mockImplementation((_course: unknown, progress: (message: string) => void) => { progress("Downloading · 1 of 3"); return new Promise<void>((resolve) => { finish = resolve; }); });
    const view = render(<VisitorPractice course={course} />);
    fireEvent.click(screen.getByRole("button", { name: /Practice 3 questions/ }));
    expect(screen.getByRole("status").textContent).toContain("Downloading · 1 of 3");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByRole("status").textContent).toMatch(/you can keep browsing/);
    library.installed = { questionIds: ["q1", "q2", "q3"], setIds: ["s"] };
    await act(async () => { finish(); });
    view.rerender(<VisitorPractice course={{ ...course }} />);
    fireEvent.click(await screen.findByRole("button", { name: /Practice 3 questions/ }));
    expect(library.launch).toHaveBeenCalledWith({ module: "GOER", term: "Term 5", questionIds: ["q1", "q2", "q3"], setIds: ["s"] });
  });

  it("says what went wrong and lets the visitor retry", async () => {
    library.install.mockRejectedValueOnce(new Error("A course file failed its integrity check.")).mockResolvedValueOnce(undefined);
    render(<VisitorPractice course={course} />);
    fireEvent.click(screen.getByRole("button", { name: /Practice 3 questions/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/integrity check/);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {});
    expect(library.install).toHaveBeenCalledTimes(2);
  });

  it("shows why practice cannot open", async () => {
    library.installed = { questionIds: ["q1"], setIds: [] };
    library.launch.mockImplementation(() => { throw new Error("Finish or leave your open block first."); });
    render(<VisitorPractice course={course} />);
    fireEvent.click(screen.getByRole("button", { name: /Practice 1 question$/ }));
    expect(screen.getByRole("alert").textContent).toMatch(/open block/);
  });

  it("offers only the questions that can start, and says which are held for review", () => {
    library.installed = { questionIds: ["q1", "q2", "q3"], setIds: ["s"] };
    library.ready = ["q1", "q3"];
    render(<VisitorPractice course={course} />);
    expect(screen.getByText("1 question in this section is held for review on this device, so practice leaves it out. Review it in Question Bank.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Practice 2 questions" }));
    expect(library.launch).toHaveBeenCalledWith({ module: "GOER", term: "Term 5", questionIds: ["q1", "q3"], setIds: ["s"] });
    // The copy is on this device, so it is never downloaded again over it.
    expect(library.install).not.toHaveBeenCalled();
  });

  it("offers no start when every question in the section is held, and no download over the copy", () => {
    library.installed = { questionIds: ["q1", "q2"], setIds: [] };
    library.ready = [];
    render(<VisitorPractice course={course} />);
    expect(screen.getByText("Every question in this section is held for review on this device. Review them in Question Bank.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Practice|Download/ })).toBeNull();
    expect(library.launch).not.toHaveBeenCalled();
    expect(library.install).not.toHaveBeenCalled();
  });

  it("starts a receipt that names a question twice with each question once", () => {
    library.installed = { questionIds: ["q1", "q1", "q2"], setIds: ["s", "s"] };
    render(<VisitorPractice course={course} />);
    fireEvent.click(screen.getByRole("button", { name: "Practice 2 questions" }));
    expect(library.launch).toHaveBeenCalledWith({ module: "GOER", term: "Term 5", questionIds: ["q1", "q2"], setIds: ["s"] });
  });

  it("makes every question in a large release reachable within the launch limit", () => {
    const questionIds = Array.from({ length: 2001 }, (_, index) => `q${index + 1}`);
    library.installed = { questionIds, setIds: questionIds.map((id) => `set-${id}`) };
    render(<VisitorPractice course={{ ...course, ready_questions: 2001 }} />);
    fireEvent.click(screen.getByRole("button", { name: "Practice 2000 questions" }));
    expect(library.launch).toHaveBeenLastCalledWith({ module: "GOER", term: "Term 5", questionIds: questionIds.slice(0, 2000), setIds: [] });
    fireEvent.change(screen.getByRole("combobox", { name: "Practice section" }), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Practice 1 question" }));
    expect(library.launch).toHaveBeenLastCalledWith({ module: "GOER", term: "Term 5", questionIds: ["q2001"], setIds: [] });
    expect(new Set(library.launch.mock.calls.flatMap(([selection]) => selection.questionIds))).toEqual(new Set(questionIds));
  });
});
