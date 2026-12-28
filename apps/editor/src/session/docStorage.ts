/**
 * A document of a project, as this device stores it: every change is one record in a database of
 * the browser, written the moment it is made, and now and then the records are made into one.
 *
 * A write that fails is not the end of it. The browser refuses one when the device is full, and it
 * closes a database when its storage goes away. What this tab holds is then more than what is
 * stored, `kept` says so for as long as it is true, and the whole document is tried again and
 * again until it is there. A database that cannot be read is never taken for an empty one either:
 * `isRead` stays false until everything that was there has been applied, however late that is.
 *
 * The databases are laid out as y-indexeddb lays them out, which wrote them before this did.
 */
import * as Y from 'yjs';
import { makeRoom } from './roomHere';

/**
 * Whether everything in a document is stored. `saving` is a write that takes long enough to be worth
 * a word, and `failed` one that did not work out and is being tried again.
 */
export type Kept = 'saved' | 'saving' | 'failed';

const UPDATES = 'updates';
/** Kept in the layout for whoever opens the database with an older version. Nothing is stored in it. */
const CUSTOM = 'custom';
/** So many records are made into one. */
const COMPACT_AT = 500;
/** They are, once nothing has changed for this long. */
const COMPACT_AFTER_MS = 1000;
/** A write under way for longer than this is said. Most take a few milliseconds. */
const SLOW_MS = 1000;
/** One that has not come to an end by then counts as failed, until it does. A browser can stop answering. */
const STUCK_MS = 10_000;
/** What failed is tried again after this long, and after a longer while each time up to the most. */
const RETRY_MS = 2000;
const RETRY_MOST_MS = 15_000;
/** How long a database gets to answer before the project is shown without what is in it. */
const READ_MS = 4000;

type Listener = () => void;

const isNoRoom = (err: unknown): boolean =>
  (err as { name?: unknown } | null | undefined)?.name === 'QuotaExceededError';

export class DocStorage {
  /** Called when something new is in the database: this document's own changes, once they are there. */
  onStored: () => void = () => {};

  private db: IDBDatabase | null = null;
  private read = false;
  private closed = false;
  /** The last record that is in the document. Later ones were written by another tab. */
  private last = 0;
  private records = 0;
  /** Transactions that have not ended yet. */
  private writes = 0;
  /** One of them has been under way for a while. */
  private isLong = false;
  /** The database does not answer: it was opened or written to long ago, and nothing has come of that. */
  private isStuck = false;
  private failed = false;
  private noRoom = false;
  /** The document holds more than is stored, and is to be stored as a whole. */
  private behind = false;
  /** It is being stored as a whole right now. What is there until then can be nothing at all. */
  private catchingUp = false;
  /** The device is full, and something else on it is being given up for this. */
  private makingRoom = false;
  private wait = RETRY_MS;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private slow: ReturnType<typeof setTimeout> | null = null;
  private compact: ReturnType<typeof setTimeout> | null = null;
  private following = false;
  private looking = false;
  private lookAgain = false;
  private readonly listeners = new Set<Listener>();
  private readonly waiting: (() => void)[] = [];

  constructor(
    readonly name: string,
    private readonly doc: Y.Doc,
  ) {
    // A document that comes with something in it is a new project, or one that is kept after all.
    this.behind = doc.store.clients.size > 0;
    doc.on('update', this.changed);
    this.open();
  }

  /** Everything that was stored is in the document. */
  get isRead(): boolean {
    return this.read;
  }

  get kept(): Kept {
    if (this.failed || this.isStuck) return 'failed';
    return this.isLong || this.catchingUp || (this.behind && !this.read) ? 'saving' : 'saved';
  }

  /** With `failed`: there is no room left on this device, which the person can do something about. */
  get isFull(): boolean {
    return this.failed && this.noRoom;
  }

