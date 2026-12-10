import { useEffect, useRef, useState, type FormEvent } from "react";
import { BookOpen, Download, Heart, Play, RefreshCw, Search } from "lucide-react";
import type { QuestionSet } from "../../lib/library";
import type { QuestionRecord } from "../../lib/questions";
import { useAccount } from "../../lib/account/accountStore";
import { importSharedQuestionSet, readSharedQuestionImportProvenance } from "../../lib/sharing/questionSetShare";
import {
  authorizeQuestionSetLibraryImport, loadQuestionSetLibraryPreview, searchQuestionSetLibrary, setQuestionSetLibraryLike,
  type LibraryQuestionSet, type LibraryQuestionSetPreview,
} from "../../lib/sharing/questionSetLibrary";
import { useStore } from "../../lib/store";
import { Modal } from "../ui/Modal";
import { GButton, GlassCard, GhostButton, PanelHeader, Tag } from "../ui/primitives";
import "../../styles/question-set-library.css";

/**
 * Published visual:* tags are planning metadata, not ordinary subject tags
 * or proof that a diagram has passed medical/licensing review. Keep them
 * searchable in the immutable snapshot, but label them accurately in UI.
 */
const PUBLIC_VISUAL_INTENTS: Readonly<Record<string, string>> = {
  "anatomical-schematic": "anatomical schematic",
  "histology-micrograph": "histology micrograph",
  "pathology-comparison": "pathology comparison",
  "gross-pathology-specimen": "gross pathology specimen",
  "microbiology-image": "microbiology image",
  "mechanism-diagram": "mechanism diagram",
};
const topicTags = (tags: readonly string[]) => tags.filter(tag => !tag.startsWith("visual:"));

function VisualIntentNote({ tags }: { tags: readonly string[] }) {
  // An unknown or prototype-inherited tag must not hide a later valid hint
  // or render as a clinical label. Show at most three distinct known intents.
  const recognized: string[] = [];
  for (const tag of tags) {
    if (!tag.startsWith("visual:intent:")) continue;
    const kind = tag.slice("visual:intent:".length);
    if (!Object.prototype.hasOwnProperty.call(PUBLIC_VISUAL_INTENTS, kind)) continue;
    const label = PUBLIC_VISUAL_INTENTS[kind];
    if (recognized.includes(label)) continue;
    recognized.push(label);
    if (recognized.length === 3) break;
  }
  if (!recognized.length) return null; // Unknown metadata is not medical evidence.
  const keywords = tags.filter(tag => tag.startsWith("visual:keyword:"))
    .map(tag => tag.slice("visual:keyword:".length))
    .filter(keyword => keyword.length >= 3 && keyword.length <= 49).slice(0, 3);
  return <p className="sub">Visual intent metadata: {recognized.join(", ")}{keywords.length ? ` · ${keywords.join(", ")}` : ""}.
    No diagram is included. Medical accuracy and media rights require separate review.</p>;
}

// A user can sign out and return to the same account while an async request is
// pending. Account-ID equality alone cannot authorize that older operation.
// Subscribe for the operation lifetime, without coupling QBank to cloud sync.
function observeAccountSession(accountId: string, onRevoked: () => void) {
  let revoked = useAccount.getState().user?.id !== accountId;
  const unsubscribe = useAccount.subscribe(state => {
    if (!revoked && state.user?.id !== accountId) {
      revoked = true;
      // Clear pending UI immediately; a batched A → B → A transition may
      // never produce the accountId effect's intermediate render.
      onRevoked();
    }
  });
  return {
    current: () => !revoked && useAccount.getState().user?.id === accountId,
    stop: unsubscribe,
  };
}

// Both Preview and Practice must reserve malformed import receipts by raw
// case-insensitive share ID; a broken receipt is not permission to reimport.
function savedCopiesForPublication(sets: readonly QuestionSet[], publicationId: string): QuestionSet[] {
  const canonicalId = publicationId.toLowerCase();
  return sets.filter(set => {
    const raw = (set as QuestionSet & { importProvenance?: unknown }).importProvenance;
    return raw !== null && typeof raw === "object" && !Array.isArray(raw)
      && "shareId" in raw && typeof raw.shareId === "string"
      && raw.shareId.trim().toLowerCase() === canonicalId;
  });
}

// Membership can be checked without knowing the old approved snapshot.
// This does not prove that the existing question content matches that edition.
function hasUniqueSavedMembers(set: QuestionSet, bank: readonly QuestionRecord[]): boolean {
  const ids = new Set(set.questionIds);
  if (ids.size === 0 || ids.size !== set.questionIds.length) return false;
  const counts = new Map<string, number>();
  for (const question of bank) {
    if (ids.has(question.id)) counts.set(question.id, (counts.get(question.id) ?? 0) + 1);
  }
  return set.questionIds.every(id => counts.get(id) === 1);
}

