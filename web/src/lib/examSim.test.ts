// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EXAM_SIM_SUSPENDED_KEY, answersFromItems, blockCounts, clearSuspendedBlock, clockElapsedMs, formatClock,
  pauseClock, resumeClock, reviewIndices, writeSuspendedBlock, readSuspendedBlock, readUnownedSuspendedRecovery,
  suspendedBlockOwnerKey, suspendedBlockRunKey, EXAM_SIM_PREFS_KEY, type SuspendedBlock,
} from "./examSim";
import { searchLabValues, LAB_SECTIONS } from "../data/labValues";
import { quizRecoveryOwner } from "./quizRecovery";
import { resetQuestionAttachmentScopeForTests, setQuestionAttachmentAccount } from "./questionAttachmentScope";

const ids = ["a", "b", "c", "d"];
const items = {
  a: { answerKey: "B", marked: false, struck: [], seconds: 40, visited: true },
  b: { marked: true, struck: ["A"], seconds: 12, visited: true },
  c: { answerKey: "C", marked: true, struck: [], seconds: 80, visited: true },
};

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); resetQuestionAttachmentScopeForTests(); });
afterEach(() => { vi.restoreAllMocks(); resetQuestionAttachmentScopeForTests(); });
const block = (runId = "shared-run", notes = "Synthetic private notes"): SuspendedBlock => ({
  version: 1, runId, skin: "nbme", mode: "exam", poolIds: ["shared-question"], index: 0,
  items: { "shared-question": items.a }, elapsedMs: 1234, notes,
  startedAt: "2026-11-30T12:00:00.000Z", suspendedAt: "2026-11-30T12:01:00.000Z",
});

