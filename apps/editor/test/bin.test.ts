/** The bin: what becomes of a project that was deleted and is only on this device. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { binFate, daysLeft, givenUpFor } from '../src/session/bin';
import { FakeDisk } from './disk';
import { BadDisk, Folder, Loose } from './folders';
import { FakeLocks } from './locks';
import { standInPage, type FakePage } from './strangers';

const said: string[] = [];
vi.mock('../src/ui/core', () => ({ toast: (text: string) => said.push(text) }));

const DAY = 24 * 60 * 60_000;
const LIST = 'tandem.projects.v1';
const disk = new FakeDisk();
let page: FakePage;
let root: Folder;

/** A document with one word in it. */
function saying(word: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getMap('words').set(word, true);
  return Y.encodeStateAsUpdate(doc);
}
function words(id: string): string[] {
  const doc = new Y.Doc();
  for (const update of disk.updates(`tandem:${id}:project`)) Y.applyUpdate(doc, update);
  return Array.from(doc.getMap('words').keys()).sort();
}

/** A tab that has just been opened. */
async function load() {
  vi.resetModules();
  page = standInPage('https://editor.example/', true);
  root = new Folder();
  const locks = new FakeLocks();
  vi.stubGlobal('navigator', {
    locks,
    storage: { getDirectory: async () => root, estimate: async () => ({}) },
  });
  disk.install();
  const { registry } = await import('../src/session/registry');
  const { holdOpen, moves } = await import('../src/session/moves');
  const { deletions } = await import('../src/session/deletions');
  const { makeRoom } = await import('../src/session/roomHere');
  const { MediaStore } = await import('../src/session/mediaStore');
  const { marksToStore } = await import('../src/state/marks');
  const projects = await import('../src/session/projects');
  /** A project that is only here, with a document and a file of so many bytes. */
  const put = async (id: string, size = 10): Promise<void> => {
    registry.upsert({ id, name: id.toUpperCase() });
    disk.set(`tandem:${id}:project`, [saying(id)]);
    disk.set(`tandem:${id}:review`, [saying('comment')]);
    const dir = await (await root.getDirectoryHandle('tandem')).getDirectoryHandle(id);
    dir.files.set('film', new Loose(['x'.repeat(size)], 'film'));
  };
  /** Whether everything of a project is still on the device, or nothing. */
  const isWhole = async (id: string): Promise<boolean> => {
    const here = [
      disk.databases.has(`tandem:${id}:project`),
      disk.databases.has(`tandem:${id}:review`),
      (await root.getDirectoryHandle('tandem')).folders.has(id),
    ];
    expect(new Set(here).size, `${id} is there in part`).toBe(1);
    return here[0];
  };
  /** As if it had been deleted so many days ago. */
  const age = (id: string, days: number): void => {
    const all = JSON.parse(page.storage.getItem(LIST)!);
    for (const p of all) if (p.id === id) p.binnedAt = p.updatedAt = Date.now() - days * DAY;
    page.otherTab(LIST, JSON.stringify(all));
  };
  return {
    ...projects,
    registry,
    moves,
    holdOpen,
    deletions,
    makeRoom,
    MediaStore,
    marksToStore,
    put,
    isWhole,
    age,
  };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const ids = (list: { id: string }[]): string[] => list.map(({ id }) => id).sort();

afterEach(() => {
  disk.clear();
  said.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('how long a project stays in the bin', () => {
  const now = 1000 * DAY;
  const binned = (days: number, more = {}) => ({ binnedAt: now - days * DAY, updatedAt: 0, ...more });

  it('is thirty days, and one more from when that is first seen', () => {
    expect(binFate(binned(29.9), now)).toBe('stays');
    expect(binFate(binned(30), now)).toBe('due');
    expect(binFate(binned(400), now)).toBe('due');
    expect(binFate(binned(400, { dueAt: now - DAY / 2 }), now)).toBe('due');
    expect(binFate(binned(400, { dueAt: now - DAY }), now)).toBe('goes');
    // Seen by a clock that was a year ahead.
    expect(binFate(binned(5, { dueAt: now + 365 * DAY }), now)).toBe('stays');
    expect(binFate(binned(31, { dueAt: now + 365 * DAY }), now)).toBe('due');
  });

  it('is not shortened by a clock that was wrong when it was deleted', () => {
    expect(binFate({ binnedAt: 0, updatedAt: now - DAY, dueAt: now - DAY }, now)).toBe('stays');
  });

  it('is told in days that are left', () => {
    expect(daysLeft(binned(0), now)).toBe(30);
    expect(daysLeft(binned(0.5), now)).toBe(30);
    expect(daysLeft(binned(28.5), now)).toBe(2);
    expect(daysLeft(binned(35), now)).toBe(1);
    expect(daysLeft(binned(-5), now)).toBe(30);
  });
});

describe('what is given up when the device is full', () => {
  const all = [
    { id: 'new', at: 3, size: 50 },
    { id: 'old', at: 1, size: 10 },
    { id: 'mid', at: 2, size: 20 },
  ];

  it('is what was deleted first, and no more than it takes', () => {
    expect(givenUpFor(all, 0)).toEqual(['old']);
    expect(givenUpFor(all, 10)).toEqual(['old']);
    expect(givenUpFor(all, 11)).toEqual(['old', 'mid']);
    expect(givenUpFor(all, 80)).toEqual(['old', 'mid', 'new']);
  });

  it('is nothing where all of it would not be enough', () => {
    expect(givenUpFor(all, 81)).toEqual([]);
    expect(givenUpFor([], 0)).toEqual([]);
  });
});

describe('a project in the bin', () => {
  it('is on no list, and everything of it is where it was', async () => {
    const { registry, put, isWhole, bringBack, sweepLeftovers, marksToStore } = await load();
    await put('a');
    await put('b');
    page.storage.setItem('tandem.marks.v1', marksToStore(null, 'a', { line: { in: 3, out: 9 } } as never));
    const marks = page.storage.getItem('tandem.marks.v1');
    expect(marks).toContain('"a"');
    const before = registry.get('a')!;
    registry.putIntoBin('a');
    expect(ids(registry.list())).toEqual(['b']);
    expect(ids(registry.snapshot())).toEqual(['b']);
    expect(ids(registry.bin())).toEqual(['a']);
    expect(registry.get('a')).toBeUndefined();
    expect(registry.has('a')).toBe(true);
    // A screen that looks twice sees the same.
    expect(registry.snapshot()).toBe(registry.snapshot());
    expect(registry.bin()).toBe(registry.bin());

    await sweepLeftovers();
    expect(await isWhole('a')).toBe(true);
    expect(await bringBack('a')).toBe(true);
    expect(registry.get('a')).toEqual(before);
    expect(registry.bin()).toEqual([]);
    expect(await isWhole('a')).toBe(true);
    expect(page.storage.getItem('tandem.marks.v1')).toBe(marks);
  });

  it('keeps the link the server refused, and has it again when it is back', async () => {
    const { registry, put, bringBack, deleteLocalProject } = await load();
    await put('a');
    registry.upsert({ id: 'a', token: 'the only link', role: 'owner' });
    expect(registry.setLinkAside('a')).toBe(true);
    registry.putIntoBin('a');
    await bringBack('a');
    expect(registry.linkAside('a')?.token).toBe('the only link');
    registry.putIntoBin('a');
    await deleteLocalProject('a');
    expect(registry.linkAside('a')).toBeNull();
  });

  it('is in use again as soon as somebody has a link to it that works', async () => {
    const { registry, put } = await load();
    await put('a');
    registry.putIntoBin('a');
    registry.upsert({ id: 'a', name: 'Seen by a tab that has not heard' });
    expect(ids(registry.bin())).toEqual(['a']);
    registry.upsert({ id: 'a', token: 't', role: 'editor' });
    expect(ids(registry.list())).toEqual(['a']);
  });

  it('is not put back by a tab that has not heard of it, nor taken away when it was brought back', async () => {
    const { registry, put, bringBack } = await load();
    await put('a');
    const live = page.storage.getItem(LIST)!;
    registry.putIntoBin('a');
    const gone = page.storage.getItem(LIST)!;
    page.otherTab(LIST, live);
    expect(ids(registry.bin())).toEqual(['a']);
    expect(page.storage.getItem(LIST)).toContain('binnedAt');
    // Brought back on another day, when the tab insists on nothing any more.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DAY });
    await bringBack('a');
    page.otherTab(LIST, gone);
    expect(ids(registry.list())).toEqual(['a']);
    expect(page.storage.getItem(LIST)).not.toContain('binnedAt');
    // Deleted for good elsewhere, one from the bin does not come back as a name with nothing behind it.
    registry.putIntoBin('a');
    page.otherTab(LIST, '[]');
    expect(registry.has('a')).toBe(false);
  });

  it('is not deleted by what was still to be deleted under its name', async () => {
    const { registry, put, holdOpen, deleteLocalProject, sweepLeftovers, deletions, isWhole } = await load();
    await put('a');
    // Deleted for good while a tab had it open, kept there, and then put into the bin.
    const release = holdOpen('a');
    await settle();
    await deleteLocalProject('a');
    registry.upsert({ id: 'a' });
    registry.putIntoBin('a');
    release();
    await settle();
    expect(await isWhole('a')).toBe(true);
    expect(deletions.has('a')).toBe(false);
    deletions.note('a');
    await sweepLeftovers();
    expect(await isWhole('a')).toBe(true);
  });

  it('gets what was left under the id it had before', async () => {
    const { registry, put, moves, sweepLeftovers } = await load();
    await put('new');
    disk.set('tandem:old:project', [saying('late')]);
    page.storage.setItem('tandem.moved.v1', JSON.stringify({ old: { to: 'new', at: Date.now() - 60_000 } }));
    registry.putIntoBin('new');
    await sweepLeftovers();
    expect(words('new')).toEqual(['late', 'new']);
    expect(moves.list()).toEqual([]);
  });

  it('is not taken for one that has gone elsewhere, where the new one was never stored', async () => {
    const { registry, put, moves, sweepLeftovers, isWhole } = await load();
    await put('old');
    registry.putIntoBin('old');
    page.storage.setItem('tandem.moved.v1', JSON.stringify({ old: { to: 'new', at: Date.now() - 60_000 } }));
    await sweepLeftovers();
    expect(await isWhole('old')).toBe(true);
    expect(moves.list()).toEqual([]);
  });
});

describe('a project whose time in the bin is over', () => {
  it('goes at a start of the editor a day after that was first seen', async () => {
    const { registry, put, age, isWhole, sweepLeftovers } = await load();
    await put('a');
    await put('young');
    for (const id of ['a', 'young']) registry.putIntoBin(id);
    age('a', 45);
    age('young', 20);
    await sweepLeftovers();
    expect(await isWhole('a')).toBe(true);
    await sweepLeftovers();
    expect(await isWhole('a')).toBe(true);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DAY + 1000 });
    await sweepLeftovers();
    expect(await isWhole('a')).toBe(false);
    expect(await isWhole('young')).toBe(true);
    expect(ids(registry.bin())).toEqual(['young']);
    expect(page.storage.getItem('tandem.deleted.v1')).toBeNull();
  });

  it('stays when the clock was only wrong for a while', async () => {
    const { registry, put, isWhole, sweepLeftovers } = await load();
    await put('a');
    registry.putIntoBin('a');
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: now + 3000 * DAY });
    await sweepLeftovers();
    vi.setSystemTime(now + 2 * DAY);
    await sweepLeftovers();
    vi.setSystemTime(now + 3002 * DAY);
    await sweepLeftovers();
    expect(await isWhole('a')).toBe(true);
  });

  it('stays while a tab has it open', async () => {
    const { registry, put, age, holdOpen, isWhole, sweepLeftovers } = await load();
    await put('a');
    registry.putIntoBin('a');
    age('a', 45);
    registry.noteDue('a', Date.now() - 2 * DAY);
    const release = holdOpen('a');
    await settle();
    await sweepLeftovers();
    expect(ids(registry.bin())).toEqual(['a']);
    release();
    await settle();
    await sweepLeftovers();
    expect(await isWhole('a')).toBe(false);
  });

  it('is not deleted by another tab that has not heard yet that somebody is bringing it back', async () => {
    const { registry, put, age, bringBack, isWhole } = await load();
    await put('a');
    registry.putIntoBin('a');
    age('a', 45);
    registry.noteDue('a', Date.now() - 2 * DAY);
    const stale = page.storage.getItem(LIST)!;
    expect(await bringBack('a')).toBe(true);
    const now = page.storage.getItem(LIST)!;
    // Another tab starts this very moment, and still reads the list as it was.
    vi.resetModules();
    page.storage.setItem(LIST, stale);
    await (await import('../src/session/projects')).sweepLeftovers();
    expect(await isWhole('a')).toBe(true);
    page.storage.setItem(LIST, now);
  });

  it('stays when it was brought back while the ones before it were being deleted', async () => {
    const { registry, put, age, isWhole, sweepLeftovers } = await load();
    for (const id of ['a', 'b']) {
      await put(id);
      registry.putIntoBin(id);
      age(id, 45);
      registry.noteDue(id, Date.now() - 2 * DAY);
    }
    const [first, second] = registry.bin().map(({ id }) => id);
    const swept = sweepLeftovers();
    registry.takeOutOfBin(second);
    await swept;
    expect(await isWhole(first)).toBe(false);
    expect(await isWhole(second)).toBe(true);
  });

  it('cannot be brought back once it is gone, and that is said', async () => {
    const { registry, put, bringBack } = await load();
    await put('a');
    registry.putIntoBin('a');
    page.otherTab(LIST, '[]');
    expect(await bringBack('a')).toBe(false);
    expect(registry.has('a')).toBe(false);
  });
});

