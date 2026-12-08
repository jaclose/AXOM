import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "./brand";
import { ACTIVE_QUIZ_RUN_ID_KEY, activeQuizOwnerKey, activeQuizPresence, activeQuizRunKey, clearActiveQuiz, clearActiveQuizIfUnchanged, quizRecoveryOwner, quizRecoveryOwnerSuffix, readActiveQuiz, readActiveQuizRecoveryCopies, readUnownedQuizRecovery, writeActiveQuiz, type ActiveQuizSnapshot, type QuizRecoveryOwner } from "./quizRecovery";
import { resetQuestionAttachmentScopeForTests, setQuestionAttachmentAccount } from "./questionAttachmentScope";

function memoryStorage() {
  const values = new Map<string, string>();
  return { get length() { return values.size; }, key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); }, clear: () => values.clear() };
}
const snapshot = (runId: string, picked = "B"): ActiveQuizSnapshot => ({ runId, mode: "exam", poolIds: ["shared-question"], index: 0,
  answers: [{ questionId: "shared-question", answerKey: picked, flagged: false, seconds: 2 }], picked, revealed: false,
  startedAt: "2026-11-30T12:00:00Z", timed: false, filters: { count: 1, status: "all" } });
beforeEach(() => { resetQuestionAttachmentScopeForTests(); vi.stubGlobal("localStorage", memoryStorage()); vi.stubGlobal("sessionStorage", memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("quiz recovery ownership", () => {
  it("keeps equal run and question IDs separate across accounts and resumes only their owner", () => {
    setQuestionAttachmentAccount("A");
    const a = quizRecoveryOwner("same-profile")!;
    expect(writeActiveQuiz(snapshot("shared-run", "A"), a)).toBe(true);
    const aRaw = localStorage.getItem(activeQuizRunKey("shared-run", a));
    const legacy = localStorage.getItem(STORAGE_KEYS.quizActiveSession);
    setQuestionAttachmentAccount("B");
    const b = quizRecoveryOwner("same-profile")!;
    expect(readActiveQuiz(b)).toBeUndefined();
    expect(readUnownedQuizRecovery()).toBeUndefined();
    expect(activeQuizPresence(b)).toBe("none");
    expect(writeActiveQuiz(snapshot("shared-run", "B"), b)).toBe(true);
    expect(readActiveQuiz(b)?.picked).toBe("B");
    expect(localStorage.getItem(STORAGE_KEYS.quizActiveSession)).toBe(legacy);
    clearActiveQuiz("shared-run", b);
    expect(localStorage.getItem(activeQuizRunKey("shared-run", a))).toBe(aRaw);
    setQuestionAttachmentAccount("A");
    expect(readActiveQuiz(a)?.picked).toBe("A");
  });

  it("retains unknown legacy bytes while a new owned run starts and finishes", () => {
    const legacy = JSON.stringify(snapshot("unowned"));
    localStorage.setItem(STORAGE_KEYS.quizActiveSession, legacy);
    localStorage.setItem(`${STORAGE_KEYS.quizActiveSession}:run:unowned`, legacy);
    sessionStorage.setItem(`${STORAGE_KEYS.quizActiveSession}:run-id`, "unowned");
    const owner = quizRecoveryOwner("local-profile")!;
    expect(readActiveQuiz(owner)).toBeUndefined();
    expect(readUnownedQuizRecovery()?.raw).toBe(legacy);
    expect(activeQuizPresence(owner)).toBe("none");
    expect(writeActiveQuiz(snapshot("new-owned"), owner)).toBe(true);
    expect(readActiveQuiz(owner)?.runId).toBe("new-owned");
    clearActiveQuiz("new-owned", owner);
    expect(localStorage.getItem(STORAGE_KEYS.quizActiveSession)).toBe(legacy);
    expect(localStorage.getItem(`${STORAGE_KEYS.quizActiveSession}:run:unowned`)).toBe(legacy);
  });

  it("does not adopt a different local profile or write without a known profile", () => {
    const original = quizRecoveryOwner("profile-A")!;
    writeActiveQuiz(snapshot("A"), original);
    expect(readActiveQuiz(quizRecoveryOwner("profile-B"))).toBeUndefined();
    expect(writeActiveQuiz(snapshot("unknown"), quizRecoveryOwner(undefined))).toBe(false);
    expect(readActiveQuiz(original)?.runId).toBe("A");
  });

  it("rejects a stale account owner even when a caller retained it", () => {
    setQuestionAttachmentAccount("A");
    const original = quizRecoveryOwner("profile-A")!;
    writeActiveQuiz(snapshot("A"), original);
    const before = localStorage.getItem(activeQuizRunKey("A", original));
    setQuestionAttachmentAccount("B");
    expect(writeActiveQuiz(snapshot("A", "A"), original)).toBe(false);
    clearActiveQuiz("A", original);
    expect(localStorage.getItem(activeQuizRunKey("A", original))).toBe(before);
  });

  it("treats unreadable owner records as blocked and never replaces their bytes", () => {
    const owner = quizRecoveryOwner("profile-A")!;
    localStorage.setItem(activeQuizOwnerKey(owner), "{unreadable");
    expect(activeQuizPresence(owner)).toBe("corrupt");
    writeActiveQuiz(snapshot("new"), owner);
    expect(localStorage.getItem(activeQuizOwnerKey(owner))).toBe("{unreadable");
  });
});

it("keeps authenticated recovery readable when a profile rename changes its name-derived ID", () => {
  setQuestionAttachmentAccount("A");
  const before = quizRecoveryOwner("old-name")!;
  writeActiveQuiz(snapshot("rename-run"), before);
  const after = quizRecoveryOwner("new-name")!;
  expect(activeQuizRunKey("rename-run", after)).toBe(activeQuizRunKey("rename-run", before));
  expect(readActiveQuiz(after)?.runId).toBe("rename-run");
});

it("offers a previous local profile's bytes for download without adopting them after rename", () => {
  const before = quizRecoveryOwner("old-local-name")!;
  writeActiveQuiz(snapshot("local-rename"), before);
  const after = quizRecoveryOwner("new-local-name")!;
  expect(readActiveQuiz(after)).toBeUndefined();
  expect(readUnownedQuizRecovery(after)).toMatchObject({ reason: "local-profile", snapshot: { runId: "local-rename" } });
  setQuestionAttachmentAccount("B");
  expect(readUnownedQuizRecovery(quizRecoveryOwner("new-local-name"))).toBeUndefined();
});


it("reads and retires a confirmed owner mirror when sessionStorage is unavailable", () => {
  vi.stubGlobal("sessionStorage", {
    getItem: () => { throw new Error("Session storage blocked"); },
    setItem: () => { throw new Error("Session storage blocked"); },
    removeItem: () => { throw new Error("Session storage blocked"); },
  });
  const owner = quizRecoveryOwner("local-profile")!;
  expect(writeActiveQuiz(snapshot("owner-mirror"), owner)).toBe(true);
  expect(readActiveQuiz(owner)?.runId).toBe("owner-mirror");
  expect(activeQuizPresence(owner)).toBe("active");
  clearActiveQuiz("owner-mirror", owner);
  expect(localStorage.getItem(activeQuizOwnerKey(owner))).toBeNull();
  expect(localStorage.getItem(STORAGE_KEYS.quizActiveSession)).toBeNull();
});

it("offers legacy recovery bytes even when the optional session pointer cannot be read", () => {
  const raw = JSON.stringify(snapshot("upgrade"));
  localStorage.setItem(STORAGE_KEYS.quizActiveSession, raw);
  vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("Session storage blocked"); } });
  expect(readUnownedQuizRecovery()?.raw).toBe(raw);
  expect(localStorage.getItem(STORAGE_KEYS.quizActiveSession)).toBe(raw);
});

