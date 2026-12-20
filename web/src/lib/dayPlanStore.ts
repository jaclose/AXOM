// ===========================================================================
// Where Plan for today is kept: a small browser database of its own, with one
// copy per workspace owner and study day, so a page still on an earlier day
// never touches a later day's plan. Opening the day and every change is a single
// readwrite transaction that reads the newest copy, makes this page's changes
// on it and writes the result. A browser runs readwrite transactions on one
// store one at a time, in the order they began, for every tab of the site, so
// no change is ever made on a copy another tab has already replaced: two tabs
// changing the plan at the same moment both keep their change, and two tabs
// opening the day at once keep one plan. After a save, other tabs hear of it
// on a broadcast channel and read the copy again. A copy the earlier local
// storage kept is read when the database holds no plan that fits, and is
// never changed. The one copy per owner an earlier build of this database
// kept is read the same way for its own day, and is removed only in the
// transaction that writes its plan as that day's copy.
// ===========================================================================
import {
  dayPlanKey, isReadableDayPlan, parseDayPlan, readLocalDayPlan, replayChanges,
  type DayPlanChange, type DayPlanDraft, type DayPlanEdit, type DayPlanOwner, type DayPlanSnapshot,
} from "./dayPlan";

export const DAY_PLAN_DB = "axom-day-plan";
const DAY_PLAN_DB_VERSION = 1;
export const DAY_PLAN_STORE = "plans";
/** Other tabs hear of a save here. A message names only the saved key. */
export const DAY_PLAN_CHANNEL = "axom.dayPlan";
/** Each owner's plans for the newest seven study days that have one are kept; older ones are removed when a day opens. */
export const KEPT_PLAN_DAYS = 7;
/** How long a page waits on the plan's database to open or end a transaction: the stall limit the local vault uses. */
export const DAY_PLAN_STALL_MS = 20_000;
let stallMs = DAY_PLAN_STALL_MS;

/** Tests wait less. Returns the way back to the real limit. */
export function setDayPlanStallForTests(ms: number): () => void {
  stallMs = ms;
  return () => { stallMs = DAY_PLAN_STALL_MS; };
}

/** Where one owner's plan for one study day is kept in the database. */
export const storedPlanKey = (owner: DayPlanOwner, dayKey: string): string => `${dayPlanKey(owner)}:day:${dayKey}`;

/** What a page checks inside the transaction, at the moment it would write. */
export interface DayPlanCheck {
  /** Whether a saved copy fits this page's workspace. */
  fits: (plan: DayPlanSnapshot) => boolean;
  /** False once the owner, workspace or study day changed since the page was drawn: nothing more is written or removed then; what was placed before still commits. */
  current: () => boolean;
}

/** A change's outcome, and whether this transaction wrote the plan, so other tabs are told. */
export interface DayPlanSaved extends DayPlanChange { wrote: boolean }

/** The plan a page opens with. `saved` is false when the plan could not be kept in the database. */
export interface DayPlanOpening { plan: DayPlanSnapshot | null; saved: boolean; wrote: boolean }

/**
 * Opens a connection to the plans. Stops waiting when the database is
 * blocked or does not answer within the stall limit; a connection that opens
 * after that is closed at once, and a late first creation is undone.
 */
