// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AcademicCourse } from "../../lib/academicLibrary/client";

const api = vi.hoisted(() => ({ check: vi.fn(), release: vi.fn() }));
vi.mock("../../lib/account/accountStore", () => ({ useAccount: (select: (state: { user: { email: string; displayName: string } }) => unknown) => select({ user: { email: "owner@example.invalid", displayName: "Owner Name" } }) }));
vi.mock("../../lib/academicLibrary/accountScope", () => ({ academicAccountScope: () => ({ assertCurrent: () => {}, dispose: () => {} }) }));
vi.mock("../../lib/academicLibrary/visitorBatch", async (importOriginal) => ({ ...(await importOriginal<object>()), checkVisitorBatch: api.check, releaseVisitorBatch: api.release }));
import { VisitorReleaseBatch } from "./VisitorReleaseBatch";

const course = (id: string, patch: Partial<AcademicCourse> = {}): AcademicCourse => ({ id, title: id, module: id.toUpperCase(), term: "Term 5", visibility: "shared",
  review_status: "approved", current_revision_id: `rev-${id}`, owned: true, ready_questions: 3, review_questions: 0, ...patch });
const courses = [course("goer"), course("cpr", { ready_questions: 0 }), course("dm")];
const batch = { enabled: true, offered: 1, entries: [
  { course: courses[0], successor: { report: { visitors: 2, signedIn: 1 } } }, { course: courses[1] }, { course: courses[2], reason: "2 ready questions have no explanation." }] };
beforeEach(() => { api.check.mockReset().mockResolvedValue(batch); api.release.mockReset().mockResolvedValue([
  { collectionId: "goer", released: true, visitors: 2 }, { collectionId: "cpr", released: false, visitors: 0, error: "The course changed." }]); });
afterEach(cleanup);
const click = async (name: RegExp) => { fireEvent.click(screen.getByRole("button", { name })); await act(async () => {}); };

describe("one decision for many visitor releases", () => {
  it("checks first, releases only after the attestation, and reports each course", async () => {
    const onReleased = vi.fn();
    render(<VisitorReleaseBatch courses={courses} accountId="owner" onReleased={onReleased} />);
    await click(/Check 3 courses/);
    expect(api.check.mock.calls[0].slice(0, 3)).toEqual([courses, "owner", ["owner@example.invalid", "Owner Name"]]);
    expect(screen.getByText("2 courses ready").parentElement!.textContent).toBe("2 courses ready, 2 questions for visitors; 1 already offered.");
    expect(screen.getByText("2 ready questions have no explanation.")).toBeTruthy();
    const release = screen.getByRole("button", { name: /Release 2 courses to visitors/ }) as HTMLButtonElement;
    expect(release.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    await click(/Release 2 courses to visitors/);
    expect(api.release.mock.calls[0].slice(0, 4)).toEqual([batch.entries.slice(0, 2), "owner", true, ["owner@example.invalid", "Owner Name"]]);
    expect(onReleased).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toBe("1 course released to visitors, with 2 questions.");
    expect(screen.getByRole("alert").textContent).toContain("The course changed.");
    // A finished release needs a fresh check before another one.
    expect(screen.queryByRole("button", { name: /Release/ })).toBeNull();
  });

  it("asks for a fresh check when the courses change, and says when the backend has no visitor releases", async () => {
    const view = render(<VisitorReleaseBatch courses={courses} accountId="owner" onReleased={() => {}} />);
    await click(/Check 3 courses/);
    expect(screen.getByRole("button", { name: /Release 2 courses/ })).toBeTruthy();
    view.rerender(<VisitorReleaseBatch courses={[course("goer", { current_revision_id: "newer" }), ...courses.slice(1)]} accountId="owner" onReleased={() => {}} />);
    expect(screen.queryByRole("button", { name: /Release 2 courses/ })).toBeNull();
    api.check.mockResolvedValue({ enabled: false, offered: 0, entries: [] });
    await click(/Check 3 courses/);
    expect(screen.getByRole("status").textContent).toMatch(/not enabled/);
    expect(screen.queryByText(/ready/)).toBeNull();
  });

  it("discards a late check after the course list changes", async () => {
    let finish!: (value: typeof batch) => void;
    api.check.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const view = render(<VisitorReleaseBatch courses={courses} accountId="owner" onReleased={() => {}} />);
    await click(/Check 3 courses/);
    view.rerender(<VisitorReleaseBatch courses={[course("goer", { current_revision_id: "newer" }), ...courses.slice(1)]} accountId="owner" onReleased={() => {}} />);
    await act(async () => { finish(batch); });
    expect(screen.queryByRole("button", { name: /Release 2 courses/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Check stopped");
    expect(api.release).not.toHaveBeenCalled();
  });

  it("shows nothing when no course could be offered", () => {
    expect(render(<VisitorReleaseBatch courses={[course("x", { visibility: "private" })]} accountId="owner" onReleased={() => {}} />).container.textContent).toBe("");
  });
});
