import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetQuestionAttachmentScopeForTests, setQuestionAttachmentAccount } from "./questionAttachmentScope";
import type { JournalEntry } from "./types";
import {
  carryWorkspaceHydrationForJournalEdit,
  getWorkspaceReplacementVersion,
  hasWorkspaceHydrationReceipt,
  recordWorkspaceHydration,
  resetWorkspaceHydrationReceiptForTests,
  subscribeWorkspaceHydrationReceipt,
  workspaceHydrationReceiptVersion,
} from "./workspaceHydrationReceipt";

beforeEach(() => {
  resetQuestionAttachmentScopeForTests();
  resetWorkspaceHydrationReceiptForTests();
  setQuestionAttachmentAccount("account-a");
});

describe("workspace replacement identity", () => {
  it("changes for same-account and local replacements even when the journal array is reused", () => {
    const journal: JournalEntry[] = [];
    recordWorkspaceHydration("account-a", journal);
    expect(getWorkspaceReplacementVersion()).toBe(1);
    expect(hasWorkspaceHydrationReceipt("account-a", journal)).toBe(true);

    recordWorkspaceHydration("account-a", journal);
    expect(getWorkspaceReplacementVersion()).toBe(2);
    recordWorkspaceHydration(undefined, journal);
    expect(getWorkspaceReplacementVersion()).toBe(3);
    expect(hasWorkspaceHydrationReceipt("account-a", journal)).toBe(false);
  });

  it("preserves replacement identity through normal journal edits while notifying receipt observers", () => {
    const previous: JournalEntry[] = [];
    const next: JournalEntry[] = [];
    recordWorkspaceHydration("account-a", previous);
    const replacement = getWorkspaceReplacementVersion();
    const version = workspaceHydrationReceiptVersion();
    const listener = vi.fn();
    const unsubscribe = subscribeWorkspaceHydrationReceipt(listener);
    try {
      carryWorkspaceHydrationForJournalEdit(previous, next);
      expect(getWorkspaceReplacementVersion()).toBe(replacement);
      expect(workspaceHydrationReceiptVersion()).toBe(version + 1);
      expect(listener).toHaveBeenCalledOnce();
      expect(hasWorkspaceHydrationReceipt("account-a", previous)).toBe(false);
      expect(hasWorkspaceHydrationReceipt("account-a", next)).toBe(true);
    } finally { unsubscribe(); }
  });

  it("cannot carry old provenance across an account generation change", () => {
    const previous: JournalEntry[] = [];
    const next: JournalEntry[] = [];
    recordWorkspaceHydration("account-a", previous);
    const version = workspaceHydrationReceiptVersion();
    setQuestionAttachmentAccount("account-b");
    setQuestionAttachmentAccount("account-a");

    carryWorkspaceHydrationForJournalEdit(previous, next);

    expect(workspaceHydrationReceiptVersion()).toBe(version);
    expect(getWorkspaceReplacementVersion()).toBe(1);
    expect(hasWorkspaceHydrationReceipt("account-a", next)).toBe(false);
  });

  it("resets both counters and clears provenance for isolated tests", () => {
    const journal: JournalEntry[] = [];
    recordWorkspaceHydration("account-a", journal);

    resetWorkspaceHydrationReceiptForTests();

    expect(getWorkspaceReplacementVersion()).toBe(0);
    expect(workspaceHydrationReceiptVersion()).toBe(0);
    expect(hasWorkspaceHydrationReceipt("account-a", journal)).toBe(false);
  });
});