function openPlans(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") throw new Error("This browser offers no database for the plan.");
    const request = indexedDB.open(DAY_PLAN_DB, DAY_PLAN_DB_VERSION);
    let abandoned = false;
    // Called only from the timer and the request's events, so the timer is always set by then.
    const abandon = (error: unknown) => {
      if (abandoned) return;
      abandoned = true;
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(() => abandon(new Error("The plan's database stopped answering.")), stallMs);
    request.onupgradeneeded = () => {
      if (abandoned) {
        request.transaction?.abort();
        return;
      }
      if (!request.result.objectStoreNames.contains(DAY_PLAN_STORE)) request.result.createObjectStore(DAY_PLAN_STORE);
    };
    request.onblocked = () => abandon(new Error("An older AXOM tab is holding the plan's database."));
    request.onerror = () => abandon(request.error ?? new Error("The plan's database could not be opened."));
    request.onsuccess = () => {
      const db = request.result;
      if (abandoned) {
        db.close();
        return;
      }
      clearTimeout(timer);
      // A later version of this database is never held up by this page.
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

/**
 * Runs one transaction on the plans, on a connection of its own. `run` starts
 * the requests and returns the outcome, which counts only once the
 * transaction has committed. Rejects when the database cannot be opened or
 * the transaction does not commit. A transaction still waiting or running
 * after the stall limit is ended, so it writes nothing, and rejects; one the
 * browser is already committing can no longer be ended, so its outcome is
 * awaited and it is never called failed.
 */
async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, transaction: IDBTransaction) => () => T): Promise<T> {
  const db = await openPlans();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(DAY_PLAN_STORE, mode);
      const outcome = run(transaction.objectStore(DAY_PLAN_STORE), transaction);
      const timer = setTimeout(() => {
        try {
          transaction.abort();
        } catch {
          return;
        }
        reject(new Error("The plan's database stopped answering."));
      }, stallMs);
      transaction.oncomplete = () => {
        clearTimeout(timer);
        resolve(outcome());
      };
      transaction.onabort = () => {
        clearTimeout(timer);
        reject(transaction.error ?? new Error("The plan was not saved."));
      };
    });
  } finally {
    db.close();
  }
}

const storedText = (value: unknown): string | null => typeof value === "string" ? value : null;

/** Writes the plan in this transaction. A write the browser refuses at once ends the transaction with nothing written. */
function put(store: IDBObjectStore, transaction: IDBTransaction, plan: DayPlanSnapshot, key: string): boolean {
  try {
    store.put(JSON.stringify(plan), key);
    return true;
  } catch {
    transaction.abort();
    return false;
  }
}

/** This owner's plan for the study day as the database holds it now, or null. Rejects when it cannot be read. */
export function loadDayPlan(dayKey: string, owner: DayPlanOwner): Promise<DayPlanSnapshot | null> {
  return transact("readonly", store => {
    const request = store.get(storedPlanKey(owner, dayKey));
    return () => parseDayPlan(storedText(request.result), dayKey, owner);
  });
}

/**
 * In the opening transaction of a page that has not moved on: removes this
 * owner's plans beyond its newest kept study days, never the day being
 * opened. Only plans the database holds are counted, the opened day's own
 * once this transaction has written it, so a day opened with nothing to plan
 * takes no place. Other owners' plans, and the copy an earlier build kept,
 * are never touched here. A page that moves on while the saved days are
 * listed removes nothing; a plan it already wrote in this transaction is
 * still saved. A change never removes a plan: a day whose plan is first saved
 * by a change, after its opening could not save, is counted at the next
 * opening.
 */
function keepNewestDays(store: IDBObjectStore, owner: DayPlanOwner, openedKey: string, current: () => boolean): void {
  const dayPrefix = `${dayPlanKey(owner)}:day:`;
  // The store holds a few small plans per owner, so every key is listed and this owner's days are picked out by name.
  const request = store.getAllKeys();
  request.onsuccess = () => {
    // The owner, workspace or day may have changed while the keys were being read.
    if (!current()) return;
    const days = request.result.map(String).filter(name => name.startsWith(dayPrefix)).sort();
    for (const name of days.slice(0, -KEPT_PLAN_DAYS)) if (name !== openedKey) store.delete(name);
  };
}