it("does not acknowledge a new legacy mirror hidden behind an older owner head", () => {
  const owner = quizRecoveryOwner("local-profile")!;
  const older = JSON.stringify({ ...snapshot("older", "A"), recoveryOwner: owner });
  localStorage.setItem(activeQuizOwnerKey(owner), older);
  vi.stubGlobal("sessionStorage", {
    getItem: () => { throw new Error("Session storage blocked"); },
    setItem: () => { throw new Error("Session storage blocked"); },
  });

  expect(writeActiveQuiz(snapshot("newer", "B"), owner)).toBe(false);
  expect(readActiveQuiz(owner)?.runId).toBe("older");
  expect(localStorage.getItem(activeQuizOwnerKey(owner))).toBe(older);
  const retainedNewer = JSON.stringify({ ...snapshot("newer", "B"), recoveryOwner: owner });
  expect(localStorage.getItem(activeQuizRunKey("newer", owner))).toBe(retainedNewer);
  expect(localStorage.getItem(STORAGE_KEYS.quizActiveSession)).toBe(retainedNewer);
});

it("does not acknowledge a new owner mirror while a read-only pointer selects an older run", () => {
  const owner = quizRecoveryOwner("local-profile")!;
  const older = JSON.stringify({ ...snapshot("older", "A"), recoveryOwner: owner });
  localStorage.setItem(activeQuizRunKey("older", owner), older);
  const pointer = `${ACTIVE_QUIZ_RUN_ID_KEY}:${quizRecoveryOwnerSuffix(owner)}`;
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => key === pointer ? "older" : null,
    setItem: () => { throw new Error("Session storage is read-only"); },
  });

  expect(writeActiveQuiz(snapshot("newer", "B"), owner)).toBe(false);
  expect(readActiveQuiz(owner)?.runId).toBe("older");
  expect(localStorage.getItem(activeQuizRunKey("older", owner))).toBe(older);
  expect(JSON.parse(localStorage.getItem(activeQuizOwnerKey(owner))!)).toMatchObject({ runId: "newer", picked: "B" });
});

