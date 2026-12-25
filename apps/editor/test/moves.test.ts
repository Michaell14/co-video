/** Projects that go on under another id: the note that says where to, and who still has the old one open. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { standInPage, type FakePage } from './strangers';

const KEY = 'tandem.moved.v1';
const LIST = 'tandem.projects.v1';
let page: FakePage;

// What the list says to the person comes from the components, which need a document.
vi.mock('../src/ui/core', () => ({ toast: () => {} }));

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
        const request: { onsuccess?: () => void } = {};
        queueMicrotask(() => request.onsuccess?.());
        return request;
      },
    });
    const { registry } = await import('../src/session/registry');
    const { deleteMoved, sweepMoved } = await import('../src/session/projects');
    return { moves, holdOpen, databases, registry, deleteMoved, sweepMoved };
  }

  it('keeps the note until every tab must have heard of it', async () => {
    const { moves, databases, registry, deleteMoved } = await loadProjects();
    vi.useFakeTimers();
    const old = registry.upsert({ id: 'old' });
    const made = registry.upsert({ id: 'new', token: 't' });
    moves.leave('old', 'new');
    registry.remove('old');
    const done = deleteMoved('old');
    await vi.advanceTimersByTimeAsync(5000);
    expect(databases).toEqual(['tandem:old:project', 'tandem:old:review']);
    expect(moves.to('old')).toBe('new');
    // A tab that was slow to hear of it writes the old entry back after it was deleted.
    page.storage.setItem(LIST, JSON.stringify([old, made]));
    await vi.advanceTimersByTimeAsync(6000);
    await done;
    expect(moves.to('old')).toBeNull();
    expect(listed()).toEqual(['new']);
  });

  it('is made up for at the next start, unless the new project was never stored', async () => {
    const { moves, holdOpen, databases, registry, sweepMoved } = await loadProjects();
    const at = (ms: number) => ({ to: 'new', at: Date.now() - ms });
    page.storage.setItem(LIST, JSON.stringify([{ id: 'old' }]));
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