/**
 * Opens this owner's plan for the day in one transaction: the day's saved
 * copy when it fits this workspace, otherwise the day's plan from the one
 * copy an earlier build of this store kept, then from the earlier local
 * storage, when that fits, otherwise `start`, which is then saved. Another
 * day's plan is never read or written. The earlier build's copy is removed
 * only when its plan is the one saved here; a copy for another day, one that
 * does not fit, and one whose day already has a copy that fits are kept as
 * they are. A page that moved on changes nothing, and is given null when it
 * would have saved. When the database cannot be used, the plan stays on this
 * page only (`saved` is false): the plan this opening had chosen, such as the
 * one it was carrying over, or else the earlier local storage's or `start`.
 */
export async function openDayPlan(dayKey: string, owner: DayPlanOwner, start: DayPlanSnapshot | null, check: DayPlanCheck): Promise<DayPlanOpening | null> {
  const startingPlan = (earlier: DayPlanSnapshot | null = null) => {
    if (earlier && check.fits(earlier)) return earlier;
    const local = readLocalDayPlan(dayKey, owner);
    return local && check.fits(local) ? local : start;
  };
  // The plan this opening chose, kept for the page if the transaction then fails.
  const step: { moved: boolean; chosen?: DayPlanSnapshot } = { moved: false };
  try {
    return await transact("readwrite", (store, transaction) => {
      const key = storedPlanKey(owner, dayKey);
      // An earlier build of this store kept one copy per owner. Its plan for this day is carried over when it is used here.
      const single = store.get(dayPlanKey(owner));
      const request = store.get(key);
      let opening: DayPlanOpening | null = null;
      request.onsuccess = () => {
        const latest = parseDayPlan(storedText(request.result), dayKey, owner);
        if (latest && check.fits(latest)) {
          step.chosen = latest;
          opening = { plan: latest, saved: true, wrote: false };
          if (check.current()) keepNewestDays(store, owner, key, check.current);
          return;
        }
        const earlier = parseDayPlan(storedText(single.result), dayKey, owner);
        const plan = startingPlan(earlier);
        if (!plan) {
          opening = { plan: null, saved: true, wrote: false };
          if (check.current()) keepNewestDays(store, owner, key, check.current);
          return;
        }
        if (!check.current()) {
          step.moved = true;
          transaction.abort();
          return;
        }
        // If this write cannot be saved, the page keeps this plan, also one it was carrying over.
        step.chosen = plan;
        opening = { plan, saved: false, wrote: false };
        if (!isReadableDayPlan(plan) || !put(store, transaction, plan, key)) return;
        // Removed with the write that carries its plan over, so one never happens without the other.
        if (plan === earlier) store.delete(dayPlanKey(owner));
        keepNewestDays(store, owner, key, check.current);
        opening = { plan, saved: true, wrote: true };
      };
      return () => opening;
    });
  } catch {
    if (step.moved || !check.current()) return null;
    const plan = step.chosen && check.fits(step.chosen) ? step.chosen : startingPlan();
    return { plan, saved: !plan, wrote: false };
  }
}

/**
 * Makes this page's changes on the newest copy of the day's plan and saves
 * the result, in one transaction, so a change another tab saved meanwhile is
 * kept and none of this page's is lost or written over. Only the draft's own
 * day is read and written. The newest copy is used when it fits this
 * workspace, otherwise the day's plan from the one copy an earlier build kept,
 * when it fits, as an opening that could not save it left it, otherwise the
 * draft's own plan. That copy is removed only in the transaction that saves
 * its plan as the day's copy. Without changes it saves the plan it used
 * unless a copy of the day that fits is there. Null when the changes change
 * nothing and no saved copy fits, or when the page moved on before it could
 * save. When the database cannot be used, `saved` is false; the plan is then
 * made on the newest copy if it could be read, otherwise on the draft's own plan.
 */
