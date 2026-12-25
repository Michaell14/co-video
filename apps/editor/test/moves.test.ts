/** Projects that go on under another id: the note that says where to, and who still has the old one open. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { standInPage, type FakePage } from './strangers';

const KEY = 'tandem.moved.v1';
let page: FakePage;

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
