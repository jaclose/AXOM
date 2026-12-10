// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryQuestionSetPreview, LibrarySubmission } from "../../lib/sharing/questionSetLibrary";

const library = vi.hoisted(() => ({
  listPendingQuestionSets: vi.fn(),
  loadPendingQuestionSetReviewPreview: vi.fn(),
  reviewQuestionSetSubmission: vi.fn(),
}));
vi.mock("../../lib/sharing/questionSetLibrary", async importOriginal => ({
  ...await importOriginal<typeof import("../../lib/sharing/questionSetLibrary")>(), ...library,
}));
vi.mock("../../lib/academicLibrary/client", () => ({ isAcademicReviewer: vi.fn(async () => true) }));

import { QuestionSetLibraryReviewQueue } from "./QuestionSetLibraryReviewQueue";

const submission: LibrarySubmission = {
  id: "submission-1", sourceId: "source-1", title: "Synthetic set", credit: "", questionCount: 1,
  status: "pending", reviewNote: "", createdAt: "2026-11-28T12:00:00.000Z",
};
const preview = {
  id: "submission-1", contentDigest: "digest", status: "pending", reviewRevision: 1,
  snapshot: {
    shareFormatVersion: 1, title: "Synthetic set", tags: [], orderedQuestionIds: ["q1"], createdAt: "2026-11-28T12:00:00.000Z",
    copyrightNotice: "Synthetic", questions: [{ id: "q1", stem: "Which synthetic option is right?", options: [{ key: "A", text: "Alpha" }, { key: "B", text: "Beta" }], correctKey: "B", citation: "Synthetic", explanation: "Beta is correct according to the synthetic fixture; Alpha is intentionally incorrect." }],
  },
} as unknown as LibraryQuestionSetPreview;

beforeEach(() => {
  library.listPendingQuestionSets.mockResolvedValue([submission]);
  library.loadPendingQuestionSetReviewPreview.mockResolvedValue(preview);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Question Set review queue (D13)", () => {
  it("lets the reviewer close the preview while a decision is still sending, and reports it below", async () => {
    let answer!: () => void;
    library.reviewQuestionSetSubmission.mockReturnValue(new Promise<void>((resolve) => { answer = resolve; }));
    render(<QuestionSetLibraryReviewQueue accountId="owner" />);

    fireEvent.click(await screen.findByRole("button", { name: "Inspect" }));
    const dialog = await screen.findByRole("dialog", { name: "Review Synthetic set" });
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Checked the source and the printed key." } });
    fireEvent.click(within(dialog).getByRole("checkbox"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve for library" }));
    expect(library.reviewQuestionSetSubmission).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Review Synthetic set" })).toBeNull();

    await act(async () => { answer(); });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Question Set approved for search."));
    expect(library.reviewQuestionSetSubmission).toHaveBeenCalledTimes(1);
  });
});
