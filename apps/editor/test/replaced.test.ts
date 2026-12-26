/** What a person is told when the whole project was replaced and nobody has said so here. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { ProjectStore, type PresenceNews, type Project } from '@tandem/core';
import { Live } from '../src/session/live';
import { cmd } from '../src/state/commands';
import { watchReplaced, WORD_MS } from '../src/state/replaced';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { staged } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));

/** Ada, and Bo, whose screen this is, on a line that can be cut. */
function together(self = 'bo') {
  const { store: ada } = staged();
  const doc = new Y.Doc();
  const bo = new ProjectStore(doc);
  let news: PresenceNews[] | undefined;
  let here = true;
  let synced = false;
  const listeners = new Set<() => void>();
  const settled = new Live(false);
  const host = {
    doc,
    store: bo,
    self: { id: self },
    isFromTab: (origin: unknown) => origin === 'device',
    settled,
    getMeta: () => ({ synced }),
    peers: {
      get: () =>
        here ? [{ clientId: ada.doc.clientID, user: { id: 'ada', name: 'Ada', color: '#fff' }, news }] : [],
      subscribe: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)),
    },
  } as unknown as Parameters<typeof watchReplaced>[0];
  const stop = watchReplaced(host);
  const pull = (origin = 'remote'): void => {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(ada.doc, Y.encodeStateVector(doc)), origin);
    synced = true;
  };
  pull();
  settled.set(true);
  return {
    ada,
    bo,
    pull,
    stop,
    away: () => ((synced = false), settled.set(false)),
    leave: () => (here = false),
    tell: (item: PresenceNews) => {
      news = [...(news ?? []), item];
      listeners.forEach((fn) => fn());
    },
  };
}

const other = (p: Project): Project => ({ ...p, clips: {} });
const wait = (): void => void vi.advanceTimersByTime(WORD_MS);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => {
  vi.mocked(toast).mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a project that was replaced', () => {
  it('is said to whoever was not connected, with the way to the versions', () => {
    const { ada, away, pull } = together();
    // Nothing of it for a project that has only just arrived.
    wait();
    expect(said()).toEqual([]);
    away();
    ada.replaceAll(other(ada.root()));
    pull();
    wait();
    expect(said()).toEqual(['Ada replaced the whole project while you were not connected.']);
    const action = vi.mocked(toast).mock.calls[0][2]!;
    expect(action.label).toBe('Versions');
    action.run();
    expect(useUI.getState().dialog).toBe('versions');
    useUI.getState().set({ dialog: null });
  });

  it('leaves what was made offline to be saved, and says so until somebody is here to read it', async () => {
    const save = vi.spyOn(cmd, 'saveProjectFile').mockImplementation(() => {});
    const { ada, bo, away, leave, pull } = together();
    away();
    bo.commit([{ op: 'updateClip', id: 'a', patch: { name: 'mine' } }]);
    ada.replaceAll(other(ada.root()));
    leave();
    pull();
    wait();
    expect(said()).toEqual([
      'The whole project was replaced while you were not connected. Changes you made offline may be missing.',
    ]);
    const [, , action, until] = vi.mocked(toast).mock.calls[0];
    const read = vi.fn();
    void until!.then(read);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('keydown'));
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledOnce();

    expect(action!.label).toBe('Save my copy');
    vi.useRealTimers();
    action!.run();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const [project, name] = save.mock.calls[0];
    expect(project!.clips.a.name).toBe('mine');
    expect(name).toBe(`${project!.settings.name} (my copy)`);
  });

  it('is not said again to whoever has just heard it, but for what they made offline', () => {
    const { ada, bo, away, pull, tell } = together();
    tell({ id: 'n1', kind: 'restored', name: 'Rough cut' });
    ada.replaceAll(other(ada.root()));
    pull();
    wait();
    expect(said()).toEqual([]);
    away();
    bo.commit([{ op: 'settings', patch: { background: '#123456' } }]);
    ada.replaceAll(other(ada.root()));
    tell({ id: 'n2', kind: 'replaced', name: 'Other' });
    pull();
    wait();
    expect(said()).toEqual(['Changes you made offline may be missing.']);
  });

  it('is said when it is taken back, which tells no news', () => {
    const { ada, pull, tell } = together();
    ada.replaceAll(other(ada.root()));
    tell({ id: 'n1', kind: 'restored', name: 'Rough cut' });
    pull();
    vi.advanceTimersByTime(5000);
    ada.undo();
    pull();
    wait();
    expect(said()).toEqual(['Ada replaced the whole project.']);
  });

  it('is nothing smaller, and no riddle when it was oneself in another tab', () => {
    const { ada, away, pull, stop } = together('ada');
    away();
    // Every setting by itself, and by itself every track there was.
    const settings = ada.doc.getMap('settings');
    ada.doc.transact(() => settings.forEach((value, key) => void settings.set(key, value)));
    pull();
    ada.commit([
      ...Object.keys(ada.root().tracks).map((id) => ({ op: 'removeTrack' as const, id })),
      { op: 'addTrack', track: { ...ada.root().tracks.v1, id: 'v9' } },
    ]);
    pull();
    wait();
    expect(said()).toEqual([]);
    ada.replaceAll(other(ada.root()));
    pull();
    wait();
    expect(said()).toEqual(['You replaced the whole project in another tab.']);
    ada.undo();
    pull();
    stop();
    wait();
    expect(said()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is one’s own doing where it comes from this device, and nothing was missed or lost', () => {
    const { ada, bo, away, leave, pull } = together();
    // A project that is not shared: there is no server to be connected to, and nobody to be seen.
    away();
    leave();
    bo.commit([{ op: 'updateClip', id: 'a', patch: { name: 'mine' } }]);
    ada.replaceAll(other(ada.root()));
    pull('device');
    wait();
    expect(vi.mocked(toast).mock.calls).toEqual([['You replaced the whole project in another tab.']]);
  });
});