it.each([
  ["foreign owner", JSON.stringify({ ...snapshot("newer", "A"), recoveryOwner: { accountOwner: "account:another", profileUserId: "local-profile" } }), true],
  ["corrupt bytes", "{retained-unreadable-copy", true],
  ["different run", JSON.stringify({ ...snapshot("older", "A"), recoveryOwner: { accountOwner: "device", profileUserId: "local-profile" } }), false],
] as const)("preserves a per-run key containing %s instead of replacing it", (_label, retained, expectedReceipt) => {
  const owner = quizRecoveryOwner("local-profile")!;
  const key = activeQuizRunKey("newer", owner);
  localStorage.setItem(key, retained);

  const acknowledged = writeActiveQuiz(snapshot("newer", "B"), owner);
  expect(localStorage.getItem(key)).toBe(retained);
  // A readable owner mirror may safely carry the new copy. A different owned
  // run at the higher-priority pointer must instead leave the receipt false.
  expect(acknowledged).toBe(expectedReceipt);
  expect(readActiveQuiz(owner)).toMatchObject(expectedReceipt ? { runId: "newer", picked: "B" } : { runId: "older", picked: "A" });
  expect(JSON.parse(localStorage.getItem(activeQuizOwnerKey(owner))!)).toMatchObject({ runId: "newer", picked: "B" });
});

/** Local storage whose reads or writes of chosen keys fail, like a full or locked device. */
function faultyStorage() {
  const values = new Map<string, string>();
  const refused = { reads: new Set<string>(), writes: new Set<string>() };
  const storage = { get length() { return values.size; }, key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => {
      if (refused.reads.has(key)) throw Object.assign(new Error("Storage read refused"), { name: "SecurityError" });
      return values.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (refused.writes.has(key)) throw Object.assign(new Error("Storage is full"), { name: "QuotaExceededError" });
      values.set(key, value);
    },
    removeItem: (key: string) => { values.delete(key); }, clear: () => values.clear() };
  vi.stubGlobal("localStorage", storage);
  return { values, refused };
}
const copyKeys = (owner: QuizRecoveryOwner) => ({
  owner: activeQuizOwnerKey(owner), run: activeQuizRunKey("run-1", owner), legacy: STORAGE_KEYS.quizActiveSession,
});
const picks = (values: Map<string, string>, picked: string) => [...values].filter(([, raw]) => JSON.parse(raw).picked === picked);

