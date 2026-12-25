/** Projects that go on under another id: the note that says where to, and who still has the old one open. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { standInPage, type FakePage } from './strangers';

const KEY = 'tandem.moved.v1';
const LIST = 'tandem.projects.v1';
let page: FakePage;

// What the list says to the person comes from the components, which need a document.
vi.mock('../src/ui/core', () => ({ toast: () => {} }));

/** What the databases of a device hold, by name, and whether the disk takes any more. */
const disk = vi.hoisted(() => ({ databases: new Map<string, Uint8Array[]>(), full: false }));

/** The documents on that disk. Like the real thing it says nothing of a write that found no room. */
vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    synced = false;
    readonly whenSynced: Promise<void>;
    constructor(
      private readonly name: string,
      private readonly doc: Y.Doc,
    ) {
      this.whenSynced = Promise.resolve().then(() => {
        for (const update of disk.databases.get(name) ?? []) Y.applyUpdate(doc, update, this);
        this.write(Y.encodeStateAsUpdate(doc));
        this.synced = true;
        doc.on('update', this.write);
      });
    }
    private readonly write = (update: Uint8Array): void => {
      if (!disk.full) disk.databases.set(this.name, [...(disk.databases.get(this.name) ?? []), update]);
    };
    async destroy(): Promise<void> {
      await this.whenSynced;
      this.doc.off('update', this.write);
    }
  },
}));

/** A document with some words in it, going on from what is in `before`. */
function saying(words: string[], before?: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  if (before) Y.applyUpdate(doc, before);
  for (const word of words) doc.getMap('words').set(word, true);
  return Y.encodeStateAsUpdate(doc);
}
/** The words that are stored for a project. */
function words(id: string, kind = 'project'): string[] {
  const doc = new Y.Doc();
  for (const update of disk.databases.get(`tandem:${id}:${kind}`) ?? []) Y.applyUpdate(doc, update);
  return Array.from(doc.getMap('words').keys()).sort();
}

/** The browser's locks, as far as they are used here: shared ones and one that waits for them to go. */
class FakeLocks {
  private readonly held = new Map<string, number>();
  private readonly waiting = new Map<string, (() => void)[]>();

  request = async (
    name: string,
    { mode, ifAvailable }: { mode: 'shared' | 'exclusive'; ifAvailable?: boolean },
    fn: (lock: object | null) => unknown,
  ): Promise<unknown> => {
    if (mode === 'exclusive' && this.held.get(name)) {
      if (ifAvailable) return fn(null);
      await new Promise<void>((go) => this.waiting.set(name, [...(this.waiting.get(name) ?? []), go]));
    }
    this.held.set(name, (this.held.get(name) ?? 0) + 1);
    try {
      return await fn({});
    } finally {
      this.held.set(name, this.held.get(name)! - 1);
      if (!this.held.get(name)) for (const go of this.waiting.get(name)?.splice(0) ?? []) go();
    }
  };
}

