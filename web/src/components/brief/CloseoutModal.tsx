// ===========================================================================
// Daily Closeout (directive §3) — a 30–90 second end-of-day flow. Prefills as
// much as possible from today's data so the user mostly confirms, not writes.
// Saving updates tomorrow's Command Brief (first task + mode preference).
// ===========================================================================
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { mergeCloseoutIntoJournal } from "../../lib/closeoutJournal";
import type { NotebookJournalEntry } from "../../lib/journalNotebook";
import { useStore } from "../../lib/store";
import { closeoutForDay, type EnergyVsMorning } from "../../lib/closeout";
import { MODE_LABEL, type BriefMode } from "../../lib/commandBrief";
import type { DailyCloseout } from "../../lib/closeout";
import { Modal, Field, TextAreaField } from "../ui/Modal";
import { GButton } from "../ui/primitives";
import { selectDayAtAGlance } from "../../lib/dayAtAGlance";
import { entryDayKey } from "../../lib/journal";
import { gotoJournalDay } from "../../lib/uiStore";
import {
  assertVaultWrite,
  assertVaultWritesSince,
  flushLocalVaultWrites,
  getVaultWriteCheckpoint,
} from "../../lib/localVault";
import { settleWithinCeiling } from "../../lib/saveCeiling";
import { getQuestionAttachmentScope, isQuestionAttachmentScopeCurrent, subscribeQuestionAttachmentScope } from "../../lib/questionAttachmentScope";
import { getWorkspaceReplacementVersion, subscribeWorkspaceHydrationReceipt } from "../../lib/workspaceHydrationReceipt";
import { downloadBlob } from "../../lib/communications/presentation";

const MODES: Array<"auto" | BriefMode> = ["auto", "maintain", "catch-up", "recovery", "sprint", "exam-week"];

