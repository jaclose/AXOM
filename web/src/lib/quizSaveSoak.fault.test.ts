import { indexedDB as fakeIndexedDb, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "./brand";
import {
  assertVaultWrite,
  assertVaultWritesSince,
  DB_NAME,
  flushLocalVaultWrites,
  getVaultWriteCheckpoint,
  localVaultStorage,
  resetLocalVaultRuntimeForTests,
  resolveWorkspaceSnapshotRecord,
  STORE_NAME,
  VAULT_STALL_COOLDOWN_MS,
  VAULT_WRITE_STALL_MS,
} from "./localVault";
import type { QuestionAttempt, QuestionRecord } from "./questions";
import type { QuizSession } from "./quiz";
import { settleWithinCeiling, UI_SAVE_CEILING_MS } from "./saveCeiling";
import { useStore } from "./store";
import { readLastVaultWrite } from "./vaultActivity";

// Fault matrix (owner contract §14), F12: a 1,000-answer seeded soak with
// random faults. 0 lost or duplicated attempts; 0 frozen controls.
//
// The real store saves through the real vault into fake-indexeddb. Every
// IndexedDB open takes its fault from a seeded, shuffled deck: healthy (most),
// refused (a write throws QuotaExceededError), transaction abort, never answers
// (F2) or slow (F4, answers after 15 s). The learner finishes 100 exam blocks
// of 10 questions. The screen waits for each save for at most
// UI_SAVE_CEILING_MS, and about one block in five is committed again (Retry) as
// soon as the controls come back, mostly while the first save is still running.

const SEED = 0xf12_5eed;
const QUESTION_COUNT = 50;
const RUNS = 100;
const ANSWERS_PER_RUN = 10;
/** A learner mostly presses Retry when the screen says the save is not done
 * yet. With about a quarter of the saves late, that is about 20% of blocks. */
const RETRY_WHEN_LATE = 0.6;
const RETRY_WHEN_SAVED = 0.08;
const SLOW_ANSWER_MS = 15_000;
const SAVE_MARGIN_MS = 1_000;
/** A save may be slow (15 s) and the Retry queued behind it may stall (20 s). */
const FLUSH_LIMIT_MS = VAULT_WRITE_STALL_MS + SLOW_ANSWER_MS + SAVE_MARGIN_MS;
const MIN_INJECTIONS = 5;
const KEY = STORAGE_KEYS.persistedState;

type Fault = "healthy" | "refused" | "abort" | "stall" | "slow";
/** Ten opens' worth: each fault is exactly a tenth of the opens, in shuffled order. */
const FAULT_DECK: readonly Fault[] = [
  "healthy", "healthy", "healthy", "healthy", "healthy", "healthy", "refused", "abort", "stall", "slow",
];

/** mulberry32: a tiny seeded generator, so every run is the same soak. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const values = new Map<string, string>();
const storage = {
  get length() { return values.size; },
  clear: () => values.clear(),
  getItem: (key: string) => values.get(key) ?? null,
  key: (index: number) => [...values.keys()][index] ?? null,
  removeItem: (key: string) => { values.delete(key); },
  setItem: (key: string, value: string) => { values.set(key, String(value)); },
};

// fake-indexeddb runs every request as a real setImmediate task, looking the
// function up on each call. Counting those tasks shows when the database is
// idle, so fake time moves only while no transaction is half done: the same
// interleaving on every run, however busy the machine is.
const realSetImmediate = globalThis.setImmediate;
const realClearImmediate = globalThis.clearImmediate;
const queuedTasks = new Set<NodeJS.Immediate>();
const countingSetImmediate = (callback: (...args: unknown[]) => void, ...args: unknown[]) => {
  const handle = realSetImmediate(() => {
    queuedTasks.delete(handle);
    callback(...args);
  });
  queuedTasks.add(handle);
  return handle;
};
const countingClearImmediate = (handle: NodeJS.Immediate | undefined) => {
  if (handle) queuedTasks.delete(handle);
  realClearImmediate(handle);
};

async function untilIdle(): Promise<void> {
  for (let turn = 0; turn < 10_000; turn += 1) {
    await new Promise<void>((done) => realSetImmediate(done));
    if (queuedTasks.size === 0) return;
  }
  throw new Error("fake-indexeddb never went idle");
}

/** Real turns until IndexedDB is idle, then the next fake timer, until `done()`. */
async function driveUntil(done: () => boolean, what: string): Promise<void> {
  const startedAt = Date.now();
  await untilIdle();
  while (!done()) {
    if (vi.getTimerCount() === 0) throw new Error(`${what} never ends: nothing is left to run.`);
    if (Date.now() - startedAt > 10 * FLUSH_LIMIT_MS) throw new Error(`${what} is still waiting after ${Date.now() - startedAt} ms.`);
    vi.advanceTimersToNextTimer();
    await untilIdle();
  }
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = fakeIndexedDb.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve();
  });
}

