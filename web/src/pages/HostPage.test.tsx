// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOperatorDashboard, resolveReport, searchOperatorAccounts, type OperatorAccount, type OperatorDashboard } from "../lib/operator/hostClient";
import { HostPage } from "./HostPage";

const academicReview = vi.hoisted(() => ({
  canReview: vi.fn(), list: vi.fn(), preview: vi.fn(), decide: vi.fn(),
}));
vi.mock("../lib/academicLibrary/reviewQueue", () => ({
  canReviewAcademicCourses: academicReview.canReview,
  listAcademicReviewQueue: academicReview.list,
  previewAcademicReview: academicReview.preview,
  decideAcademicReview: academicReview.decide,
}));
vi.mock("../lib/academicLibrary/client", () => ({ downloadAcademicCourse: vi.fn() }));
vi.mock("../lib/academicLibrary/explanationReview", () => ({ inspectStoredRevisionExplanations: vi.fn() }));
vi.mock("../lib/academicLibrary/accountScope", () => ({ academicAccountScope: vi.fn() }));

vi.mock("../lib/account/accountStore", () => ({
  useAccount: (select: (state: { user: { id: string } }) => unknown) => select({ user: { id: "verified-account" } }),
}));
vi.mock("../lib/operator/hostClient", () => ({
  useAccountIdentity: () => "verified-account",
  loadOperatorDashboard: vi.fn(),
  searchOperatorAccounts: vi.fn(),
  resolveReport: vi.fn(),
  setOperatorAI: vi.fn(),
  setOperatorRole: vi.fn(),
}));
vi.mock("../components/questions/QuestionSetLibraryReviewQueue", () => ({ QuestionSetLibraryReviewQueue: () => null }));
vi.mock("../components/tracker/AcademicReviewQueue", async importOriginal => {
  const { AcademicReviewQueue } = await importOriginal<typeof import("../components/tracker/AcademicReviewQueue")>();
  // Keep the Host mounting boundary observable while exercising the queue's
  // independent reviewer permission and exact-revision approval checks.
  return { AcademicReviewQueue: () => <section aria-label="Academic course approval"><AcademicReviewQueue /></section> };
});
vi.mock("../components/dashboard/JournalFeedbackReview", () => ({ JournalFeedbackReview: () => null }));

const dashboard = (role: "owner" | "admin" | "moderator"): OperatorDashboard => ({
  role,
  overview: {
    role, registered_accounts: role === "owner" ? 3 : null, shared_profiles: 0,
    shared_posts: 0, reports_pending: 1, academic_review_pending: 0,
    academic_approved: 0, ai_requests_7d: role === "owner" ? 0 : null,
  },
  accounts: [], queue: [], audit: [],
  reports: [{
    post_id: "post-id", author_handle: "learner", post_kind: "progress",
    reason: "spam", note: "Please review", reports: 1,
    latest_at: "2026-11-02T00:00:00Z",
  }],
});

