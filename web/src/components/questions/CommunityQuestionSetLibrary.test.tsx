// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommunityQuestionSetLibrary } from "./CommunityQuestionSetLibrary";
import { QuestionSetLibrarySubmitDialog } from "./QuestionSetLibrarySubmitDialog";
import type { QuestionRecord } from "../../lib/questions";
import type { QuestionSet } from "../../lib/library";

const mock = vi.hoisted(() => ({
  sets: [] as QuestionSet[],
  questions: [] as QuestionRecord[],
  accountId: "account-1", observers: new Set<(state: { user: { id: string } }) => void>(), search: vi.fn(), preview: vi.fn(), authorize: vi.fn(), like: vi.fn(), commit: vi.fn(), owned: vi.fn(), submit: vi.fn(), withdraw: vi.fn(),
}));
vi.mock("../../lib/account/accountStore", () => {
  const accountState = () => ({ user: { id: mock.accountId } });
  return {
    // Mirror both Zustand's selector and imperative getState. Updating the
    // account before rerender reproduces the stale-handler click interval.
    useAccount: Object.assign(
      (selector: (state: ReturnType<typeof accountState>) => unknown) => selector(accountState()),
      { getState: accountState, subscribe: (listener: (state: ReturnType<typeof accountState>) => void) => {
        mock.observers.add(listener);
        return () => { mock.observers.delete(listener); };
      } },
    ),
  };
});
vi.mock("../../lib/sharing/questionSetLibrary", () => ({
  searchQuestionSetLibrary: mock.search,
  loadQuestionSetLibraryPreview: mock.preview,
  authorizeQuestionSetLibraryImport: mock.authorize,
  setQuestionSetLibraryLike: mock.like,
  listMyQuestionSetSubmissions: mock.owned,
  submitQuestionSetToLibrary: mock.submit,
  withdrawQuestionSetSubmission: mock.withdraw,
}));
vi.mock("../../lib/store", () => ({
  useStore: Object.assign(() => ({}), { getState: () => ({ questionSets: mock.sets, questions: mock.questions, commitSharedQuestionSetImport: mock.commit }) }),
}));

const summary = {
  id: "00000000-0000-4000-8000-000000000011", title: "Synthetic practice", credit: "Test author",
  tags: ["sample"], questionCount: 1, approvedAt: "2026-11-01T12:00:00Z", likes: 2, liked: false,
};
const snapshot = {
  shareFormatVersion: 1, title: summary.title, tags: ["sample"], orderedQuestionIds: ["shared-question-1"],
  questions: [{ id: "shared-question-1", stem: "Which synthetic answer is supported?",
    options: [{ key: "A", text: "First" }, { key: "B", text: "Second" }], correctKey: "B", correctAnswerText: "Second", tags: [], citation: "Synthetic source" }],
  createdAt: "2026-11-01T12:00:00Z", copyrightNotice: "Synthetic test content",
};

beforeEach(() => {
  vi.clearAllMocks();
  mock.accountId = "account-1";
  mock.sets = [];
  mock.questions = [];
  mock.observers.clear();
  mock.search.mockResolvedValue([summary]);
  mock.preview.mockResolvedValue({ id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2 });
  mock.authorize.mockImplementation(async (_account: string, selected: unknown) => selected);
  mock.like.mockResolvedValue(undefined);
  mock.commit.mockResolvedValue({ ok: true, message: "Saved" });
  mock.owned.mockResolvedValue([]);
});
afterEach(cleanup);

