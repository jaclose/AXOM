import type { JournalEntry } from "./types";
import { getQuestionAttachmentScope, type QuestionAttachmentScope } from "./questionAttachmentScope";

/** Ephemeral provenance from the authenticated workspace replacement boundary.
 * Ordinary journal edits and profile changes can never mint this receipt. */
let receipt: { accountId: string; journal: JournalEntry[]; scope: QuestionAttachmentScope } | undefined;
let version = 0;
let replacementVersion = 0;
const listeners = new Set<() => void>();

function updateReceipt(accountId: string | undefined, journal: JournalEntry[]): void {
  receipt = accountId ? { accountId, journal, scope: getQuestionAttachmentScope() } : undefined;
  version += 1;
  for (const listener of listeners) listener();
}

/** Replacement or explicit ownership selection changes workspace identity,
 * even when the account and serialized bytes stay the same. */
export function recordWorkspaceHydration(accountId: string | undefined, journal: JournalEntry[]): void {
  replacementVersion += 1;
  updateReceipt(accountId, journal);
}

export const getWorkspaceReplacementVersion = (): number => replacementVersion;
export const workspaceHydrationReceiptVersion = (): number => version;
export function subscribeWorkspaceHydrationReceipt(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function hasWorkspaceHydrationReceipt(accountId: string | null, journal: JournalEntry[]): boolean {
  return Boolean(accountId && receipt?.accountId === accountId && receipt.journal === journal
    && receipt.scope === getQuestionAttachmentScope() && receipt.scope.accountId === accountId);
}

/** Carry existing ownership through a journal edit, never through a new
 * workspace or an account transition. This does not mint an initial receipt. */
export function carryWorkspaceHydrationForJournalEdit(previous: JournalEntry[], next: JournalEntry[]): void {
  if (receipt && hasWorkspaceHydrationReceipt(receipt.accountId, previous)) {
    updateReceipt(receipt.accountId, next);
  }
}

/** Test isolation for the module-local workspace identity and provenance. */
export function resetWorkspaceHydrationReceiptForTests(): void {
  receipt = undefined;
  version = 0;
  replacementVersion = 0;
  for (const listener of listeners) listener();
}
