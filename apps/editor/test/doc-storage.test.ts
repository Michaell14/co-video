/** Whether what is done to a project is on this device, and what happens when it is not. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { DocStorage, type Kept } from '../src/session/docStorage';
import { FakeDisk } from './disk';

const disk = new FakeDisk();
const NAME = 'tandem:p:project';

const say = (doc: Y.Doc, word: string): void => void doc.getMap('words').set(word, true);
const saidIn = (doc: Y.Doc): string[] => Array.from(doc.getMap('words').keys()).sort();
/** What somebody who opened the database now would find in it. */
function stored(name = NAME): string[] {
  const doc = new Y.Doc();
  for (const update of disk.updates(name)) Y.applyUpdate(doc, update);
  return saidIn(doc);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  disk.clear();
  disk.install();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tick = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

/** A document with its storage, read. */
async function open(doc = new Y.Doc()): Promise<{ doc: Y.Doc; storage: DocStorage; told: Kept[] }> {
  const storage = new DocStorage(NAME, doc);
  const told: Kept[] = [];
  storage.subscribe(() => {
    if (told.at(-1) !== storage.kept) told.push(storage.kept);
  });
  await tick();
  return { doc, storage, told };
}

describe('a document that is stored', () => {
  it('is there for whoever opens it next, change by change', async () => {
    const { doc, storage, told } = await open();
    expect(storage.isRead).toBe(true);
    say(doc, 'one');
    say(doc, 'two');
    await tick();
    expect(disk.updates(NAME)).toHaveLength(2);
    const next = await open();
    expect(saidIn(next.doc)).toEqual(['one', 'two']);
    // Reading is no change, and a write that takes no time is nothing to speak of.
    expect(disk.updates(NAME)).toHaveLength(2);
    expect(told).toEqual(['saved']);
  });

  it('is stored whole when it came with something in it', async () => {
    const doc = new Y.Doc();
    say(doc, 'new');
    const { storage } = await open(doc);
    expect(await storage.settled()).toBe(true);
    expect(stored()).toEqual(['new']);
  });

  it('that came with something in it is not said to be stored while none of it is', async () => {
    const doc = new Y.Doc();
    say(doc, 'kept after all');
    const storage = new DocStorage(NAME, doc);
    const told: [Kept, string[]][] = [];
    // Once it is open the device takes its time, though not so long that it is slow.
    let answer = (): void => {};
    storage.subscribe(() => {
      told.push([storage.kept, stored()]);
      if (told.length === 1) disk.quick = new Promise((resolve) => (answer = resolve));
    });
    await tick(900);
    expect(storage.isRead).toBe(true);
    expect([storage.kept, stored()]).toEqual(['saving', []]);
    answer();
    await tick();
    expect([storage.kept, stored()]).toEqual(['saved', ['kept after all']]);
    expect(told.filter(([kept, there]) => kept === 'saved' && !there.length)).toEqual([]);
  });

  it('is made into one record now and then, with what another tab has written in it', async () => {
    const { doc, storage } = await open();
    const other = await open();
    for (let i = 0; i < 499; i++) doc.getMap('n').set('n', i);
    await tick();
    say(other.doc, 'theirs');
    await tick();
    say(doc, 'mine');
    say(doc, 'too');
    await tick(1500);
    expect(disk.updates(NAME)).toHaveLength(1);
    expect(stored()).toEqual(['mine', 'theirs', 'too']);
    // It was not asked to follow the other tab.
    expect(saidIn(doc)).toEqual(['mine', 'too']);
    expect(storage.kept).toBe('saved');
  });

  it('goes on record by record when there is no room to make one of them, and says nothing of it', async () => {
    const { doc, told } = await open();
    for (let i = 0; i < 501; i++) doc.getMap('n').set('n', i);
    await tick();
    disk.full = true;
    await tick(1500);
    disk.full = false;
    expect(disk.updates(NAME)).toHaveLength(501);
    say(doc, 'after');
    await tick(5000);
    expect(stored()).toEqual(['after']);
    expect(told).toEqual(['saved']);
  });
});

describe('a device that is full', () => {
  it('is said to have not saved it, until the whole document is there', async () => {
    const { doc, storage, told } = await open();
    say(doc, 'before');
    await tick();
    disk.full = true;
    say(doc, 'lost');
    await tick();
    expect(storage.kept).toBe('failed');
    expect(storage.isFull).toBe(true);
    say(doc, 'as well');
    await tick(60_000);
    expect(stored()).toEqual(['before']);
    expect(storage.kept).toBe('failed');
    expect(await storage.settled()).toBe(false);

    disk.full = false;
    await tick(16_000);
    expect(stored()).toEqual(['as well', 'before', 'lost']);
    expect(storage.kept).toBe('saved');
    // For a moment it looks for something that can be given up for it.
    expect(told).toEqual(['saved', 'saving', 'failed', 'saved']);
    say(doc, 'after');
    await tick();
    expect(stored()).toEqual(['after', 'as well', 'before', 'lost']);
  });

  it('gets what is changed while it is being tried again', async () => {
    const { doc, storage } = await open();
    disk.full = true;
    say(doc, 'one');
    await tick();
    disk.full = false;
    let answer = (): void => {};
    disk.quick = new Promise((resolve) => (answer = resolve));
    await tick(2000);
    say(doc, 'two');
    expect(storage.kept).toBe('failed');
    answer();
    await tick();
    expect(stored()).toEqual(['one', 'two']);
    expect(storage.kept).toBe('saved');
  });
});

describe('a database that goes away', () => {
  it('is opened again, and has everything afterwards', async () => {
    const { doc, storage, told } = await open();
    say(doc, 'one');
    await tick();
    disk.closeAll();
    disk.databases.clear();
    say(doc, 'two');
    expect(storage.kept).toBe('failed');
    expect(storage.isFull).toBe(false);
    await tick(2000);
    expect(stored()).toEqual(['one', 'two']);
    expect(told).toEqual(['saved', 'failed', 'saved']);
  });

  it('does not come back once the document is closed', async () => {
    const { storage } = await open();
    indexedDB.deleteDatabase(NAME);
    await tick();
    expect(storage.kept).toBe('failed');
    await storage.close();
    await tick(60_000);
    expect(disk.databases.has(NAME)).toBe(false);
  });
});

describe('a slow device', () => {
  it('is said to be saving after a second, and to have saved when it has', async () => {
    const { doc, storage, told } = await open();
    let answer = (): void => {};
    disk.quick = new Promise((resolve) => (answer = resolve));
    say(doc, 'one');
    await tick(900);
    expect(storage.kept).toBe('saved');
    await tick(200);
    expect(storage.kept).toBe('saving');
    const settled = storage.settled();
    const closed = storage.close();
    answer();
    await tick();
    await closed;
    await settled;
    expect(stored()).toEqual(['one']);
    expect(told).toEqual(['saved', 'saving']);
  });

  it('that never answers has not stored it, until it does after all', async () => {
    const { doc, storage, told } = await open();
    let answer = (): void => {};
    disk.quick = new Promise((resolve) => (answer = resolve));
    say(doc, 'one');
    const settled = storage.settled();
    await tick(9000);
    expect(storage.kept).toBe('saving');
    await tick(1000);
    expect([storage.kept, storage.isFull]).toEqual(['failed', false]);
    // Whoever waits for it is told, and does not wait for ever.
    expect(await settled).toBe(false);
    expect(await storage.settled()).toBe(false);
    say(doc, 'two');
    answer();
    await tick();
    expect(storage.kept).toBe('saved');
    expect(await storage.settled()).toBe(true);
    expect(stored()).toEqual(['one', 'two']);
    // The first of the two came late, and the second may as well.
    expect(told).toEqual(['saved', 'saving', 'failed', 'saving', 'saved']);
  });

  it('with one write after another that takes long has not stored the later ones', async () => {
    const { doc, storage } = await open();
    const answers: (() => void)[] = [];
    for (const word of ['one', 'two']) {
      disk.quick = new Promise((resolve) => answers.push(resolve));
      say(doc, word);
      // The write has begun, and waits for its own answer.
      await Promise.resolve();
      await Promise.resolve();
    }
    await tick(10_000);
    expect(storage.kept).toBe('failed');
    answers[0]();
    await tick();
    expect(stored()).toEqual(['one']);
    expect(storage.kept).toBe('saving');
    await tick(10_000);
    expect(storage.kept).toBe('failed');
    answers[1]();
    await tick();
    expect([storage.kept, stored()]).toEqual(['saved', ['one', 'two']]);
  });
});

describe('a database that is not read', () => {
  it('is not taken for an empty one, and what it holds comes late', async () => {
    disk.set(NAME, [Y.encodeStateAsUpdate((await open()).doc)]);
    const before = new Y.Doc();
    say(before, 'here all along');
    disk.set(NAME, [Y.encodeStateAsUpdate(before)]);
    let answer = (): void => {};
    disk.quick = new Promise((resolve) => (answer = resolve));
    const doc = new Y.Doc();
    const storage = new DocStorage(NAME, doc);
    const inTime = storage.whenRead(4000);
    await tick(4000);
    expect(await inTime).toBe(false);
    expect(storage.isRead).toBe(false);
    // Changed before the answer came: nothing of either is lost.
    say(doc, 'meanwhile');
    answer();
    await tick();
    expect(storage.isRead).toBe(true);
    expect(await storage.whenRead()).toBe(true);
    expect(saidIn(doc)).toEqual(['here all along', 'meanwhile']);
    expect(stored()).toEqual(['here all along', 'meanwhile']);
  });

  it('says that what is done meanwhile is not stored', async () => {
    let answer = (): void => {};
    disk.quick = new Promise((resolve) => (answer = resolve));
    const { doc, storage, told } = await open();
    expect(storage.kept).toBe('saved');
    say(doc, 'meanwhile');
    expect(told).toEqual(['saving']);
    await tick(4000);
    expect(told).toEqual(['saving', 'failed']);
    answer();
    await tick();
    expect(told).toEqual(['saving', 'failed', 'saved']);
    expect(stored()).toEqual(['meanwhile']);
  });

  it('is not taken for an empty one either when none of its records can be read', async () => {
    const before = new Y.Doc();
    say(before, 'here');
    const good = Y.encodeStateAsUpdate(before);
    disk.set(NAME, [new Uint8Array([255, 255, 255])]);
    const { storage } = await open();
    expect([storage.isRead, storage.kept]).toEqual([false, 'failed']);
    // One that is damaged among others costs only itself.
    disk.set(NAME, [good, new Uint8Array([255, 255, 255])]);
    const next = await open();
    expect([next.storage.isRead, saidIn(next.doc)]).toEqual([true, ['here']]);
  });

  it('is tried again when it did not open', async () => {
    const before = new Y.Doc();
    say(before, 'here all along');
    disk.set(NAME, [Y.encodeStateAsUpdate(before)]);
    disk.broken = true;
    const { doc, storage } = await open();
    expect([storage.isRead, storage.kept]).toEqual([false, 'failed']);
    disk.broken = false;
    await tick(2000);
    expect([storage.isRead, storage.kept]).toEqual([true, 'saved']);
    expect(saidIn(doc)).toEqual(['here all along']);
  });

  it('says so where the browser has no databases at all', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const { storage } = await open();
    expect([storage.isRead, storage.kept]).toEqual([false, 'failed']);
    void storage.close();
  });
});