async function load(locks: unknown = new FakeLocks()) {
  vi.resetModules();
  page = standInPage('https://editor.example/', true);
  vi.stubGlobal('navigator', { locks });
  return import('../src/session/moves');
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

afterEach(() => {
  disk.databases.clear();
  disk.full = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the note that a project has moved', () => {
  it('is read by every tab, until nothing asks for the old project any more', async () => {
    const { moves } = await load();
    const heard = vi.fn();
    const followed = vi.fn();
    moves.subscribe(heard);
    moves.whenMoved(followed);
    moves.leave('old', 'new');
    expect(moves.to('old')).toBe('new');
    expect(heard).toHaveBeenCalledOnce();
    expect(followed).toHaveBeenCalledExactlyOnceWith('old', 'new');
    expect(JSON.parse(page.storage.getItem(KEY)!)).toMatchObject({ old: { to: 'new' } });

    page.otherTab(KEY, JSON.stringify({ old: { to: 'new', at: 1 }, else: { to: 'there', at: 2 } }));
    expect(moves.to('else')).toBe('there');
    expect(heard).toHaveBeenCalledTimes(2);
    // Only the tab that moves it takes along what is kept by the project's id.
    expect(followed).toHaveBeenCalledOnce();
    moves.forget('old');
    moves.forget('else');
    expect(moves.list()).toEqual([]);
    expect(page.storage.getItem(KEY)).toBeNull();
  });

  it('is nothing where storage holds nonsense', async () => {
    const { moves } = await load();
    for (const junk of ['x', 'null', '[]', '{"old":null}', '{"old":{"to":7}}']) {
      page.otherTab(KEY, junk);
      expect(moves.to('old'), junk).toBeNull();
    }
  });
});

/** What the list holds in storage, by id. */
const listed = (): string[] =>
  JSON.parse(page.storage.getItem(LIST) ?? '[]').map((p: { id: string }) => p.id);

describe('the project list and a project that has moved', () => {
  it('finds the note before this tab is told of it', async () => {
    const { moves } = await load();
    expect(moves.to('old')).toBeNull();
    page.storage.setItem(KEY, JSON.stringify({ old: { to: 'new', at: 1 } }));
    expect(moves.to('old')).toBe('new');
  });

  it('does not have the old project on it, whichever tab writes it back', async () => {
    const { moves } = await load();
    const { registry } = await import('../src/session/registry');
    registry.upsert({ id: 'old', name: 'Mine' });
    const old = registry.get('old');
    const made = registry.upsert({ id: 'new', name: 'Mine', token: 't' });
    moves.leave('old', 'new');
    registry.remove('old');
    // A tab that has not heard of the move writes the list as it knows it.
    page.otherTab(LIST, JSON.stringify([old, made]));
    expect(registry.list().map((p) => p.id)).toEqual(['new']);
    // And this one, had it not heard of it, does not bring it back either.
    registry.upsert({ id: 'old', name: 'Mine' });
    expect(listed()).toEqual(['new']);
  });

  it('has the old project while the new one is not on it', async () => {
    const { moves } = await load();
    const { registry } = await import('../src/session/registry');
    registry.upsert({ id: 'old', name: 'Mine' });
    moves.leave('old', 'new');
    registry.upsert({ id: 'old', name: 'Mine still' });
    expect(listed()).toEqual(['old']);
  });

  it('keeps what was just published when a tab that had not heard of it writes the list', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await load();
    const { registry } = await import('../src/session/registry');
    const old = registry.upsert({ id: 'old', name: 'Mine' });
    registry.upsert({ id: 'new', name: 'Mine', token: 'the only link' });
    registry.insist('new');
    registry.upsert({ id: 'new', role: 'owner' });
    page.otherTab(LIST, JSON.stringify([old]));
    expect(registry.get('new')).toMatchObject({ token: 'the only link', role: 'owner' });
    expect(listed()).toEqual(['old', 'new']);
    // Taken off the list here, it stays off.
    registry.remove('new');
    page.otherTab(LIST, JSON.stringify([old]));
    expect(listed()).toEqual(['old']);
    // And after a while a list without it is a tab that took it off.
    const later = registry.upsert({ id: 'later' });
    registry.insist('later');
    vi.advanceTimersByTime(3000);
    page.otherTab(LIST, JSON.stringify([old]));
    expect(registry.get(later.id)).toBeUndefined();
  });
});