export function CloseoutModal({ onClose }: { onClose: () => void }) {
  const liveState = useStore();
  const activeScope = useSyncExternalStore(subscribeQuestionAttachmentScope, getQuestionAttachmentScope, getQuestionAttachmentScope);
  const replacementVersion = useSyncExternalStore(subscribeWorkspaceHydrationReceipt, getWorkspaceReplacementVersion, getWorkspaceReplacementVersion);
  const [origin] = useState(() => ({
    scope: activeScope, replacementVersion, day: liveState.activeDayKey, state: liveState,
  }));
  const scopeChanged = activeScope !== origin.scope || replacementVersion !== origin.replacementVersion
    || liveState.activeDayKey !== origin.day;
  // Retain the original context with the draft instead of mixing another
  // workspace's summary into a form that can no longer be saved there.
  const s = scopeChanged ? origin.state : liveState;
  const existing = closeoutForDay(s.closeouts ?? [], origin.day);
  const today = origin.day;
  const doneToday = s.tasks.filter((t) => t.done && t.completedAt?.slice(0, 10) === today).map((t) => t.title);
  const sessionsToday = (s.sessions ?? []).filter((x) => x.dayKey === today && x.status === "completed");
  const openCount = s.tasks.filter((t) => !t.done && !t.archived).length;

  const [completed, setCompleted] = useState(
    existing?.completedSummary
      ?? [
        sessionsToday.length ? `${sessionsToday.length} session${sessionsToday.length === 1 ? "" : "s"} completed` : "",
        doneToday.length ? `Tasks: ${doneToday.slice(0, 3).join(", ")}${doneToday.length > 3 ? "…" : ""}` : "",
      ].filter(Boolean).join(" · "),
  );
  const [remaining, setRemaining] = useState(existing?.remainingSummary ?? (openCount ? `${openCount} open task${openCount === 1 ? "" : "s"}` : ""));
  const [blocker, setBlocker] = useState(existing?.blocker ?? "");
  const [oneWin, setOneWin] = useState(existing?.oneWin ?? "");
  const [energyNow, setEnergyNow] = useState(existing?.energyNow ? String(existing.energyNow) : "");
  const [firstTask, setFirstTask] = useState(existing?.tomorrowFirstTask ?? "");
  const [energy, setEnergy] = useState<EnergyVsMorning | undefined>(existing?.energyVsMorning);
  const [mode, setMode] = useState<"auto" | BriefMode>(existing?.tomorrowMode ?? "auto");
  const [addToJournal, setAddToJournal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  // D13: after the UI ceiling the form comes back while the write carries on.
  const [savePending, setSavePending] = useState(false);
  const [lateSaved, setLateSaved] = useState(false);
  const [draftChanged, setDraftChanged] = useState(false);
  const [draftCopyNotice, setDraftCopyNotice] = useState<{ failed: boolean; text: string } | null>(null);
  const draftRevisionRef = useRef(0);
  const lastOpenNotebookRef = useRef(false);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const glance = useMemo(() => selectDayAtAGlance(s, today, today), [s, today]);
  const existingJournal = s.journal.find((entry) => entryDayKey(entry) === today) as NotebookJournalEntry | undefined;

  function changeDraft(update: () => void) {
    draftRevisionRef.current += 1;
    setLateSaved(false);
    if (generationRef.current > 0) {
      setDraftChanged(true);
      setSavePending(false);
    }
    update();
  }

  function originIsCurrent() {
    return isQuestionAttachmentScopeCurrent(origin.scope)
      && getWorkspaceReplacementVersion() === origin.replacementVersion
      && useStore.getState().activeDayKey === origin.day;
  }

  function downloadDraftCopy() {
    try {
      // Export the retained inputs verbatim, never either workspace snapshot.
      const copy = { format: "axom-closeout-draft", version: 1, dayKey: origin.day, draft: {
        completedSummary: completed, remainingSummary: remaining, blocker, oneWin,
        energyNow, tomorrowFirstTask: firstTask, energyVsMorning: energy ?? null,
        tomorrowMode: mode, addToJournal,
      } };
      downloadBlob(new Blob([JSON.stringify(copy, null, 2)], { type: "application/json" }), `axom-closeout-draft-${origin.day}.json`);
      setDraftCopyNotice({ failed: false, text: "Draft copy downloaded. It contains only this closeout form, not a complete workspace backup." });
    } catch {
      setDraftCopyNotice({ failed: true, text: "The draft copy could not be downloaded. Keep this form open and copy any text you need." });
    }
  }

  async function save(openNotebook = false) {
    // Use live identity getters as well as disabled controls: account and
    // restore boundaries can run before React has painted their new state.
    if (saving || !originIsCurrent()) return;
    const generation = ++generationRef.current;
    const revision = draftRevisionRef.current;
    const current = () => mountedRef.current && generationRef.current === generation
      && draftRevisionRef.current === revision && originIsCurrent();
    lastOpenNotebookRef.current = openNotebook;
    setSaving(true);
    setSaveError("");
    setSavePending(false);
    setLateSaved(false);
    setDraftChanged(false);
    const record: Omit<DailyCloseout, "id" | "createdAt" | "updatedAt"> = {
      dayKey: today,
      completedSummary: completed.trim() || "Nothing logged",
      remainingSummary: remaining.trim() || undefined,
      blocker: blocker.trim() || undefined,
      oneWin: oneWin.trim() || undefined,
      energyNow: energyNow ? Math.max(0, Math.min(100, Number(energyNow) || 0)) : undefined,
      tomorrowFirstTask: firstTask.trim() || undefined,
      energyVsMorning: energy,
      tomorrowMode: mode,
    };
    const checkpoint = getVaultWriteCheckpoint();
    try {
      useStore.setState((state) => {
        const stamp = new Date().toISOString();
        const priorCloseout = closeoutForDay(state.closeouts ?? [], today);
        const nextCloseout: DailyCloseout = {
          ...record,
          id: priorCloseout?.id ?? crypto.randomUUID(),
          createdAt: priorCloseout?.createdAt ?? stamp,
          updatedAt: stamp,
        };
        let journal = state.journal;
        if (addToJournal) {
          const liveJournal = state.journal.find((entry) => entryDayKey(entry) === today) as NotebookJournalEntry | undefined;
          const merged = mergeCloseoutIntoJournal(liveJournal, {
            completed, oneWin, blocker, remaining, tomorrow: firstTask,
            energyLabel: energyNow ? numericEnergyLabel(Number(energyNow)) : "",
          }, today);
          if (merged.create) journal = [{ ...merged.create, id: crypto.randomUUID() }, ...state.journal];
          else if (merged.patch && liveJournal) {
            journal = state.journal.map((entry) => entry.id === liveJournal.id ? { ...entry, ...merged.patch } : entry);
          }
        }
        return {
          closeouts: [nextCloseout, ...(state.closeouts ?? []).filter((item) => item.dayKey !== today)],
          ...(journal === state.journal ? {} : { journal }),
        };
      });
      const durable = flushLocalVaultWrites().then(() => {
        assertVaultWrite(checkpoint + 1);
        assertVaultWritesSince(checkpoint);
      });
      if (await settleWithinCeiling(durable) === "late") {
        // The closeout is already in the open workspace. Give the form back
        // with the honest state instead of holding it on "Saving…".
        if (current()) setSavePending(true);
        durable.then(
          () => { if (current()) { setSavePending(false); setLateSaved(true); } },
          (cause: unknown) => { if (current()) { setSavePending(false); setSaveError(notSavedMessage(cause)); } },
        );
        return;
      }
      if (!current()) return;
      onClose();
      if (openNotebook) gotoJournalDay(today);
    } catch (cause) {
      if (current()) setSaveError(notSavedMessage(cause));
    } finally {
      if (mountedRef.current && generationRef.current === generation) setSaving(false);
    }
  }

  return (
    <Modal
      title="Daily closeout"
      className="closeout-modal"
      onClose={() => { if (!saving || scopeChanged) onClose(); }}
      footer={scopeChanged ? <>
        <p className="form-warning closeout-save-state" role="alert">
          Your account or workspace changed. This draft stays here to copy, but cannot be saved into the current workspace. Download a draft copy or copy any text you need, then close it and reopen closeout.
        </p>
        {draftCopyNotice && <p className="form-warning closeout-save-state" role={draftCopyNotice.failed ? "alert" : "status"}>{draftCopyNotice.text}</p>}
        <div className="closeout-save-actions">
          <GButton onClick={downloadDraftCopy}>Download draft copy</GButton>
          <GButton onClick={onClose}>Close draft</GButton>
        </div>
      </> : <>
        {saveError && <p className="form-warning danger closeout-save-state" role="alert">{saveError}</p>}
        {savePending && <div className="form-warning closeout-save-state" role="status">
          <b>Not saved yet.</b> Your closeout is kept here while AXOM keeps trying to store it on this device.{" "}
          <GButton size="sm" onClick={() => void save(lastOpenNotebookRef.current)}>Not saved yet · Retry</GButton>
        </div>}
        {draftChanged && <div className="form-warning closeout-save-state" role="status">
          <b>Not saved yet.</b> Your latest changes are still in this form. Save again to store them on this device.{" "}
          <GButton size="sm" disabled={saving} onClick={() => void save(lastOpenNotebookRef.current)}>Not saved yet · Retry</GButton>
        </div>}
        {lateSaved && <p className="form-warning closeout-save-state" role="status"><b>Saved.</b> This closeout is stored on this device now.</p>}
        <div className="closeout-save-actions">
          <GButton disabled={saving} onClick={() => void save(true)}>Expand into full notebook</GButton>
          <GButton disabled={saving} variant="primary" onClick={() => void save(false)}>{saving ? "Saving…" : "Close the day"}</GButton>
        </div>
      </>}
    >
      <div className="sub">A short, honest closeout is enough. AXOM assembled the context below from today’s local records.</div>
      <section className="closeout-glance" aria-label="Day at a glance">
        <b>Day at a Glance</b>
        <span>{glance.intention?.text ? `Intention: ${glance.intention.text}` : "No intention was set"}</span>
        <span>{glance.targetCompletion.eligibleCount ? `Targets: ${glance.targetCompletion.metCount}/${glance.targetCompletion.eligibleCount} met` : "No targets scheduled"}</span>
        <span>{glance.focusedMinutes.value} focused min · {glance.questions.trustedAttempts} questions · {glance.cards.reviewed} cards</span>
        <span>{glance.tasks.completed.length} tasks completed · {glance.unfinishedItems.length} open loops</span>
      </section>
      <TextAreaField label="What went well?" rows={2} readOnly={scopeChanged} value={completed} onChange={(e) => changeDraft(() => setCompleted(e.target.value))} />
      <Field label="One win" readOnly={scopeChanged} value={oneWin} onChange={(e) => changeDraft(() => setOneWin(e.target.value))} placeholder="the moment worth keeping" />
      <Field label="What got in the way?" readOnly={scopeChanged} value={blocker} onChange={(e) => changeDraft(() => setBlocker(e.target.value))} placeholder="one sentence is enough" />
      <Field label="One unfinished loop" readOnly={scopeChanged} value={remaining} onChange={(e) => changeDraft(() => setRemaining(e.target.value))} placeholder="e.g. finish the final lecture" />
      <Field label="What matters tomorrow?" readOnly={scopeChanged} value={firstTask} onChange={(e) => changeDraft(() => setFirstTask(e.target.value))} placeholder="Up next can put this on top" />
      <Field label="Energy now (0–100)" type="number" min="0" max="100" readOnly={scopeChanged} value={energyNow} onChange={(e) => changeDraft(() => setEnergyNow(e.target.value))} />

      <details className="closeout-advanced">
        <summary>Planning details</summary>
      <div className="stack gap6">
        <span className="field-label">Energy vs this morning</span>
        <div className="row">
          {(["lower", "same", "higher"] as const).map((v) => (
            <button key={v} disabled={scopeChanged} className={`filter-pill ${energy === v ? "on" : ""}`} onClick={() => changeDraft(() => setEnergy(v))}>
              {v[0].toUpperCase() + v.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="stack gap6">
        <span className="field-label">Tomorrow's mode</span>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {MODES.map((m) => (
            <button key={m} disabled={scopeChanged} className={`filter-pill ${mode === m ? "on" : ""}`} onClick={() => changeDraft(() => setMode(m))}>
              {m === "auto" ? "Auto-decide" : MODE_LABEL[m]}
            </button>
          ))}
        </div>
      </div>
      </details>

      <label className="sub closeout-journal-option row gap8">
        <input type="checkbox" disabled={scopeChanged} checked={addToJournal} onChange={(event) => changeDraft(() => setAddToJournal(event.target.checked))} />
        <span>
          {existingJournal
            ? "Add this closeout to today’s journal. Your existing writing stays unchanged; AXOM only fills empty closeout fields and adds new wins or unfinished loops."
            : "Create today’s journal page from this closeout. Leave this unchecked to save the closeout without creating a journal entry."}
        </span>
      </label>
    </Modal>
  );
}

function numericEnergyLabel(value: number): "Low" | "Medium" | "High" | "" {
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value < 40) return "Low";
  if (value < 70) return "Medium";
  return "High";
}

function notSavedMessage(cause: unknown): string {
  const detail = cause instanceof Error ? cause.message : "The local vault write failed.";
  return `Not saved on this device. This closeout is still open, and your entries remain here so you can retry. ${detail}`;
}
