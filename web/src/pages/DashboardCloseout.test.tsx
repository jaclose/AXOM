// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as localVault from "../lib/localVault";
import { dailyLoopReminderLedger } from "../lib/dailyLoopReminders";
import { DEFAULT_DASHBOARD_WIDGETS, makeSeed } from "../lib/seed";
import { useStore } from "../lib/store";
import { useUi } from "../lib/uiStore";
import { DashboardPage } from "./DashboardPage";

const DAY = "2035-04-13";
const flushWrites = localVault.flushLocalVaultWrites;

beforeEach(async () => {
  // The real ledger also retains its last day in memory when storage is blocked.
  dailyLoopReminderLedger.markShown("2000-01-01", "closeout");
  localStorage.clear();
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    disconnect() {}
    unobserve() {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const seed = makeSeed();
  useStore.setState({
    ...seed,
    activeDayKey: DAY,
    profile: {
      ...seed.profile,
      hiddenDashboardWidgets: [...DEFAULT_DASHBOARD_WIDGETS],
      dailySuccess: { version: 1, configuredAt: DAY, requirements: [] },
      dailyLoopReminders: {
        checkInEnabled: false, checkInTime: "08:00", closeoutEnabled: true, closeoutTime: "20:30",
      },
    },
    tracker: [], logs: [], tasks: [], sessions: [], dayPlans: [], closeouts: [],
    recoveryPlans: [], questions: [], ankiCards: [], habits: [], habitEntries: [], journal: [], energyFactors: [],
  });
  useUi.setState({ dailyLoopRequest: null, journalDay: null });
  window.location.hash = "#dashboard";
  await flushWrites();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(`${DAY}T21:00:00`));
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  await flushWrites();
  vi.unstubAllGlobals();
});

describe("Dashboard Quick closeout", () => {
  it("keeps the form through an optimistic update, a stalled save, failure and successful retry", async () => {
    let rejectSave!: (reason: Error) => void;
    vi.spyOn(localVault, "flushLocalVaultWrites")
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectSave = reject; }));
    render(<DashboardPage />);
    fireEvent.click(screen.getByRole("button", { name: "Quick closeout" }));
    const dialog = screen.getByRole("dialog", { name: "Daily closeout" });
    fireEvent.change(within(dialog).getByLabelText("One win"), { target: { value: "Finish the renal block" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close the day" }));

    const closeoutId = useStore.getState().closeouts[0].id;
    expect(useStore.getState().closeouts[0].oneWin).toBe("Finish the renal block");
    expect(screen.queryByText("Before the day closes")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Daily closeout" })).toBe(dialog);
    expect(within(dialog).getByRole("button", { name: "Saving…" })).toHaveProperty("disabled", true);

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(within(dialog).getByRole("button", { name: "Not saved yet · Retry" })).toHaveProperty("disabled", false);
    expect(within(dialog).getByDisplayValue("Finish the renal block")).toBeTruthy();

    await act(async () => { rejectSave(new Error("Synthetic device refusal")); });
    expect(within(dialog).getByRole("alert").textContent).toMatch(/Not saved on this device.*Synthetic device refusal/);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Close the day" }));
      await flushWrites();
    });

    expect(screen.queryByRole("dialog", { name: "Daily closeout" })).toBeNull();
    expect(useStore.getState().closeouts).toHaveLength(1);
    expect(useStore.getState().closeouts[0]).toMatchObject({ id: closeoutId, oneWin: "Finish the renal block" });
  });

  it("allows explicit close after the save ceiling without reopening the completed reminder", async () => {
    vi.spyOn(localVault, "flushLocalVaultWrites").mockReturnValueOnce(new Promise<void>(() => {}));
    render(<DashboardPage />);
    fireEvent.click(screen.getByRole("button", { name: "Quick closeout" }));
    fireEvent.click(screen.getByRole("button", { name: "Close the day" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

    fireEvent.click(within(screen.getByRole("dialog", { name: "Daily closeout" })).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog", { name: "Daily closeout" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Quick closeout" })).toBeNull();
    expect(useStore.getState().closeouts).toHaveLength(1);
  });

  it("closes yesterday's modal on day rollover and offers today's closeout", () => {
    render(<DashboardPage />);
    fireEvent.click(screen.getByRole("button", { name: "Quick closeout" }));
    fireEvent.change(screen.getByLabelText("One win"), { target: { value: "Yesterday's draft" } });

    act(() => {
      vi.setSystemTime(new Date("2035-04-14T21:00:00"));
      useStore.setState({ activeDayKey: "2035-04-14" });
    });

    expect(screen.queryByRole("dialog", { name: "Daily closeout" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Quick closeout" }));
    expect(screen.getByLabelText("One win")).toHaveProperty("value", "");
    expect(useStore.getState().closeouts).toHaveLength(0);
  });

  it("falls back to the reflection inbox when tonight's reminder is dismissed", () => {
    useStore.setState({ dayPlans: [{ dayKey: "2035-04-12", intention: "Review renal transport", wins: [], createdAt: "2035-04-12T08:00:00Z" }] });
    render(<DashboardPage />);
    expect(screen.queryByRole("region", { name: "Reflection inbox" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Skip tonight" }));

    expect(screen.getByRole("region", { name: "Reflection inbox" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Quick closeout" })).toBeNull();
    expect(useStore.getState().dayPlans[0].intention).toBe("Review renal transport");
  });

  it("keeps reminder dismissal and an explicit closeout request independent", () => {
    render(<DashboardPage />);
    fireEvent.click(screen.getByRole("button", { name: "Skip tonight" }));
    expect(screen.queryByRole("button", { name: "Quick closeout" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Daily closeout" })).toBeNull();

    act(() => { useUi.setState({ dailyLoopRequest: { kind: "closeout", dayKey: DAY } }); });

    expect(screen.getByRole("dialog", { name: "Daily closeout" })).toBeTruthy();
    expect(useUi.getState().dailyLoopRequest).toBeNull();
  });
});