const account = (id: string, name: string): OperatorAccount => ({
  user_id: id, email: `${id}@example.invalid`, display_name: name, role: null,
  created_at: "2026-11-01T00:00:00Z", last_sign_in_at: null,
  ai_enabled: true, ai_daily_limit: 60, ai_used_today: 0,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  academicReview.canReview.mockReset().mockResolvedValue(false);
  academicReview.list.mockReset().mockResolvedValue([]);
  academicReview.preview.mockReset();
  vi.mocked(resolveReport).mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("Host page authorization and moderation", () => {
  it("does not turn host ownership into academic reviewer permission", async () => {
    vi.mocked(loadOperatorDashboard).mockResolvedValue(dashboard("owner"));
    render(<HostPage />);
    await waitFor(() => expect(academicReview.canReview).toHaveBeenCalledWith("verified-account"));
    expect(academicReview.list).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Submitted course review" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve this revision" })).toBeNull();
  });

  it("opens exact submitted revisions in Host while keeping approval gated on review", async () => {
    const user = userEvent.setup();
    const submission = {
      id: "course-1", current_revision_id: "revision-1", title: "Source-reviewed course",
      module: "GOER", term: "Term 5", owner_display_name: "Course owner",
      ready_questions: 12, review_questions: 3, submitted_at: "2026-11-16T12:00:00Z",
    };
    const owner = dashboard("owner");
    vi.mocked(loadOperatorDashboard).mockResolvedValue({
      ...owner, overview: { ...owner.overview!, academic_review_pending: 1 },
    });
    academicReview.canReview.mockResolvedValue(true);
    academicReview.list.mockResolvedValue([submission]);
    academicReview.preview.mockResolvedValue({
      id: submission.current_revision_id, collection_id: submission.id,
      template_text: "Week 1\nLecture 1: Synthetic review plan",
      ready_questions: 12, review_questions: 3,
    });
    render(<HostPage />);
    const queue = await screen.findByRole("region", { name: "Submitted course review" });
    await user.click(await within(queue).findByRole("button", { name: "Open preview" }));
    expect(academicReview.preview).toHaveBeenCalledWith(submission, "verified-account");
    expect(await within(queue).findByRole("button", { name: "Download review copy" })).toBeTruthy();
    expect((within(queue).getByRole("button", { name: "Check stored explanations" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(queue).getByRole("button", { name: "Approve this revision" }) as HTMLButtonElement).disabled).toBe(true);
    expect(academicReview.decide).not.toHaveBeenCalled();
    expect(screen.getByText("2 items in Community submission and moderation queues.")).toBeTruthy();
  });

  it("finds an older account through server search and restores the recent view when cleared", async () => {
    const user = userEvent.setup();
    const older = deferred<OperatorAccount[]>();
    const recentAccounts = Array.from({ length: 100 }, (_, index) =>
      account(`recent-${index}`, index === 0 ? "Recent student" : `Recent student ${index}`));
    vi.mocked(loadOperatorDashboard).mockResolvedValue({ ...dashboard("owner"), accounts: recentAccounts });
    vi.mocked(searchOperatorAccounts).mockReturnValue(older.promise);
    render(<HostPage />);
    const input = await screen.findByRole("searchbox", { name: "Find account" });
    expect(screen.getByText("Recent student")).toBeTruthy();
    await user.type(input, "older");
    expect(screen.getByRole("status", { name: "" }).textContent).toContain("Searching all accounts");
    await waitFor(() => expect(searchOperatorAccounts).toHaveBeenCalledWith("verified-account", "older"));
    await act(async () => { older.resolve([account("older", "Older student")]); });
    expect(screen.getByText("Older student")).toBeTruthy();
    expect(screen.queryByText("Recent student")).toBeNull();
    await user.clear(input);
    expect(screen.getByText("Recent student")).toBeTruthy();
  });

  it("ignores a stale search response and offers retry for a failed current query", async () => {
    const user = userEvent.setup();
    const first = deferred<OperatorAccount[]>();
    vi.mocked(loadOperatorDashboard).mockResolvedValue(dashboard("owner"));
    vi.mocked(searchOperatorAccounts).mockImplementation((_id, query) => query === "first" ? first.promise : Promise.reject(new Error("Connection lost")));
    render(<HostPage />);
    const input = await screen.findByRole("searchbox", { name: "Find account" });
    await user.type(input, "first");
    await waitFor(() => expect(searchOperatorAccounts).toHaveBeenCalledWith("verified-account", "first"));
    await user.clear(input);
    await user.type(input, "second");
    await act(async () => { first.resolve([account("first", "Stale result")]); });
    expect(screen.queryByText("Stale result")).toBeNull();
    expect((await screen.findByRole("alert")).textContent).toContain("Connection lost");
    await user.click(screen.getByRole("button", { name: "Retry search" }));
    await waitFor(() => expect(searchOperatorAccounts).toHaveBeenCalledTimes(3));
  });

  it("shows a clear empty state after a full-directory search finds no account", async () => {
    const user = userEvent.setup();
    vi.mocked(loadOperatorDashboard).mockResolvedValue({ ...dashboard("owner"), accounts: [account("recent", "Recent student")] });
    vi.mocked(searchOperatorAccounts).mockResolvedValue([]);
    render(<HostPage />);
    await user.type(await screen.findByRole("searchbox", { name: "Find account" }), "missing");
    expect(await screen.findByText("No accounts match that name or email.")).toBeTruthy();
    expect(screen.queryByText("Recent student")).toBeNull();
  });

  it("shows the Project CEO badge only after the role readback succeeds", async () => {
    let respond!: (value: OperatorDashboard) => void;
    vi.mocked(loadOperatorDashboard).mockReturnValue(new Promise(resolve => { respond = resolve; }));
    render(<HostPage />);
    expect(screen.getByRole("main", { name: "Host dashboard" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Host dashboard", level: 1 })).toBeTruthy();
    const banner = document.querySelector(".host-banner");
    expect(banner).not.toBeNull();
    expect(within(banner as HTMLElement).queryByText("Project CEO")).toBeNull();
    expect(screen.queryByRole("region", { name: "Academic course approval" })).toBeNull();
    await act(async () => { respond(dashboard("owner")); });
    await waitFor(() => expect(within(banner as HTMLElement).getByText("Project CEO")).toBeTruthy());
    expect(screen.getByRole("region", { name: "Academic course approval" })).toBeTruthy();
    expect(screen.getByText("1 item in Community submission and moderation queues.")).toBeTruthy();
  });

  it.each(["admin", "moderator"] as const)("does not mount the CEO course review surface for %s", async role => {
    vi.mocked(loadOperatorDashboard).mockResolvedValue(dashboard(role));
    render(<HostPage />);
    await screen.findByRole("heading", { name: "Attention queue" });
    expect(screen.queryByRole("region", { name: "Academic course approval" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Community QBank submissions" })).toBeTruthy();
  });

  it("keeps every overview count visible while separating the attention queue", async () => {
    const moderator = dashboard("moderator");
    vi.mocked(loadOperatorDashboard).mockResolvedValue({
      ...moderator,
      overview: { ...moderator.overview!, academic_review_pending: 2, shared_profiles: 4 },
    });
    render(<HostPage />);
    expect(await screen.findByRole("heading", { name: "Attention queue", level: 2 })).toBeTruthy();
    expect(screen.getByText("3 items in Community submission and moderation queues.")).toBeTruthy();
    const overview = document.querySelector(".host-overview");
    expect(overview).not.toBeNull();
    for (const label of ["Community submissions", "Moderation reports", "Registered accounts", "Community profiles", "AI requests, 7 days", "Approved Community collections"]) {
      expect(within(overview as HTMLElement).getByText(label)).toBeTruthy();
    }
    expect(within(overview as HTMLElement).getAllByText("Restricted")).toHaveLength(2);
  });

  it("requires a reason before a moderator can dismiss a reported post", async () => {
    const user = userEvent.setup();
    vi.mocked(loadOperatorDashboard).mockResolvedValue(dashboard("moderator"));
    render(<HostPage />);
    const dismiss = await screen.findByRole("button", { name: "Dismiss report" });
    expect((dismiss as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByRole("textbox", { name: /Reason for resolving @learner's report/ }), "Documented false report");
    expect((dismiss as HTMLButtonElement).disabled).toBe(false);
    await user.click(dismiss);
    await waitFor(() => expect(resolveReport).toHaveBeenCalledWith(
      "verified-account", "post-id", "dismiss", "Documented false report",
    ));
  });
});
