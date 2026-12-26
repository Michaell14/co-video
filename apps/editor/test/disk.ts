/**
 * The databases of a browser, as far as the editor uses them: enough of IndexedDB for a store with
 * keys that count up. What a device does when it is full, broken or slow can be asked for, which
 * no real browser does on request.
 */
import { vi } from 'vitest';

type Records = Map<number, Uint8Array>;

class FakeRange {
  constructor(
    readonly from: number,
    readonly to: number,
  ) {}
  static lowerBound = (key: number, open = false): FakeRange => new FakeRange(open ? key + 1 : key, Infinity);
  static upperBound = (key: number, open = false): FakeRange =>
    new FakeRange(-Infinity, open ? key - 1 : key);
  has = (key: number): boolean => key >= this.from && key <= this.to;
}

interface FakeRequest {
  result?: unknown;
  error?: unknown;
  onsuccess?: () => void;
  onerror?: () => void;
  onupgradeneeded?: () => void;
}

class FakeTransaction {
  error: unknown = null;
  oncomplete?: () => void;
  onabort?: () => void;
  private readonly asked: (() => void)[] = [];
  private readonly after: Map<number, Uint8Array | null> = new Map();

  constructor(
    private readonly disk: FakeDisk,
    private readonly name: string,
  ) {
    void this.run();
  }

  objectStore = () => ({
    add: (value: Uint8Array) => this.ask(() => this.put(value)),
    delete: (range: FakeRange) =>
      this.ask(() => {
        for (const key of this.now().keys()) if (range.has(key)) this.after.set(key, null);
      }),
    getAll: (range?: FakeRange) => this.ask(() => this.inRange(range).map(([, value]) => value)),
    getAllKeys: (range?: FakeRange) => this.ask(() => this.inRange(range).map(([key]) => key)),
  });

  private put(value: Uint8Array): number {
    const key = (this.disk.keys.get(this.name) ?? 0) + 1;
    this.disk.keys.set(this.name, key);
    this.after.set(key, value);
    return key;
  }

  private now(): Records {
    const all = new Map(this.disk.records(this.name));
    for (const [key, value] of this.after)
      if (value) all.set(key, value);
      else all.delete(key);
    return all;
  }

  private inRange(range?: FakeRange): [number, Uint8Array][] {
    return [...this.now()].filter(([key]) => !range || range.has(key)).sort(([a], [b]) => a - b);
  }

  private ask(fn: () => unknown): FakeRequest {
    const request: FakeRequest = {};
    this.asked.push(() => {
      request.result = fn();
      request.onsuccess?.();
    });
    return request;
  }

  private async run(): Promise<void> {
    await Promise.resolve();
    await this.disk.quick;
    for (let next = this.asked.shift(); next; next = this.asked.shift()) {
      next();
      await Promise.resolve();
    }
    const grows = [...this.after.values()].some((value) => value !== null);
    if (grows && this.disk.full) {
      this.error = new DOMException('No room.', 'QuotaExceededError');
      this.onabort?.();
      return;
    }
    const kept = this.now();
    if (this.after.size) this.disk.databases.set(this.name, kept);
    this.oncomplete?.();
  }
}

export class FakeDatabase {
  onversionchange?: () => void;
  onclose?: () => void;
  closed = false;
  readonly objectStoreNames = { contains: () => false };

  constructor(
    private readonly disk: FakeDisk,
    readonly name: string,
  ) {}

  createObjectStore = (): void => {};
  transaction = (): FakeTransaction => {
    if (this.closed) throw new DOMException('The database is closed.', 'InvalidStateError');
    return new FakeTransaction(this.disk, this.name);
  };
  close = (): void => {
    this.closed = true;
    this.disk.open.delete(this);
  };
}

export class FakeDisk {
  /** What is stored, by the name of the database and the key of the record. */
  readonly databases = new Map<string, Records>();
  /** The last key each database has given out: it counts on when records go. */
  readonly keys = new Map<string, number>();
  readonly open = new Set<FakeDatabase>();
  /** The names of the databases that were deleted, in order. */
  readonly deleted: string[] = [];
  /** Nothing more can be written. */
  full = false;
  /** Databases do not open: they say why. */
  broken = false;
  /** Databases do not answer before this has come to pass. */
  quick: Promise<void> = Promise.resolve();

  records(name: string): Records {
    return this.databases.get(name) ?? new Map();
  }

  /** What a database holds, in the order it was written. */
  updates(name: string): Uint8Array[] {
    return [...this.records(name)].sort(([a], [b]) => a - b).map(([, value]) => value);
  }

  set(name: string, updates: Uint8Array[]): void {
    this.databases.set(name, new Map(updates.map((update, i) => [i + 1, update])));
    this.keys.set(name, updates.length);
  }

  clear(): void {
    this.databases.clear();
    this.keys.clear();
    this.open.clear();
    this.deleted.length = 0;
    this.full = false;
    this.broken = false;
    this.quick = Promise.resolve();
  }

  /** The browser closes every database under whoever has it open, as when its storage goes. */
  closeAll(): void {
    for (const db of [...this.open]) {
      db.close();
      db.onclose?.();
    }
  }

  /** What stands for `indexedDB` and `IDBKeyRange`. */
  install(): void {
    vi.stubGlobal('IDBKeyRange', FakeRange);
    vi.stubGlobal('indexedDB', {
      open: (name: string) => {
        const request: FakeRequest = {};
        void Promise.resolve()
          .then(() => this.quick)
          .then(() => {
            if (this.broken) {
              request.error = new DOMException('Internal error.', 'UnknownError');
              request.onerror?.();
              return;
            }
            const db = new FakeDatabase(this, name);
            this.open.add(db);
            request.result = db;
            if (!this.databases.has(name)) {
              this.databases.set(name, new Map());
              request.onupgradeneeded?.();
            }
            request.onsuccess?.();
          });
        return request;
      },
      deleteDatabase: (name: string) => {
        const request: FakeRequest = {};
        void Promise.resolve()
          .then(() => this.quick)
          .then(() => {
            for (const db of [...this.open]) if (db.name === name) db.onversionchange?.();
            this.databases.delete(name);
            this.keys.delete(name);
            this.deleted.push(name);
            request.onsuccess?.();
          });
        return request;
      },
    });
  }
}