/** fake-indexeddb behind a fault drawn per open. `heal()` makes later opens healthy. */
function installFaultyIndexedDb(random: () => number) {
  const injected: Record<Fault, number> = { healthy: 0, refused: 0, abort: 0, stall: 0, slow: 0 };
  const recent: string[] = [];
  const writeFaults = new WeakMap<object, { fault: "refused" | "abort"; atPut: number }>();
  const putsSoFar = new WeakMap<object, number>();
  const abortedTransactions = new WeakSet<object>();
  const deck: Fault[] = [];
  let healed = false;

  const draw = (): Fault => {
    if (!deck.length) {
      deck.push(...FAULT_DECK);
      for (let index = deck.length - 1; index > 0; index -= 1) {
        const swap = Math.floor(random() * (index + 1));
        [deck[index], deck[swap]] = [deck[swap], deck[index]];
      }
    }
    return deck.pop()!;
  };

  const open = (name: string, version?: number): IDBOpenDBRequest => {
    const fault = healed ? "healthy" : draw();
    // A write holds three puts (workspace, active profile, profile copy); a refusal
    // or abort hits one of them, so the earlier ones must be rolled back.
    const atPut = fault === "refused" || fault === "abort" ? Math.floor(random() * 3) : 0;
    recent.push(fault === "refused" || fault === "abort" ? `${fault}@put${atPut}` : fault);
    if (fault === "stall") {
      injected.stall += 1;
      return {} as IDBOpenDBRequest;
    }
    const real = version === undefined ? fakeIndexedDb.open(name) : fakeIndexedDb.open(name, version);
    if (fault === "healthy") {
      injected.healthy += 1;
      return real;
    }
    const proxy = {} as IDBOpenDBRequest;
    Object.defineProperty(proxy, "result", { get: () => real.result });
    Object.defineProperty(proxy, "error", { get: () => real.error });
    real.onupgradeneeded = (event) => proxy.onupgradeneeded?.call(proxy, event as IDBVersionChangeEvent);
    real.onerror = (event) => proxy.onerror?.call(proxy, event);
    real.onblocked = (event) => proxy.onblocked?.call(proxy, event as IDBVersionChangeEvent);
    real.onsuccess = (event) => {
      if (fault === "slow") {
        injected.slow += 1;
        setTimeout(() => proxy.onsuccess?.call(proxy, event), SLOW_ANSWER_MS);
        return;
      }
      writeFaults.set(real.result, { fault, atPut });
      proxy.onsuccess?.call(proxy, event);
    };
    return proxy;
  };

  const realPut = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args: Parameters<typeof realPut>) {
    const transaction = this.transaction;
    const planned = writeFaults.get(transaction.db);
    if (!planned) return realPut.apply(this, args);
    // Puts on a transaction that already aborted are lost with it.
    if (abortedTransactions.has(transaction)) return {} as ReturnType<typeof realPut>;
    const index = putsSoFar.get(transaction) ?? 0;
    putsSoFar.set(transaction, index + 1);
    if (index < planned.atPut) return realPut.apply(this, args);
    if (planned.fault === "refused") {
      injected.refused += 1;
      throw new DOMException("The quota for this origin has been exceeded.", "QuotaExceededError");
    }
    injected.abort += 1;
    abortedTransactions.add(transaction);
    transaction.abort();
    return {} as ReturnType<typeof realPut>;
  });

  vi.stubGlobal("indexedDB", {
    open,
    deleteDatabase: (name: string) => fakeIndexedDb.deleteDatabase(name),
    cmp: (left: unknown, right: unknown) => fakeIndexedDb.cmp(left, right),
    databases: () => fakeIndexedDb.databases(),
  });

  return {
    injected,
    heal: () => { healed = true; },
    /** The faults drawn since the last call, for a failure message. */
    takeRecent: () => recent.splice(0, recent.length).join(", ") || "no IndexedDB open",
  };
}

interface Block {
  attempts: Array<{ questionId: string; attempt: Omit<QuestionAttempt, "at"> }>;
  session: QuizSession;
}