describe('a device that has no room left', () => {
  /** Full for as long as one of these projects is on it. */
  const fullWith = (...held: string[]): void => {
    Object.defineProperty(disk, 'full', {
      configurable: true,
      get: () => held.some((id) => disk.databases.has(`tandem:${id}:project`)),
      set: () => delete (disk as { full?: boolean }).full,
    });
  };

  it('gives up what was deleted first for a change that is to be stored, and says so', async () => {
    const { registry, put, isWhole, mergeStored } = await load();
    for (const id of ['old', 'mid', 'new', 'mine']) await put(id);
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const id of ['old', 'mid', 'new']) {
      registry.putIntoBin(id);
      vi.setSystemTime(Date.now() + 1000);
    }
    fullWith('old', 'mid');
    const doc = new Y.Doc();
    Y.applyUpdate(doc, saying('more'));
    await mergeStored('mine', 'project', doc);
    expect(words('mine')).toEqual(['mine', 'more']);
    expect(await isWhole('old')).toBe(false);
    expect(await isWhole('mid')).toBe(false);
    expect(await isWhole('new')).toBe(true);
    expect(said).toEqual([
      'There was no room left on this device, so “OLD” was deleted for good from “Deleted projects”.',
      'There was no room left on this device, so “MID” was deleted for good from “Deleted projects”.',
    ]);
  });

  it('gives up one for all that found no room at the same moment', async () => {
    const { registry, put, makeRoom } = await load();
    for (const id of ['a', 'b', 'c']) {
      await put(id);
      registry.putIntoBin(id);
    }
    expect(await Promise.all([makeRoom(), makeRoom(5), makeRoom()])).toEqual([true, true, true]);
    expect(registry.bin()).toHaveLength(2);
    expect(await makeRoom(1000)).toBe(false);
    expect(registry.bin()).toHaveLength(2);
    expect(await makeRoom(20)).toBe(true);
    expect(said.at(-1)).toMatch(/so “[AB]” and “[BC]” were deleted for good/);
    expect(await makeRoom()).toBe(false);
  });

  it('leaves what a tab has open, and never touches the list', async () => {
    const { registry, put, holdOpen, makeRoom, isWhole, mergeStored } = await load();
    for (const id of ['open', 'listed']) await put(id);
    registry.putIntoBin('open');
    holdOpen('open');
    await settle();
    expect(await makeRoom()).toBe(false);
    fullWith('open');
    await expect(mergeStored('listed', 'project', new Y.Doc())).resolves.toBeUndefined();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, saying('more'));
    await expect(mergeStored('listed', 'project', doc)).rejects.toThrow('Is there room left on it?');
    expect(await isWhole('open')).toBe(true);
    expect(await isWhole('listed')).toBe(true);
    expect(said).toEqual([]);
    // Nor does it stand in the way of the one after it.
    await put('next');
    registry.putIntoBin('next');
    expect(await makeRoom()).toBe(true);
    expect(await isWhole('next')).toBe(false);
    expect(await isWhole('open')).toBe(true);
  });

  it('takes an imported file once that has made room for it', async () => {
    const { registry, put, MediaStore, isWhole } = await load();
    await put('small', 30);
    await put('large', 500);
    for (const id of ['small', 'large']) registry.putIntoBin(id);
    const app = await root.getDirectoryHandle('tandem');
    const mine = await app.getDirectoryHandle('mine');
    // The browser finds out at the second piece that there is no room.
    const store = new MediaStore('mine');
    let shares: number[] = [];
    Object.defineProperty(mine, 'full', {
      get: () => shares.push(store.savingProgress()!.share!) % 2 === 0 && app.folders.has('large'),
    });
    // More than the bin holds: nothing is given up in vain.
    expect(await store.import('epic', new BadDisk(new Uint8Array(5000)))).toBe('no-space');
    expect(ids(registry.bin())).toEqual(['large', 'small']);
    shares = [];
    expect(await store.import('film', new BadDisk(new Uint8Array(400)))).toBe('saved');
    expect(mine.files.get('film')!.size).toBe(400);
    expect(store.savingProgress()).toBeNull();
    // What was written in vain does not count.
    expect(shares).toEqual([0.25, 0.5, 0.25, 0.5, 0.75, 1]);
    expect(await isWhole('large')).toBe(false);
  });
});
