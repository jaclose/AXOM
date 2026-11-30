import { indexedDB as fakeIndexedDb, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertVaultWritesSince,
  flushLocalVaultWrites,
  getVaultWriteCheckpoint,
  localVaultStorage,
  resetLocalVaultRuntimeForTests,
  STORE_NAME,
  VAULT_STALL_COOLDOWN_MS,
  VAULT_WRITE_STALL_MS,
} from "./localVault";
import { STORAGE_KEYS } from "./brand";
import { readLastVaultWrite } from "./vaultActivity";
import { packedFallbackKey, unpackVaultFallback } from "./packedVaultFallback";

// Fault matrix (owner contract §14) for the write queue under one stalled,
// aborted or slow IndexedDB write. F2 is the 27 Nov "Saving…" freeze.

const values = new Map<string, string>();
const storage = {
  get length() { return values.size; },
  clear: () => values.clear(),
  getItem: (key: string) => values.get(key) ?? null,
  key: (index: number) => [...values.keys()][index] ?? null,
  removeItem: (key: string) => { values.delete(key); },
  setItem: (key: string, value: string) => { values.set(key, String(value)); },
};
const KEY = STORAGE_KEYS.persistedState;
const snapshot = (n: number) => JSON.stringify({ state: { profile: { userId: "learner" }, n }, version: 32 });
const compressibleSnapshot = (n: number) => JSON.stringify({ state: {
  profile: { userId: "learner" }, n,
  notes: "Keep the learner's saved answers and source context. ".repeat(2_000),
}, version: 32 });

/** An IndexedDB whose open requests never answer, unless `answer` is called. */
function silentIndexedDb() {
  const requests: Array<{ request: IDBOpenDBRequest; answer: (db: IDBDatabase) => void }> = [];
  const open = vi.fn(() => {
    const request = {} as IDBOpenDBRequest;
    let result: IDBDatabase | undefined;
    Object.defineProperty(request, "result", { get: () => result });
    requests.push({ request, answer: (db) => { result = db; request.onsuccess?.call(request, {} as Event); } });
    return request;
  });
  return { factory: { open }, open, requests };
}

