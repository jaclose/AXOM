import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "./brand";
import { ACTIVE_QUIZ_RUN_ID_KEY, activeQuizOwnerKey, activeQuizPresence, activeQuizRunKey, clearActiveQuiz, quizRecoveryOwner, quizRecoveryOwnerSuffix, readActiveQuiz, readUnownedQuizRecovery, writeActiveQuiz, type ActiveQuizSnapshot } from "./quizRecovery";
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