  /** Be told when `kept` or `isRead` changes. */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Wait until everything that was stored is in the document, but not for ever. Returns whether it is. */
  whenRead(timeoutMs = READ_MS): Promise<boolean> {
    if (this.read) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        stop();
        resolve(this.read);
      };
      const timer = setTimeout(done, timeoutMs);
      const stop = this.subscribe(() => {
        if (this.read) done();
      });
    });
  }

  /** Wait for the writes that are under way. Returns whether all of the document is stored. */
  settled(): Promise<boolean> {
    const isStored = (): boolean => this.read && !this.writes && !this.behind;
    const isDone = (): boolean => this.closed || this.kept === 'failed' || isStored();
    const answer = (): boolean => this.kept !== 'failed' && isStored();
    if (isDone()) return Promise.resolve(answer());
    return new Promise((resolve) => {
      const stop = this.subscribe(() => {
        if (!isDone()) return;
        stop();
        resolve(answer());
      });
    });
  }

  /**
   * Whether the document takes what other tabs write to the same database. A project that is shared
   * does not: it gets the same from its server, and what came from here would count as its own.
   */
  follow(on: boolean): void {
    if (on === this.following) return;
    this.following = on;
    this.readNew();
  }

  /**
   * Another tab may have written to the database: take what is new in it into the document. With
   * `anyway` also when it does not follow the others: the change was made to what is stored, and
   * whoever has the project open is the one to bring it to everybody else.
   */
  readNew(anyway = false): void {
    if (!(this.following || anyway) || !this.read || this.closed || !this.db) return;
    if (this.looking) {
      this.lookAgain = true;
      return;
    }
    this.looking = true;
    this.fetch(this.db, () => {
      this.looking = false;
      if (!this.lookAgain) return;
      this.lookAgain = false;
      this.readNew(true);
    });
  }

  /**
   * Nobody changes the document any more. Wait until what was changed is stored, which has not even
   * begun where the database is still being opened. Returns whether it is.
   */
  finish(): Promise<boolean> {
    return this.behind || this.writes ? this.settled() : Promise.resolve(true);
  }

  /** Write no more. Resolves once what is under way has ended. Nothing is deleted. */
  close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.doc.off('update', this.changed);
      for (const timer of [this.retry, this.slow, this.compact]) if (timer) clearTimeout(timer);
      // The browser lets the transactions that have begun come to their end first.
      this.db?.close();
      this.db = null;
      this.tell();
      this.listeners.clear();
    }
    return this.writes ? new Promise((resolve) => this.waiting.push(resolve)) : Promise.resolve();
  }

  // ─────────────────────────────────────────────────────────────── opening ──

  private open(): void {
    let request: IDBOpenDBRequest;
    this.watch(READ_MS);
    try {
      request = indexedDB.open(this.name);
    } catch (err) {
      this.fail(err);
      return;
    }
    request.onupgradeneeded = () => {
      const { result: db } = request;
      if (!db.objectStoreNames.contains(UPDATES)) db.createObjectStore(UPDATES, { autoIncrement: true });
      if (!db.objectStoreNames.contains(CUSTOM)) db.createObjectStore(CUSTOM);
    };
    request.onerror = () => this.fail(request.error);
    request.onsuccess = () => {
      const { result: db } = request;
      if (this.closed) {
        db.close();
        return;
      }
      // Somebody deletes the database. Holding on to it would keep them waiting for ever. When it
      // was not meant for this document, the next attempt makes it anew.
      db.onversionchange = () => {
        db.close();
        this.gone(db);
      };
      db.onclose = () => this.gone(db);
      this.db = db;
      if (this.read) this.storeWhole();
      else this.fetch(db, () => {});
    };
  }

  /** The database was closed under this document, by another tab or by the browser. */
  private gone(db: IDBDatabase): void {
    if (this.db !== db) return;
    this.db = null;
    this.fail(null);
  }

  /** Apply the records that are not in the document yet. */
  private fetch(db: IDBDatabase, done: () => void): void {
    try {
      const tx = db.transaction(UPDATES, 'readonly');
      const store = tx.objectStore(UPDATES);
      const later = IDBKeyRange.lowerBound(this.last, true);
      const updates: IDBRequest<Uint8Array[]> = store.getAll(later);
      const keys: IDBRequest<IDBValidKey[]> = store.getAllKeys(later);
      tx.oncomplete = () => {
        if (this.closed) return;
        this.take(updates.result, keys.result);
        done();
      };
      tx.onabort = () => {
        done();
        if (!this.read) this.fail(tx.error);
      };
    } catch (err) {
      done();
      if (!this.read) this.fail(err);
    }
  }

  private take(updates: Uint8Array[], keys: IDBValidKey[]): void {
    let lost = 0;
    Y.transact(
      this.doc,
      () => {
        for (const update of updates) {
          try {
            Y.applyUpdate(this.doc, update, this);
          } catch (err) {
            lost++;
            console.warn('[storage] a record of the project cannot be read', this.name, err);
          }
        }
      },
      this,
      false,
    );
    if (lost && lost === updates.length) {
      this.fail(null);
      return;
    }
    if (keys.length) this.last = keys[keys.length - 1] as number;
    this.records += keys.length;
    if (this.read) return;
    this.read = true;
    // Where there is something to store, having failed is not over before that is there.
    this.failed = this.behind && this.kept === 'failed';
    this.wait = RETRY_MS;
    this.answered();
    if (this.behind) this.storeWhole();
    this.tell();
    this.readNew();
  }

  // ─────────────────────────────────────────────────────────────── writing ──

  private readonly changed = (update: Uint8Array, origin: unknown): void => {
    if (origin === this) return;
    // Until the database has been read, and while it does not take anything, the whole document is
    // what there is to store.
    if (!this.read || this.failed || this.makingRoom || !this.db) {
      if (this.behind) return;
      this.behind = true;
      this.tell();
      return;
    }
    this.write((store) => {
      const added = store.add(update);
      added.onsuccess = () => {
        // With another tab's records in between, all of them are still to be read.
        if (added.result === this.last + 1) this.last++;
        if (++this.records >= COMPACT_AT) this.compactSoon();
      };
    });
  };

  private compactSoon(): void {
    if (this.closed) return;
    if (this.compact) clearTimeout(this.compact);
    this.compact = setTimeout(() => {
      this.compact = null;
      if (this.failed) return;
      // It takes room for a moment to have less in the end. Without it everything is still stored,
      // one change after the other, and that is tried again when there are as many more.
      this.storeWhole(() => (this.records = 0));
    }, COMPACT_AFTER_MS);
  }

  /**
   * Store the document as one record in place of all there are. What another tab has written
   * meanwhile goes into that record too. `instead` is what to do where it makes no difference to
   * what is stored when this fails.
   */
  private storeWhole(instead?: () => void): void {
    if (!instead) {
      this.behind = false;
      this.catchingUp = true;
    }
    this.write(
      (store) => {
        const later = IDBKeyRange.lowerBound(this.last, true);
        const updates: IDBRequest<Uint8Array[]> = store.getAll(later);
        const keys: IDBRequest<IDBValidKey[]> = store.getAllKeys(later);
        keys.onsuccess = () => {
          const own = Y.encodeStateAsUpdate(this.doc);
          const others = updates.result;
          const added = store.add(others.length ? Y.mergeUpdates([own, ...others]) : own);
          added.onsuccess = () => {
            const key = added.result as number;
            store.delete(IDBKeyRange.upperBound(key, true));
            this.records = 1;
            if (!others.length) this.last = key;
          };
        };
      },
      () => {
        this.failed = this.catchingUp = false;
        this.wait = RETRY_MS;
        // Changed again since it was written, or written to by another tab.
        if (this.behind) this.storeWhole();
        this.readNew();
      },
      instead,
    );
  }

  /** Run `fn` in a transaction, and `done` once what it wrote is there or `undone` when it is not. */
  private write(
    fn: (store: IDBObjectStore) => void,
    done: () => void = () => {},
    undone: (err: unknown) => void = (err) => this.fail(err),
  ): void {
    let tx: IDBTransaction;
    try {
      if (!this.db) throw new Error('The database is closed.');
      tx = this.db.transaction(UPDATES, 'readwrite');
      fn(tx.objectStore(UPDATES));
    } catch (err) {
      undone(err);
      return;
    }
    this.begin();
    tx.oncomplete = () => {
      this.end();
      if (!this.closed) done();
      this.tell();
      this.onStored();
    };
    tx.onabort = () => {
      this.end();
      undone(tx.error);
      this.tell();
    };
  }

  private begin(): void {
    if (!this.writes++) this.watch(SLOW_MS);
  }

  private end(): void {
    if (!--this.writes) {
      this.answered();
      for (const resolve of this.waiting.splice(0)) resolve();
      return;
    }
    // One that takes long is what counts, and not many short ones after one another. What waited
    // behind one that did is not there yet.
    this.isLong ||= this.isStuck;
    this.isStuck = false;
    if (!this.closed) this.watch(this.isLong ? STUCK_MS : SLOW_MS);
  }

  /** Say so when what is under way now is still under way after a while, and when it is after long. */
  private watch(ms: number): void {
    if (this.slow) clearTimeout(this.slow);
    this.slow = setTimeout(() => {
      this.slow = null;
      if (this.writes && !this.isLong) {
        this.isLong = true;
        this.watch(STUCK_MS - SLOW_MS);
      } else this.isStuck = true;
      this.tell();
    }, ms);
  }

  /** The database has done what it was asked for: whatever comes next has all the time again. */
  private answered(): void {
    this.isLong = this.isStuck = false;
    if (this.slow) clearTimeout(this.slow);
    this.slow = null;
  }

  private fail(err: unknown): void {
    if (this.closed) return;
    // What is in the bin goes before anything that is done now is left out.
    if (isNoRoom(err) && !this.makingRoom) {
      this.makingRoom = true;
      if (this.read) this.behind = true;
      this.catchingUp = true;
      this.tell();
      void makeRoom().then((made) => {
        this.makingRoom = false;
        if (this.closed) return;
        if (made) this.again();
        else this.refused(err);
      });
      return;
    }
    if (!this.makingRoom) this.refused(err);
  }

  /** Take up again what did not work out. */
  private again(): void {
    if (!this.db) this.open();
    else if (this.read) this.storeWhole();
    else this.fetch(this.db, () => {});
  }

  private refused(err: unknown): void {
    if (!this.failed) console.warn('[storage] the project could not be stored', this.name, err);
    this.failed = true;
    this.catchingUp = false;
    this.noRoom = isNoRoom(err);
    // What was read of it is there. What came since may not be.
    if (this.read) this.behind = true;
    if (!this.writes) this.answered();
    this.tell();
    if (this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.again();
    }, this.wait);
    this.wait = Math.min(RETRY_MOST_MS, this.wait * 1.6);
  }

  private tell(): void {
    for (const fn of Array.from(this.listeners)) fn();
  }
}
