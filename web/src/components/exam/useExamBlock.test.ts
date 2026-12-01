// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSeed } from "../../lib/seed";
import { useStore } from "../../lib/store";
import type { QuestionRecord } from "../../lib/questions";
import { resetQuestionAttachmentScopeForTests, setQuestionAttachmentAccount } from "../../lib/questionAttachmentScope";
import { resetWorkspaceHydrationReceiptForTests } from "../../lib/workspaceHydrationReceipt";
import { useExamBlock } from "./useExamBlock";

const question: QuestionRecord = {
  id: "shared-question", source: "manual", stem: "Original owner question text", options: [{ key: "A", text: "Alpha" }, { key: "B", text: "Beta" }],
  correctKey: "A", status: "unseen", tags: [], attempts: [], createdAt: "2026-11-30T12:00:00Z", updatedAt: "2026-11-30T12:00:00Z",
};
beforeEach(() => {
  resetQuestionAttachmentScopeForTests(); resetWorkspaceHydrationReceiptForTests();
  useStore.setState({ ...makeSeed(), questions: [question] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("exam engine workspace ownership", () => {
  it.each(["replacement", "account-roundtrip"] as const)("blocks stale callbacks at the %s boundary and freezes exact recovery", change => {
    vi.useFakeTimers();
    const finish = vi.fn(), suspend = vi.fn();
    const { result } = renderHook(() => useExamBlock({ skin: "nbme", mode: "exam", pool: [question], runId: "retained-run", onFinish: finish, onSuspend: suspend }));
    act(() => { result.current.pick("A"); result.current.setNotes("Exact retained scratch note."); vi.advanceTimersByTime(2000); });
    const stale = result.current;
    const replacement = { ...question, stem: "Replacement owner question text", notes: "Replacement notes" };
    act(() => {
      if (change === "replacement") useStore.getState().replaceAll({ ...useStore.getState(), questions: [replacement] });
      else { setQuestionAttachmentAccount("another-account"); setQuestionAttachmentAccount(undefined); useStore.setState({ questions: [replacement] }); }
      // These are deliberately invoked before React commits the new screen.
      stale.mark(); stale.onSelection({ startOffset: 0, endOffset: 8 }); stale.clearAnnotations();
      stale.pick("B"); stale.setNotes("Do not accept this stale mutation"); stale.suspend(); void stale.finish();
    });
    expect(result.current.recoveryBlocked).toBe(true);
    expect(useStore.getState().questions).toEqual([replacement]);
    const retained = result.current.retainedRecovery();
    expect(retained.snapshot).toMatchObject({ runId: "retained-run", notes: "Exact retained scratch note.", items: { "shared-question": { answerKey: "A" } } });
    expect(retained.questions[0].stem).toBe(question.stem);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(result.current.retainedRecovery().snapshot.elapsedMs).toBe(retained.snapshot.elapsedMs);
    expect(finish).not.toHaveBeenCalled(); expect(suspend).not.toHaveBeenCalled();
  });

  it("does not confirm a pending final save after replacement and retains its immutable payload", async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const finish = vi.fn(() => pending);
    const { result } = renderHook(() => useExamBlock({ skin: "uworld", mode: "exam", pool: [question], onFinish: finish, onSuspend: vi.fn() }));
    act(() => { result.current.pick("B"); });
    let saving!: Promise<void>;
    act(() => { saving = result.current.finish(); });
    expect(result.current.finishStatus).toBe("saving");
    act(() => { useStore.getState().replaceAll({ ...useStore.getState(), questions: [] }); });
    await act(async () => { release(); await saving; });
    expect(result.current.recoveryBlocked).toBe(true);
    expect(result.current.finishStatus).not.toBe("complete");
    expect(result.current.retainedRecovery().snapshot.items[question.id].answerKey).toBe("B");
    expect(useStore.getState().questions).toEqual([]);
  });
});