// DIRECT and FORGE R539/R540 on #1065: an exit save that lands late covers
// only the state it was requested with ("B"). The block is then resumed and
// changed ("C"), in this tab or another, while some storage refuses access.
describe("a late exit save retires only the copies it covers", () => {
  it("retires every copy and the session pointer when nothing changed after the save request", () => {
    const { values } = faultyStorage();
    const owner = quizRecoveryOwner("local-profile")!;
    expect(writeActiveQuiz(snapshot("run-1", "B"), owner)).toBe(true);
    const atSave = readActiveQuizRecoveryCopies("run-1", owner);
    clearActiveQuizIfUnchanged("run-1", atSave, owner);
    expect(values.size).toBe(0);
    expect(sessionStorage.getItem(`${ACTIVE_QUIZ_RUN_ID_KEY}:${quizRecoveryOwnerSuffix(owner)}`)).toBeNull();
  });

  it.each([
    [[]], [["owner"]], [["run"]], [["legacy"]], [["owner", "run"]], [["run", "legacy"]], [["owner", "legacy"]],
  ] as const)("keeps the newer state when the save lands after it, with writes to %j refused", (refusedCopies) => {
    const { values, refused } = faultyStorage();
    const owner = quizRecoveryOwner("local-profile")!;
    const keys = copyKeys(owner);
    expect(writeActiveQuiz(snapshot("run-1", "B"), owner)).toBe(true);
    const atSave = readActiveQuizRecoveryCopies("run-1", owner);
    for (const copy of refusedCopies) refused.writes.add(keys[copy]);
    writeActiveQuiz(snapshot("run-1", "C"), owner);
    const newer = picks(values, "C");
    expect(newer).toHaveLength(3 - refusedCopies.length);

    clearActiveQuizIfUnchanged("run-1", atSave, owner);
    for (const [key, raw] of newer) expect(values.get(key)).toBe(raw);
    // A copy still holding the saved state is retired, so it cannot shadow the newer one.
    expect(picks(values, "B")).toEqual([]);
    expect(readActiveQuiz(owner)).toMatchObject({ runId: "run-1", picked: "C" });
  });

  it("keeps a newer state written after the save already landed", () => {
    faultyStorage();
    const owner = quizRecoveryOwner("local-profile")!;
    writeActiveQuiz(snapshot("run-1", "B"), owner);
    clearActiveQuizIfUnchanged("run-1", readActiveQuizRecoveryCopies("run-1", owner), owner);
    expect(readActiveQuiz(owner)).toBeUndefined();
    expect(writeActiveQuiz(snapshot("run-1", "C"), owner)).toBe(true);
    expect(readActiveQuiz(owner)).toMatchObject({ runId: "run-1", picked: "C" });
  });

  it("retires the saved copies when the newer state could not be stored anywhere", () => {
    const { values, refused } = faultyStorage();
    const owner = quizRecoveryOwner("local-profile")!;
    writeActiveQuiz(snapshot("run-1", "B"), owner);
    const atSave = readActiveQuizRecoveryCopies("run-1", owner);
    for (const key of Object.values(copyKeys(owner))) refused.writes.add(key);
    expect(writeActiveQuiz(snapshot("run-1", "C"), owner)).toBe(false);
    clearActiveQuizIfUnchanged("run-1", atSave, owner);
    expect(values.size).toBe(0);
  });

  it("keeps a newer owner copy on a device with room for one copy, where the run copy never existed", () => {
    const owner = quizRecoveryOwner("local-profile")!;
    const limit = 1.5 * JSON.stringify({ ...snapshot("run-1", "B"), recoveryOwner: owner }).length;
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", { get length() { return values.size; }, key: (i: number) => [...values.keys()][i] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        const used = [...values].reduce((total, [name, raw]) => total + (name === key ? 0 : raw.length), 0);
        if (used + value.length > limit) throw Object.assign(new Error("Storage is full"), { name: "QuotaExceededError" });
        values.set(key, value);
      },
      removeItem: (key: string) => { values.delete(key); }, clear: () => values.clear() });

    expect(writeActiveQuiz(snapshot("run-1", "B"), owner)).toBe(true);
    expect([...values.keys()]).toEqual([activeQuizOwnerKey(owner)]);
    const atSave = readActiveQuizRecoveryCopies("run-1", owner);
    expect(writeActiveQuiz(snapshot("run-1", "C"), owner)).toBe(true);
    clearActiveQuizIfUnchanged("run-1", atSave, owner);
    expect(readActiveQuiz(owner)).toMatchObject({ runId: "run-1", picked: "C" });
  });

  it.each(["owner", "run", "legacy"] as const)("never retires anything when the %s copy cannot be read at the save request", (copy) => {
    const { values, refused } = faultyStorage();
    const owner = quizRecoveryOwner("local-profile")!;
    writeActiveQuiz(snapshot("run-1", "B"), owner);
    const before = new Map(values);
    refused.reads.add(copyKeys(owner)[copy]);
    const atSave = readActiveQuizRecoveryCopies("run-1", owner);
    expect(atSave).toBeUndefined();
    refused.reads.clear();
    clearActiveQuizIfUnchanged("run-1", atSave, owner);
    expect(values).toEqual(before);
  });

  it.each(["owner", "run", "legacy"] as const)("keeps a newer %s copy that cannot be read when the save lands", (copy) => {
    const { values, refused } = faultyStorage();
    const owner = quizRecoveryOwner("local-profile")!;
    const keys = copyKeys(owner);
    writeActiveQuiz(snapshot("run-1", "B"), owner);
    const atSave = readActiveQuizRecoveryCopies("run-1", owner);
    for (const other of Object.values(keys)) if (other !== keys[copy]) refused.writes.add(other);
    writeActiveQuiz(snapshot("run-1", "C"), owner);
    const newer = values.get(keys[copy]);
    expect(JSON.parse(newer!).picked).toBe("C");

    refused.reads.add(keys[copy]);
    clearActiveQuizIfUnchanged("run-1", atSave, owner);
    refused.reads.clear();
    expect(values.get(keys[copy])).toBe(newer);
    expect(readActiveQuiz(owner)).toMatchObject({ runId: "run-1", picked: "C" });
  });

  it("leaves both accounts' copies alone when the account changes before the save lands", () => {
    faultyStorage();
    setQuestionAttachmentAccount("A");
    const a = quizRecoveryOwner("same-profile")!;
    writeActiveQuiz(snapshot("run-1", "B"), a);
    const atSave = readActiveQuizRecoveryCopies("run-1", a);
    setQuestionAttachmentAccount("B");
    const b = quizRecoveryOwner("same-profile")!;
    expect(writeActiveQuiz(snapshot("run-1", "C"), b)).toBe(true);

    clearActiveQuizIfUnchanged("run-1", atSave, a);
    expect(readActiveQuiz(b)).toMatchObject({ runId: "run-1", picked: "C" });
    setQuestionAttachmentAccount("A");
    expect(readActiveQuiz(a)).toMatchObject({ runId: "run-1", picked: "B" });
    // Landing again while account A is open retires only A's unchanged copies.
    clearActiveQuizIfUnchanged("run-1", atSave, a);
    expect(readActiveQuiz(a)).toBeUndefined();
    setQuestionAttachmentAccount("B");
    expect(readActiveQuiz(b)).toMatchObject({ runId: "run-1", picked: "C" });
  });

  it.each([[false], [true]])("keeps a newer state from a second tab that resumed the block (its run copy refused: %s)", (runRefused) => {
    const { refused } = faultyStorage();
    const owner = quizRecoveryOwner("local-profile")!;
    const firstTab = memoryStorage(), secondTab = memoryStorage();
    vi.stubGlobal("sessionStorage", firstTab);
    writeActiveQuiz(snapshot("run-1", "B"), owner);
    const atSave = readActiveQuizRecoveryCopies("run-1", owner);

    vi.stubGlobal("sessionStorage", secondTab);
    expect(readActiveQuiz(owner)).toMatchObject({ runId: "run-1", picked: "B" });
    if (runRefused) refused.writes.add(activeQuizRunKey("run-1", owner));
    writeActiveQuiz(snapshot("run-1", "C"), owner);

    vi.stubGlobal("sessionStorage", firstTab);
    clearActiveQuizIfUnchanged("run-1", atSave, owner);
    vi.stubGlobal("sessionStorage", secondTab);
    expect(readActiveQuiz(owner)).toMatchObject({ runId: "run-1", picked: "C" });
  });

  // DIRECT R544 on #1065: another tab stores its answer before this page asks
  // for the exit save. This page still holds "B", so its save cannot cover the
  // other tab's "A", even though "A" is unchanged when that save lands.
  it("keeps a copy another tab stored before the save request", async () => {
    const { values } = faultyStorage();
    const owner = quizRecoveryOwner("local-profile")!;
    const thisTab = memoryStorage(), otherTab = memoryStorage();
    vi.stubGlobal("sessionStorage", thisTab);
    expect(writeActiveQuiz(snapshot("run-1", "B"), owner)).toBe(true);

    // Another tab is another page: its own module state and session storage.
    vi.resetModules();
    const otherPage = await import("./quizRecovery");
    vi.stubGlobal("sessionStorage", otherTab);
    expect(otherPage.writeActiveQuiz(snapshot("run-1", "A"), owner)).toBe(true);

    vi.stubGlobal("sessionStorage", thisTab);
    clearActiveQuizIfUnchanged("run-1", readActiveQuizRecoveryCopies("run-1", owner), owner);
    expect(picks(values, "A")).toHaveLength(3);
    vi.stubGlobal("sessionStorage", otherTab);
    expect(otherPage.readActiveQuiz(owner)).toMatchObject({ runId: "run-1", picked: "A" });
  });
});