export function CommunityQuestionSetLibrary({ onPractice }: { onPractice?: (set: QuestionSet) => void }) {
  const accountId = useAccount(state => state.user?.id);
  // Search text is private account activity. Switching A → B must hide A's
  // input immediately and must never send A's submitted query in B's RPC,
  // even before the account-change reset effect has committed.
  const [query, setQuery] = useState<{ owner: string | undefined; input: string; search: string }>({
    owner: accountId, input: "", search: "",
  });
  const input = query.owner === accountId ? query.input : "";
  const search = query.owner === accountId ? query.search : "";
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  // Only advance discovery pagination after its preceding page succeeded.
  // Reserve each Load more click synchronously: repeated clicks in one React
  // batch must not skip page 24 (or retry page 48 after a failed page 24).
  const lastSuccessfulPageOffset = useRef(0);
  const pendingPageAdvance = useRef<{ accountId: string; offset: number } | null>(null);
  const [sets, setSets] = useState<LibraryQuestionSet[]>([]);
  // Discovery rows include the viewer's like state. An A → B render must
  // never display A's rows while the account-change reset effect is pending.
  const [listingAccountId, setListingAccountId] = useState<string>();
  // A revoked session must reject clicks on old DOM nodes before React renders.
  const listingSessionRevoked = useRef(false);
  // Detach old form controls on session revocation. A queued DOM event may
  // dispatch after the new session clears the revocation guard, but must not
  // reuse the old search field or its submit handler.
  const [listingFormEpoch, setListingFormEpoch] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const [preview, setPreview] = useState<LibraryQuestionSetPreview>();
  // A fetched snapshot belongs to the session that opened it. An old click
  // handler must not import it into a different account before React rerenders.
  const [previewAccountId, setPreviewAccountId] = useState<string>();
  const [opening, setOpening] = useState(false);
  // A preview failure can include account-specific diagnostic text. Record its
  // owner so an account switch cannot render it before effects clear state.
  const [previewError, setPreviewErrorState] = useState<{ owner: string; message: string } | null>(null);
  // A rejected import invalidates its reviewed preview and stops that preview's
  // auth observer. Keep a separate observer for the remaining error modal:
  // account-ID equality after A → B → A is not the same authenticated session.
  const detachedPreviewErrorStop = useRef<(() => void) | null>(null);
  function setPreviewError(message: string) {
    detachedPreviewErrorStop.current?.();
    detachedPreviewErrorStop.current = null;
    setPreviewErrorState(message && accountId ? { owner: accountId, message } : null);
  }
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(false);
  // A receipt can survive a partial restore without its original question
  // records. Do not imply practice is possible or offer replacement imports.
  const [importRecovery, setImportRecovery] = useState(false);
  const [importEditionMismatch, setImportEditionMismatch] = useState(false);
  // Learners can inspect every approved question without rendering a large
  // Question Set at once or revealing answer-bearing notes by default.
  const [previewVisibleCount, setPreviewVisibleCount] = useState(3);
  // The new batch precedes the reveal button in DOM order. Hand keyboard
  // focus to its first question instead of forcing reverse-tab navigation.
  // Tie the handoff to the selected preview token, not just its account ID.
  const pendingRevealFocus = useRef<{ token: symbol; index: number } | null>(null);
  const [liking, setLiking] = useState<string>();
  // React may not have committed the disabled state when a second click runs.
  // Reserve the mutation synchronously, and release it only for its own request.
  const likingOperation = useRef<symbol | null>(null);
  // A second same-frame import click cannot reuse an earlier consent or receipt.
  const importOperation = useRef<symbol | null>(null);
  // Preview requests may overlap before React commits `opening`. Keep the
  // selected preview's auth observer alive after loading: a completed preview
  // must also be revoked by an A → B → A session round trip before import.
  const previewRequest = useRef<{ token: symbol; stop: () => void } | null>(null);
  function cancelPendingPreview() {
    previewRequest.current?.stop();
    previewRequest.current = null;
  }

  useEffect(() => {
    cancelPendingPreview();
    pendingRevealFocus.current = null;
    lastSuccessfulPageOffset.current = 0;
    pendingPageAdvance.current = null;
    listingSessionRevoked.current = true;
    setListingFormEpoch(epoch => epoch + 1);
    setQuery({ owner: accountId, input: "", search: "" });
    setSets([]); setListingAccountId(undefined); setPreview(undefined); setPreviewAccountId(undefined);
    setPreviewError(""); setImported(false); setImportRecovery(false); setImportEditionMismatch(false); setOpening(false); setImporting(false);
    setPreviewVisibleCount(3);
    setLiking(undefined); setOffset(0);
  }, [accountId]);

  // Never retain an auth subscription for an abandoned preview on unmount.
  useEffect(() => () => {
    previewRequest.current?.stop(); previewRequest.current = null;
    detachedPreviewErrorStop.current?.(); detachedPreviewErrorStop.current = null;
    importOperation.current = null;
  }, []);

  useEffect(() => {
    let alive = true;
    if (!accountId) {
      setSets([]); setListingAccountId(undefined); setMore(false); setLoading(false); setError("");
      return;
    }
    // Search results carry account-specific like state. A sign-out and
    // sign-in round trip can occur without an intervening React render, so
    // effect cleanup alone cannot invalidate the earlier response.
    const session = observeAccountSession(accountId, () => {
      if (!alive) return;
      listingSessionRevoked.current = true;
      setListingFormEpoch(epoch => epoch + 1);
      pendingPageAdvance.current = null;
      lastSuccessfulPageOffset.current = 0;
      setSets([]); setListingAccountId(undefined); setMore(false); setLoading(false); setError("");
      // A signed-out/in A → B → A transition can happen before React renders.
      // Revoke both retained likes and unsent private search text, then require
      // a new server read in the new session instead of reusing old rows.
      setQuery({ owner: accountId, input: "", search: "" });
      setOffset(0);
      setRefresh(value => value + 1);
    });
    if (!session.current()) {
      session.stop();
      setSets([]); setListingAccountId(undefined); setMore(false); setLoading(false); setError("");
      return;
    }
    listingSessionRevoked.current = false;
    setListingAccountId(accountId);
    if (offset === 0) setSets([]);
    setLoading(true); setError("");
    void searchQuestionSetLibrary(accountId, search, offset).then(page => {
      if (!alive || !session.current()) return;
      setSets(current => offset === 0 ? page : [...current, ...page.filter(item => !current.some(existing => existing.id === item.id))]);
      lastSuccessfulPageOffset.current = offset;
      setMore(page.length === 24 && offset < 1000);
    }).catch(cause => {
      if (alive && session.current())
        setError(cause instanceof Error ? cause.message : "The library could not be loaded.");
    }).finally(() => {
      if (alive && session.current()) {
        if (pendingPageAdvance.current?.accountId === accountId
          && pendingPageAdvance.current.offset === offset) pendingPageAdvance.current = null;
        setLoading(false);
      }
      // The resolved listing still holds account-specific like state and
      // search input. Keep observing until the effect is replaced or unmounts;
      // stopping at request completion leaves an unrendered A → B → A gap.
    });
    return () => { alive = false; session.stop(); };
  }, [accountId, search, offset, refresh]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accountId || listingSessionRevoked.current || useAccount.getState().user?.id !== accountId) return;
    // Hold pagination until the new query's first page finishes. The old
    // Load more handler may still fire before React commits the reset.
    pendingPageAdvance.current = { accountId, offset: 0 };
    lastSuccessfulPageOffset.current = 0;
    setMore(false);
    setOffset(0);
    setQuery({ owner: accountId, input, search: input.trim() });
    setRefresh(value => value + 1);
  }
  function loadMore() {
    if (!accountId || listingSessionRevoked.current || useAccount.getState().user?.id !== accountId
      || listingAccountId !== accountId || loading || !more || pendingPageAdvance.current) return;
    const nextOffset = lastSuccessfulPageOffset.current + 24;
    if (nextOffset > 1000) return;
    pendingPageAdvance.current = { accountId, offset: nextOffset };
    // Retrying a failed request must request the same unreceived page,
    // not silently skip ahead to the next 24 publications.
    if (offset === nextOffset) setRefresh(value => value + 1);
    else setOffset(nextOffset);
  }
  async function open(id: string) {
    if (!accountId || listingSessionRevoked.current || useAccount.getState().user?.id !== accountId) return;
    pendingRevealFocus.current = null;
    setPreviewVisibleCount(3);
    // A second selection supersedes the first immediately, including in the
    // same React batch. It must not inherit the previous result or error.
    cancelPendingPreview();
    const operation = Symbol("community-preview");
    const openedBy = accountId;
    const session = observeAccountSession(openedBy, () => {
      if (previewRequest.current?.token !== operation) return;
      cancelPendingPreview();
      setPreview(undefined); setPreviewAccountId(undefined);
      setPreviewError(""); setOpening(false);
    });
    if (!session.current()) { session.stop(); return; }
    previewRequest.current = { token: operation, stop: session.stop };
    const isCurrent = () => previewRequest.current?.token === operation && session.current();
    setPreview(undefined); setPreviewAccountId(undefined);
    setPreviewError(""); setOpening(true); setImported(false); setImportRecovery(false); setImportEditionMismatch(false);
    let keepSessionObserver = false;
    try {
      const result = await loadQuestionSetLibraryPreview(openedBy, id);
      // Both the account session and the selected request must remain current.
      // A late first selection or dismissed modal cannot reopen itself.
      if (!isCurrent()) return;
      setPreviewAccountId(openedBy);
      setPreview(result);
      // A receipt alone is not proof the original imported questions survived.
      // Use the read-only canonical check before offering Practice; a damaged
      // receipt remains reserved rather than creating replacement question IDs.
      const store = useStore.getState();
      // Treat malformed/old receipts as reserved too. The canonical importer
      // rejects them by raw share ID; filtering only validated receipts here
      // would misleadingly offer a fresh import that can never be committed.
      const savedCopies = savedCopiesForPublication(store.questionSets, result.id);
      if (savedCopies.length) {
        let complete = false;
        try {
          const plan = importSharedQuestionSet({
            snapshot: result.snapshot,
            identity: { shareId: result.id, contentDigest: result.contentDigest },
            existingQuestions: store.questions,
            existingSets: store.questionSets,
          });
          complete = savedCopies.length === 1 && plan.alreadyImported
            && plan.set.id === savedCopies[0].id;
        } catch {
          // Fail closed without mutating the original receipt, IDs or attempts.
        }
        const receipt = savedCopies.length === 1
          ? readSharedQuestionImportProvenance(savedCopies[0]) : undefined;
        // A distinct valid receipt digest is not proof of damage OR of a
        // healthy old edition. Without the old approved snapshot, only
        // report the mismatch; preserve the existing import and history.
        setImportEditionMismatch(Boolean(receipt && receipt.contentDigest !== result.contentDigest
          && hasUniqueSavedMembers(savedCopies[0], store.questions)));
        setImported(true);
        setImportRecovery(!complete);
      } else {
        setImported(false);
        setImportRecovery(false); setImportEditionMismatch(false);
      }
      // Keep the observer until the accepted preview is closed, replaced,
      // revoked, or unmounted. Account-ID equality is not session authority.
      keepSessionObserver = true;
    } catch (cause) {
      if (isCurrent()) {
        setPreviewError(cause instanceof Error ? cause.message : "This set could not be opened.");
        // A failed preview still owns a visible modal. Keep its auth observer
        // until dismissal so an A → B → A transition revokes the old error.
        keepSessionObserver = true;
      }
    } finally {
      if (previewRequest.current?.token === operation) {
        if (!keepSessionObserver) cancelPendingPreview();
        if (session.current()) setOpening(false);
      } else {
        session.stop();
      }
    }
  }
  async function add() {
    if (!preview || preview.status !== "approved" || !accountId || previewAccountId !== accountId
      || useAccount.getState().user?.id !== accountId || importing || imported || importOperation.current) return;
    const selected = preview;
    const selectedToken = previewRequest.current?.token;
    if (!selectedToken) return;
    const operation = Symbol("community-import");
    importOperation.current = operation;
    const importingAccount = accountId;
    const session = observeAccountSession(importingAccount, () => {
      if (importOperation.current !== operation) return;
      importOperation.current = null;
      setImporting(false); setPreview(undefined); setPreviewAccountId(undefined);
      setPreviewError(""); setImported(false);
    });
    const isAuthorized = () => importOperation.current === operation
      && previewRequest.current?.token === selectedToken && session.current();
    if (!isAuthorized()) {
      if (importOperation.current === operation) importOperation.current = null;
      session.stop(); return;
    }
    setImporting(true); setPreviewError("");
    let listingRevalidated = false;
    try {
      // The import RPC binds the exact approved snapshot and revision under
      // one SQL row lock. A same-content rejection/reapproval cannot reuse
      // an earlier preview, and the returned payload is revalidated locally.
      const current = await authorizeQuestionSetLibraryImport(importingAccount, selected);
      if (!isAuthorized()) return;
      if (current.status !== "approved" || current.id !== selected.id
        || current.reviewRevision !== selected.reviewRevision
        || current.contentDigest !== selected.contentDigest)
        throw new Error("This reviewed Question Set changed. Close the preview and reopen the current listing.");
      listingRevalidated = true;
      const result = await useStore.getState().commitSharedQuestionSetImport({
        snapshot: current.snapshot,
        identity: { shareId: current.id, contentDigest: current.contentDigest },
        // A superseded preview or revoked account cannot start a vault write.
        accountGuard: {
          accountId: importingAccount,
          isCurrentAccount: id => id === importingAccount && isAuthorized(),
        },
      });
      if (!isAuthorized()) return;
      if (!result.ok) throw new Error(result.message);
      setImported(true);
      setImportRecovery(false); setImportEditionMismatch(false);
    } catch (cause) {
      if (isAuthorized()) {
        // Failed publication revalidation invalidates the old reviewed copy.
        // No stale snapshot can be imported merely by retrying the button.
        if (!listingRevalidated) {
          setPreview(undefined); setPreviewAccountId(undefined);
          cancelPendingPreview();
        }
        setPreviewError(cause instanceof Error ? cause.message : "The set could not be added. Your saved work is unchanged.");
        if (!listingRevalidated) {
          // The old approval cannot be retried: its preview request token was
          // cancelled above. Observe only the failed-import diagnostic until
          // dismissal, replacement, unmount or any account-session departure.
          const errorSession = observeAccountSession(importingAccount, () => {
            if (detachedPreviewErrorStop.current !== errorSession.stop) return;
            detachedPreviewErrorStop.current = null;
            errorSession.stop();
            setPreviewErrorState(null);
          });
          if (errorSession.current()) detachedPreviewErrorStop.current = errorSession.stop;
          else { errorSession.stop(); setPreviewErrorState(null); }
        }
      }
    } finally {
      const wasLatest = importOperation.current === operation;
      if (wasLatest) importOperation.current = null;
      if (wasLatest && session.current()) setImporting(false);
      session.stop();
    }
  }
  async function like(set: LibraryQuestionSet) {
    if (!accountId || listingSessionRevoked.current || useAccount.getState().user?.id !== accountId || liking || likingOperation.current) return;
    const operation = Symbol("community-like");
    likingOperation.current = operation;
    const likingAccount = accountId;
    const session = observeAccountSession(likingAccount, () => {
      // An account change revokes the old mutation without blocking the next
      // session. A late old completion must not unlock a newer request.
      if (likingOperation.current === operation) likingOperation.current = null;
      setLiking(undefined); setSets([]); setError("");
      setRefresh(value => value + 1);
    });
    if (!session.current()) {
      if (likingOperation.current === operation) likingOperation.current = null;
      session.stop(); return;
    }
    setLiking(set.id); setError("");
    try {
      await setQuestionSetLibraryLike(accountId, set.id, !set.liked);
      if (!session.current()) return;
      // A search refresh may already contain the server-accepted like state.
      // Apply this acknowledgement only to rows still showing the state that
      // initiated the request; otherwise a late response would flip it back.
      setSets(current => current.map(item => item.id === set.id && item.liked === set.liked
        ? { ...item, liked: !set.liked, likes: item.likes + (set.liked ? -1 : 1) } : item));
    } catch (cause) {
      if (session.current())
        setError(cause instanceof Error ? cause.message : "Your like could not be saved.");
    } finally {
      if (likingOperation.current === operation) likingOperation.current = null;
      if (session.current()) setLiking(undefined);
      session.stop();
    }
  }

  // Render-time ownership gating protects the committed DOM *before* passive
  // effects can clear account A's cached result, error and pagination state.
  const visibleListing = Boolean(accountId && listingAccountId === accountId
    && !listingSessionRevoked.current && useAccount.getState().user?.id === accountId);
  const visibleSets = visibleListing ? sets : [];
  const visibleLoading = visibleListing && loading;
  const visibleError = visibleListing ? error : "";
  const activePreview = accountId && previewAccountId === accountId
    && useAccount.getState().user?.id === accountId ? preview : undefined;
  const visiblePreviewError = accountId && previewError?.owner === accountId
    && useAccount.getState().user?.id === accountId ? previewError.message : "";
  // Review badges cover the entire immutable publication, not just the
  // current preview window. Presence never establishes source correctness.
  // This is a citation-presence count, never an academic verification score.
  const previewCitationTotal = activePreview?.snapshot.questions.length ?? 0;
  const visiblePreviewQuestions = Math.min(previewCitationTotal, previewVisibleCount);
  function revealNextQuestions() {
    if (!accountId || !activePreview || importing || !previewRequest.current
      || useAccount.getState().user?.id !== accountId
      || visiblePreviewQuestions >= previewCitationTotal) return;
    pendingRevealFocus.current = {
      token: previewRequest.current.token,
      index: visiblePreviewQuestions,
    };
    setPreviewVisibleCount(current => Math.min(previewCitationTotal, current + 3));
  }
  const previewCitationCount = activePreview?.snapshot.questions.filter(question => Boolean(question.citation?.trim())).length ?? 0;
  // A general explanation is not evidence for every choice. Count only
  // questions with an actual, nonblank rationale for each recorded option.
  // This is presence metadata, not an assertion of medical correctness.
  const previewCompleteRationaleCount = activePreview?.snapshot.questions.filter(question => {
    const recorded = Object.entries(question.choiceRationales ?? {});
    return question.options.length > 0 && question.options.every(option => recorded.some(([key, rationale]) =>
      key.trim().toUpperCase() === option.key.trim().toUpperCase() && Boolean(rationale.trim())));
  }).length ?? 0;

  function practiceImportedSet() {
    if (!activePreview || !onPractice || !imported || importing
      || useAccount.getState().user?.id !== previewAccountId || !previewRequest.current) return;
    // Resolve the saved copy again at click time, so deletion or a replaced
    // local set cannot launch a stale imported membership.
    const store = useStore.getState();
    // The canonical importer rejects multiple saved receipts for one public
    // share ID, even when their digests match. A partial restore can violate
    // that invariant after import: choosing the first receipt would silently
    // launch practice against arbitrary membership and learner attempts.
    // The importer treats UUIDs as case-insensitive. Restored receipts must
    // follow the same identity rule so learners can reopen their original copy.
    const copies = savedCopiesForPublication(store.questionSets, activePreview.id);
    if (copies.length > 1) {
      setImportRecovery(true);
      setPreviewError("Multiple saved copies reference this publication. Resolve the original import receipts in Question Bank before practicing. Your original question IDs and attempts are unchanged.");
      return;
    }
    const set = copies[0];
    // A late corrupted receipt still reserves this publication. Never invite
    // a replacement import that could split existing learner attempts.
    if (set && !readSharedQuestionImportProvenance(set)) {
      setImportRecovery(true);
      setPreviewError("This saved set has an invalid import receipt. Recover its original receipt in Question Bank before practicing. Original question IDs and attempts are unchanged.");
      return;
    }
    if (!set) {
      setImported(false);
      setImportRecovery(false); setImportEditionMismatch(false);
      setPreviewError("This saved set is no longer in your library. Add it again to practice.");
      return;
    }
    if (readSharedQuestionImportProvenance(set)?.contentDigest !== activePreview.contentDigest) {
      setImportRecovery(true);
      const membersPresent = hasUniqueSavedMembers(set, store.questions);
      setImportEditionMismatch(membersPresent);
      if (!membersPresent) {
        setPreviewError("This saved set has missing or duplicate question records. Recover the original question IDs in Question Bank before practicing. Reimport will not replace your attempts.");
        return;
      }
      setPreviewError("This saved publication revision no longer matches the preview. Close the preview and inspect your original saved set before practicing.");
      return;
    }
    // A persisted import receipt does not prove that its question records
    // survived a partial restore. Never launch practice with missing or
    // ambiguous member IDs, or silently generate replacements that would
    // detach learner attempts from their original questions.
    const bank = store.questions;
    const memberIds = new Set(set.questionIds);
    const found = new Map<string, number>();
    for (const question of bank) {
      if (memberIds.has(question.id)) found.set(question.id, (found.get(question.id) ?? 0) + 1);
    }
    if (set.questionIds.length !== activePreview.snapshot.questions.length
      || memberIds.size !== set.questionIds.length
      || set.questionIds.some(id => found.get(id) !== 1)) {
      setImportRecovery(true);
      setPreviewError("This saved set has missing or duplicate question records. Recover the original question IDs in Question Bank before practicing. Reimport will not replace your attempts.");
      return;
    }
    // Reuse the side-effect-free canonical import identity check. The receipt
    // and original ID alone do not prove the reviewed answer/source survives
    // a partial restore. Learner notes, flags and attempts are ignored.
    try {
      const plan = importSharedQuestionSet({
        snapshot: activePreview.snapshot,
        identity: { shareId: activePreview.id, contentDigest: activePreview.contentDigest },
        existingQuestions: bank,
        existingSets: store.questionSets,
      });
      if (!plan.alreadyImported || plan.set.id !== set.id) {
        throw new Error("The saved receipt no longer identifies the reviewed import.");
      }
    } catch {
      setImportRecovery(true);
      setPreviewError("This saved set's reviewed question text, options, answer keys, explanations, sources or order no longer match the approved publication. Restore the original records in Question Bank before practicing; attempts are unchanged.");
      return;
    }
    cancelPendingPreview();
    pendingRevealFocus.current = null;
    setPreviewVisibleCount(3);
    setPreview(undefined); setPreviewAccountId(undefined); setPreviewError("");
    onPractice(set);
  }

  return <GlassCard pad className="qsl-library">
    <PanelHeader headingLevel={2} title="Find a Question Set"
      sub="Learner sets beyond AXOM's course collection. Each is reviewed before listing."
      action={<GButton size="sm" disabled={!accountId || visibleLoading} onClick={() => {
        if (!accountId || listingSessionRevoked.current || useAccount.getState().user?.id !== accountId) return;
        // Block an old Load more click in the same batch as Refresh.
        pendingPageAdvance.current = accountId ? { accountId, offset: 0 } : null;
        lastSuccessfulPageOffset.current = 0;
        setMore(false);
        setOffset(0); setRefresh(value => value + 1);
      }}>
        <RefreshCw size={16} aria-hidden="true" /> Refresh
      </GButton>} />
    {!accountId ? <p>Sign in through Account to search and save learner Question Sets.</p> : <>
      <form key={listingFormEpoch} className="qsl-search" onSubmit={submitSearch} role="search">
        <label className="sr-only" htmlFor="qsl-search-input">Search Community Question Sets</label>
        <Search size={17} aria-hidden="true" />
        <input id="qsl-search-input" type="search" value={input} maxLength={100} onChange={event => {
          // A stale input can dispatch before React rerenders after A → B → A.
          // Treat edits as account-scoped activity, just like Search/Refresh.
          if (!accountId || listingSessionRevoked.current || useAccount.getState().user?.id !== accountId) return;
          const nextInput = event.target.value;
          setQuery(current => ({
            owner: accountId, input: nextInput,
            search: current.owner === accountId ? current.search : "",
          }));
        }} placeholder="Search title, topic or contributor" />
        <GButton size="sm" type="submit" disabled={visibleLoading}>Search</GButton>
      </form>
      {visibleLoading && <p role="status">Loading Question Sets…</p>}
      {visibleError && <p role="alert" className="qsl-error">{visibleError}</p>}
      {visibleListing && !visibleLoading && !visibleError && visibleSets.length === 0 && <div className="qsl-empty"><BookOpen size={24} aria-hidden="true" /><b>No sets found</b><p>Try another topic. Approved learner sets will appear here.</p></div>}
      <div className="qsl-grid">{visibleSets.map(set => <article key={set.id} className="qsl-card">
        <div className="qsl-card-top"><span>LEARNER COLLECTION</span><Tag tone="neutral">{set.questionCount} {set.questionCount === 1 ? "question" : "questions"}</Tag></div>
        <h3>{set.title}</h3>
        <p>{set.credit ? `By ${set.credit}` : "Shared by an AXOM learner"}</p>
        {/* Authored topic tags can contain the correct answer. They remain
            searchable, but are not rendered before an explicit reveal. */}
        <div className="qsl-card-actions">
          <GButton size="sm" onClick={() => void open(set.id)}>Preview set</GButton>
          <GhostButton disabled={liking === set.id} aria-label={`${set.liked ? "Unlike" : "Like"} ${set.title}`}
            aria-pressed={set.liked} onClick={() => void like(set)}><Heart size={16} fill={set.liked ? "currentColor" : "none"} aria-hidden="true" /> {set.likes}</GhostButton>
        </div>
      </article>)}</div>
      {visibleListing && more && <GButton disabled={visibleLoading} onClick={loadMore}>Load more sets</GButton>}
      <p className="sub">Import copies the reviewed listing into your private AXOM. It does not connect your attempts, notes or files to the contributor.</p>
    </>}
    {(opening || activePreview || visiblePreviewError) && <Modal title={activePreview?.snapshot.title ?? "Question Set preview"} onClose={importing ? () => {} : () => {
      cancelPendingPreview(); pendingRevealFocus.current = null;
      setOpening(false); setPreview(undefined); setPreviewAccountId(undefined); setPreviewError("");
      setPreviewVisibleCount(3);
      setImportRecovery(false); setImportEditionMismatch(false);
    }}>
      <div className="qsl-preview stack gap12" aria-busy={opening || importing}>
        {opening && <p role="status">Opening this Question Set…</p>}
        {activePreview && <>
          <p>{activePreview.snapshot.questions.length} {activePreview.snapshot.questions.length === 1 ? "question" : "questions"} · Topic tags hidden until reveal</p>
          <details className="qsl-preview-teaching">
            <summary tabIndex={0}>Reveal set topic tags</summary>
            <p>{topicTags(activePreview.snapshot.tags).join(" · ") || "No topic tags"}</p>
          </details>
          <details className="qsl-preview-teaching">
            <summary tabIndex={0}>Reveal publication rights notice</summary>
            <p>Recorded snapshot notice: {activePreview.snapshot.copyrightNotice}</p>
            <p className="sub">This notice is retained with the reviewed Question Set, but is not proof of a redistribution license or permission to reuse third-party images. Verify rights against the original source before redistribution.</p>
          </details>
          <p className="sub">Review questions three at a time before importing. Recorded citations and visual hints may reveal answers; open each question's teaching notes to inspect them.</p>
          {previewCitationCount < previewCitationTotal && <p className="qsl-preview-source-warning">
            Source citations recorded for {previewCitationCount} of {previewCitationTotal} questions. This count covers the entire set, not just the displayed questions. A recorded citation does not establish medical accuracy.
          </p>}
          {previewCompleteRationaleCount < previewCitationTotal && <p className="qsl-preview-source-warning">
            Choice-by-choice rationales recorded for all options in {previewCompleteRationaleCount} of {previewCitationTotal} questions. This count covers the entire set, not just the displayed questions. Recorded text is not a substitute for source verification.
          </p>}
          <ol>{activePreview.snapshot.questions.slice(0, visiblePreviewQuestions).map((question, index) => <li key={question.id}
            tabIndex={-1} ref={node => {
              const pending = pendingRevealFocus.current;
              if (node && pending?.index === index && pending.token === previewRequest.current?.token
                && useAccount.getState().user?.id === accountId) {
                pendingRevealFocus.current = null;
                node.focus();
              }
            }}>
            <b>{question.stem}</b>
            <ul>{question.options.map(option => <li key={option.key}>{option.key}. {option.text}</li>)}</ul>
            {question.citation
              ? <small>Source citation recorded. Reveal teaching notes to inspect it.</small>
              : <small className="qsl-preview-source-warning">No source citation is included for this question. Verify its answer and teaching notes against the original material.</small>}
            <details className="qsl-preview-teaching">
              <summary tabIndex={0}>Reveal recorded answer and teaching notes<span className="sr-only"> for question {index + 1}</span></summary>
              <div className="stack gap8">
                {question.citation && <small>Source: {question.citation}</small>}
                <VisualIntentNote tags={question.tags} />
                {question.correctKey
                  ? <p><b>Submitted answer: {question.correctKey.trim()}</b> · {question.options.find(option => option.key.trim().toUpperCase() === question.correctKey?.trim().toUpperCase())?.text}</p>
                  : <p>No recorded answer key. Do not infer one from the explanation.</p>}
                {(question.explanation?.startsWith("AXOM AI-assisted explanation")
                  || Object.values(question.choiceRationales ?? {}).some(rationale => rationale.startsWith("AXOM AI-assisted rationale")))
                  && <p className="qsl-preview-ai-warning">AI-assisted teaching text. Model provenance is retained; verify the medical claims against the cited source.</p>}
                {question.explanation && <p>{question.explanation}</p>}
                {question.choiceRationales && <ul>{question.options.flatMap(option => {
                  // A reviewed snapshot may use different casing for a
                  // choice and its rationale. Match normalized own keys only:
                  // direct property lookup can read inherited Object members.
                  const rationale = Object.entries(question.choiceRationales ?? {})
                    .find(([key]) => key.trim().toUpperCase() === option.key.trim().toUpperCase())?.[1];
                  return rationale ? [<li key={option.key}><b>{option.key}. {option.text}</b> <span>{rationale}</span></li>] : [];
                })}</ul>}
                {question.explanation && (!question.choiceRationales || Object.keys(question.choiceRationales).length === 0)
                  && <p className="sub">No choice-by-choice rationales were included. Check each distractor against the original source.</p>}
                {question.explanation && question.choiceRationales && Object.keys(question.choiceRationales).length > 0
                  && question.options.some(option => !Object.keys(question.choiceRationales ?? {})
                    .some(key => key.trim().toUpperCase() === option.key.trim().toUpperCase()))
                  && <p className="sub">Some answer choices lack recorded rationales. Check those choices against the original source.</p>}
                {!question.explanation && (!question.choiceRationales || Object.keys(question.choiceRationales).length === 0)
                  && <p className="sub">No teaching rationale was included in this approved snapshot.</p>}
              </div>
            </details>
          </li>)}</ol>
          <p className="sub" role="status">Showing {visiblePreviewQuestions} of {previewCitationTotal} questions.</p>
          {visiblePreviewQuestions < previewCitationTotal && <GhostButton disabled={importing}
            onClick={revealNextQuestions}>
            Show next {Math.min(3, previewCitationTotal - visiblePreviewQuestions)} questions
          </GhostButton>}
          {importRecovery && <p role="alert" className="qsl-preview-source-warning">
            {importEditionMismatch
              ? "Saved edition differs from this approved preview. Your import receipt refers to different content; this alone does not establish missing or damaged records. Inspect your existing Question Bank copy. Updating an imported edition is not supported yet; original IDs and attempts are preserved."
              : "Saved copy needs recovery. Its import receipt exists, but the original question records or reviewed content are missing, duplicated or changed. Recover the original Question Bank records before practicing; importing again will not replace IDs or attempts."}
          </p>}
          <GButton variant="primary" disabled={importing || imported} onClick={() => void add()}>
            <Download size={16} aria-hidden="true" /> {importRecovery ? (importEditionMismatch ? "Saved edition differs" : "Saved copy needs recovery") : imported ? "Already in my AXOM" : importing ? "Saving…" : "Add to my AXOM"}
          </GButton>
          {imported && !importRecovery && onPractice && <>
            <p role="status">Saved in your library. Your answers and progress stay in your private workspace.</p>
            <GButton variant="primary" onClick={practiceImportedSet}>
              <Play size={16} aria-hidden="true" /> Practice this set
            </GButton>
          </>}
        </>}
        {visiblePreviewError && <p role="alert" className="qsl-error">{visiblePreviewError}</p>}
      </div>
    </Modal>}
  </GlassCard>;
}
