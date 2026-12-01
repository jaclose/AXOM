// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ offer: vi.fn(), state: vi.fn(), prepare: vi.fn(), upload: vi.fn(), check: vi.fn(), release: vi.fn() }));
vi.mock("../../lib/academicLibrary/accountScope", () => ({ academicAccountScope: () => ({ assertCurrent: () => {}, dispose: () => {} }) }));
vi.mock("../../lib/account/accountStore", () => ({ useAccount: (select: (state: { user: { email: string; displayName: string } }) => unknown) => select({ user: { email: "owner@example.invalid", displayName: "Owner Name" } }) }));
vi.mock("../../lib/academicLibrary/publicCatalog", () => ({ offerCoursePublicly: api.offer, publicOfferState: api.state }));
vi.mock("../../lib/academicLibrary/visitorSuccessor", () => ({ prepareVisitorSuccessor: api.prepare, uploadVisitorSuccessor: api.upload, checkVisitorSuccessor: api.check, releaseVisitorSuccessor: api.release }));
import { VisitorRelease } from "./VisitorRelease";

const course = { id: "c", title: "T", module: "GOER", term: "Term 5", visibility: "shared", review_status: "approved", current_revision_id: "r", owned: true, ready_questions: 4, review_questions: 0 } as never;
const successor = { report: { ready: 4, visitors: 3, signedIn: 1, policy: "p", sources: [{ sourceId: "s", name: "Lecture.pdf", ready: 4, visitors: 3, kept: { "origin:uworld": 1 } }] } };
beforeEach(() => { for (const fn of Object.values(api)) fn.mockReset(); api.state.mockResolvedValue("not-offered"); api.prepare.mockResolvedValue(successor); api.upload.mockResolvedValue("r2");
  api.check.mockResolvedValue({ revision: "r2", contentHash: "h", manifestHash: "m", readyQuestions: 4, explainedQuestions: 4, visitorQuestions: 3, problems: [] }); });
afterEach(cleanup);
const click = async (name: RegExp) => { fireEvent.click(await screen.findByRole("button", { name })); await act(async () => {}); };

describe("releasing a course to visitors", () => {
  it("prepares, saves, shows the checks, and releases only after the reviewer attests", async () => {
    const onSaved = vi.fn();
    render(<VisitorRelease course={course} accountId="owner" onSaved={onSaved} />);
    await click(/Prepare a visitor copy/);
    expect(api.prepare).toHaveBeenCalledWith(course, "owner", [], ["owner@example.invalid", "Owner Name"]);
    expect(screen.getByText(/3 questions/).textContent).toBeTruthy();
    expect(screen.getByText(/from uworld/)).toBeTruthy();
    await click(/Save the visitor copy/);
    expect(api.check).toHaveBeenCalledWith(course, "r2", successor, "owner", ["owner@example.invalid", "Owner Name"]);
    const button = screen.getByRole("button", { name: /Approve and offer/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /checked these explanations/ }));
    expect(button.disabled).toBe(false);
    await click(/Approve and offer/);
    expect(api.release).toHaveBeenCalledWith(course, expect.objectContaining({ revision: "r2" }), "owner", true);
    expect(onSaved).toHaveBeenCalled();
    expect(await screen.findByText(/Released\. Visitors can now practice 3 questions/)).toBeTruthy();
  });

  it("never offers a release when the stored copy has problems, or an explanation is missing", async () => {
    api.check.mockResolvedValueOnce({ revision: "r2", contentHash: "h", manifestHash: "m", readyQuestions: 4, explainedQuestions: 4, visitorQuestions: 3, problems: ["source-text x"] });
    render(<VisitorRelease course={course} accountId="owner" onSaved={() => {}} />);
    await click(/Prepare a visitor copy/); await click(/Save the visitor copy/);
    expect(screen.getByRole("alert").textContent).toMatch(/did not pass its checks/);
    expect(screen.queryByRole("button", { name: /Approve and offer/ })).toBeNull();
    cleanup();
    api.check.mockResolvedValueOnce({ revision: "r2", contentHash: "h", manifestHash: "m", readyQuestions: 4, explainedQuestions: 3, visitorQuestions: 3, problems: [] });
    render(<VisitorRelease course={course} accountId="owner" onSaved={() => {}} />);
    await click(/Prepare a visitor copy/); await click(/Save the visitor copy/);
    fireEvent.click(screen.getByRole("checkbox", { name: /checked these explanations/ }));
    expect((screen.getByRole("button", { name: /Approve and offer/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lets the owner keep a source back, shows a refusal, and ends an offer", async () => {
    render(<VisitorRelease course={course} accountId="owner" onSaved={() => {}} />);
    await click(/Prepare a visitor copy/);
    fireEvent.click(screen.getByRole("checkbox", { name: /Lecture\.pdf/ }));
    await act(async () => {});
    expect(api.prepare).toHaveBeenLastCalledWith(course, "owner", ["s"], ["owner@example.invalid", "Owner Name"]);
    cleanup();
    api.prepare.mockRejectedValueOnce(new Error("This course has no questions to copy."));
    render(<VisitorRelease course={course} accountId="owner" onSaved={() => {}} />);
    await click(/Prepare a visitor copy/);
    expect(screen.getByRole("alert").textContent).toMatch(/no questions to copy/);
    cleanup();
    api.state.mockResolvedValue("offered");
    render(<VisitorRelease course={course} accountId="owner" onSaved={() => {}} />);
    await click(/Stop offering/);
    expect(api.offer).toHaveBeenCalledWith(course, false, "owner");
    expect(screen.getByRole("status").textContent).toMatch(/ended/);
  });

  it("shows nothing on a backend that has no visitor releases", async () => {
    api.state.mockResolvedValue("unavailable");
    const view = render(<VisitorRelease course={course} accountId="owner" onSaved={() => {}} />);
    await act(async () => {});
    expect(view.container.textContent).toBe("");
  });

  it("invalidates the previous copy when a source change fails and lets the owner correct it", async () => {
    render(<VisitorRelease course={course} accountId="owner" onSaved={() => {}} />);
    await click(/Prepare a visitor copy/);
    api.prepare.mockRejectedValueOnce(new Error("No visitor questions remain."));
    fireEvent.click(screen.getByRole("checkbox", { name: /Lecture\.pdf/ }));
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toMatch(/No visitor questions remain/);
    expect(screen.queryByRole("button", { name: /Save the visitor copy/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Approve and offer/ })).toBeNull();
    expect(api.upload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Lecture\.pdf/ }));
    await act(async () => {});
    expect(api.prepare).toHaveBeenLastCalledWith(course, "owner", [], ["owner@example.invalid", "Owner Name"]);
    await click(/Save the visitor copy/);
    expect(api.upload).toHaveBeenCalledWith(successor, "owner", expect.any(Function));
  });
});