/** Ten distinct questions answered in an exam block that ends now. */
function planBlock(run: number, random: () => number, questions: ReadonlyArray<{ id: string; correctKey: string }>, blockMs: number): Block {
  const id = `soak-run-${String(run).padStart(3, "0")}`;
  const pool = [...questions];
  const answers = Array.from({ length: ANSWERS_PER_RUN }, (_, index) => {
    const swap = index + Math.floor(random() * (pool.length - index));
    [pool[index], pool[swap]] = [pool[swap], pool[index]];
    const answerKey = "ABCD"[Math.floor(random() * 4)];
    const seconds = 10 + Math.floor(random() * 80);
    return { questionId: pool[index].id, answerKey, correct: answerKey === pool[index].correctKey, flagged: false, seconds };
  });
  const correct = answers.filter((answer) => answer.correct).length;
  const endedAt = Date.now();
  return {
    attempts: answers.map((answer) => ({
      questionId: answer.questionId,
      attempt: {
        answerKey: answer.answerKey,
        status: answer.correct ? "correct" : "incorrect",
        timeSpentSeconds: answer.seconds,
        quizSessionId: id,
        mode: "exam",
      },
    })),
    session: {
      id,
      mode: "exam",
      startedAt: new Date(endedAt - blockMs).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      timed: false,
      filters: { count: ANSWERS_PER_RUN, status: "all" },
      questionIds: answers.map((answer) => answer.questionId),
      answers,
      score: { correct, scored: ANSWERS_PER_RUN, total: ANSWERS_PER_RUN, pct: Math.round((correct / ANSWERS_PER_RUN) * 100) },
    },
  };
}

interface Save {
  checkpoint: number;
  startedAt: number;
  ui?: "settled" | "late";
  uiMs?: number;
  durable?: "settled" | "late";
  flushMs?: number;
}

/** Commit the block as the exam's finish action does, then wait as its screen does. */
function startSave(block: Block): Save {
  const save: Save = { checkpoint: getVaultWriteCheckpoint(), startedAt: Date.now() };
  useStore.getState().commitQuizRun({ attempts: block.attempts, session: block.session });
  const flush = flushLocalVaultWrites();
  // The screen gives the controls back after the ceiling, saved or not (D13)...
  void settleWithinCeiling(flush).then((outcome) => {
    save.ui = outcome;
    save.uiMs = Date.now() - save.startedAt;
  });
  // ...while the write itself carries on, and must still finish.
  void settleWithinCeiling(flush, FLUSH_LIMIT_MS).then((outcome) => {
    save.durable = outcome;
    save.flushMs = Date.now() - save.startedAt;
  });
  return save;
}

type Workspace = { questions: QuestionRecord[]; quizSessions: QuizSession[] };
type AttemptRow = { pair: string; attempt: QuestionAttempt };

/** What a reload would read now, straight from both storage tiers (no vault code runs). */
async function reloadView(): Promise<Workspace | undefined> {
  const records = await new Promise<Record<string, string>>((resolve, reject) => {
    const request = fakeIndexedDb.open(DB_NAME);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(STORE_NAME, "readonly");
      const keys = transaction.objectStore(STORE_NAME).getAllKeys();
      const stored = transaction.objectStore(STORE_NAME).getAll();
      transaction.oncomplete = () => {
        db.close();
        resolve(Object.fromEntries(keys.result.map((key, index) => [String(key), stored.result[index] as string])));
      };
      transaction.onerror = () => {
        db.close();
        reject(transaction.error);
      };
    };
  });
  const raw = await resolveWorkspaceSnapshotRecord(records, Object.fromEntries(values), KEY);
  return raw === undefined ? undefined : (JSON.parse(raw) as { state: Workspace }).state;
}

/** Each attempt with its (quizSessionId, questionId) pair, in pair order. */
function attemptRows(questions: readonly QuestionRecord[]): AttemptRow[] {
  return questions
    .flatMap((question) => question.attempts.map((attempt) => ({ pair: `${attempt.quizSessionId} ${question.id}`, attempt })))
    .sort((left, right) => (left.pair < right.pair ? -1 : left.pair > right.pair ? 1 : 0));
}

function repeatedPairs(rows: readonly AttemptRow[]): string[] {
  const seen = new Set<string>();
  return rows.flatMap(({ pair }) => (seen.has(pair) ? [pair] : (seen.add(pair), [])));
}