export async function changeDayPlan(draft: DayPlanDraft, check: DayPlanCheck): Promise<DayPlanSaved | null> {
  const { dayKey, owner } = draft.base;
  const step: { moved: boolean; made: DayPlanSaved | null } = { moved: false, made: null };
  try {
    return await transact("readwrite", (store, transaction) => {
      const key = storedPlanKey(owner, dayKey);
      // An opening that could not save may have left the day's plan in the copy an earlier build kept: read it again here.
      const single = store.get(dayPlanKey(owner));
      const request = store.get(key);
      request.onsuccess = () => {
        const latest = parseDayPlan(storedText(request.result), dayKey, owner);
        const earlier = parseDayPlan(storedText(single.result), dayKey, owner);
        const admittedEarlier = earlier && check.fits(earlier) ? earlier : null;
        const base = latest && check.fits(latest) ? latest : admittedEarlier ?? draft.base;
        const next = replayChanges(base, draft.changes);
        if (!next && base === latest) {
          step.made = { plan: latest, saved: true, base, wrote: false };
          return;
        }
        const plan = next ?? (draft.changes.length && base !== admittedEarlier ? null : base);
        if (!plan) return;
        if (!check.current()) {
          step.moved = true;
          transaction.abort();
          return;
        }
        step.made = { plan, saved: false, base, wrote: false };
        if (!isReadableDayPlan(plan) || !put(store, transaction, plan, key)) return;
        // Removed with the write that carries its plan over, so one never happens without the other.
        if (base === admittedEarlier) store.delete(dayPlanKey(owner));
        step.made = { plan, saved: true, base, wrote: true };
      };
      return () => step.made;
    });
  } catch {
    if (step.moved || !check.current()) return null;
    if (step.made) return { ...step.made, saved: false, wrote: false };
    const plan = replayChanges(draft.base, draft.changes) ?? (draft.changes.length ? null : draft.base);
    return plan && { plan, saved: false, base: draft.base, wrote: false };
  }
}

/** The plan as a page holds it: opened yet or not, and any changes it could not save. */
export interface DayPlanView {
  /** False until this owner's plan for the day has been opened on this page. */
  ready: boolean;
  plan: DayPlanSnapshot | null;
  /**
   * This page's changes that could not be saved, and the plan they were first made on. They last only while the
   * page is open; trying again, or the next change, makes them again on the newest saved copy and saves them with it.
   */
  draft?: DayPlanDraft;
}

const OPENING: DayPlanView = { ready: false, plan: null };

let inFlight = 0;
const settledWaiters = new Set<() => void>();
function track<T>(work: Promise<T>): Promise<T> {
  inFlight += 1;
  return work.finally(() => {
    inFlight -= 1;
    if (inFlight) return;
    for (const done of [...settledWaiters]) done();
    settledWaiters.clear();
  });
}

/** For tests: resolves once no page has plan work queued or running. A save another tab announced may still be on its way. */
export function settleDayPlanWorkForTests(): Promise<void> {
  return inFlight ? new Promise(resolve => settledWaiters.add(resolve)) : Promise.resolve();
}

/**
 * Plan for today as one page holds it for one slot: one owner, workspace and
 * study day. It opens the day, makes this page's changes in the order they
 * were made, keeps changes it could not save, and shows other tabs' saves.
 * Its operations run one at a time, each from the outcome of the one before.
 */
export class DayPlanSession {
  private view: DayPlanView = OPENING;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly channel: BroadcastChannel | null = null;
  private closed = false;
  private opening = false;
  private fits: (plan: DayPlanSnapshot) => boolean = () => true;