describe('a document that is left', () => {
  it('gets its last changes stored, also those from before the database was open', async () => {
    let answer = (): void => {};
    disk.quick = new Promise((resolve) => (answer = resolve));
    const { doc, storage } = await open();
    say(doc, 'at the last moment');
    const finished = vi.fn();
    void storage.finish().then(finished);
    doc.destroy();
    await tick(1000);
    expect(finished).not.toHaveBeenCalled();
    answer();
    await tick();
    expect(finished).toHaveBeenCalledWith(true);
    await storage.close();
    expect(stored()).toEqual(['at the last moment']);
  });

  it('says when that comes to nothing, and waits for nothing when there is nothing to store', async () => {
    disk.quick = new Promise(() => {});
    const { doc, storage } = await open();
    expect(await storage.finish()).toBe(true);
    say(doc, 'lost');
    const finished = vi.fn();
    void storage.finish().then(finished);
    await tick(4000);
    expect(finished).toHaveBeenCalledWith(false);
  });
});

describe('two tabs with the same document', () => {
  it('take over from each other what is stored, and store it once', async () => {
    const a = await open();
    const b = await open();
    for (const [one, other] of [
      [a, b],
      [b, a],
    ]) {
      one.storage.follow(true);
      one.storage.onStored = () => other.storage.readNew();
    }
    say(a.doc, 'from a');
    await tick();
    say(b.doc, 'from b');
    say(b.doc, 'and b');
    await tick();
    expect(saidIn(a.doc)).toEqual(['and b', 'from a', 'from b']);
    expect(saidIn(b.doc)).toEqual(['and b', 'from a', 'from b']);
    expect(disk.updates(NAME)).toHaveLength(3);
    // One that had not listened for a while catches up with all of it at once.
    b.storage.follow(false);
    say(a.doc, 'later');
    say(a.doc, 'still later');
    await tick();
    expect(saidIn(b.doc)).toEqual(['and b', 'from a', 'from b']);
    b.storage.follow(true);
    await tick();
    expect(saidIn(b.doc)).toEqual(saidIn(a.doc));
    expect(disk.updates(NAME)).toHaveLength(5);
  });

  it('miss nothing when one of them makes one record of all', async () => {
    const a = await open();
    const b = await open();
    b.storage.follow(true);
    a.storage.onStored = () => b.storage.readNew();
    for (let i = 0; i < 501; i++) a.doc.getMap('n').set('n', i);
    say(a.doc, 'last');
    await tick(1500);
    expect(disk.updates(NAME)).toHaveLength(1);
    expect(saidIn(b.doc)).toEqual(['last']);
    say(b.doc, 'b');
    await tick();
    expect(stored()).toEqual(['b', 'last']);
  });
});