/** How a stored copy differs from the attempts in memory; all empty means equal. */
function differences(memory: readonly AttemptRow[], stored: readonly AttemptRow[]) {
  const storedByPair = new Map<string, QuestionAttempt[]>();
  for (const row of stored) storedByPair.set(row.pair, [...(storedByPair.get(row.pair) ?? []), row.attempt]);
  const memoryPairs = new Set(memory.map((row) => row.pair));
  return {
    lost: memory.filter((row) => !storedByPair.has(row.pair)).map((row) => row.pair),
    duplicated: repeatedPairs(stored),
    unexpected: stored.filter((row) => !memoryPairs.has(row.pair)).map((row) => row.pair),
    changed: memory
      .filter((row) => storedByPair.get(row.pair)?.length === 1 && JSON.stringify(storedByPair.get(row.pair)![0]) !== JSON.stringify(row.attempt))
      .map((row) => row.pair),
  };
}

const NO_DIFFERENCES = { lost: [], duplicated: [], unexpected: [], changed: [] };

beforeEach(async () => {
  vi.stubGlobal("setImmediate", countingSetImmediate);
  vi.stubGlobal("clearImmediate", countingClearImmediate);
  values.clear();
  resetLocalVaultRuntimeForTests();
  vi.stubGlobal("indexedDB", fakeIndexedDb);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal("localStorage", storage);
  await deleteDatabase(DB_NAME);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a 1,000-answer seeded soak with random storage faults (F12)", () => {
  it("loses or duplicates no attempt and never holds the controls past the save ceiling", async () => {
    // Only these are faked: fake-indexeddb's real setImmediate turns still run.
    vi.useFakeTimers({ now: new Date("2026-11-29T08:00:00.000Z"), toFake: ["setTimeout", "clearTimeout", "Date"] });
    const learner = mulberry32(SEED);
    const storageFaults = mulberry32(SEED ^ 0x9e37_79b9);

    // Open the app on a healthy, empty vault and add the bank.
    await useStore.persist.rehydrate();
    await untilIdle();
    useStore.setState({ questions: [], quizSessions: [] });
    const bank = Array.from({ length: QUESTION_COUNT }, (_, index) => ({
      id: `soak-q-${String(index + 1).padStart(2, "0")}`,
      correctKey: "ABCD"[index % 4],
    }));
    for (const question of bank) {
      const added = useStore.getState().addQuestion({
        id: question.id,
        source: "manual",
        stem: `Soak question ${question.id}?`,
        options: [{ key: "A", text: "Alpha" }, { key: "B", text: "Beta" }, { key: "C", text: "Gamma" }, { key: "D", text: "Delta" }],
        correctKey: question.correctKey,
        tags: [],
      });
      expect(added.ok).toBe(true);
    }
    let seeded = false;
    void flushLocalVaultWrites().then(() => { seeded = true; });
    await driveUntil(() => seeded, "saving the bank");

    const faults = installFaultyIndexedDb(storageFaults);
    const firstSequence = getVaultWriteCheckpoint();
    const planned = new Set<string>();
    const saves: Save[] = [];
    const writeFailures: string[] = [];
    const lastTarget = { indexeddb: 0, "local-fallback": 0 };
    let retries = 0;
    let retriesWhileSaving = 0;

    for (let run = 0; run < RUNS; run += 1) {
      expect(vi.getTimerCount(), `a wait outlived block ${run - 1}`).toBe(0);
      // Answering the block takes the learner a while, so a stall's cooldown
      // has sometimes ended by the next save and sometimes has not.
      const blockMs = 5_000 + Math.floor(learner() * 85_000);
      vi.advanceTimersByTime(blockMs);
      const block = planBlock(run, learner, bank, blockMs);
      const retryRoll = learner();
      for (const { questionId, attempt } of block.attempts) planned.add(`${attempt.quizSessionId} ${questionId}`);

      const first = startSave(block);
      const runSaves = [first];
      await driveUntil(() => first.ui !== undefined, `block ${run}: the screen's wait`);
      if (retryRoll < (first.ui === "late" ? RETRY_WHEN_LATE : RETRY_WHEN_SAVED)) {
        // The learner presses Retry as soon as the controls are back.
        retries += 1;
        if (first.durable === undefined) retriesWhileSaving += 1;
        runSaves.push(startSave(block));
      }
      await driveUntil(() => runSaves.every((save) => save.ui !== undefined && save.durable !== undefined), `block ${run}: the save`);

      const drawn = faults.takeRecent();
      for (const save of runSaves) {
        expect(save.uiMs, `block ${run} (${drawn}): controls held`).toBeLessThanOrEqual(UI_SAVE_CEILING_MS);
        expect(save.durable, `block ${run} (${drawn}): the save never finished`).toBe("settled");
        try {
          assertVaultWrite(save.checkpoint + 1);
          assertVaultWritesSince(save.checkpoint);
        } catch (error) {
          writeFailures.push(`block ${run} (${drawn}): ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const target = readLastVaultWrite()?.target;
      if (target) lastTarget[target] += 1;
      saves.push(...runSaves);

      // Had the tab closed now, a reload would still have every answer, once.
      const onReload = await reloadView();
      expect(differences(attemptRows(useStore.getState().questions), attemptRows(onReload?.questions ?? [])), `block ${run} (${drawn}): what a reload reads`)
        .toEqual(NO_DIFFERENCES);
    }

    // Storage recovers: past the stall ceiling and its cooldown, one more save.
    faults.heal();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(VAULT_WRITE_STALL_MS + VAULT_STALL_COOLDOWN_MS + 1);
    await untilIdle();
    const finalCheckpoint = getVaultWriteCheckpoint();
    void useStore.setState({});
    let finalSave: "settled" | "late" | undefined;
    void settleWithinCeiling(flushLocalVaultWrites(), FLUSH_LIMIT_MS).then((outcome) => { finalSave = outcome; });
    await driveUntil(() => finalSave !== undefined, "the final save");
    expect(finalSave).toBe("settled");
    expect(() => assertVaultWritesSince(finalCheckpoint)).not.toThrow();
    const finalTarget = readLastVaultWrite()?.target;
    expect(finalTarget, "healthy storage resumes IndexedDB saves after cooldown").toBe("indexeddb");

    // The vault's own read: IndexedDB or the browser-storage fallback, either counts.
    let raw: string | null | undefined;
    void Promise.resolve(localVaultStorage.getItem(KEY)).then((value) => { raw = value; });
    await driveUntil(() => raw !== undefined, "reading the workspace back");
    expect(raw).toEqual(expect.any(String));
    const persisted = (JSON.parse(raw!) as { state: Workspace }).state;

    const flushMs = saves.map((save) => save.flushMs ?? Number.POSITIVE_INFINITY);
    const summary = {
      seed: SEED.toString(16),
      injected: faults.injected,
      saves: saves.length,
      vaultWrites: finalCheckpoint - firstSequence,
      lateScreens: saves.filter((save) => save.ui === "late").length,
      retries,
      retriesWhileSaving,
      lastTarget,
      longestScreenWaitMs: Math.max(...saves.map((save) => save.uiMs ?? Number.POSITIVE_INFINITY)),
      longestFlushMs: Math.max(...flushMs),
      finalTarget,
    };
    console.info(`[F12 soak] ${JSON.stringify(summary)}`);

    // (1) In memory: 1,000 attempts, each planned pair exactly once.
    const inMemory = attemptRows(useStore.getState().questions);
    expect(planned.size).toBe(RUNS * ANSWERS_PER_RUN);
    expect(inMemory).toHaveLength(RUNS * ANSWERS_PER_RUN);
    expect(repeatedPairs(inMemory)).toEqual([]);
    expect(inMemory.map((row) => row.pair)).toEqual([...planned].sort());

    // (2) The persisted copy holds exactly the same attempts, and every session once.
    expect(differences(inMemory, attemptRows(persisted.questions))).toEqual(NO_DIFFERENCES);
    expect(persisted.quizSessions.map((session) => session.id).sort())
      .toEqual(useStore.getState().quizSessions.map((session) => session.id).sort());
    expect(persisted.quizSessions).toHaveLength(RUNS);
    expect(new Set(persisted.quizSessions.map((session) => session.id)).size).toBe(RUNS);
    expect(writeFailures).toEqual([]);

    // (3) Every save finished within one stall plus one slow answer, and the
    // screen never held the controls past its ceiling.
    expect(flushMs.every((ms) => ms <= FLUSH_LIMIT_MS)).toBe(true);
    expect(summary.longestScreenWaitMs).toBeLessThanOrEqual(UI_SAVE_CEILING_MS);
    expect(summary.lateScreens).toBeGreaterThan(0);
    expect(retriesWhileSaving).toBeGreaterThan(0);

    // (4) Every fault type really happened, so the soak cannot pass vacuously.
    for (const fault of ["healthy", "refused", "abort", "stall", "slow"] as const) {
      expect(faults.injected[fault], `${fault} injections`).toBeGreaterThanOrEqual(MIN_INJECTIONS);
    }
    expect(lastTarget.indexeddb).toBeGreaterThan(0);
    expect(lastTarget["local-fallback"]).toBeGreaterThan(0);
  }, 120_000);
});