describe('deleting what is left of it', () => {
  it('waits until no tab has it open', async () => {
    const { holdOpen, onceClosed } = await load();
    const here = holdOpen('old');
    const there = holdOpen('old');
    await settle();
    const gone = vi.fn(async () => {});
    expect(await onceClosed('old', gone, true)).toBe(false);
    const done = onceClosed('old', gone);
    here();
    await settle();
    expect(gone).not.toHaveBeenCalled();
    there();
    expect(await done).toBe(true);
    expect(gone).toHaveBeenCalledOnce();
    // Closed before the browser had granted the lock.
    holdOpen('other')();
    expect(await onceClosed('other', gone)).toBe(true);
  });

  /** The editor's own way to delete it, with databases that only write down which of them went. */
  async function loadProjects() {
    const { moves, holdOpen } = await load();
    const databases: string[] = [];
    vi.stubGlobal('indexedDB', {
      deleteDatabase(name: string) {
        databases.push(name);
        disk.databases.delete(name);
        const request: { onsuccess?: () => void } = {};
        queueMicrotask(() => request.onsuccess?.());
        return request;
      },
    });
    const { registry } = await import('../src/session/registry');
    const { arrived, deleteMoved, mergeStored, sweepMoved } = await import('../src/session/projects');
    return { moves, holdOpen, databases, registry, arrived, deleteMoved, mergeStored, sweepMoved };
  }

  it('waits until every tab must have heard of it and the list must be on the disk', async () => {
    const { moves, databases, registry, deleteMoved } = await loadProjects();
    vi.useFakeTimers();
    const old = registry.upsert({ id: 'old' });
    const made = registry.upsert({ id: 'new', token: 't' });
    moves.leave('old', 'new');
    registry.remove('old');
    const done = deleteMoved('old', 'new');
    await vi.advanceTimersByTimeAsync(9000);
    expect(databases).toEqual([]);
    expect(moves.to('old')).toBe('new');
    // A tab that is slow to hear of it writes the old entry back.
    page.storage.setItem(LIST, JSON.stringify([old, made]));
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(databases).toEqual(['tandem:old:project', 'tandem:old:review']);
    expect(moves.to('old')).toBeNull();
    expect(listed()).toEqual(['new']);
  });

  it('is made up for at the next start, unless the new project was never stored', async () => {
    const { moves, holdOpen, databases, registry, sweepMoved } = await loadProjects();
    const at = (ms: number) => ({ to: 'new', at: Date.now() - ms });
    page.storage.setItem(LIST, JSON.stringify([{ id: 'old' }]));
    // It may be on its way to the list this very moment, from the tab that publishes it.
    page.storage.setItem(KEY, JSON.stringify({ old: at(100) }));
    await sweepMoved();
    expect(moves.to('old')).toBe('new');
    page.storage.setItem(KEY, JSON.stringify({ old: at(60_000) }));
    await sweepMoved();
    expect(databases).toEqual([]);
    expect(moves.list()).toEqual([]);
    expect(registry.get('old')).toBeDefined();

    page.otherTab(LIST, JSON.stringify([{ id: 'new' }]));
    page.storage.setItem(KEY, JSON.stringify({ old: at(60_000), young: at(1000), open: at(60_000) }));
    holdOpen('open');
    await settle();
    await sweepMoved();
    expect(databases.filter((name) => name.endsWith('project'))).toEqual([
      'tandem:old:project',
      'tandem:young:project',
    ]);
    expect(moves.list().map(({ from }) => from)).toEqual(['young', 'open']);
  });

  /** Published by a tab that was closed right after it, with something still under the old id. */
  async function leftBehind() {
    const all = await loadProjects();
    const copied = saying(['one']);
    disk.databases.set('tandem:old:project', [saying(['late'], copied)]);
    disk.databases.set('tandem:old:review', [saying(['a comment'])]);
    disk.databases.set('tandem:new:project', [saying(['since'], copied)]);
    page.storage.setItem(LIST, JSON.stringify([{ id: 'new' }]));
    page.storage.setItem(KEY, JSON.stringify({ old: { to: 'new', at: Date.now() - 60_000 } }));
    return all;
  }

  it('brings along first what a tab changed that was closed before it had heard of the move', async () => {
    const { arrived, databases, moves, sweepMoved } = await leftBehind();
    void sweepMoved();
    // Whoever opens the project meanwhile waits for it.
    await arrived('new');
    expect(words('new')).toEqual(['late', 'one', 'since']);
    expect(words('new', 'review')).toEqual(['a comment']);
    expect(databases).toEqual(['tandem:old:project', 'tandem:old:review']);
    expect(moves.list()).toEqual([]);
  });

  it('waits for another time when there is no room for that', async () => {
    const { databases, moves, registry, sweepMoved } = await leftBehind();
    disk.full = true;
    await sweepMoved();
    expect(databases).toEqual([]);
    expect(words('old')).toEqual(['late', 'one']);
    expect(moves.to('old')).toBe('new');
    disk.full = false;
    await sweepMoved();
    expect(words('new')).toEqual(['late', 'one', 'since']);
    expect(databases).toEqual(['tandem:old:project', 'tandem:old:review']);

    // Deleted since, the project it went to gets nothing back.
    page.otherTab(LIST, '[]');
    page.storage.setItem(KEY, JSON.stringify({ gone: { to: 'new', at: 1 } }));
    disk.databases.clear();
    disk.databases.set('tandem:gone:project', [saying(['one'])]);
    await sweepMoved();
    expect(Array.from(disk.databases.keys())).toEqual([]);
    expect(registry.list()).toEqual([]);
  });

  it('says so when a document found no room, and asks no more of one with a gap in it', async () => {
    const { mergeStored } = await loadProjects();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, saying(['one']));
    disk.full = true;
    await expect(mergeStored('new', 'project', doc)).rejects.toThrow('no room');
    disk.full = false;
    await mergeStored('new', 'project', doc);
    expect(words('new')).toEqual(['one']);
    // Part of what it was made of never arrived, which is no reason to keep the rest from being stored.
    const steps: Uint8Array[] = [];
    const source = new Y.Doc();
    source.on('update', (update: Uint8Array) => steps.push(update));
    for (const word of ['a', 'b', 'c']) source.getMap('words').set(word, true);
    Y.applyUpdate(doc, steps[0]);
    Y.applyUpdate(doc, steps[2]);
    await mergeStored('new', 'project', doc);
    expect(words('new')).toEqual(['a', 'one']);
  });

  it('cannot tell in a browser without locks', async () => {
    const { holdOpen, onceClosed } = await load(null);
    holdOpen('old')();
    const gone = vi.fn(async () => {});
    expect(await onceClosed('old', gone)).toBeNull();
    expect(gone).not.toHaveBeenCalled();
  });
});

it('opens the Share dialog once, with the project it was asked for', async () => {
  const { openShareAt, takeShareRequest } = await load();
  openShareAt('new');
  expect(takeShareRequest('other')).toBe(false);
  expect(takeShareRequest('new')).toBe(true);
  expect(takeShareRequest('new')).toBe(false);
});