/** fake-indexeddb, with every successful open answered `delayMs` late. */
function slowIndexedDb(delayMs: number) {
  const open = vi.fn((name: string, version?: number) => {
    const real = version === undefined ? fakeIndexedDb.open(name) : fakeIndexedDb.open(name, version);
    const proxy = {} as IDBOpenDBRequest;
    Object.defineProperty(proxy, "result", { get: () => real.result });
    Object.defineProperty(proxy, "error", { get: () => real.error });
    real.onupgradeneeded = (event) => proxy.onupgradeneeded?.call(proxy, event as IDBVersionChangeEvent);
    real.onerror = (event) => proxy.onerror?.call(proxy, event);
    real.onblocked = (event) => proxy.onblocked?.call(proxy, event as IDBVersionChangeEvent);
    real.onsuccess = (event) => { setTimeout(() => proxy.onsuccess?.call(proxy, event), delayMs); };
    return proxy;
  });
  return { open };
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = fakeIndexedDb.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  values.clear();
  resetLocalVaultRuntimeForTests();
  vi.stubGlobal("indexedDB", fakeIndexedDb);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal("localStorage", storage);
  await deleteDatabase(STORAGE_KEYS.vaultDb);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a save whose IndexedDB never answers (F2)", () => {
  it("releases the write queue after the stall ceiling and keeps the save in the fallback", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const silent = silentIndexedDb();
    vi.stubGlobal("indexedDB", silent.factory);
    const checkpoint = getVaultWriteCheckpoint();
    let flushed = false;

    void localVaultStorage.setItem(KEY, snapshot(1));
    void flushLocalVaultWrites().then(() => { flushed = true; });
    await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS - 1);
    expect(flushed).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(flushed).toBe(true));
    expect(localStorage.getItem(KEY)).toBe(snapshot(1));
    expect(() => assertVaultWritesSince(checkpoint)).not.toThrow();
    expect(readLastVaultWrite()?.target).toBe("local-fallback");
  });

  it("sends later saves straight to the fallback while IndexedDB cools down", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const silent = silentIndexedDb();
    vi.stubGlobal("indexedDB", silent.factory);
    void localVaultStorage.setItem(KEY, snapshot(1));
    await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS);
    await flushLocalVaultWrites();
    const opensAfterStall = silent.open.mock.calls.length;

    await localVaultStorage.setItem(KEY, snapshot(2));
    await flushLocalVaultWrites();

    expect(silent.open.mock.calls.length).toBe(opensAfterStall);
    expect(localStorage.getItem(KEY)).toBe(snapshot(2));

    // After the cooldown, IndexedDB is tried again.
    await vi.advanceTimersByTimeAsync(VAULT_STALL_COOLDOWN_MS);
    void localVaultStorage.setItem(KEY, snapshot(3));
    await vi.advanceTimersByTimeAsync(0);
    expect(silent.open.mock.calls.length).toBeGreaterThan(opensAfterStall);
    // Let that attempt stall out too, so no write is left in the shared queue.
    await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS);
    await flushLocalVaultWrites();
    expect(localStorage.getItem(KEY)).toBe(snapshot(3));
  });

  it.each([false, true])("settles compressed recovery after a stall when packed storage refusal is %s", async (refusePacked) => {
    await localVaultStorage.setItem(KEY, snapshot(0));
    const packedKey = packedFallbackKey(KEY);
    const blockFallback = vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (key.startsWith(KEY) && (key !== packedKey || refusePacked)) {
        throw new DOMException("Synthetic fallback refusal", "QuotaExceededError");
      }
      values.set(key, String(value));
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const silent = silentIndexedDb();
    vi.stubGlobal("indexedDB", silent.factory);
    const checkpoint = getVaultWriteCheckpoint();
    const latest = compressibleSnapshot(1);
    let flushed = false;
    void localVaultStorage.setItem(KEY, latest);
    void flushLocalVaultWrites().then(() => { flushed = true; });

    await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS);
    await vi.waitFor(() => expect(flushed).toBe(true));
    // Real compression must not reopen the already abandoned backend.
    expect(silent.open).toHaveBeenCalledTimes(1);
    if (refusePacked) {
      expect(() => assertVaultWritesSince(checkpoint)).toThrow(/Compressed fallback: Synthetic fallback refusal/);
      expect(values.has(packedKey)).toBe(false);
    } else {
      expect(() => assertVaultWritesSince(checkpoint)).not.toThrow();
      expect((await unpackVaultFallback(values.get(packedKey)!, KEY)).value).toBe(latest);
      expect(readLastVaultWrite()?.target).toBe("local-fallback");
    }

    // A retry can drain during cooldown even after both storage tiers refused
    // the preceding save. The prior failure cannot masquerade as this receipt.
    blockFallback.mockRestore();
    const retryCheckpoint = getVaultWriteCheckpoint();
    const retried = compressibleSnapshot(2);
    await localVaultStorage.setItem(KEY, retried);
    await flushLocalVaultWrites();
    expect(() => assertVaultWritesSince(retryCheckpoint)).not.toThrow();
    expect(silent.open).toHaveBeenCalledTimes(1);
    const packed = values.get(packedKey);
    expect(packed ? (await unpackVaultFallback(packed, KEY)).value : values.get(KEY)).toBe(retried);
  });

  it.each(["open", "transaction"] as const)("abandons a packed-base verification %s within the original write budget", async (stallAt) => {
    await localVaultStorage.setItem(KEY, snapshot(0));
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args) {
      if (this.name === STORE_NAME) throw new DOMException("Synthetic state quota", "QuotaExceededError");
      return put.apply(this, args);
    });
    const packedKey = packedFallbackKey(KEY);
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (key.startsWith(KEY) && key !== packedKey) throw new DOMException("Synthetic raw quota", "QuotaExceededError");
      values.set(key, String(value));
    });
    const silent = silentIndexedDb();
    let firstOpen = true;
    vi.stubGlobal("indexedDB", { open(name: string, version?: number) {
      if (!firstOpen) return silent.open();
      firstOpen = false;
      return version === undefined ? fakeIndexedDb.open(name) : fakeIndexedDb.open(name, version);
    } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const checkpoint = getVaultWriteCheckpoint();
    const latest = compressibleSnapshot(1);
    let flushed = false;
    void localVaultStorage.setItem(KEY, latest);
    void flushLocalVaultWrites().then(() => { flushed = true; });
    await vi.waitFor(() => expect(silent.open).toHaveBeenCalledTimes(1));
    expect(flushed).toBe(false);
    const close = vi.fn(), abort = vi.fn();
    const transaction = vi.fn(() => ({ objectStore: () => ({ get: () => ({}) }), abort }));
    const lateDb = { close, transaction, onversionchange: null } as unknown as IDBDatabase;
    if (stallAt === "transaction") {
      silent.requests[0].answer(lateDb);
      await vi.waitFor(() => expect(transaction).toHaveBeenCalledOnce());
    }

    await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS);
    await vi.waitFor(() => expect(flushed).toBe(true));
    expect(() => assertVaultWritesSince(checkpoint)).not.toThrow();
    expect((await unpackVaultFallback(values.get(packedKey)!, KEY)).value).toBe(latest);
    expect(silent.open).toHaveBeenCalledTimes(1);

    if (stallAt === "open") {
      silent.requests[0].answer(lateDb);
      await vi.advanceTimersByTimeAsync(0);
      expect(transaction).not.toHaveBeenCalled();
    } else {
      expect(abort).toHaveBeenCalledOnce();
    }
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(["directly", "after a raw fallback"])("does not acknowledge packed recovery with an unknown base %s", async (path) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.stubGlobal("indexedDB", silentIndexedDb().factory);
    if (path === "after a raw fallback") {
      void localVaultStorage.setItem(KEY, snapshot(0));
      await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS);
      await flushLocalVaultWrites();
      // A fallback can retain bytes without inventing a confirmed empty base.
      expect(values.get(`${KEY}:fallback-newer`)).toMatch(/^\d+:[a-f0-9]+$/);
    }
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (key.startsWith(KEY) && key !== packedFallbackKey(KEY)) throw new DOMException("Synthetic raw quota", "QuotaExceededError");
      values.set(key, String(value));
    });
    const checkpoint = getVaultWriteCheckpoint();
    let flushed = false;
    void localVaultStorage.setItem(KEY, compressibleSnapshot(1));
    void flushLocalVaultWrites().then(() => { flushed = true; });

    await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS);
    await vi.waitFor(() => expect(flushed).toBe(true));
    expect(() => assertVaultWritesSince(checkpoint)).toThrow(/cannot establish the saved base/);
    expect(values.has(packedFallbackKey(KEY))).toBe(false);
  });

  it("closes a connection that answers after it was abandoned, without writing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const silent = silentIndexedDb();
    vi.stubGlobal("indexedDB", silent.factory);
    void localVaultStorage.setItem(KEY, snapshot(1));
    await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS);
    await flushLocalVaultWrites();

    const close = vi.fn();
    // A late read may still run; a late write must never open.
    const transaction = vi.fn<(stores: string, mode?: IDBTransactionMode) => IDBTransaction>(() => {
      throw new Error("no transaction in this fake");
    });
    const late = { version: 5, objectStoreNames: { contains: () => true }, close, transaction, onversionchange: null } as unknown as IDBDatabase;
    for (const pending of silent.requests) pending.answer(late);
    await vi.advanceTimersByTimeAsync(0);

    expect(transaction.mock.calls.filter(([, mode]) => mode === "readwrite")).toHaveLength(0);
    expect(close).toHaveBeenCalled();
  });
});