describe("exam simulation engine", () => {
  it("clears only the finalized run and preserves valid legacy recovery", () => {
    localStorage.clear();
    sessionStorage.clear();
    const startedAt = "2026-10-15T12:00:00.000Z";
    const legacy: SuspendedBlock = {
      version: 1, skin: "nbme", mode: "exam", poolIds: ["legacy"], index: 0, items: {}, elapsedMs: 0,
      notes: "legacy", startedAt, suspendedAt: startedAt,
    };
    const current: SuspendedBlock = {
      ...legacy, runId: "current", poolIds: ["current"], notes: "current",
      startedAt: "2026-10-15T13:00:00.000Z", suspendedAt: "2026-10-15T13:01:00.000Z",
    };
    localStorage.setItem(EXAM_SIM_SUSPENDED_KEY, JSON.stringify(legacy));
    const owner = quizRecoveryOwner("local-profile");
    writeSuspendedBlock(current, owner);
    clearSuspendedBlock("current", owner);

    expect(JSON.parse(localStorage.getItem(EXAM_SIM_SUSPENDED_KEY)!)).toEqual(legacy);
    expect(localStorage.getItem(`${EXAM_SIM_SUSPENDED_KEY}:run:current`)).toBeNull();
  });

  it("never resumes or clears another account's exam even when question and run IDs match", () => {
    setQuestionAttachmentAccount("a");
    const a = quizRecoveryOwner("profile-a")!;
    writeSuspendedBlock(block("shared-run", "Account A"), a);
    const aRaw = localStorage.getItem(suspendedBlockRunKey("shared-run", a));
    setQuestionAttachmentAccount("b");
    const b = quizRecoveryOwner("profile-b")!;
    expect(readSuspendedBlock(b)).toBeUndefined();
    expect(readSuspendedBlock(a)).toBeUndefined();
    expect(readUnownedSuspendedRecovery(b)).toBeUndefined();
    clearSuspendedBlock("shared-run", a);
    clearSuspendedBlock("shared-run", b);
    expect(() => writeSuspendedBlock(block(), a)).toThrow("could not be saved");
    writeSuspendedBlock(block("shared-run", "Account B"), b);
    expect(readSuspendedBlock(b)?.notes).toBe("Account B");
    expect(localStorage.getItem(suspendedBlockRunKey("shared-run", a))).toBe(aRaw);
    clearSuspendedBlock("shared-run", b);
    expect(readSuspendedBlock(b)).toBeUndefined();
    setQuestionAttachmentAccount("a");
    expect(readSuspendedBlock(a)?.notes).toBe("Account A");
  });

  it.each(["legacy", "malformed"])("keeps %s global recovery bytes unchanged through new owned writes and clear", kind => {
    const raw = kind === "legacy" ? JSON.stringify(block()) : "unreadable original bytes";
    localStorage.setItem(EXAM_SIM_SUSPENDED_KEY, raw);
    const owner = quizRecoveryOwner("local-profile")!;
    expect(readSuspendedBlock(owner)).toBeUndefined();
    expect(readUnownedSuspendedRecovery(owner)?.raw).toBe(kind === "legacy" ? raw : undefined);
    writeSuspendedBlock(block(), owner);
    expect(readSuspendedBlock(owner)?.recoveryOwner).toEqual(owner);
    clearSuspendedBlock("shared-run", owner);
    writeSuspendedBlock(null, owner);
    expect(localStorage.getItem(EXAM_SIM_SUSPENDED_KEY)).toBe(raw);
    expect(readSuspendedBlock(owner)).toBeUndefined();
  });

  it("reads and writes the local owner mirror when session storage is blocked", () => {
    const owner = quizRecoveryOwner("local-profile")!;
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
      if (this === sessionStorage) throw new Error("Session storage blocked");
      return get.call(this, key);
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (this === sessionStorage) throw new Error("Session storage blocked");
      return set.call(this, key, value);
    });
    expect(() => writeSuspendedBlock(block(), owner)).not.toThrow();
    expect(readSuspendedBlock(owner)?.runId).toBe("shared-run");
    clearSuspendedBlock("shared-run", owner);
    expect(localStorage.getItem(suspendedBlockOwnerKey(owner))).toBeNull();
  });

  it("keeps authenticated recovery through a display-name change but makes prior local-profile data download-only", () => {
    const local = quizRecoveryOwner("original-local-name")!;
    writeSuspendedBlock(block(), local);
    const renamedLocal = quizRecoveryOwner("renamed-local-name")!;
    expect(readSuspendedBlock(renamedLocal)).toBeUndefined();
    expect(readUnownedSuspendedRecovery(renamedLocal)).toMatchObject({ reason: "local-profile", snapshot: { recoveryOwner: local } });
    setQuestionAttachmentAccount("a");
    const account = quizRecoveryOwner("original-account-name")!;
    writeSuspendedBlock(block(), account);
    expect(readSuspendedBlock(quizRecoveryOwner("renamed-account-name"))?.runId).toBe("shared-run");
  });

  it("does not acknowledge a new legacy mirror when blocked pointers leave an older owner head selected", () => {
    const owner = quizRecoveryOwner("local-profile")!;
    writeSuspendedBlock(block("older", "Older retained exam"), owner);
    const previousHead = localStorage.getItem(suspendedBlockOwnerKey(owner));
    const previousRun = localStorage.getItem(suspendedBlockRunKey("older", owner));
    localStorage.removeItem(EXAM_SIM_SUSPENDED_KEY);
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
      if (this === sessionStorage) throw new Error("Session storage blocked");
      return get.call(this, key);
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (this === sessionStorage) throw new Error("Session storage blocked");
      return set.call(this, key, value);
    });
    const newer = block("newer", "Newer retained exam");
    expect(() => writeSuspendedBlock(newer, owner)).toThrow("could not be saved");
    expect(readSuspendedBlock(owner)?.runId).toBe("older");
    expect(localStorage.getItem(suspendedBlockOwnerKey(owner))).toBe(previousHead);
    expect(localStorage.getItem(suspendedBlockRunKey("older", owner))).toBe(previousRun);
    expect(JSON.parse(localStorage.getItem(suspendedBlockRunKey("newer", owner))!)).toMatchObject(newer);
    expect(JSON.parse(localStorage.getItem(EXAM_SIM_SUSPENDED_KEY)!)).toMatchObject(newer);
  });

  it("does not acknowledge new owner mirrors while a read-only session pointer still selects an older run", () => {
    const owner = quizRecoveryOwner("local-profile")!;
    writeSuspendedBlock(block("older", "Older pointed exam"), owner);
    const previousRun = localStorage.getItem(suspendedBlockRunKey("older", owner));
    localStorage.removeItem(suspendedBlockOwnerKey(owner));
    localStorage.removeItem(EXAM_SIM_SUSPENDED_KEY);
    const set = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (this === sessionStorage) throw new Error("Session pointer is read-only");
      return set.call(this, key, value);
    });
    const newer = block("newer", "Newly mirrored exam");
    expect(() => writeSuspendedBlock(newer, owner)).toThrow("could not be saved");
    expect(readSuspendedBlock(owner)?.runId).toBe("older");
    expect(localStorage.getItem(suspendedBlockRunKey("older", owner))).toBe(previousRun);
    for (const key of [suspendedBlockOwnerKey(owner), suspendedBlockRunKey("newer", owner), EXAM_SIM_SUSPENDED_KEY]) {
      expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject(newer);
    }
  });

  it("retires one owned run without deleting a newer run or changing device preferences", () => {
    const owner = quizRecoveryOwner("local-profile")!;
    const preferences = '{"textScale":1.5,"theme":"dark"}';
    localStorage.setItem(EXAM_SIM_PREFS_KEY, preferences);
    writeSuspendedBlock(block("first"), owner);
    writeSuspendedBlock(block("second"), owner);
    clearSuspendedBlock("first", owner);
    expect(readSuspendedBlock(owner)?.runId).toBe("second");
    expect(localStorage.getItem(EXAM_SIM_PREFS_KEY)).toBe(preferences);
    expect(() => writeSuspendedBlock(block(), undefined)).toThrow("could not be saved");
  });

  it("groups items for Item Review", () => {
    expect(blockCounts(ids, items)).toEqual({ answered: 2, incomplete: 2, marked: 2, seen: 3, total: 4 });
    expect(reviewIndices(ids, items, "incomplete")).toEqual([1, 3]);
    expect(reviewIndices(ids, items, "marked")).toEqual([1, 2]);
    expect(reviewIndices(ids, items, "all")).toEqual([0, 1, 2, 3]);
  });

  it("scores only trusted keys and keeps unanswered items as wrong", () => {
    const answers = answersFromItems(ids, items, (id) => (id === "d" ? undefined : "B"));
    expect(answers.map((answer) => answer.correct)).toEqual([true, false, false, undefined]);
    expect(answers[2]).toMatchObject({ answerKey: "C", flagged: true, seconds: 80 });
  });

  it("pauses the block clock on suspend and resumes without counting the gap", () => {
    const running = { elapsedMs: 60_000, runningSince: 1_000 };
    expect(clockElapsedMs(running, 31_000)).toBe(90_000);
    const paused = pauseClock(running, 31_000);
    expect(clockElapsedMs(paused, 999_999)).toBe(90_000);
    expect(clockElapsedMs(resumeClock(paused, 500_000), 510_000)).toBe(100_000);
    expect(formatClock(1799)).toBe("00:29:59");
  });

  it("carries the official NBME lab table and searches it", () => {
    expect(LAB_SECTIONS.map((section) => section.id)).toEqual(["serum", "abg", "csf", "hematologic", "urine", "bmi"]);
    expect(searchLabValues("sodium")[0]).toMatchObject({ range: "136–146 mEq/L", section: "Serum" });
    expect(searchLabValues("csf glucose")).toEqual([expect.objectContaining({ range: "40–70 mg/dL" })]);
    expect(searchLabValues("Na+")[0].name).toBe("Sodium (Na⁺)");
    expect(searchLabValues("")).toEqual([]);
  });
});
