// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UpdateState } from "../../lib/appUpdates";

const updates = vi.hoisted(() => {
  const base = { phase: "preparing", desktop: false, downloadedBytes: 0, deferred: false, restartPending: false, version: "1.2.0" };
  let state = { ...base } as UpdateState;
  return {
    reset(patch: Partial<UpdateState> = {}) { state = { ...base, ...patch } as UpdateState; },
    appUpdates: { subscribe: () => () => undefined, getSnapshot: () => state, stepOut: vi.fn() },
  };
});
vi.mock("../../lib/appUpdates", () => ({ appUpdates: updates.appUpdates }));
vi.mock("../../lib/motion", () => ({ useReducedMotion: () => true }));

import { UpdateCinematic } from "./UpdateCinematic";

afterEach(() => { cleanup(); vi.clearAllMocks(); updates.reset(); });

describe("update film (D13)", () => {
  it("covers the app while a quick save runs, with no way out yet", () => {
    render(<UpdateCinematic />);
    const film = screen.getByRole("alertdialog", { name: "Updating AXOM" });
    expect(film.textContent).toContain("Saving your workspace…");
    expect(screen.queryByRole("button", { name: "Keep studying" })).toBeNull();
  });

  it("offers Keep studying once the save runs past the ceiling, and focuses it", () => {
    updates.reset({ stalled: true });
    render(<UpdateCinematic />);
    expect(screen.getByRole("alertdialog", { name: "Updating AXOM" }).textContent)
      .toMatch(/taking longer than usual.*nothing has been installed/);
    const out = screen.getByRole("button", { name: "Keep studying" });
    expect(document.activeElement).toBe(out);
    fireEvent.click(out);
    expect(updates.appUpdates.stepOut).toHaveBeenCalledOnce();
  });

  it("says so when a web restart did not happen", () => {
    updates.reset({ phase: "restarting", stalled: true, restartPending: true });
    render(<UpdateCinematic />);
    expect(screen.getByRole("alertdialog", { name: "Updating AXOM" }).textContent).toContain("AXOM has not restarted yet");
    expect(screen.getByRole("button", { name: "Keep studying" })).toBeTruthy();
  });
});
