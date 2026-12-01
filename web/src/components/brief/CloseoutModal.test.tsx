// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeDailyRequirement } from "../../lib/dailySuccess";
import type { QuestionRecord } from "../../lib/questions";
import { makeSeed } from "../../lib/seed";
import { useStore } from "../../lib/store";
import type { JournalEntry } from "../../lib/types";
import { useUi } from "../../lib/uiStore";
import * as localVault from "../../lib/localVault";
import * as presentation from "../../lib/communications/presentation";
import { resetQuestionAttachmentScopeForTests, setQuestionAttachmentAccount } from "../../lib/questionAttachmentScope";
import { recordWorkspaceHydration, resetWorkspaceHydrationReceiptForTests } from "../../lib/workspaceHydrationReceipt";
import { CloseoutModal } from "./CloseoutModal";

const DAY = "2035-04-13";

beforeEach(async () => {
  resetQuestionAttachmentScopeForTests();
  resetWorkspaceHydrationReceiptForTests();
  localStorage.clear();
  setCloseoutState();
  useUi.setState({ journalDay: null });
  window.location.hash = "#dashboard";
  await localVault.flushLocalVaultWrites();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("CloseoutModal daily loop", () => {
  it("saves the closeout without creating a journal entry when opt-in stays unchecked", async () => {
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);

    const glance = screen.getByRole("region", { name: "Day at a glance" });
    expect(within(glance).getByText("Day at a Glance")).toBeTruthy();
    expect(within(glance).getByText("Intention: Finish the renal review")).toBeTruthy();
    expect(within(glance).getByText("Targets: 1/1 met")).toBeTruthy();
    expect(within(glance).getByText("25 focused min · 1 questions · 12 cards")).toBeTruthy();
    expect(within(glance).getByText(/1 tasks completed · 1 open loop/)).toBeTruthy();

    const prompts = [
      "What went well?",
      "One win",
      "What got in the way?",
      "One unfinished loop",
      "What matters tomorrow?",
      "Energy now (0–100)",
    ];
    for (const prompt of prompts) expect(screen.getByLabelText(prompt)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("What went well?"), { target: { value: "Finished the question block" } });
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Stayed focused" } });
    fireEvent.change(screen.getByLabelText("What got in the way?"), { target: { value: "A late meeting" } });
    fireEvent.change(screen.getByLabelText("One unfinished loop"), { target: { value: "Finish the summary" } });
    fireEvent.change(screen.getByLabelText("What matters tomorrow?"), { target: { value: "Start cardiology" } });
    const energyInput = screen.getByLabelText("Energy now (0–100)") as HTMLInputElement;
    expect(energyInput.min).toBe("0");
    expect(energyInput.max).toBe("100");
    fireEvent.change(energyInput, { target: { value: "73" } });
    fireEvent.click(screen.getByText("Planning details"));
    fireEvent.click(screen.getByRole("button", { name: "Higher" }));

    const journalOption = screen.getByRole("checkbox", { name: /Create today’s journal page from this closeout/i }) as HTMLInputElement;
    expect(journalOption.checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(useStore.getState().closeouts).toHaveLength(1);
    expect(useStore.getState().closeouts[0]).toMatchObject({
      dayKey: DAY,
      completedSummary: "Finished the question block",
      oneWin: "Stayed focused",
      blocker: "A late meeting",
      remainingSummary: "Finish the summary",
      tomorrowFirstTask: "Start cardiology",
      energyNow: 73,
      energyVsMorning: "higher",
      tomorrowMode: "auto",
    });
    expect(useStore.getState().journal).toHaveLength(0);
  });

  it("leaves an existing journal entry unchanged when opt-in stays unchecked", async () => {
    const existing: JournalEntry = {
      id: "existing-journal",
      date: `${DAY}T09:00:00`,
      today: "Existing reflection",
      tomorrow: "Existing plan",
      blockers: "Existing obstacle",
      energy: "Medium",
      rating: "Useful",
    };
    useStore.setState({ journal: [existing] });
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("What went well?"), { target: { value: "New closeout reflection" } });
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Kept going" } });
    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(useStore.getState().journal).toEqual([existing]);
    expect(useStore.getState().closeouts[0].completedSummary).toBe("New closeout reflection");
  });

  it("merges an opted-in closeout into an existing entry without overwriting its prose", async () => {
    const existing: JournalEntry = {
      id: "existing-journal",
      date: `${DAY}T09:00:00`,
      today: "Existing reflection",
      tomorrow: "Existing plan",
      blockers: "",
      energy: "Medium",
      rating: "Useful",
    };
    useStore.setState({ journal: [existing] });
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);

    const journalOption = screen.getByRole("checkbox", { name: /Add this closeout to today’s journal/i });
    expect(journalOption).toHaveProperty("checked", false);
    fireEvent.change(screen.getByLabelText("What went well?"), { target: { value: "New closeout reflection" } });
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Kept going" } });
    fireEvent.change(screen.getByLabelText("What got in the way?"), { target: { value: "Fatigue" } });
    fireEvent.click(journalOption);
    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    const [page] = useStore.getState().journal;
    expect(useStore.getState().journal).toHaveLength(1);
    expect(page).toMatchObject({
      id: "existing-journal",
      today: "Existing reflection",
      tomorrow: "Existing plan",
      blockers: "Fatigue",
      energy: "Medium",
      wins: ["Kept going"],
    });
    expect(useStore.getState().closeouts[0].completedSummary).toBe("New closeout reflection");
  });

  it("creates a journal entry from the closeout only after explicit opt-in", async () => {
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("What went well?"), { target: { value: "Completed the core review" } });
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Asked for help early" } });
    fireEvent.change(screen.getByLabelText("What got in the way?"), { target: { value: "Noisy room" } });
    fireEvent.change(screen.getByLabelText("What matters tomorrow?"), { target: { value: "Review weak questions" } });
    fireEvent.change(screen.getByLabelText("Energy now (0–100)"), { target: { value: "35" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Create today’s journal page from this closeout/i }));
    let stateChanges = 0;
    const unsubscribe = useStore.subscribe(() => { stateChanges += 1; });
    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    unsubscribe();
    expect(stateChanges).toBe(1);
    expect(useStore.getState().journal).toHaveLength(1);
    expect(useStore.getState().journal[0]).toMatchObject({
      date: `${DAY}T20:30:00`,
      today: "Completed the core review",
      wins: ["Asked for help early"],
      tomorrow: "Review weak questions",
      blockers: "Noisy room",
      energy: "Low",
      rating: "Daily closeout",
    });
  });

  it("saves before expanding into the full notebook and routes to the same day", async () => {
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("What matters tomorrow?"), { target: { value: "Start cardiology" } });

    fireEvent.click(screen.getByRole("button", { name: "Expand into full notebook" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(useStore.getState().closeouts).toHaveLength(1);
    expect(useStore.getState().closeouts[0].tomorrowFirstTask).toBe("Start cardiology");
    expect(useStore.getState().journal).toHaveLength(0);
    expect(useUi.getState().journalDay).toBe(DAY);
    expect(window.location.hash).toBe("#journal");
  });

  it("keeps an opt-out closeout open with its form data when durability cannot be confirmed", async () => {
    vi.spyOn(localVault, "flushLocalVaultWrites").mockRejectedValueOnce(new Error("Synthetic closeout vault refusal"));
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("What went well?"), { target: { value: "Keep this reflection visible" } });

    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/Not saved on this device.*still open.*Synthetic closeout vault refusal/i);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Keep this reflection visible")).toBeTruthy();
    expect(useStore.getState().journal).toHaveLength(0);
    expect(window.location.hash).toBe("#dashboard");
  });

  it("F2: gives the closeout back within five seconds when the save never settles", async () => {
    vi.spyOn(localVault, "flushLocalVaultWrites").mockReturnValue(new Promise<void>(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Kept while storage is stuck" } });

    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

    expect(screen.queryByRole("button", { name: "Saving…" })).toBeNull();
    expect(screen.getByRole("button", { name: "Not saved yet · Retry" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Close the day" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Expand into full notebook" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByDisplayValue("Kept while storage is stuck")).toBeTruthy();
    expect(useStore.getState().closeouts[0]).toMatchObject({ oneWin: "Kept while storage is stuck" });
    expect(onClose).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#dashboard");
  });

  it("F4: a slow closeout save gives the form back, then says Saved once it lands", async () => {
    let land!: () => void;
    vi.spyOn(localVault, "flushLocalVaultWrites").mockReturnValue(new Promise<void>((resolve) => { land = resolve; }));
    // This case is about timing; the write receipts have their own tests above.
    vi.spyOn(localVault, "assertVaultWrite").mockImplementation(() => undefined);
    vi.spyOn(localVault, "assertVaultWritesSince").mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByRole("button", { name: "Not saved yet · Retry" })).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); land(); });

    const saved = await screen.findByText(/This closeout is stored on this device now/);
    expect(saved.closest('[role="status"]')?.textContent).toMatch(/^Saved\./);
    expect(screen.queryByRole("button", { name: "Not saved yet · Retry" })).toBeNull();
    expect(useStore.getState().closeouts).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([false, true])("does not confirm an older draft when fields change before completion (after ceiling: %s)", async (afterCeiling) => {
    let land!: () => void;
    vi.spyOn(localVault, "flushLocalVaultWrites")
      .mockReturnValueOnce(new Promise<void>((resolve) => { land = resolve; }))
      .mockResolvedValue(undefined);
    vi.spyOn(localVault, "assertVaultWrite").mockImplementation(() => undefined);
    vi.spyOn(localVault, "assertVaultWritesSince").mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "First draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Expand into full notebook" }));
    if (afterCeiling) await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Newer unsaved draft" } });
    await act(async () => { land(); });

    expect(onClose).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#dashboard");
    expect(screen.queryByText(/This closeout is stored on this device now/)).toBeNull();
    expect(screen.getByText(/Your latest changes are still in this form/)).toBeTruthy();
    expect(screen.getByDisplayValue("Newer unsaved draft")).toBeTruthy();
    expect(useStore.getState().closeouts[0].oneWin).toBe("First draft");

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Not saved yet · Retry" })); });

    expect(onClose).toHaveBeenCalledOnce();
    expect(useStore.getState().closeouts).toHaveLength(1);
    expect(useStore.getState().closeouts[0].oneWin).toBe("Newer unsaved draft");
    expect(window.location.hash).toBe("#journal");
    expect(useUi.getState().journalDay).toBe(DAY);
  });

  it("clears a late Saved message when the saved form is edited again", async () => {
    let land!: () => void;
    vi.spyOn(localVault, "flushLocalVaultWrites").mockReturnValue(new Promise<void>((resolve) => { land = resolve; }));
    vi.spyOn(localVault, "assertVaultWrite").mockImplementation(() => undefined);
    vi.spyOn(localVault, "assertVaultWritesSince").mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    render(<CloseoutModal onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); land(); });
    expect(screen.getByText(/This closeout is stored on this device now/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "One more detail" } });

    expect(screen.queryByText(/This closeout is stored on this device now/)).toBeNull();
    expect(screen.getByText(/Your latest changes are still in this form/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not saved yet · Retry" })).toBeTruthy();
  });

  it.each([
    { transition: "account change", afterCeiling: false, outcome: "resolve" },
    { transition: "account change", afterCeiling: false, outcome: "reject" },
    { transition: "account change", afterCeiling: true, outcome: "resolve" },
    { transition: "account change", afterCeiling: true, outcome: "reject" },
    { transition: "same-account restore", afterCeiling: false, outcome: "resolve" },
    { transition: "same-account restore", afterCeiling: false, outcome: "reject" },
    { transition: "same-account restore", afterCeiling: true, outcome: "resolve" },
    { transition: "same-account restore", afterCeiling: true, outcome: "reject" },
  ])("retains a prior draft after $transition ($outcome, after ceiling: $afterCeiling)", async ({ transition, afterCeiling, outcome }) => {
    setQuestionAttachmentAccount("account-a");
    let land!: () => void;
    let fail!: (cause: Error) => void;
    const flush = vi.spyOn(localVault, "flushLocalVaultWrites")
      .mockReturnValue(new Promise<void>((resolve, reject) => { land = resolve; fail = reject; }));
    vi.spyOn(localVault, "assertVaultWrite").mockImplementation(() => undefined);
    vi.spyOn(localVault, "assertVaultWritesSince").mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Account A private reflection" } });
    fireEvent.click(screen.getByRole("button", { name: "Expand into full notebook" }));
    if (afterCeiling) await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

    const next = { ...makeSeed(), activeDayKey: DAY, closeouts: [], journal: [] };
    act(() => {
      const nextAccount = transition === "account change" ? "account-b" : "account-a";
      setQuestionAttachmentAccount(nextAccount);
      useStore.getState().replaceAll(next, nextAccount);
    });

    expect(screen.getByRole("alert").textContent).toMatch(/account or workspace changed.*draft stays here to copy/i);
    expect(screen.getByDisplayValue("Account A private reflection")).toHaveProperty("readOnly", true);
    expect(screen.queryByRole("button", { name: "Saving…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not saved yet · Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close the day" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Expand into full notebook" })).toBeNull();
    await act(async () => {
      if (outcome === "resolve") land();
      else fail(new Error("Account A late write failure"));
    });

    expect(onClose).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#dashboard");
    expect(screen.queryByText(/This closeout is stored on this device now/)).toBeNull();
    expect(screen.queryByText(/Account A late write failure/)).toBeNull();
    expect(useStore.getState().closeouts).toHaveLength(0);
    expect(useStore.getState().journal).toHaveLength(0);
    expect(flush).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Close draft" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each(["same-account restore", "account round trip"] as const)("blocks saving the retained form after a %s", async (transition) => {
    setQuestionAttachmentAccount("account-a");
    recordWorkspaceHydration("account-a", useStore.getState().journal);
    const flush = vi.spyOn(localVault, "flushLocalVaultWrites");
    render(<CloseoutModal onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Draft from the prior workspace" } });
    const oldSaveButton = screen.getByRole("button", { name: "Close the day" });

    act(() => {
      if (transition === "same-account restore") {
        useStore.getState().replaceAll({ ...makeSeed(), activeDayKey: DAY, closeouts: [], journal: [] }, "account-a");
      } else {
        setQuestionAttachmentAccount("account-b");
        setQuestionAttachmentAccount("account-a");
      }
      fireEvent.click(oldSaveButton);
    });

    expect(screen.getByRole("alert").textContent).toMatch(/account or workspace changed/i);
    expect(screen.getByDisplayValue("Draft from the prior workspace")).toHaveProperty("readOnly", true);
    expect(screen.queryByRole("button", { name: "Close the day" })).toBeNull();
    expect(useStore.getState().closeouts).toHaveLength(0);
    expect(flush).not.toHaveBeenCalled();
  });

  it("downloads only the original day and retained inputs after the workspace changes", async () => {
    const download = vi.spyOn(presentation, "downloadBlob").mockImplementation(() => undefined);
    const onClose = vi.fn();
    setQuestionAttachmentAccount("account-a");
    render(<CloseoutModal onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("What went well?"), { target: { value: "  Original draft\nKeep its spacing.  " } });
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "A small win" } });
    fireEvent.change(screen.getByLabelText("What got in the way?"), { target: { value: "An interruption" } });
    fireEvent.change(screen.getByLabelText("One unfinished loop"), { target: { value: "Review one chapter" } });
    fireEvent.change(screen.getByLabelText("What matters tomorrow?"), { target: { value: "Start with the review" } });
    fireEvent.change(screen.getByLabelText("Energy now (0–100)"), { target: { value: "73" } });
    fireEvent.click(screen.getByText("Planning details"));
    fireEvent.click(screen.getByRole("button", { name: "Higher" }));
    fireEvent.click(screen.getByRole("checkbox"));
    act(() => {
      setQuestionAttachmentAccount("account-b");
      const next = makeSeed();
      useStore.getState().replaceAll({ ...next, activeDayKey: "2035-04-14",
        profile: { ...next.profile, name: "Account B private profile" },
        journal: [{ id: "b-journal", date: "2035-04-14T09:00:00", today: "Account B private writing", tomorrow: "", blockers: "", energy: "", rating: "" }],
      }, "account-b");
    });
    const before = useStore.getState();

    fireEvent.click(screen.getByRole("button", { name: "Download draft copy" }));

    expect(download).toHaveBeenCalledOnce();
    const [blob, filename] = download.mock.calls[0];
    expect(filename).toBe(`axom-closeout-draft-${DAY}.json`);
    expect(blob.type).toBe("application/json");
    const raw = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blob);
    });
    expect(JSON.parse(raw)).toEqual({
      format: "axom-closeout-draft", version: 1, dayKey: DAY,
      draft: { completedSummary: "  Original draft\nKeep its spacing.  ", remainingSummary: "Review one chapter",
        blocker: "An interruption", oneWin: "A small win", energyNow: "73", tomorrowFirstTask: "Start with the review",
        energyVsMorning: "higher", tomorrowMode: "auto", addToJournal: true },
    });
    expect(raw).not.toContain("Account B");
    expect(useStore.getState()).toBe(before);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toMatch(/only this closeout form, not a complete workspace backup/);
    expect(screen.getByDisplayValue("A small win")).toHaveProperty("readOnly", true);
  });

  it("retains the draft and close control when its copy cannot be downloaded", () => {
    vi.spyOn(presentation, "downloadBlob").mockImplementation(() => { throw new Error("Synthetic download refusal"); });
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Keep this draft open" } });
    act(() => { setQuestionAttachmentAccount("account-b"); });

    fireEvent.click(screen.getByRole("button", { name: "Download draft copy" }));

    expect(screen.getByText(/draft copy could not be downloaded/).getAttribute("role")).toBe("alert");
    expect(screen.getByDisplayValue("Keep this draft open")).toHaveProperty("readOnly", true);
    expect(screen.queryByRole("status")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close draft" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps an ordinary journal edit in the same workspace eligible for closeout", async () => {
    setQuestionAttachmentAccount("account-a");
    recordWorkspaceHydration("account-a", useStore.getState().journal);
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "A valid same-workspace draft" } });

    act(() => {
      useStore.getState().addJournal({
        date: `${DAY}T09:00:00`, today: "An ordinary journal edit", tomorrow: "", blockers: "", energy: "Medium", rating: "Useful",
      });
    });
    expect(screen.queryByText(/account or workspace changed/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(useStore.getState().closeouts[0].oneWin).toBe("A valid same-workspace draft");
    expect(useStore.getState().journal[0].today).toBe("An ordinary journal edit");
  });

  it("keeps an opted-in closeout and journal form open when their atomic snapshot is not durable", async () => {
    vi.spyOn(localVault, "flushLocalVaultWrites").mockRejectedValueOnce(new Error("Synthetic combined vault refusal"));
    const onClose = vi.fn();
    render(<CloseoutModal onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Retain this win for retry" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Create today’s journal page from this closeout/i }));
    let stateChanges = 0;
    const unsubscribe = useStore.subscribe(() => { stateChanges += 1; });

    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/Not saved on this device.*still open.*Synthetic combined vault refusal/i);
    unsubscribe();
    expect(stateChanges).toBe(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Retain this win for retry")).toBeTruthy();
    expect(useStore.getState().closeouts).toHaveLength(1);
    expect(useStore.getState().journal).toHaveLength(1);
    expect(useStore.getState().journal[0]).toMatchObject({ wins: ["Retain this win for retry"] });
    expect(window.location.hash).toBe("#dashboard");
  });
});

