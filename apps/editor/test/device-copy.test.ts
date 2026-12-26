/** Tabs with the same project on one device: they follow each other by what each of them stores. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { DeviceCopy } from '../src/session/deviceCopy';
import { changeStored, createProject, deleteLocalProject } from '../src/session/projects';
import type { TabNews } from '../src/session/tabs';
import { FakeDisk } from './disk';

vi.mock('../src/ui/core', () => ({ toast: () => {} }));

const disk = new FakeDisk();
const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r));
};

interface Tab {
  doc: Y.Doc;
  copy: DeviceCopy;
  undo: Y.UndoManager;
  put(word: string): void;
  words(): string[];
}
const open: Tab[] = [];

/** One tab of the browser, with the project open in it. */
async function tab(follows = true): Promise<Tab> {
  const doc = new Y.Doc();
  const words = doc.getMap('words');
  const mine = {};
  const copy = new DeviceCopy('p1', { project: doc, review: new Y.Doc() });
  await copy.whenRead();
  copy.follow(follows);
  const made: Tab = {
    doc,
    copy,
    undo: new Y.UndoManager(words, { trackedOrigins: new Set([mine]), captureTimeout: 0 }),
    put: (word) => doc.transact(() => words.set(word, true), mine),
    words: () => Array.from(words.keys()).sort(),
  };
  open.push(made);
  await settle();
  return made;
}

beforeEach(() => {
  disk.clear();
  disk.install();
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
});
afterEach(async () => {
  for (const { copy } of open.splice(0)) {
    await copy.rest();
    copy.leave();
  }
  vi.unstubAllGlobals();
});

describe('two tabs with the same project', () => {
  it('show what the other one does, and each takes back only its own', async () => {
    const a = await tab();
    const b = await tab();
    a.put('one');
    await settle();
    b.put('two');
    await settle();
    for (const { words } of [a, b]) expect(words()).toEqual(['one', 'two']);
    a.undo.undo();
    await settle();
    for (const { words } of [a, b]) expect(words()).toEqual(['two']);
    // What came from the other tab is said to have come from there.
    const origins: unknown[] = [];
    b.doc.on('update', (_: Uint8Array, origin: unknown) => origins.push(origin));
    a.put('three');
    await settle();
    expect(origins.map((origin) => b.copy.isFrom(origin))).toEqual([true]);
    // Every change is on the disk once: a tab does not store again what it has read there.
    expect(disk.updates('tandem:p1:project')).toHaveLength(4);
  });

  it('do not follow each other while a server keeps them in step, until there is none', async () => {
    const a = await tab(false);
    const b = await tab(false);
    a.put('one');
    await settle();
    expect(b.words()).toEqual([]);
    b.copy.follow(true);
    await settle();
    expect(b.words()).toEqual(['one']);
  });

  it('take what was changed on the device while they have the project open, shared or not', async () => {
    for (const follows of [true, false]) {
      const a = await tab(follows);
      await changeStored('p1', 'project', (doc) => doc.getMap('words').set(`renamed ${follows}`, true));
      await settle();
      expect(a.words()).toContain(`renamed ${follows}`);
    }
  });

  it('know who else is there', async () => {
    const a = await tab();
    const b = await tab();
    expect([...a.copy.tabs.others]).toEqual([b.doc.clientID]);
    expect([...b.copy.tabs.others]).toEqual([a.doc.clientID]);
    const heard: TabNews[] = [];
    a.copy.onMediaNews = (news) => heard.push(news);
    b.copy.tabs.say({ what: 'media', assetId: 'x' });
    await settle();
    b.copy.leave();
    await settle();
    expect([...a.copy.tabs.others]).toEqual([]);
    expect(heard).toEqual([{ what: 'media', assetId: 'x' }, { what: 'bye' }]);
  });
});

it('says what is stored of both documents together', async () => {
  const { copy, put } = await tab();
  expect(copy.state).toEqual({ kept: 'saved', noRoom: false });
  disk.full = true;
  put('one');
  await settle();
  expect(copy.state).toEqual({ kept: 'failed', noRoom: true });
});

describe('changing a project that is not open here', () => {
  it('is refused while it cannot be read, and leaves it as it is', async () => {
    disk.broken = true;
    const change = vi.fn();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = expect(changeStored('p1', 'project', change)).rejects.toThrow(
      'could not be read from this device',
    );
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    await done;
    expect(change).not.toHaveBeenCalled();
  });

  it('is given up where the browser stops answering, as is making and deleting a project', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    const change = (doc: Y.Doc): unknown => doc.getMap('words').set('one', true);
    let asked = false;
    const done = expect(
      changeStored('p1', 'project', (doc) => {
        // It opened, and from now on nothing comes back.
        disk.quick = new Promise(() => {});
        asked = true;
        return change(doc);
      }),
    ).rejects.toThrow('could not store the project');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked).toBe(true);
    await done;

    const making = expect(createProject({ name: 'New' }, undefined, true)).rejects.toThrow(
      'This device could not store the project.',
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await making;
    const deleted = vi.fn();
    void deleteLocalProject('p1').then(deleted);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(deleted).toHaveBeenCalled();
    vi.useRealTimers();
  });
});