describe("a save whose transaction aborts (F3)", () => {
  it("does not hang the queue and keeps the save in the fallback", async () => {
    await localVaultStorage.getItem(KEY);
    const checkpoint = getVaultWriteCheckpoint();
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore) {
      this.transaction.abort();
      return {} as IDBRequest<IDBValidKey>;
    });

    await localVaultStorage.setItem(KEY, snapshot(1));
    await flushLocalVaultWrites();

    expect(localStorage.getItem(KEY)).toBe(snapshot(1));
    expect(() => assertVaultWritesSince(checkpoint)).not.toThrow();
  });
});

describe("a slow but healthy save (F4)", () => {
  it("lands in IndexedDB once, without a fallback or a repeated write", async () => {
    await localVaultStorage.getItem(KEY);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.stubGlobal("indexedDB", slowIndexedDb(15_000));
    const put = vi.spyOn(IDBObjectStore.prototype, "put");
    let flushed = false;

    // fake-indexeddb works in real event-loop turns; only the open's answer is
    // held back on the fake clock, so the 15 s are the open, not the commit.
    const realTurns = async (limit: number) => {
      for (let turn = 0; turn < limit && !flushed; turn += 1) await new Promise((done) => setImmediate(done));
    };

    void localVaultStorage.setItem(KEY, snapshot(1));
    void flushLocalVaultWrites().then(() => { flushed = true; });
    await realTurns(20);
    expect(flushed).toBe(false);
    await vi.advanceTimersByTimeAsync(15_000);
    await realTurns(200);
    expect(flushed).toBe(true);

    expect(put.mock.calls.filter(([value]) => value === snapshot(1))).toHaveLength(2); // primary + profile copy
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(readLastVaultWrite()?.target).toBe("indexeddb");
  });
});

describe("a read after a save fell back (F2)", () => {
  it("returns the fallback at once while IndexedDB cools down", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const silent = silentIndexedDb();
    vi.stubGlobal("indexedDB", silent.factory);
    void localVaultStorage.setItem(KEY, snapshot(1));
    await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS);
    await flushLocalVaultWrites();
    const opensAfterStall = silent.open.mock.calls.length;

    await expect(localVaultStorage.getItem(KEY)).resolves.toBe(snapshot(1));
    expect(silent.open.mock.calls.length).toBe(opensAfterStall);
  });

  it("stops copying the fallback back into a silent IndexedDB after the stall ceiling", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const silent = silentIndexedDb();
    vi.stubGlobal("indexedDB", silent.factory);
    void localVaultStorage.setItem(KEY, snapshot(1));
    await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS);
    await flushLocalVaultWrites();
    await vi.advanceTimersByTimeAsync(VAULT_STALL_COOLDOWN_MS);
    const opensBeforeRead = silent.open.mock.calls.length;

    let read: string | null | undefined;
    void Promise.resolve(localVaultStorage.getItem(KEY)).then((value) => { read = value; });
    await vi.advanceTimersByTimeAsync(0);
    expect(silent.open.mock.calls.length).toBeGreaterThan(opensBeforeRead);
    await vi.advanceTimersByTimeAsync(VAULT_WRITE_STALL_MS - 1);
    expect(read).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(read).toBe(snapshot(1)));
    expect(localStorage.getItem(KEY)).toBe(snapshot(1));
  });
});