describe("Community Question Set Library", () => {
  const savedSet: QuestionSet = {
    id: "saved-set", title: "Saved synthetic practice", questionIds: ["local-q1"], sourceDocumentIds: [],
    tags: [], parserWarnings: [], aiEnhanced: false, createdAt: "2026-11-09T12:00:00Z",
    importProvenance: { version: 1, shareId: summary.id, contentDigest: "a".repeat(64) },
  };
  // Match actual saved imported source content; an ID-only mock cannot catch
  // incorrect answers silently bound to the original learner attempts.
  const savedQuestion: QuestionRecord = {
    id: "local-q1", source: "imported", stem: snapshot.questions[0].stem,
    options: snapshot.questions[0].options.map(choice => ({ ...choice })),
    correctKey: "B", correctAnswerText: "Second", tags: [], citation: "Synthetic source",
    status: "unseen", attempts: [], createdAt: "2026-11-09T12:00:00Z", updatedAt: "2026-11-09T12:00:00Z",
  };

  it("opens the exact saved copy directly in practice after a cloud import", async () => {
    const onPractice = vi.fn();
    mock.commit.mockImplementationOnce(async () => {
      mock.sets = [savedSet];
      mock.questions = [savedQuestion];
      return { ok: true, questionSetId: savedSet.id };
    });
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add to my AXOM" }));
    fireEvent.click(await screen.findByRole("button", { name: "Practice this set" }));
    expect(onPractice).toHaveBeenCalledWith(savedSet);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens an existing saved import when a restored UUID uses different hex casing", async () => {
    const publicationId = "a1111111-b222-4222-8222-c33333333333";
    const restoredSet: QuestionSet = {
      ...savedSet,
      importProvenance: { version: 1, shareId: publicationId.toUpperCase(), contentDigest: "A".repeat(64) },
    };
    mock.sets = [restoredSet];
    mock.questions = [savedQuestion];
    mock.search.mockResolvedValueOnce([{ ...summary, id: publicationId }]);
    mock.preview.mockResolvedValueOnce({
      id: publicationId, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2,
    });
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    fireEvent.click(await screen.findByRole("button", { name: "Practice this set" }));
    expect(onPractice).toHaveBeenCalledWith(restoredSet);
    expect(mock.commit).not.toHaveBeenCalled();
    expect(mock.sets).toEqual([restoredSet]);
    expect(mock.questions).toEqual([savedQuestion]);
  });

  it("detects duplicate saved receipts even when only UUID casing differs", async () => {
    const publicationId = "a1111111-b222-4222-8222-c33333333333";
    const first: QuestionSet = {
      ...savedSet,
      importProvenance: { version: 1, shareId: publicationId, contentDigest: "a".repeat(64) },
    };
    const duplicate: QuestionSet = {
      ...savedSet, id: "duplicate-saved-set",
      importProvenance: { version: 1, shareId: publicationId.toUpperCase(), contentDigest: "a".repeat(64) },
    };
    mock.sets = [first, duplicate];
    mock.questions = [savedQuestion];
    mock.search.mockResolvedValueOnce([{ ...summary, id: publicationId }]);
    mock.preview.mockResolvedValueOnce({
      id: publicationId, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2,
    });
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Saved copy needs recovery");
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(onPractice).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saved copy needs recovery" }).hasAttribute("disabled")).toBe(true);
    expect(mock.commit).not.toHaveBeenCalled();
    expect(mock.sets).toEqual([first, duplicate]);
  });

  it.each([
    ["unsupported receipt version", { version: 2, shareId: summary.id, contentDigest: "a".repeat(64) }],
    ["invalid receipt digest", { version: 1, shareId: summary.id, contentDigest: "corrupt" }],
    ["case-variant unsupported receipt", { version: 2, shareId: summary.id.toUpperCase(), contentDigest: "a".repeat(64) }],
  ])("shows recovery before import for %s", async (_case, receipt) => {
    const malformed = { ...savedSet, importProvenance: receipt } as unknown as QuestionSet;
    mock.sets = [malformed];
    mock.questions = [savedQuestion];
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Saved copy needs recovery");
    expect(screen.getByRole("button", { name: "Saved copy needs recovery" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(onPractice).not.toHaveBeenCalled();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(mock.sets).toEqual([malformed]);
    expect(mock.questions).toEqual([savedQuestion]);
  });

  it("holds a valid imported copy if a malformed receipt also claims the publication", async () => {
    const malformed = { ...savedSet, id: "damaged-copy",
      importProvenance: { version: 2, shareId: summary.id, contentDigest: "a".repeat(64) },
    } as unknown as QuestionSet;
    mock.sets = [savedSet, malformed];
    mock.questions = [savedQuestion];
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Saved copy needs recovery");
    expect(screen.queryByRole("button", { name: "Already in my AXOM" })).toBeNull();
    expect(screen.getByRole("button", { name: "Saved copy needs recovery" }).hasAttribute("disabled")).toBe(true);
    expect(mock.commit).not.toHaveBeenCalled();
    expect(mock.sets).toEqual([savedSet, malformed]);
  });

  it.each([
    ["unsupported version", { version: 2, shareId: summary.id, contentDigest: "a".repeat(64) }],
    ["invalid digest", { version: 1, shareId: summary.id.toUpperCase(), contentDigest: "corrupt" }],
  ])("holds a saved set when its receipt becomes %s between preview and Practice", async (_case, receipt) => {
    mock.sets = [savedSet];
    mock.questions = [savedQuestion];
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByRole("button", { name: "Practice this set" });
    const damaged = { ...savedSet, importProvenance: receipt } as unknown as QuestionSet;
    mock.sets = [damaged];
    fireEvent.click(screen.getByRole("button", { name: "Practice this set" }));
    expect(onPractice).not.toHaveBeenCalled();
    expect((await screen.findByRole("button", { name: "Saved copy needs recovery" })).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
    expect(screen.getByText(/This saved set has an invalid import receipt/)).toBeTruthy();
    expect(mock.authorize).not.toHaveBeenCalled();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(mock.sets).toEqual([damaged]);
    expect(mock.questions).toEqual([savedQuestion]);
  });

  it("holds a saved set when a conflicting receipt appears after preview", async () => {
    mock.sets = [savedSet];
    mock.questions = [savedQuestion];
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByRole("button", { name: "Practice this set" });
    const duplicate = { ...savedSet, id: "late-duplicate",
      importProvenance: { version: 2, shareId: summary.id, contentDigest: "a".repeat(64) },
    } as unknown as QuestionSet;
    mock.sets = [savedSet, duplicate];
    fireEvent.click(screen.getByRole("button", { name: "Practice this set" }));
    expect(onPractice).not.toHaveBeenCalled();
    expect((await screen.findByRole("button", { name: "Saved copy needs recovery" })).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
    expect(screen.getByText(/Multiple saved copies reference this publication/)).toBeTruthy();
    expect(mock.authorize).not.toHaveBeenCalled();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(mock.sets).toEqual([savedSet, duplicate]);
    expect(mock.questions).toEqual([savedQuestion]);
  });

  it("keeps the preview recoverable if the saved copy was removed before practice", async () => {
    mock.sets = [savedSet];
    mock.questions = [savedQuestion];
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByRole("button", { name: "Practice this set" });
    mock.sets = [];
    fireEvent.click(screen.getByRole("button", { name: "Practice this set" }));
    expect(onPractice).not.toHaveBeenCalled();
    expect((await screen.findByRole("alert")).textContent).toContain("Add it again to practice");
    expect(screen.getByRole("button", { name: "Add to my AXOM" }).hasAttribute("disabled")).toBe(false);
  });

  it.each(["missing", "duplicate"] as const)("retires Practice when %s saved member records appear after preview", async (failure) => {
    mock.sets = [savedSet];
    mock.questions = [savedQuestion];
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByRole("button", { name: "Practice this set" });
    mock.questions = failure === "missing" ? [] : [savedQuestion, savedQuestion];
    fireEvent.click(screen.getByRole("button", { name: "Practice this set" }));
    expect(onPractice).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saved copy needs recovery" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Already in my AXOM" })).toBeNull();
    expect(screen.getByText(/This saved set has missing or duplicate question records/)).toBeTruthy();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(mock.sets).toEqual([savedSet]);
    expect(mock.questions).toEqual(failure === "missing" ? [] : [savedQuestion, savedQuestion]);
  });

  it("distinguishes a saved edition mismatch from missing records on preview", async () => {
    mock.sets = [savedSet];
    mock.questions = [savedQuestion];
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: { ...snapshot, questions: [
        { ...snapshot.questions[0], explanation: "A revised synthetic explanation." },
      ] }, contentDigest: "b".repeat(64), status: "approved", reviewRevision: 5,
    });
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Saved edition differs");
    expect(screen.getByRole("button", { name: "Saved edition differs" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Saved copy needs recovery" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
    expect(mock.authorize).not.toHaveBeenCalled();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(onPractice).not.toHaveBeenCalled();
    expect(mock.sets).toEqual([savedSet]);
    expect(mock.questions).toEqual([savedQuestion]);
  });

  it.each([{ questions: [] }, { questions: [savedQuestion, savedQuestion] }])("prioritizes missing or duplicate membership over a different edition digest (%#)", async ({ questions }) => {
    mock.sets = [savedSet];
    mock.questions = questions;
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot, contentDigest: "b".repeat(64), status: "approved", reviewRevision: 5,
    });
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Saved copy needs recovery");
    expect(screen.queryByRole("button", { name: "Saved edition differs" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(onPractice).not.toHaveBeenCalled();
  });

  it("retires Practice when the saved import digest changes after preview", async () => {
    mock.sets = [savedSet];
    mock.questions = [savedQuestion];
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByRole("button", { name: "Practice this set" });
    const changedSet: QuestionSet = {
      ...savedSet, importProvenance: { version: 1, shareId: summary.id, contentDigest: "b".repeat(64) },
    };
    mock.sets = [changedSet];
    fireEvent.click(screen.getByRole("button", { name: "Practice this set" }));
    expect(onPractice).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saved edition differs" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(screen.getByText(/no longer matches the preview/)).toBeTruthy();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(mock.sets).toEqual([changedSet]);
    expect(mock.questions).toEqual([savedQuestion]);
  });

  it.each([
    ["missing", []],
    ["duplicate", [savedQuestion, savedQuestion]],
  ])("does not launch practice with %s imported question records after restoration", async (_failure, questions) => {
    mock.sets = [savedSet];
    mock.questions = questions;
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect(onPractice).not.toHaveBeenCalled();
    expect((await screen.findByRole("alert")).textContent).toContain("Recover the original Question Bank records");
    // A partial restore must be visible before Practice, not only afterward.
    expect(mock.sets).toEqual([savedSet]);
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(screen.getByRole("button", { name: "Saved copy needs recovery" }).hasAttribute("disabled")).toBe(true);
    expect(mock.commit).not.toHaveBeenCalled();
  });

  it.each([
    ["duplicate receipts for the same approved digest", "a".repeat(64)],
    ["conflicting receipts for a different digest", "b".repeat(64)],
  ])("holds imported practice with %s instead of selecting the first receipt", async (_case, otherDigest) => {
    const conflictingSet: QuestionSet = {
      ...savedSet, id: "second-saved-set",
      importProvenance: { version: 1, shareId: summary.id, contentDigest: otherDigest },
    };
    mock.sets = [savedSet, conflictingSet];
    mock.questions = [savedQuestion];
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Saved copy needs recovery");
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(onPractice).not.toHaveBeenCalled();
    expect(mock.sets).toEqual([savedSet, conflictingSet]);
    expect(mock.questions).toEqual([savedQuestion]);
    // Preserve original IDs, learner attempts and import receipts. A
    // click-time ambiguity must not trigger a replacement cloud import.
    expect(mock.commit).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
  });

  it.each([
    ["a changed reviewed answer key", { ...savedQuestion, correctKey: "A", correctAnswerText: "First" }],
    ["a changed clinical stem", { ...savedQuestion, stem: "An unrelated clinical question?" }],
    ["reordered answer options", { ...savedQuestion, options: [...savedQuestion.options].reverse() }],
    ["an unreviewed explanation", { ...savedQuestion, explanation: "An unsourced replacement rationale." }],
    ["a changed source citation", { ...savedQuestion, citation: "Different unreviewed source" }],
  ])("refuses practice when restored content has %s despite the original question ID", async (_change, changedQuestion) => {
    mock.sets = [savedSet];
    mock.questions = [savedQuestion];
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByRole("button", { name: "Practice this set" });
    // Still verify changes that occur between preview and the practice click.
    mock.questions = [changedQuestion];
    fireEvent.click(screen.getByRole("button", { name: "Practice this set" }));
    expect(onPractice).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saved copy needs recovery" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Practice this set" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Already in my AXOM" })).toBeNull();
    expect(screen.getByText(/This saved set's reviewed question text/).textContent).toContain("no longer match the approved publication");
    expect(mock.sets).toEqual([savedSet]);
    expect(mock.questions).toEqual([changedQuestion]);
    expect(mock.commit).not.toHaveBeenCalled();
  });

  it("preserves learner-owned notes and flags when reviewed question content is intact", async () => {
    const annotatedQuestion = { ...savedQuestion, notes: "Keep my private reasoning", marked: true };
    mock.sets = [savedSet];
    mock.questions = [annotatedQuestion];
    const onPractice = vi.fn();
    render(<CommunityQuestionSetLibrary onPractice={onPractice} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    fireEvent.click(await screen.findByRole("button", { name: "Practice this set" }));
    expect(onPractice).toHaveBeenCalledWith(savedSet);
    expect(mock.questions).toEqual([annotatedQuestion]);
    expect(mock.commit).not.toHaveBeenCalled();
  });

  it("searches approved listings, opens a safe preview, imports, and likes", async () => {
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    expect(await screen.findByRole("heading", { name: "Synthetic practice" })).toBeTruthy();
    await user.type(screen.getByRole("searchbox", { name: "Search Community Question Sets" }), "sample");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mock.search).toHaveBeenCalledWith("account-1", "sample", 0));
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    expect(await screen.findByText("Which synthetic answer is supported?")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledWith(expect.objectContaining({
      identity: { shareId: summary.id, contentDigest: "a".repeat(64) },
    })));
    expect(screen.getByRole("button", { name: "Already in my AXOM" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Like Synthetic practice" }));
    await waitFor(() => expect(mock.like).toHaveBeenCalledWith("account-1", summary.id, true));
  });

  it.each([
    { notice: "Contributor assertion: original text only; external figures excluded.", label: "specific" },
    { notice: "Share only material you have permission to distribute.", label: "generic" },
  ])("reveals the $label publication rights notice without representing it as verified license evidence", async ({ notice }) => {
    const approved = { ...snapshot, copyrightNotice: notice };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: approved, contentDigest: "c".repeat(64),
      status: "approved", reviewRevision: 8,
    });
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    const disclosure = screen.getByText(`Recorded snapshot notice: ${notice}`).closest("details");
    expect(disclosure?.open).toBe(false);
    expect(disclosure?.textContent).toContain("not proof of a redistribution license");
    fireEvent.click(screen.getByText("Reveal publication rights notice"));
    expect(disclosure?.open).toBe(true);
    // Inspection is read-only. Import is still authorized from the same
    // revision-bound server snapshot, with the original notice unchanged.
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.commit.mock.calls[0][0].snapshot).toEqual(approved);
    expect(mock.authorize.mock.calls[0][1]).toMatchObject({
      contentDigest: "c".repeat(64), reviewRevision: 8,
    });
    expect(mock.commit.mock.calls[0][0].snapshot.questions[0].correctKey).toBe("B");
  });

  it("keeps answer-bearing authored tags, citations and visual keywords behind deliberate reveal without changing import evidence", async () => {
    const answerBearing = {
      ...snapshot, tags: ["Axillary nerve"],
      questions: [{
        ...snapshot.questions[0],
        citation: "Source chapter: Axillary nerve",
        tags: ["visual:intent:anatomical-schematic", "visual:keyword:axillary nerve"],
      }],
    };
    mock.search.mockResolvedValueOnce([{ ...summary, tags: ["Axillary nerve"] }]);
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: answerBearing, contentDigest: "f".repeat(64),
      status: "approved", reviewRevision: 4,
    });
    render(<CommunityQuestionSetLibrary />);
    const heading = await screen.findByRole("heading", { name: "Synthetic practice" });
    expect(heading.closest("article")?.textContent).not.toContain("Axillary nerve");
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");

    const setTags = screen.getByText("Axillary nerve").closest("details");
    const citation = screen.getByText("Source: Source chapter: Axillary nerve").closest("details");
    const visual = screen.getByText(/Visual intent metadata: anatomical schematic/).closest("details");
    expect(setTags?.open).toBe(false);
    expect(citation?.open).toBe(false);
    expect(visual).toBe(citation);
    expect(screen.getByText("Submitted answer: B").closest("details")).toBe(citation);

    fireEvent.click(screen.getByText("Reveal recorded answer and teaching notes"));
    expect(citation?.open).toBe(true);
    fireEvent.click(screen.getByText("Reveal set topic tags"));
    expect(setTags?.open).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.commit.mock.calls[0][0].snapshot).toEqual(answerBearing);
    expect(mock.commit.mock.calls[0][0].snapshot.questions[0].correctKey).toBe("B");
    expect(mock.authorize.mock.calls[0][1]).toMatchObject({
      contentDigest: "f".repeat(64), reviewRevision: 4,
    });
  });

  it("distinguishes every teaching disclosure in a multi-question keyboard preview", async () => {
    const user = userEvent.setup();
    const many = {
      ...snapshot,
      orderedQuestionIds: ["shared-question-1", "shared-question-2", "shared-question-3"],
      questions: [1, 2, 3].map(number => ({
        ...snapshot.questions[0],
        id: `shared-question-${number}`,
        stem: `Which synthetic answer is supported in question ${number}?`,
      })),
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: many, contentDigest: "b".repeat(64),
      status: "approved", reviewRevision: 3,
    });
    render(<CommunityQuestionSetLibrary />);
    await user.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported in question 3?");

    const disclosures = screen.getAllByText("Reveal recorded answer and teaching notes");
    expect(disclosures).toHaveLength(3);
    disclosures.forEach((control, index) => {
      expect(control.textContent).toContain(`for question ${index + 1}`);
      expect(control.closest("details")?.open).toBe(false);
    });
    // After import disables the primary button, the last question can
    // still be reached from Close with an unambiguous accessible name.
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Already in my AXOM" }).hasAttribute("disabled")).toBe(true));
    screen.getByRole("button", { name: "Close" }).focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(disclosures[2]);
    await user.click(disclosures[2]);
    expect(disclosures[2].closest("details")?.open).toBe(true);
    expect(disclosures[0].closest("details")?.open).toBe(false);
    expect(disclosures[1].closest("details")?.open).toBe(false);
    expect(mock.commit).toHaveBeenCalledOnce();
  });

  it("hands keyboard focus to the first newly revealed question without opening its answer", async () => {
    const user = userEvent.setup();
    const many = {
      ...snapshot,
      orderedQuestionIds: Array.from({ length: 5 }, (_, i) => `shared-question-${i + 1}`),
      questions: Array.from({ length: 5 }, (_, i) => ({
        ...snapshot.questions[0],
        id: `shared-question-${i + 1}`,
        stem: `Focus handoff question ${i + 1}?`,
      })),
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: many, contentDigest: "c".repeat(64),
      status: "approved", reviewRevision: 3,
    });
    render(<CommunityQuestionSetLibrary />);
    await user.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Focus handoff question 3?");
    const reveal = screen.getByRole("button", { name: "Show next 2 questions" });
    await user.click(reveal);

    // Newly inserted questions precede the old reveal button. Moving focus
    // avoids stranding keyboard and screen-reader users after the new batch.
    const newlyRevealed = screen.getByText("Focus handoff question 4?").closest("li");
    expect(document.activeElement).toBe(newlyRevealed);
    expect(newlyRevealed?.getAttribute("tabindex")).toBe("-1");
    const disclosures = screen.getAllByText("Reveal recorded answer and teaching notes");
    expect(disclosures).toHaveLength(5);
    expect(disclosures[3].closest("details")?.open).toBe(false);
    await user.tab();
    expect(document.activeElement).toBe(disclosures[3]);
    expect(mock.authorize).not.toHaveBeenCalled();
    expect(mock.commit).not.toHaveBeenCalled();
  });

  it("ignores a stale reveal click after an account switch", async () => {
    const many = {
      ...snapshot,
      orderedQuestionIds: Array.from({ length: 4 }, (_, i) => `shared-question-${i + 1}`),
      questions: Array.from({ length: 4 }, (_, i) => ({
        ...snapshot.questions[0],
        id: `shared-question-${i + 1}`,
        stem: `Session-scoped question ${i + 1}?`,
      })),
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: many, contentDigest: "d".repeat(64),
      status: "approved", reviewRevision: 3,
    });
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Session-scoped question 3?");
    const oldReveal = screen.getByRole("button", { name: "Show next 1 questions" });
    // A click can arrive before React commits account B. The old closure
    // must not mutate a private A preview during that window.
    mock.accountId = "account-2";
    fireEvent.click(oldReveal);
    expect(screen.queryByText("Session-scoped question 4?")).toBeNull();
    expect(mock.commit).not.toHaveBeenCalled();
  });

  it("inspects all questions in bounded batches while teaching disclosures remain closed", async () => {
    const many = {
      ...snapshot,
      orderedQuestionIds: Array.from({ length: 8 }, (_, i) => `shared-question-${i + 1}`),
      questions: Array.from({ length: 8 }, (_, i) => ({
        ...snapshot.questions[0],
        id: `shared-question-${i + 1}`,
        stem: `Synthetic preview question ${i + 1}?`,
        explanation: `Synthetic explanation ${i + 1} is reviewed for this test.`,
      })),
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: many, contentDigest: "e".repeat(64),
      status: "approved", reviewRevision: 5,
    });
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect(await screen.findByText("Synthetic preview question 3?")).toBeTruthy();
    expect(screen.queryByText("Synthetic preview question 4?")).toBeNull();
    expect(screen.getByText("Showing 3 of 8 questions.")).toBeTruthy();
    expect(screen.getAllByText("Reveal recorded answer and teaching notes")).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "Show next 3 questions" }));
    expect(screen.getByText("Synthetic preview question 6?")).toBeTruthy();
    expect(screen.queryByText("Synthetic preview question 7?")).toBeNull();
    expect(screen.getByText("Showing 6 of 8 questions.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show next 2 questions" }));
    expect(screen.getByText("Synthetic preview question 8?")).toBeTruthy();
    expect(screen.getByText("Showing 8 of 8 questions.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Show next .* questions/ })).toBeNull();
    expect(screen.getAllByText("Reveal recorded answer and teaching notes")).toHaveLength(8);
    for (const disclosure of screen.getAllByText("Reveal recorded answer and teaching notes")) {
      expect(disclosure.closest("details")?.open).toBe(false);
    }
    expect(mock.authorize).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.commit.mock.calls[0][0].snapshot).toEqual(many);
    expect(mock.commit.mock.calls[0][0].identity.contentDigest).toBe("e".repeat(64));
  });

  it("resets full-set preview pagination for a new selection and a reopened publication", async () => {
    const second = { ...summary, id: "00000000-0000-4000-8000-000000000022", title: "Second synthetic publication" };
    const makeSnapshot = (title: string, prefix: string) => ({
      ...snapshot, title,
      orderedQuestionIds: Array.from({ length: 5 }, (_, i) => `${prefix}-${i + 1}`),
      questions: Array.from({ length: 5 }, (_, i) => ({
        ...snapshot.questions[0], id: `${prefix}-${i + 1}`, stem: `${prefix} preview question ${i + 1}?`,
      })),
    });
    const firstSnapshot = makeSnapshot(summary.title, "first");
    const secondSnapshot = makeSnapshot(second.title, "second");
    mock.search.mockResolvedValueOnce([summary, second]);
    mock.preview.mockImplementation((_account: string, id: string) => Promise.resolve({
      id, snapshot: id === summary.id ? firstSnapshot : secondSnapshot,
      contentDigest: id === summary.id ? "a".repeat(64) : "b".repeat(64),
      status: "approved", reviewRevision: 2,
    }));
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: second.title });
    fireEvent.click(screen.getAllByRole("button", { name: "Preview set" })[0]);
    await screen.findByText("first preview question 3?");
    fireEvent.click(screen.getByRole("button", { name: "Show next 2 questions" }));
    expect(screen.getByText("first preview question 5?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Preview set" })[1]);
    expect(await screen.findByText("second preview question 3?")).toBeTruthy();
    expect(screen.queryByText("second preview question 4?")).toBeNull();
    expect(screen.getByText("Showing 3 of 5 questions.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Preview set" })[0]);
    expect(await screen.findByText("first preview question 3?")).toBeTruthy();
    expect(screen.queryByText("first preview question 4?")).toBeNull();
    expect(screen.getByRole("button", { name: "Show next 2 questions" })).toBeTruthy();
    expect(mock.commit).not.toHaveBeenCalled();
  });

  it("keeps answer and topic disclosures keyboard-reachable after import disables its only action", async () => {
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await user.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Already in my AXOM" }).hasAttribute("disabled")).toBe(true));

    const close = screen.getByRole("button", { name: "Close" });
    const answer = screen.getByText("Reveal recorded answer and teaching notes");
    const rights = screen.getByText("Reveal publication rights notice");
    const topics = screen.getByText("Reveal set topic tags");
    expect(answer.closest("details")?.open).toBe(false);
    expect(rights.closest("details")?.open).toBe(false);
    expect(topics.closest("details")?.open).toBe(false);

    // Modal only enumerates buttons, inputs and [tabindex] for its focus trap.
    // A disabled import button must not strand keyboard learners on Close.
    close.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(answer);
    // jsdom does not implement native <summary> Enter activation; verify
    // focus traversal here and the disclosure's toggle via its click default.
    fireEvent.click(answer);
    expect(answer.closest("details")?.open).toBe(true);
    // Rights were added between teaching and tags. Preserve that reachable
    // disclosure rather than skipping it in the keyboard acceptance path.
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(rights);
    fireEvent.click(rights);
    expect(rights.closest("details")?.open).toBe(true);
    expect(screen.getByText("Recorded snapshot notice: Synthetic test content").closest("details")).toBe(rights.closest("details"));
    expect(screen.getByText(/not proof of a redistribution license/).closest("details")).toBe(rights.closest("details"));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(topics);
    fireEvent.click(topics);
    expect(topics.closest("details")?.open).toBe(true);
    // Import still commits the exact reviewed snapshot, not any preview state.
    expect(mock.commit).toHaveBeenCalledOnce();
    expect(mock.commit.mock.calls[0][0].snapshot).toEqual(snapshot);
  });

  it("revokes completed discovery rows, likes and unsent search after an unrendered A to B to A session", async () => {
    const earlier = { ...summary, title: "Previously approved in session A", liked: true, likes: 7 };
    const revalidated = { ...summary, id: "00000000-0000-4000-8000-000000000022",
      title: "Freshly approved in restored session A", liked: false, likes: 0 };
    mock.search.mockResolvedValueOnce([earlier]).mockResolvedValueOnce([revalidated]);
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    expect(await screen.findByRole("heading", { name: earlier.title })).toBeTruthy();
    await user.type(screen.getByRole("searchbox", { name: "Search Community Question Sets" }), "private unsent search");
    await waitFor(() => expect(mock.observers.size).toBe(1));
    const stalePreviewButton = screen.getByRole("button", { name: "Preview set" });
    const staleLikeButton = screen.getByRole("button", { name: "Unlike " + earlier.title });

    // No React render occurs while B is active. ID equality after the round
    // trip must not grant old-session listings, likes or private input access.
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
      // Stale DOM nodes may still dispatch before React commits its reset.
      fireEvent.click(stalePreviewButton);
      fireEvent.click(staleLikeButton);
    });
    expect(mock.preview).not.toHaveBeenCalled();
    expect(mock.like).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: earlier.title })).toBeNull();
    expect((screen.getByRole("searchbox", { name: "Search Community Question Sets" }) as HTMLInputElement).value).toBe("");
    expect(await screen.findByRole("heading", { name: revalidated.title })).toBeTruthy();
    expect(mock.search).toHaveBeenCalledTimes(2);
    expect(mock.search).toHaveBeenLastCalledWith("account-1", "", 0);
    expect(screen.getByRole("button", { name: "Like " + revalidated.title }).getAttribute("aria-pressed")).toBe("false");
  });

  it("drops stale search-field edits dispatched after A to B to A revokes the old listing", async () => {
    const fresh = { ...summary, id: "00000000-0000-4000-8000-000000000044",
      title: "Fresh session listing" };
    mock.search.mockResolvedValueOnce([summary]).mockResolvedValueOnce([fresh]);
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: summary.title });
    const searchField = screen.getByRole("searchbox", { name: "Search Community Question Sets" }) as HTMLInputElement;
    await user.type(searchField, "unsent private draft");
    const staleSubmit = screen.getByRole("button", { name: "Search" });

    // A completed listing still has event handlers attached to the old DOM
    // until React commits its reset. A stale edit must not resurrect the
    // prior session's private search or dispatch it to the restored account.
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
      fireEvent.change(searchField, { target: { value: "stale edit from revoked session" } });
      fireEvent.click(staleSubmit);
    });
    await screen.findByRole("heading", { name: fresh.title });
    // The old form cannot be reused after the session has been revoked,
    // even if a queued stale input/click event arrives after the render.
    const restoredField = screen.getByRole("searchbox", { name: "Search Community Question Sets" }) as HTMLInputElement;
    expect(restoredField).not.toBe(searchField);
    expect(searchField.isConnected).toBe(false);
    expect(staleSubmit.isConnected).toBe(false);
    expect(restoredField.value).toBe("");
    expect(mock.search).toHaveBeenCalledTimes(2);
    expect(mock.search).toHaveBeenLastCalledWith("account-1", "", 0);

    // Revalidated discovery accepts fresh user input in the restored session.
    await user.type(restoredField, "fresh topic");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mock.search).toHaveBeenLastCalledWith("account-1", "fresh topic", 0));
  });

  it("redacts previous-account discovery rows and liked state in the first B commit", async () => {
    const privateA = { ...summary, title: "Account A private liked set", liked: true, likes: 9 };
    const publicB = { ...summary, id: "00000000-0000-4000-8000-000000000022",
      title: "Account B approved set", liked: false, likes: 0 };
    mock.search.mockResolvedValueOnce([privateA]);
    let resolveB!: (value: typeof summary[]) => void;
    mock.search.mockImplementationOnce(() => new Promise(resolve => { resolveB = resolve; }));
    const leakedCommits: string[] = [];
    const recordCommit = () => {
      if (mock.accountId !== "account-2") return;
      const listing = document.querySelector(".qsl-grid")?.textContent ?? "";
      if (listing.includes(privateA.title)) leakedCommits.push(listing);
    };
    const view = render(<Profiler id="community-discovery" onRender={recordCommit}>
      <CommunityQuestionSetLibrary />
    </Profiler>);
    await screen.findByRole("heading", { name: privateA.title });
    expect(screen.getByRole("button", { name: `Unlike ${privateA.title}` }).getAttribute("aria-pressed")).toBe("true");

    // The Profiler examines committed DOM before passive effects can clear A's
    // cached listing. No A title or like control may be visible in B's render.
    act(() => {
      mock.accountId = "account-2";
      view.rerender(<Profiler id="community-discovery" onRender={recordCommit}>
        <CommunityQuestionSetLibrary />
      </Profiler>);
    });
    expect(leakedCommits).toEqual([]);
    expect(screen.queryByRole("heading", { name: privateA.title })).toBeNull();
    expect(screen.queryByRole("button", { name: `Unlike ${privateA.title}` })).toBeNull();
    await waitFor(() => expect(mock.search).toHaveBeenCalledWith("account-2", "", 0));
    await act(async () => { resolveB([publicB]); });
    expect(await screen.findByRole("heading", { name: publicB.title })).toBeTruthy();
    expect(screen.getByRole("button", { name: `Like ${publicB.title}` }).getAttribute("aria-pressed")).toBe("false");
    expect(leakedCommits).toEqual([]);
    expect(mock.like).not.toHaveBeenCalled();
  });

  it("never reuses a previous account's search term or input during an account switch", async () => {
    const user = userEvent.setup();
    const view = render(<CommunityQuestionSetLibrary />);
    const searchField = screen.getByRole("searchbox", { name: "Search Community Question Sets" }) as HTMLInputElement;
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.type(searchField, "private-account-a-topic");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mock.search).toHaveBeenCalledWith("account-1", "private-account-a-topic", 0));

    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
    });
    view.rerender(<CommunityQuestionSetLibrary />);

    // B must not even briefly display A's term or dispatch it before a
    // post-render reset effect has had a chance to run.
    const accountBField = screen.getByRole("searchbox", { name: "Search Community Question Sets" }) as HTMLInputElement;
    expect(accountBField).not.toBe(searchField);
    expect(accountBField.value).toBe("");
    await waitFor(() => expect(mock.search).toHaveBeenCalledWith("account-2", "", 0));
    const bQueries = mock.search.mock.calls
      .filter(([account]) => account === "account-2")
      .map(([, query]) => query);
    expect(bQueries.length).toBeGreaterThan(0);
    expect(bQueries.every(query => query === "")).toBe(true);

    await user.type(accountBField, "account-b-topic");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mock.search).toHaveBeenCalledWith("account-2", "account-b-topic", 0));
  });

  it("revokes delayed search results after an A to B to A account round trip", async () => {
    let resolveSearch!: (value: typeof summary[]) => void;
    mock.search.mockImplementationOnce(() => new Promise(resolve => { resolveSearch = resolve; }));
    render(<CommunityQuestionSetLibrary />);
    await waitFor(() => expect(mock.search).toHaveBeenCalledWith("account-1", "", 0));
    expect(screen.getByText("Loading Question Sets…")).toBeTruthy();

    // Zustand may deliver both transitions before React commits a render.
    // The old listing has account-specific like state and must not reappear.
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    await act(async () => { resolveSearch([{ ...summary, liked: true }]); });
    // The old response is discarded. A fresh default listing may be visible,
    // but its liked state must come from the new account session.
    expect(await screen.findByRole("heading", { name: "Synthetic practice" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Like Synthetic practice" }).getAttribute("aria-pressed")).toBe("false");
    expect(mock.observers.size).toBe(1);
  });

  it("suppresses stale search errors after an account session is revoked", async () => {
    let rejectSearch!: (reason: Error) => void;
    mock.search.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSearch = reject; }));
    render(<CommunityQuestionSetLibrary />);
    await waitFor(() => expect(mock.search).toHaveBeenCalledOnce());

    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    await act(async () => { rejectSearch(new Error("Old account's private query failed")); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Loading Question Sets…")).toBeNull();
    expect(mock.observers.size).toBe(1);
  });

  it("observes account changes for a resolved listing until unmount", async () => {
    const view = render(<CommunityQuestionSetLibrary />);
    expect(await screen.findByRole("heading", { name: "Synthetic practice" })).toBeTruthy();
    await waitFor(() => expect(mock.observers.size).toBe(1));
    view.unmount();
    expect(mock.observers.size).toBe(0);
  });

  it("does not skip discovery pages on repeated Load more clicks before React commits", async () => {
    const first = Array.from({ length: 24 }, (_, index) => ({
      ...summary, id: `first-${index}`, title: `First page ${index}`,
    }));
    const second = Array.from({ length: 24 }, (_, index) => ({
      ...summary, id: `second-${index}`, title: `Second page ${index}`,
    }));
    let finishSecond!: (value: typeof first) => void;
    mock.search.mockResolvedValueOnce(first);
    mock.search.mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve; }));
    mock.search.mockResolvedValueOnce([]);
    render(<CommunityQuestionSetLibrary />);
    const load = await screen.findByRole("button", { name: "Load more sets" });

    act(() => {
      fireEvent.click(load);
      fireEvent.click(load);
    });
    await waitFor(() => expect(mock.search).toHaveBeenCalledWith("account-1", "", 24));
    expect(mock.search.mock.calls.filter(([, , page]) => page === 24)).toHaveLength(1);
    expect(mock.search.mock.calls.some(([, , page]) => page === 48)).toBe(false);

    await act(async () => { finishSecond(second); });
    expect(await screen.findByRole("heading", { name: "Second page 23" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load more sets" }));
    await waitFor(() => expect(mock.search).toHaveBeenCalledWith("account-1", "", 48));
    expect(mock.search.mock.calls.filter(([, , page]) => page === 24)).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "First page 0" })).toBeTruthy();
  });

  it("retries the failed discovery page rather than advancing past missing publications", async () => {
    const page = Array.from({ length: 24 }, (_, index) => ({
      ...summary, id: `page0-${index}`, title: `Page zero ${index}`,
    }));
    mock.search.mockResolvedValueOnce(page);
    mock.search.mockRejectedValueOnce(new Error("Page temporarily unavailable"));
    mock.search.mockResolvedValueOnce([{ ...summary, title: "Recovered page 24" }]);
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more sets" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Page temporarily unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Load more sets" }));
    expect(await screen.findByRole("heading", { name: "Recovered page 24" })).toBeTruthy();
    expect(mock.search.mock.calls.filter(([, , pageOffset]) => pageOffset === 24)).toHaveLength(2);
    expect(mock.search.mock.calls.some(([, , pageOffset]) => pageOffset === 48)).toBe(false);
    expect(screen.getByRole("heading", { name: "Page zero 0" })).toBeTruthy();
  });

  it("does not paginate stale listings during an immediate Refresh", async () => {
    const page = Array.from({ length: 24 }, (_, index) => ({
      ...summary, id: `old-${index}`, title: `Old listing ${index}`,
    }));
    let finishRefresh!: (value: typeof page) => void;
    mock.search.mockResolvedValueOnce(page);
    mock.search.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
    render(<CommunityQuestionSetLibrary />);
    const load = await screen.findByRole("button", { name: "Load more sets" });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      fireEvent.click(load);
    });
    await waitFor(() => expect(mock.search).toHaveBeenCalledTimes(2));
    expect(mock.search.mock.calls.every(([, , requestedOffset]) => requestedOffset === 0)).toBe(true);
    await act(async () => { finishRefresh([]); });
    expect(screen.queryByRole("button", { name: "Load more sets" })).toBeNull();
  });

  it("refuses a stale account's pagination click before a new session renders", async () => {
    mock.search.mockResolvedValueOnce(Array.from({ length: 24 }, (_, index) => ({
      ...summary, id: `account-a-${index}`, title: `Account A page ${index}`,
    })));
    render(<CommunityQuestionSetLibrary />);
    const load = await screen.findByRole("button", { name: "Load more sets" });
    mock.accountId = "account-2";
    fireEvent.click(load);
    expect(mock.search).toHaveBeenCalledTimes(1);
    expect(mock.search).not.toHaveBeenCalledWith("account-2", "", 24);
  });

  it("redacts a failed account A preview before the first account B commit", async () => {
    const privateFailure = "Private account A preview diagnostic";
    mock.preview.mockRejectedValueOnce(new Error(privateFailure));
    const leakedCommits: string[] = [];
    const checkCommitted = () => {
      if (mock.accountId === "account-2" && document.body.textContent?.includes(privateFailure))
        leakedCommits.push(privateFailure);
    };
    const view = render(<Profiler id="community-preview-error" onRender={checkCommitted}>
      <CommunityQuestionSetLibrary />
    </Profiler>);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect((await screen.findByRole("alert")).textContent).toContain(privateFailure);

    // The first new-account commit runs before the account reset effect.
    // A failure is not an approved preview and must not bypass ownership gating.
    act(() => {
      mock.accountId = "account-2";
      view.rerender(<Profiler id="community-preview-error" onRender={checkCommitted}>
        <CommunityQuestionSetLibrary />
      </Profiler>);
    });
    expect(leakedCommits).toEqual([]);
    expect(screen.queryByText(privateFailure)).toBeNull();
  });

  it("revokes a failed preview after an unrendered A to B to A session transition", async () => {
    const privateFailure = "Previous account session preview error";
    mock.preview.mockRejectedValueOnce(new Error(privateFailure));
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect((await screen.findByRole("alert")).textContent).toContain(privateFailure);
    await waitFor(() => expect(mock.observers.size).toBe(2));

    // No intervening React render is required for the old session to be
    // invalidated. Equality of account IDs after the round trip is insufficient.
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    expect(screen.queryByText(privateFailure)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mock.observers.size).toBe(1);
  });

  it("uses the latest same-batch preview selection despite out-of-order responses", async () => {
    const another = { ...summary, id: "00000000-0000-4000-8000-000000000022", title: "Second synthetic set" };
    const nextSnapshot = { ...snapshot, title: another.title, questions: [{
      ...snapshot.questions[0], id: "shared-question-2", stem: "Which second synthetic answer?",
    }] };
    mock.search.mockResolvedValueOnce([summary, another]);
    let resolveOld!: (value: unknown) => void;
    mock.preview.mockImplementation((_account: string, id: string) => id === summary.id
      ? new Promise(resolve => { resolveOld = resolve; })
      : Promise.resolve({ id: another.id, snapshot: nextSnapshot, contentDigest: "b".repeat(64), status: "approved", reviewRevision: 2 }));
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: another.title });
    const buttons = screen.getAllByRole("button", { name: "Preview set" });
    // Two clicks share the prior render's opening=false state.
    act(() => { fireEvent.click(buttons[0]); fireEvent.click(buttons[1]); });
    expect(mock.preview).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Which second synthetic answer?")).toBeTruthy();
    // The accepted preview remains bound to its originating auth session.
    await waitFor(() => expect(mock.observers.size).toBe(2));
    await act(async () => {
      resolveOld({ id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2 });
    });
    expect(screen.queryByText("Which synthetic answer is supported?")).toBeNull();
    expect(screen.getByText("Which second synthetic answer?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.commit.mock.calls[0][0].identity).toEqual({ shareId: another.id, contentDigest: "b".repeat(64) });
  });

  it("revokes a fully loaded preview after an A to B to A session round trip", async () => {
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    expect(await screen.findByText("Which synthetic answer is supported?")).toBeTruthy();
    // The fetch has finished, but its import authorization must not outlive
    // the session that selected and reviewed this snapshot.
    await waitFor(() => expect(mock.observers.size).toBe(2));
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
    expect(screen.queryByText("Which synthetic answer is supported?")).toBeNull();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(mock.observers.size).toBe(1);

    // A fresh explicit preview is valid only after the refreshed listing loads.
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect(await screen.findByText("Which synthetic answer is supported?")).toBeTruthy();
    await waitFor(() => expect(mock.observers.size).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(mock.observers.size).toBe(1);
  });

  it("does not reopen a dismissed preview when its request settles later", async () => {
    let rejectPreview!: (reason: Error) => void;
    mock.preview.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectPreview = reject; }));
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    expect(await screen.findByText("Opening this Question Set…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText("Opening this Question Set…")).toBeNull();
    await waitFor(() => expect(mock.observers.size).toBe(1));
    await act(async () => { rejectPreview(new Error("Dismissed preview request failed")); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Dismissed preview request failed")).toBeNull();
    expect(mock.commit).not.toHaveBeenCalled();
  });

  it("unsubscribes an unfinished preview when the library unmounts", async () => {
    mock.preview.mockImplementationOnce(() => new Promise(() => {}));
    const view = render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    await waitFor(() => expect(mock.preview).toHaveBeenCalledOnce());
    expect(mock.observers.size).toBe(2);
    view.unmount();
    expect(mock.observers.size).toBe(0);
  });

  it("refuses stale-account import and like clicks before React rerenders", async () => {
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    expect(await screen.findByText("Which synthetic answer is supported?")).toBeTruthy();

    // An auth store update can precede rendering the new account's library.
    mock.accountId = "account-2";
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    fireEvent.click(screen.getByRole("button", { name: "Like Synthetic practice" }));
    expect(mock.commit).not.toHaveBeenCalled();
    expect(mock.like).not.toHaveBeenCalled();
  });

  it("discards a previous account's preview response after a session switch", async () => {
    let resolvePreview!: (value: unknown) => void;
    mock.preview.mockImplementationOnce(() => new Promise(resolve => { resolvePreview = resolve; }));
    const view = render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    await waitFor(() => expect(mock.preview).toHaveBeenCalledWith("account-1", summary.id));

    mock.accountId = "account-2";
    view.rerender(<CommunityQuestionSetLibrary />);
    await act(async () => {
      resolvePreview({ id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2 });
    });
    expect(screen.queryByText("Which synthetic answer is supported?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
    expect(mock.commit).not.toHaveBeenCalled();
  });


  it("refuses a stale SQL authorization response before the local vault is called", async () => {
    let finishAuthorization!: (value: unknown) => void;
    mock.authorize.mockImplementationOnce(() => new Promise(resolve => { finishAuthorization = resolve; }));
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.authorize).toHaveBeenCalledOnce());
    expect(mock.commit).not.toHaveBeenCalled();

    // The server may authorize the original revision while a sign-out and
    // return to the same account happen before its response is consumed.
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    await act(async () => {
      finishAuthorization({
        id: summary.id, snapshot, contentDigest: "a".repeat(64),
        status: "approved", reviewRevision: 2,
      });
    });
    expect(mock.commit).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Already in my AXOM" })).toBeNull();
    expect(screen.queryByText("Which synthetic answer is supported?")).toBeNull();
    expect(mock.observers.size).toBe(1);

    // A fresh, deliberate preview may obtain its own new SQL authorization.
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.authorize).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.commit.mock.calls[0][0].identity).toEqual({
      shareId: summary.id, contentDigest: "a".repeat(64),
    });
  });

  it("revokes in-flight import authorization across an A to B to A account round trip", async () => {
    let resolveImport!: (value: unknown) => void;
    mock.commit.mockImplementationOnce(() => new Promise(resolve => { resolveImport = resolve; }));
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    const guard = mock.commit.mock.calls[0][0].accountGuard;
    expect(guard.isCurrentAccount("account-1")).toBe(true);

    // No React rerender is necessary for Zustand subscribers to see the
    // intermediate account. Identity equality on its own would miss this.
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    expect(guard.isCurrentAccount("account-1")).toBe(false);
    expect(screen.queryByRole("button", { name: "Saving…" })).toBeNull();
    expect(screen.queryByText("Which synthetic answer is supported?")).toBeNull();
    await act(async () => { resolveImport({ ok: true, added: 1 }); });
    expect(screen.queryByRole("button", { name: "Already in my AXOM" })).toBeNull();
    expect(mock.observers.size).toBe(1);
  });

  it("discards a delayed preview even when the original account returns", async () => {
    let resolvePreview!: (value: unknown) => void;
    mock.preview.mockImplementationOnce(() => new Promise(resolve => { resolvePreview = resolve; }));
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    await waitFor(() => expect(mock.preview).toHaveBeenCalledOnce());
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    await act(async () => { resolvePreview({ id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2 }); });
    expect(screen.queryByText("Which synthetic answer is supported?")).toBeNull();
    expect(screen.queryByText("Opening this Question Set…")).toBeNull();
    expect(mock.observers.size).toBe(1);
  });

  it.each([
    { initialLiked: false, initialLikes: 2, refreshedLikes: 3 },
    { initialLiked: true, initialLikes: 3, refreshedLikes: 2 },
  ])("keeps the refreshed like state when a delayed acknowledgement settles (initial liked: $initialLiked)",
    async ({ initialLiked, initialLikes, refreshedLikes }) => {
      let finishLike!: (value: unknown) => void;
      mock.like.mockImplementationOnce(() => new Promise(resolve => { finishLike = resolve; }));
      mock.search.mockResolvedValueOnce([{ ...summary, liked: initialLiked, likes: initialLikes }]);
      mock.search.mockResolvedValueOnce([{ ...summary, liked: !initialLiked, likes: refreshedLikes }]);
      render(<CommunityQuestionSetLibrary />);
      const originalAction = `${initialLiked ? "Unlike" : "Like"} Synthetic practice`;
      fireEvent.click(await screen.findByRole("button", { name: originalAction }));
      expect(mock.like).toHaveBeenCalledWith("account-1", summary.id, !initialLiked);

      // Refresh receives the already-accepted server state while the older
      // mutation promise is still pending. Its late completion is not a
      // second toggle and must not corrupt the server-returned counter.
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      const refreshedAction = `${initialLiked ? "Like" : "Unlike"} Synthetic practice`;
      await screen.findByRole("button", { name: refreshedAction });
      expect(screen.getByRole("button", { name: refreshedAction }).textContent).toContain(String(refreshedLikes));
      await act(async () => { finishLike(undefined); });
      const settled = screen.getByRole("button", { name: refreshedAction });
      expect(settled.getAttribute("aria-pressed")).toBe(String(!initialLiked));
      expect(settled.textContent).toContain(String(refreshedLikes));
      expect(mock.like).toHaveBeenCalledTimes(1);
    });

  it("sends only one like RPC for rapid clicks before React commits the disabled state", async () => {
    let resolveLike!: (value: unknown) => void;
    mock.like.mockImplementationOnce(() => new Promise(resolve => { resolveLike = resolve; }));
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    const button = screen.getByRole("button", { name: "Like Synthetic practice" });
    // Both handlers run in a single React batch against the previous render.
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(mock.like).toHaveBeenCalledTimes(1);
    expect(mock.like).toHaveBeenCalledWith("account-1", summary.id, true);
    await act(async () => { resolveLike(undefined); });
    expect(screen.getByRole("button", { name: "Unlike Synthetic practice" }).getAttribute("aria-pressed")).toBe("true");
    expect(mock.observers.size).toBe(1);
  });

  it("releases a revoked like reservation for a new account session without trusting the old completion", async () => {
    let resolveOld!: (value: unknown) => void;
    let resolveNew!: (value: unknown) => void;
    mock.like.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveNew = resolve; }));
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    fireEvent.click(screen.getByRole("button", { name: "Like Synthetic practice" }));
    expect(mock.like).toHaveBeenCalledTimes(1);
    // The A → B → A transition may occur before React sees account B.
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    await screen.findByRole("heading", { name: "Synthetic practice" });
    fireEvent.click(screen.getByRole("button", { name: "Like Synthetic practice" }));
    expect(mock.like).toHaveBeenCalledTimes(2);
    await act(async () => { resolveOld(undefined); });
    expect(screen.getByRole("button", { name: "Like Synthetic practice" }).getAttribute("aria-pressed")).toBe("false");
    await act(async () => { resolveNew(undefined); });
    expect(screen.getByRole("button", { name: "Unlike Synthetic practice" }).getAttribute("aria-pressed")).toBe("true");
    expect(mock.observers.size).toBe(1);
  });

  it("does not credit a delayed like after leaving and returning to the same account", async () => {
    let resolveLike!: (value: unknown) => void;
    mock.like.mockImplementationOnce(() => new Promise(resolve => { resolveLike = resolve; }));
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Like Synthetic practice" }));
    await waitFor(() => expect(mock.like).toHaveBeenCalledOnce());
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    await act(async () => { resolveLike(undefined); });
    expect((await screen.findByRole("button", { name: "Like Synthetic practice" })).getAttribute("aria-pressed")).toBe("false");
    expect(mock.observers.size).toBe(1);
  });

  it("preserves explicit AI explanation and choice-rationale provenance through import", async () => {
    const generated = {
      ...snapshot,
      questions: [{
        ...snapshot.questions[0],
        explanation: "AXOM AI-assisted explanation (verify against source): Sample teaching rationale.",
        choiceRationales: {
          A: "AXOM AI-assisted rationale (verify against source): Rejected by supplied evidence.",
          B: "AXOM AI-assisted rationale (verify against source): Supported by supplied evidence.",
        },
      }],
    };
    mock.preview.mockResolvedValue({
      id: summary.id, snapshot: generated, contentDigest: "b".repeat(64), status: "approved", reviewRevision: 2,
    });
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    const reveal = screen.getByText("Reveal recorded answer and teaching notes");
    const teaching = reveal.closest("details");
    expect(teaching?.open).toBe(false);
    expect(mock.commit).not.toHaveBeenCalled();
    await user.click(reveal);
    expect(teaching?.open).toBe(true);
    expect(screen.getByText(/Submitted answer: B/)).toBeTruthy();
    expect(screen.getByText(/AI-assisted teaching text/)).toBeTruthy();
    expect(screen.getByText(generated.questions[0].explanation)).toBeTruthy();
    expect(screen.getByText(generated.questions[0].choiceRationales.A)).toBeTruthy();
    expect(screen.getByText(generated.questions[0].choiceRationales.B)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    const payload = mock.commit.mock.calls[0][0];
    expect(payload.snapshot.questions[0].explanation).toBe(generated.questions[0].explanation);
    expect(payload.snapshot.questions[0].choiceRationales).toEqual(generated.questions[0].choiceRationales);
    expect(payload.snapshot.questions[0].correctKey).toBe("B");
  });

  it("discloses uncited questions beyond the first three without rewriting reviewed evidence", async () => {
    const questions = Array.from({ length: 4 }, (_, index) => ({
      ...snapshot.questions[0],
      id: `shared-question-${index + 1}`,
      stem: `Synthetic question number ${index + 1} with recorded answer B?`,
      citation: index === 3 ? undefined : `Synthetic source page ${index + 1}`,
    }));
    const approved = {
      ...snapshot,
      orderedQuestionIds: questions.map(question => question.id),
      questions,
    };
    const reviewed = {
      id: summary.id, snapshot: approved, contentDigest: "d".repeat(64),
      status: "approved" as const, reviewRevision: 9,
    };
    mock.search.mockResolvedValueOnce([{ ...summary, questionCount: 4 }]);
    mock.preview.mockResolvedValueOnce(reviewed);
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect(await screen.findByText(/Source citations recorded for 3 of 4 questions/)).toBeTruthy();
    expect(screen.getByText("Synthetic question number 3 with recorded answer B?")).toBeTruthy();
    expect(screen.queryByText("Synthetic question number 4 with recorded answer B?")).toBeNull();
    expect(screen.queryByText(/No source citation is included for this question/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.commit.mock.calls[0][0].snapshot).toEqual(approved);
    expect(mock.authorize.mock.calls[0][1]).toMatchObject({
      contentDigest: "d".repeat(64), reviewRevision: 9,
    });
    expect(approved.questions[3].correctKey).toBe("B");
    expect(approved.questions[3].citation).toBeUndefined();
  });

  it("discloses missing option rationales beyond the first three without altering reviewed questions", async () => {
    const questions = Array.from({ length: 4 }, (_, index) => ({
      ...snapshot.questions[0],
      id: `shared-question-${index + 1}`,
      stem: `Synthetic rationale question ${index + 1}?`,
      // Existing reviewed keys are never inferred from rationales.
      choiceRationales: index === 3
        ? { A: "The source excludes option A." }
        : { " a ": "The source excludes option A.", b: "The source confirms option B." },
    }));
    const approved = {
      ...snapshot,
      orderedQuestionIds: questions.map(question => question.id),
      questions,
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: approved, contentDigest: "e".repeat(64),
      status: "approved", reviewRevision: 11,
    });
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    expect(await screen.findByText(/Choice-by-choice rationales recorded for all options in 3 of 4 questions/)).toBeTruthy();
    expect(screen.queryByText("Synthetic rationale question 4?")).toBeNull();
    expect(screen.queryByText(/Some answer choices lack recorded rationales/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.commit.mock.calls[0][0].snapshot).toEqual(approved);
    expect(mock.authorize.mock.calls[0][1]).toMatchObject({
      contentDigest: "e".repeat(64), reviewRevision: 11,
    });
    expect(approved.questions[3].correctKey).toBe("B");
    expect(approved.questions[3].choiceRationales).toEqual({ A: "The source excludes option A." });
  });

  it("discloses absent source citations and missing distractor rationales without changing approved evidence", async () => {
    const approved = {
      ...snapshot,
      questions: [{
        ...snapshot.questions[0],
        citation: undefined,
        explanation: "The synthetic review includes a general explanation but no option-specific evidence.",
        choiceRationales: undefined,
      }],
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: approved, contentDigest: "f".repeat(64),
      status: "approved", reviewRevision: 7,
    });
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    expect(screen.getByText(/No source citation is included for this question/)).toBeTruthy();
    fireEvent.click(screen.getByText("Reveal recorded answer and teaching notes"));
    expect(screen.getByText(/No choice-by-choice rationales were included/)).toBeTruthy();
    expect(screen.queryByText(/AI-assisted teaching text/)).toBeNull();
    expect(screen.getByText(/Submitted answer: B/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.commit.mock.calls[0][0].snapshot.questions[0]).toEqual(approved.questions[0]);
    expect(mock.authorize.mock.calls[0][1]).toMatchObject({
      reviewRevision: 7, contentDigest: "f".repeat(64),
    });
  });

  it("flags partially supported choices without inventing a missing correct-answer rationale", async () => {
    const partial = {
      ...snapshot,
      questions: [{
        ...snapshot.questions[0],
        explanation: "A general synthetic explanation was submitted for the selected option.",
        choiceRationales: { A: "Only the distractor A was explained." },
      }],
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: partial, contentDigest: "1".repeat(64),
      status: "approved", reviewRevision: 4,
    });
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    fireEvent.click(screen.getByText("Reveal recorded answer and teaching notes"));
    expect(screen.getByText(/Some answer choices lack recorded rationales/)).toBeTruthy();
    expect(screen.getByText("Only the distractor A was explained.")).toBeTruthy();
    expect(screen.queryByText(/No choice-by-choice rationales were included/)).toBeNull();
    expect(screen.queryByText(/AI-assisted teaching text/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.commit.mock.calls[0][0].snapshot.questions[0]).toEqual(partial.questions[0]);
    expect(mock.authorize.mock.calls[0][1].reviewRevision).toBe(4);
  });

  it("does not warn about missing evidence when a submitted citation and individual rationales exist", async () => {
    const approved = {
      ...snapshot,
      questions: [{
        ...snapshot.questions[0],
        explanation: "The selected synthetic option is supported by the recorded synthetic citation.",
        choiceRationales: { A: "The source rules out A.", B: "The source supports B." },
      }],
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: approved, contentDigest: "e".repeat(64),
      status: "approved", reviewRevision: 2,
    });
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    expect(screen.queryByText(/No source citation is included/)).toBeNull();
    fireEvent.click(screen.getByText("Reveal recorded answer and teaching notes"));
    expect(screen.queryByText(/No choice-by-choice rationales were included/)).toBeNull();
    expect(screen.getByText("The source rules out A.")).toBeTruthy();
    expect(screen.getByText("The source supports B.")).toBeTruthy();
  });

  it("shows recorded choice rationales when reviewed option and rationale key casing differ", async () => {
    // Both spellings are accepted by the snapshot validator. They must map
    // to the same reviewed choices without fabricating any missing rationale.
    const reviewed = {
      ...snapshot,
      questions: [{
        ...snapshot.questions[0],
        choiceRationales: {
          a: "Source-reviewed note: Alpha contradicts the synthetic answer.",
          b: "Source-reviewed note: Beta is the keyed synthetic answer.",
        },
      }],
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: reviewed, contentDigest: "b".repeat(64),
      status: "approved", reviewRevision: 2,
    });
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    await user.click(screen.getByText("Reveal recorded answer and teaching notes"));
    expect(screen.getByText(/Submitted answer: B/)).toBeTruthy();
    expect(screen.getByText(reviewed.questions[0].choiceRationales.a)).toBeTruthy();
    expect(screen.getByText(reviewed.questions[0].choiceRationales.b)).toBeTruthy();
    expect(screen.queryByText(/AI-assisted teaching text/)).toBeNull();
    expect(mock.commit).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    // The UI normalizes the lookup only; it never rewrites the approved
    // revision, answer key, choice rationales, or provenance during import.
    expect(mock.commit.mock.calls[0][0].snapshot.questions[0]).toEqual(reviewed.questions[0]);
  });

  it("shows the recorded choice text for source-valid padded answer keys without changing publication evidence", async () => {
    // Shared snapshot validation accepts surrounding whitespace and case
    // differences in correctKey. The preview must use the same normalization
    // for lookup, without silently replacing the source-reviewed answer key.
    const approved = {
      ...snapshot,
      questions: [{ ...snapshot.questions[0], correctKey: " b ",
        choiceRationales: { " b ": "Reviewed note: this source supports the keyed choice." },
      }],
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: approved, contentDigest: "b".repeat(64),
      status: "approved", reviewRevision: 2,
    });
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    fireEvent.click(screen.getByText("Reveal recorded answer and teaching notes"));
    const key = screen.getByText("Submitted answer: b");
    expect(key.closest("p")?.textContent).toContain("Second");
    expect(screen.getByText("Reviewed note: this source supports the keyed choice.")).toBeTruthy();
    expect(screen.queryByText(/No recorded answer key/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.commit.mock.calls[0][0].snapshot.questions[0]).toEqual(approved.questions[0]);
    expect(mock.authorize.mock.calls[0][1]).toMatchObject({
      reviewRevision: 2, contentDigest: "b".repeat(64),
    });
  });

  it("labels approved visual intent as unreviewed planning metadata without altering the imported questions", async () => {
    const visuallyTagged = {
      ...snapshot,
      tags: ["visual:intent:histology-micrograph", "visual:keyword:glomerulus", "renal"],
      questions: [{
        ...snapshot.questions[0],
        tags: ["visual:intent:histology-micrograph", "visual:keyword:glomerulus", "visual:keyword:eosin"],
      }],
    };
    mock.search.mockResolvedValueOnce([{
      ...summary, tags: ["visual:intent:histology-micrograph", "renal", "visual:keyword:glomerulus"],
    }]);
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: visuallyTagged, contentDigest: "b".repeat(64), status: "approved", reviewRevision: 2,
    });
    render(<CommunityQuestionSetLibrary />);
    const heading = await screen.findByRole("heading", { name: "Synthetic practice" });
    const card = heading.closest("article");
    expect(card?.textContent).not.toContain("renal");
    expect(card?.textContent).not.toContain("visual:");
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    expect(screen.getByText("1 question · Topic tags hidden until reveal")).toBeTruthy();
    expect(screen.getByText("renal").closest("details")?.open).toBe(false);
    expect(screen.getByText(/Visual intent metadata: histology micrograph/).closest("details")?.open).toBe(false);
    expect(screen.getByText(/No diagram is included.*media rights require separate review/)).toBeTruthy();
    expect(screen.queryByText(/visual:intent:/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    // Metadata is advisory in the UI, yet the source-checked snapshot and its
    // digest/revision remain exactly what the server authorized for import.
    expect(mock.commit.mock.calls[0][0].snapshot).toEqual(visuallyTagged);
    expect(mock.commit.mock.calls[0][0].snapshot.questions[0].correctKey).toBe("B");
  });

  it("ignores unknown visual-intent kinds rather than presenting them as reviewed images", async () => {
    mock.search.mockResolvedValueOnce([{
      ...summary, tags: ["visual:intent:untrusted", "visual:keyword:unlicensed", "renal"],
    }]);
    mock.preview.mockResolvedValueOnce({
      id: summary.id,
      snapshot: {
        ...snapshot, tags: ["visual:intent:untrusted", "renal"],
        questions: [{ ...snapshot.questions[0], tags: ["visual:intent:untrusted", "visual:keyword:unlicensed"] }],
      },
      contentDigest: "c".repeat(64), status: "approved", reviewRevision: 2,
    });
    render(<CommunityQuestionSetLibrary />);
    const heading = await screen.findByRole("heading", { name: "Synthetic practice" });
    expect(heading.closest("article")?.textContent).not.toContain("visual:");
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    expect(screen.queryByText(/Visual intent metadata/)).toBeNull();
    expect(screen.getByText("1 question · Topic tags hidden until reveal")).toBeTruthy();
    expect(screen.getByText("renal").closest("details")?.open).toBe(false);
  });

  it("retains bounded recognized visual plans when an unknown intent comes first", async () => {
    const visualTags = [
      "visual:intent:untrusted", "visual:intent:constructor",
      "visual:intent:histology-micrograph", "visual:intent:mechanism-diagram", "visual:intent:histology-micrograph",
      "visual:intent:gross-pathology-specimen", "visual:intent:microbiology-image",
      "visual:keyword:glomerulus",
    ];
    const inspected = {
      ...snapshot,
      questions: [{ ...snapshot.questions[0], tags: visualTags }],
    };
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: inspected, contentDigest: "d".repeat(64),
      status: "approved", reviewRevision: 2,
    });
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    const label = screen.getByText(/Visual intent metadata:/);
    expect(label.textContent).toContain("histology micrograph, mechanism diagram, gross pathology specimen");
    expect(label.textContent).not.toContain("untrusted");
    expect(label.textContent).not.toContain("microbiology image"); // Max three recognized kinds.
    expect(label.textContent).toContain("No diagram is included");
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    // Presentation cannot rewrite the immutable approved tags, key or revision.
    expect(mock.commit.mock.calls[0][0].snapshot).toEqual(inspected);
    expect(mock.authorize.mock.calls[0][1]).toMatchObject({
      reviewRevision: 2, contentDigest: "d".repeat(64),
    });
  });

  it("does not mistake an empty rationale map for source-reviewed teaching evidence", async () => {
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot: {
        ...snapshot,
        questions: [{ ...snapshot.questions[0], explanation: undefined, choiceRationales: {} }],
      },
      contentDigest: "d".repeat(64), status: "approved", reviewRevision: 2,
    });
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    fireEvent.click(screen.getByText("Reveal recorded answer and teaching notes"));
    expect(screen.getByText("No teaching rationale was included in this approved snapshot.")).toBeTruthy();
    expect(screen.queryByText(/AI-assisted teaching text/)).toBeNull();
  });

  it("does not invent an answer key or rationale in a legacy preview without evidence", async () => {
    mock.preview.mockResolvedValue({
      id: summary.id,
      snapshot: { ...snapshot, questions: [{ ...snapshot.questions[0], correctKey: undefined }] },
      contentDigest: "c".repeat(64), status: "approved", reviewRevision: 1,
    });
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await user.click(await screen.findByRole("button", { name: "Preview set" }));
    await user.click(screen.getByText("Reveal recorded answer and teaching notes"));
    expect(screen.getByText("No recorded answer key. Do not infer one from the explanation.")).toBeTruthy();
    expect(screen.getByText("No teaching rationale was included in this approved snapshot.")).toBeTruthy();
    expect(screen.queryByText(/Submitted answer:/)).toBeNull();
    expect(mock.commit).not.toHaveBeenCalled();
  });

  it("checks the live approved listing again before importing a previously reviewed preview", async () => {
    // The account guard is live while the vault commit is invoked, then must
    // expire when the import operation settles. A completed import must not
    // leave behind authorization that could be reused later.
    let authorizedDuringCommit = false;
    mock.commit.mockImplementationOnce(async (payload: { accountGuard: { isCurrentAccount: (id: string) => boolean } }) => {
      authorizedDuringCommit = payload.accountGuard.isCurrentAccount("account-1");
      return { ok: true, message: "Saved" };
    });
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledOnce());
    expect(mock.preview).toHaveBeenCalledTimes(1);
    expect(mock.authorize).toHaveBeenCalledWith("account-1", expect.objectContaining({
      id: summary.id, contentDigest: "a".repeat(64), reviewRevision: 2,
    }));
    const imported = mock.commit.mock.calls[0][0];
    expect(imported.snapshot.questions[0].correctKey).toBe("B");
    expect(imported.identity).toEqual({ shareId: summary.id, contentDigest: "a".repeat(64) });
    expect(authorizedDuringCommit).toBe(true);
    await waitFor(() => expect(screen.getByRole("button", { name: "Already in my AXOM" }).hasAttribute("disabled")).toBe(true));
    expect(imported.accountGuard.isCurrentAccount("account-1")).toBe(false);
  });

  it("does not acknowledge failed vault persistence and rechecks approval before retry", async () => {
    mock.commit.mockResolvedValueOnce({ ok: false, message: "Synthetic vault is unavailable" })
      .mockResolvedValueOnce({ ok: true, message: "Saved" });
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    expect(await screen.findByText("Synthetic vault is unavailable")).toBeTruthy();
    expect(mock.commit).toHaveBeenCalledOnce();
    const first = mock.commit.mock.calls[0][0];
    expect(first.snapshot.questions[0].correctKey).toBe("B");
    await waitFor(() => expect(first.accountGuard.isCurrentAccount("account-1")).toBe(false));
    expect(screen.getByRole("button", { name: "Add to my AXOM" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Already in my AXOM" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.commit).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Already in my AXOM" }).hasAttribute("disabled")).toBe(true));
    // Opening one preview plus one separate server authorization per attempt;
    // a failed vault write never grants a reusable permit.
    expect(mock.preview).toHaveBeenCalledTimes(1);
    expect(mock.authorize).toHaveBeenCalledTimes(2);
    expect(mock.commit.mock.calls[1][0].identity).toEqual({
      shareId: summary.id, contentDigest: "a".repeat(64),
    });
    expect(mock.commit.mock.calls[1][0].snapshot.questions[0].correctKey).toBe("B");
    expect(mock.commit.mock.calls[1][0].accountGuard.isCurrentAccount("account-1")).toBe(false);
  });

  it("rejects a listing changed to pending after an approved preview", async () => {
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2,
    });
    mock.authorize.mockResolvedValueOnce({
      id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "pending", reviewRevision: 3,
    });
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    expect(await screen.findByText(/reviewed Question Set changed/)).toBeTruthy();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
    // The invalidated preview is gone, but the rejection diagnostic remains
    // session-bound until dismissed, replaced, unmounted or revoked.
    expect(mock.observers.size).toBe(2);
  });

  it("rejects same-content reapproval at a newer review revision", async () => {
    mock.authorize.mockResolvedValueOnce({
      id: summary.id, snapshot, contentDigest: "a".repeat(64),
      status: "approved", reviewRevision: 4,
    });
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    expect(await screen.findByText(/reviewed Question Set changed/)).toBeTruthy();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
  });

  it("refuses to import a withdrawn listing after the preview was loaded", async () => {
    mock.preview.mockReset().mockResolvedValueOnce({
      id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2,
    });
    mock.authorize.mockRejectedValueOnce(new Error("This Question Set is unavailable. It may have been withdrawn."));
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    expect(await screen.findByText(/may have been withdrawn/)).toBeTruthy();
    expect(mock.authorize).toHaveBeenCalledTimes(1);
    expect(mock.commit).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
    expect(mock.observers.size).toBe(2);
  });

  it("revokes a rejected-import diagnostic across an unrendered A to B to A account change", async () => {
    const privateDiagnostic = "Private account A approval diagnostic";
    mock.authorize.mockRejectedValueOnce(new Error(privateDiagnostic));
    render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    expect((await screen.findByRole("alert")).textContent).toContain(privateDiagnostic);
    expect(mock.commit).not.toHaveBeenCalled();
    // The preview is revoked so no second click can reuse its approval, but
    // the diagnostic still needs an account-session observer.
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
    await waitFor(() => expect(mock.observers.size).toBe(2));

    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    expect(screen.queryByText(privateDiagnostic)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mock.observers.size).toBe(1);
    expect(mock.commit).not.toHaveBeenCalled();
  });

  it("releases an invalidated-import error observer on unmount", async () => {
    mock.authorize.mockRejectedValueOnce(new Error("Synthetic authorization rejection"));
    const view = render(<CommunityQuestionSetLibrary />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await screen.findByText("Synthetic authorization rejection");
    await waitFor(() => expect(mock.observers.size).toBe(2));
    view.unmount();
    expect(mock.observers.size).toBe(0);
  });

  it("refuses changed reviewed snapshots without importing a different answer key", async () => {
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2,
    });
    mock.authorize.mockResolvedValueOnce({
      id: summary.id, snapshot: { ...snapshot, questions: [{ ...snapshot.questions[0], correctKey: "A" }] },
      contentDigest: "b".repeat(64), status: "approved", reviewRevision: 2,
    });
    const user = userEvent.setup();
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    await user.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    await user.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    expect(await screen.findByText(/reviewed Question Set changed/)).toBeTruthy();
    expect(mock.commit).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
  });

  it("revokes a pending live-import approval check on an A to B to A session round trip", async () => {
    let finishReview!: (value: unknown) => void;
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2,
    });
    mock.authorize.mockImplementationOnce(() => new Promise(resolve => { finishReview = resolve; }));
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    fireEvent.click(screen.getByRole("button", { name: "Add to my AXOM" }));
    await waitFor(() => expect(mock.authorize).toHaveBeenCalledTimes(1));
    expect(mock.commit).not.toHaveBeenCalled();
    act(() => {
      mock.accountId = "account-2";
      mock.observers.forEach(listener => listener({ user: { id: "account-2" } }));
      mock.accountId = "account-1";
      mock.observers.forEach(listener => listener({ user: { id: "account-1" } }));
    });
    await act(async () => {
      finishReview({ id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2 });
    });
    expect(mock.commit).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add to my AXOM" })).toBeNull();
    expect(mock.observers.size).toBe(1);
  });

  it("coalesces rapid same-frame import clicks before the live approval check settles", async () => {
    let finishReview!: (value: unknown) => void;
    mock.preview.mockResolvedValueOnce({
      id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2,
    });
    mock.authorize.mockImplementationOnce(() => new Promise(resolve => { finishReview = resolve; }));
    render(<CommunityQuestionSetLibrary />);
    await screen.findByRole("heading", { name: "Synthetic practice" });
    fireEvent.click(screen.getByRole("button", { name: "Preview set" }));
    await screen.findByText("Which synthetic answer is supported?");
    const button = screen.getByRole("button", { name: "Add to my AXOM" });
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    expect(mock.authorize).toHaveBeenCalledTimes(1);
    expect(mock.commit).not.toHaveBeenCalled();
    await act(async () => {
      finishReview({ id: summary.id, snapshot, contentDigest: "a".repeat(64), status: "approved", reviewRevision: 2 });
    });
    expect(mock.commit).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Already in my AXOM" })).toBeTruthy();
  });

  it("holds unresolved and media-bearing local questions out of public submission", async () => {
    const set = { id: "set-1", title: "Needs source review", questionIds: ["q-1"], tags: [],
      sourceDocumentIds: [], createdAt: "2026-11-01T12:00:00Z", aiEnhanced: false, parserWarnings: [] } as QuestionSet;
    const question = { id: "q-1", stem: "Which synthetic answer?", options: [{ key: "A", text: "First" }, { key: "B", text: "Second" }],
      tags: [], attempts: [], source: "manual", status: "unseen", createdAt: "2026-11-01T12:00:00Z", updatedAt: "2026-11-01T12:00:00Z" } as QuestionRecord;
    const { rerender } = render(<QuestionSetLibrarySubmitDialog set={set} questions={[question]} onClose={() => {}} />);
    expect(await screen.findByText(/still held for answer or source review/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Send for review/ }).hasAttribute("disabled")).toBe(true);
    rerender(<QuestionSetLibrarySubmitDialog set={set} questions={[{
      ...question, correctKey: "A", attachments: [{ assetId: "synthetic-media" }] as never,
    }]} onClose={() => {}} />);
    expect(await screen.findByText(/image or media that this library snapshot cannot carry/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Send for review/ }).hasAttribute("disabled")).toBe(true);
    expect(mock.submit).not.toHaveBeenCalled();
  });
});