  constructor(readonly owner: DayPlanOwner, readonly dayKey: string, readonly slot: string, private readonly isCurrent: () => boolean) {
    try {
      this.channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(DAY_PLAN_CHANNEL) : null;
    } catch {
      this.channel = null;
    }
    if (this.channel) this.channel.onmessage = (event: MessageEvent) => {
      if ((event.data as { key?: unknown } | null)?.key === storedPlanKey(owner, dayKey)) void this.run(() => this.refresh());
    };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly getView = (): DayPlanView => this.view;

  /** Whether a saved copy fits the page's workspace now: the record moves on as questions are answered. */
  follow(fits: (plan: DayPlanSnapshot) => boolean): void {
    this.fits = fits;
  }

  /** Opens the day, or opens it again with `start` when the plan held no longer fits the workspace. */
  open(start: DayPlanSnapshot | null, fits: (plan: DayPlanSnapshot) => boolean): void {
    this.fits = fits;
    if (this.opening) return;
    this.opening = true;
    void this.run(async () => {
      try {
        const opened = await openDayPlan(this.dayKey, this.owner, start, this.check());
        if (!opened) return;
        if (opened.wrote) this.announce();
        this.set(opened.plan && !opened.saved
          ? { ready: true, plan: opened.plan, draft: { base: opened.plan, changes: [] } }
          : { ready: true, plan: opened.plan });
      } finally {
        this.opening = false;
      }
    });
  }

  /** Makes a change, after any this page could not save yet, on the newest saved copy, and saves it. */
  change(edit: DayPlanEdit, fits: (plan: DayPlanSnapshot) => boolean): void {
    this.fits = fits;
    void this.run(async () => {
      const { plan, draft } = this.view;
      if (!plan) return;
      const changes = [...(draft?.changes ?? []), edit];
      const result = await changeDayPlan({ base: draft?.base ?? plan, changes }, this.check());
      if (result) this.keep(result, changes);
    });
  }

  /** Tries again to save the changes this page could not save. False when saving still did not work. */
  async retry(fits: (plan: DayPlanSnapshot) => boolean): Promise<boolean> {
    this.fits = fits;
    const saved = await this.run(async () => {
      const draft = this.view.draft;
      if (!draft) return true;
      const result = await changeDayPlan(draft, this.check());
      if (result) this.keep(result, draft.changes);
      return !result || result.saved;
    });
    return saved === true;
  }

  dispose(): void {
    this.closed = true;
    this.listeners.clear();
    this.channel?.close();
  }

  private check(): DayPlanCheck {
    return { fits: plan => this.fits(plan), current: () => !this.closed && this.isCurrent() };
  }

  /** Runs after everything asked for before it. Never rejects: an operation that fails leaves the plan as it was. */
  private run<T>(operation: () => Promise<T>): Promise<T | undefined> {
    const next = track(this.queue.then(() => this.closed ? undefined : operation()).catch(() => undefined));
    this.queue = next;
    return next;
  }

  private set(view: DayPlanView): void {
    if (this.closed) return;
    this.view = view;
    for (const listener of [...this.listeners]) listener();
  }

  private keep(result: DayPlanSaved, changes: readonly DayPlanEdit[]): void {
    if (result.wrote) this.announce();
    this.set(result.saved ? { ready: true, plan: result.plan } : { ready: true, plan: result.plan, draft: { base: result.base, changes } });
  }

  private announce(): void {
    try {
      this.channel?.postMessage({ key: storedPlanKey(this.owner, this.dayKey) });
    } catch {
      // Other tabs still make their next change on this copy; they only show it later.
    }
  }

  /**
   * Another tab saved: show its copy when it fits here, with this page's unsaved changes made on it. A copy that
   * does not fit, or none at all, never replaces this page's plan, and nothing is written in reply, so two tabs
   * never take turns replacing each other's plan.
   */
  private async refresh(): Promise<void> {
    let latest: DayPlanSnapshot | null;
    try {
      latest = await loadDayPlan(this.dayKey, this.owner);
    } catch {
      return;
    }
    if (!this.view.ready || !latest || !this.fits(latest)) return;
    const draft = this.view.draft;
    if (!draft) {
      this.set({ ready: true, plan: latest });
      return;
    }
    const plan = replayChanges(latest, draft.changes);
    this.set(plan ? { ready: true, plan, draft: { base: latest, changes: draft.changes } } : { ready: true, plan: latest });
  }
}