function setCloseoutState() {
  const seed = makeSeed();
  const target = makeDailyRequirement({
    id: "focus-target",
    label: "Focused study",
    source: { kind: "study-minutes" },
    target: 25,
    unit: "minutes",
    trackingStartsAt: DAY,
  }, DAY);
  useStore.setState({
    ...seed,
    activeDayKey: DAY,
    profile: {
      ...seed.profile,
      dailySuccess: { version: 1, configuredAt: DAY, requirements: [target] },
    },
    dayPlans: [{
      dayKey: DAY,
      intention: "Finish the renal review",
      wins: ["Complete the question block"],
      createdAt: `${DAY}T07:00:00.000Z`,
    }],
    logs: [{
      id: "study-log",
      dayKey: DAY,
      ts: `${DAY}T10:00:00.000Z`,
      type: "Focused study",
      minutes: 25,
      cards: 12,
      academic: true,
      productive: true,
    }],
    tasks: [
      {
        id: "completed-task",
        title: "Complete the question block",
        done: true,
        archived: false,
        created: `${DAY}T07:00:00.000Z`,
        completedAt: `${DAY}T12:00:00.000Z`,
      },
      {
        id: "open-task",
        title: "Write the summary",
        done: false,
        archived: false,
        created: `${DAY}T07:00:00.000Z`,
        due: DAY,
      },
    ],
    questions: [questionWithAttempt()],
    sessions: [],
    closeouts: [],
    recoveryPlans: [],
    habits: [],
    habitEntries: [],
    journal: [],
    energyFactors: [],
  });
}

function questionWithAttempt(): QuestionRecord {
  return {
    id: "question-1",
    source: "manual",
    stem: "Which answer is supported?",
    options: [{ key: "A", text: "Alpha" }, { key: "B", text: "Beta" }],
    correctKey: "B",
    status: "correct",
    tags: [],
    attempts: [{ at: `${DAY}T11:00:00.000Z`, answerKey: "B", status: "correct" }],
    createdAt: `${DAY}T08:00:00.000Z`,
    updatedAt: `${DAY}T11:00:00.000Z`,
  };
}
