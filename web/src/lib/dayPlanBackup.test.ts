// @vitest-environment jsdom
import { Blob as NativeBlob } from "node:buffer";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportSavedWorkCopy, exportState, exportStateWithAttachments, toPortableState } from "./backup";
import { STORAGE_KEYS } from "./brand";
import { createDayPlan, DAY_BUDGET_KEY, DAY_PLAN_PREFIX, dayPlanKey, type DayBlock, type DayPlanOwner } from "./dayPlan";
import { DAY_PLAN_DB, loadDayPlan, openDayPlan, type DayPlanCheck } from "./dayPlanStore";
import { createLocalBackup, readLocalBackup, resetLocalBackupRuntimeForTests } from "./localBackup";
import { localVaultStorage, resetLocalVaultRuntimeForTests } from "./localVault";
import { makeSeed, SCHEMA_VERSION } from "./seed";
import { restoreLocalWorkspaceBackup } from "./storageRecovery";

// Invented plans and owners only.
const DAY = "2026-12-09";
const GUEST: DayPlanOwner = { accountOwner: "device", profileUserId: "invented-guest" };
const always: DayPlanCheck = { fits: () => true, current: () => true };
const block = (id: string): DayBlock => ({
  id, kind: "retry-missed", title: `Invented ${id}`, reason: "Invented reason.", minutes: 5, questionIds: [`${id}-q`], actionLabel: "Start",
});
/** Saved in the plan's own database by this build. */
const thisBuild = createDayPlan([block("plan-from-this-build")], 60, DAY, 10, GUEST);
/** The one copy an earlier build of this branch kept in local storage. */
const earlierBuild = JSON.stringify(createDayPlan([block("plan-from-an-earlier-build")], 60, DAY, 5, GUEST));
const planMarks = ["plan-from-this-build", "plan-from-an-earlier-build", DAY_PLAN_PREFIX, DAY_PLAN_DB, DAY_BUDGET_KEY];

let exported: Blob[] = [];
let names: string[] = [];

beforeEach(async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal("Blob", NativeBlob);
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL(file: Blob) { exported.push(file); return "blob:invented"; }
    static revokeObjectURL() {}
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
  localStorage.clear();
  resetLocalBackupRuntimeForTests();
  resetLocalVaultRuntimeForTests();
  exported = [];
  names = [];
  // This device holds a plan in the plan's database, an earlier build's copy and a time budget.
  expect(await openDayPlan(DAY, GUEST, thisBuild, always)).toMatchObject({ saved: true, wrote: true });
  localStorage.setItem(dayPlanKey(GUEST), earlierBuild);
  localStorage.setItem(DAY_BUDGET_KEY, "45");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Plan for today and backups", () => {
  it("is in no export or complete backup, though this device holds a plan, and the check-in plans still are", async () => {
    const state = makeSeed();
    state.documents = [];
    // The workspace's own check-in plans are a different record, and every export keeps them.
    state.dayPlans = [{ dayKey: DAY, intention: "Invented intention", wins: ["Invented win"], createdAt: "2026-12-09T08:00:00.000Z" }];
    exportState(state);
    exportSavedWorkCopy(state);
    await exportStateWithAttachments(state, "complete");
    await exportStateWithAttachments(state, "saved-work");
    expect(names).toHaveLength(4);
    for (const name of names) expect(name).toMatch(/\.json$/);
    const files = [JSON.stringify(toPortableState(state)), ...await Promise.all(exported.map(file => file.text()))];
    for (const file of files) {
      expect((JSON.parse(file) as { dayPlans: unknown }).dayPlans).toEqual(state.dayPlans);
      for (const mark of planMarks) expect(file).not.toContain(mark);
    }
  });

  it("is never copied from its own database into a local safety backup, and a restore puts back only the workspace", async () => {
    await localVaultStorage.setItem(STORAGE_KEYS.persistedState, JSON.stringify({ state: makeSeed(), version: SCHEMA_VERSION }));
    const key = (await createLocalBackup(SCHEMA_VERSION))!;
    const snapshot = await readLocalBackup(key);
    expect(snapshot?.indexedDb?.dbName).toBe(STORAGE_KEYS.vaultDb);
    expect(JSON.stringify(snapshot)).not.toContain("plan-from-this-build");
    // A safety backup copies this device's local storage as it is, so it holds the copy an earlier build left there.
    expect(snapshot?.localStorage[dayPlanKey(GUEST)]).toBe(earlierBuild);
    expect(snapshot?.localStorage[DAY_BUDGET_KEY]).toBe("45");
    // Restoring it puts back the workspace alone: that copy is not put back, and this build's plan is not touched.
    localStorage.removeItem(dayPlanKey(GUEST));
    localStorage.removeItem(DAY_BUDGET_KEY);
    await restoreLocalWorkspaceBackup(key);
    expect(localStorage.getItem(dayPlanKey(GUEST))).toBeNull();
    expect(localStorage.getItem(DAY_BUDGET_KEY)).toBeNull();
    expect(await loadDayPlan(DAY, GUEST)).toEqual(thisBuild);
  });
});
