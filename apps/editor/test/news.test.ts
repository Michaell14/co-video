import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN, type ID, type PresenceNews, type PresenceState, type Role } from '@tandem/core';
import { News, NEWS_MS, takenBy } from '../src/session/news';
import { MAX_NEWS, MAX_SELECTION, published, readPresence, type RemotePeer } from '../src/session/presence';
import { noticeOf, showClips, trackChanges } from '../src/state/told';
import { useUI } from '../src/state/ui';
import { setTimelineWidth } from '../src/state/view';
import { namesIn, othersHere } from '../src/features/collab/people';
import { beforeRestoring, restoreQuestion } from '../src/features/collab/Dialogs';
import { deck, hostOf, staged } from './compound-stage';

const person = (name: string, clientId: number, more: Partial<PresenceState> = {}): RemotePeer => ({
  clientId,
  user: { id: name.toLowerCase(), name, color: '#4dabf7' },
  role: 'editor',
  playhead: 0,
  playing: false,
  selection: [],
  cursor: null,
  dragging: null,
  page: 'edit',
  ...more,
});

describe('news of what somebody did', () => {
  let list: RemotePeer[] = [];
  let changed: () => void = () => {};
  const publish = vi.fn<(news: PresenceNews[] | undefined) => void>();
  const hear = vi.fn<(who: string, item: PresenceNews) => void>();
  let news: News;
  const now = (...people: RemotePeer[]): void => {
    list = people;
    changed();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    list = [];
    news = new News({ get: () => list, subscribe: (fn) => ((changed = fn), () => {}) }, publish, hear);
  });
  afterEach(() => {
    news.destroy();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('is said for ten seconds, each piece for its own, and then taken back', () => {
    const first = news.tell({ kind: 'restored', name: 'Rough cut' });
    vi.advanceTimersByTime(4000);
    const second = news.tell({ kind: 'moved', ids: ['a'] });
    expect(first.id).not.toBe(second.id);
    expect(publish.mock.calls.map(([n]) => n)).toEqual([[first], [first, second]]);
    vi.advanceTimersByTime(NEWS_MS - 4000);
    expect(publish).toHaveBeenLastCalledWith([second]);
    vi.advanceTimersByTime(4000);
    // Nothing is left of it: the state is as it was before.
    expect(publish).toHaveBeenLastCalledWith(undefined);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is heard once from each, however often their pointer moves, and after a reconnection', () => {
    const item: PresenceNews = { id: 'n1', kind: 'restored', name: 'Rough cut' };
    now(person('Bo', 2));
    now(person('Bo', 2, { news: [item] }));
    now(person('Bo', 2, { news: [item], playhead: 4 }));
    now();
    now(person('Bo', 2, { news: [item] }));
    expect(hear.mock.calls).toEqual([['Bo', item]]);
    const other: PresenceNews = { ...item, id: 'n2' };
    now(person('Bo', 2, { news: [item, other] }));
    expect(hear).toHaveBeenCalledTimes(2);
  });

  it('is the newest there is where there is more than the others read', () => {
    const items = Array.from({ length: MAX_NEWS + 3 }, (_, i) => news.tell({ kind: 'took', ids: [`c${i}`] }));
    expect(publish).toHaveBeenLastCalledWith(items.slice(-MAX_NEWS));
  });

  it('says who took something away, and is not believed of who cannot', () => {
    const took = (name: string, role: Role): RemotePeer =>
      person(name, 1, { role, news: [{ id: name, kind: 'took', ids: ['a'] }] });
    expect(takenBy([took('Vic', 'viewer'), took('Bo', 'editor')], 'a')?.user.name).toBe('Bo');
    expect(takenBy([took('Vic', 'viewer')], 'a')).toBeNull();
    expect(takenBy([took('Bo', 'editor')], 'b')).toBeNull();
  });

  it('is no news to somebody who came after it', () => {
    const before: PresenceNews = { id: 'n1', kind: 'restored', name: 'Rough cut' };
    now(person('Bo', 2, { news: [before] }));
    now(person('Bo', 2, { news: [before], playhead: 4 }));
    expect(hear).not.toHaveBeenCalled();
    now(person('Bo', 2, { news: [before, { ...before, id: 'n2' }] }));
    expect(hear).toHaveBeenCalledOnce();
  });

  it('is not believed of somebody who cannot change the project', () => {
    now(person('Ada', 1));
    const item: PresenceNews = { id: 'n1', kind: 'replaced', name: 'Nonsense' };
    now(
      person('Vic', 2, { role: 'viewer', news: [item] }),
      person('Cleo', 3, { role: 'commenter', news: [item] }),
    );
    expect(hear).not.toHaveBeenCalled();
  });

  it('is read field by field, and nothing else is news', () => {
    const read = (value: unknown) => readPresence({ ...person('Bo', 1), news: value })?.news;
    expect(read([{ id: 'a', kind: 'restored', name: ' Rough\n cut ' }])).toEqual([
      { id: 'a', kind: 'restored', name: 'Rough cut' },
    ]);
    expect(read([{ id: 'a', kind: 'moved', ids: ['c1', 7, null, 'c2'], name: 3 }])).toEqual([
      { id: 'a', kind: 'moved', ids: ['c1', 'c2'] },
    ]);
    for (const nonsense of [
      undefined,
      null,
      'x',
      {},
      [],
      [null],
      [{ kind: 'restored', name: 'x' }],
      [{ id: 'a', kind: 'restored' }],
      [{ id: 'a', kind: 'deleted', name: 'x' }],
      [{ id: 'a', kind: '__proto__', name: 'x' }],
      [{ id: 'a', kind: 'moved', ids: 'c1' }],
      [{ id: 'a', kind: 'moved', ids: [{}] }],
    ])
      expect(read(nonsense)).toBeUndefined();
    expect(readPresence({ ...person('Bo', 1), news: 7 })).not.toHaveProperty('news');
    const many = Array.from({ length: 5000 }, (_, i) => ({ id: `n${i}`, kind: 'restored', name: 'x' }));
    expect(read(many)).toHaveLength(MAX_NEWS);
    expect(read([{ id: 'a', kind: 'restored', name: 'n'.repeat(1_000_000) }])![0]).toMatchObject({
      name: 'n'.repeat(120),
    });
  });

  it('goes out short, however many clips it is about', () => {
    const clips = Array.from({ length: 3000 }, (_, i) => `c${i}`);
    const { clientId: _clientId, ...state } = person('Bo', 1, {
      news: [
        { id: 'a', kind: 'moved', ids: clips },
        { id: 'b', kind: 'restored', name: 'x' },
      ],
    });
    const out = published(state);
    expect(out.news).toEqual([
      { id: 'a', kind: 'moved', ids: clips.slice(0, MAX_SELECTION) },
      { id: 'b', kind: 'restored', name: 'x' },
    ]);
    expect(readPresence(JSON.parse(JSON.stringify(out)))).toEqual(out);
  });
});

describe('what is said of the news', () => {
  const ui = () => useUI.getState();
  const fresh = { seqPath: [], selection: [], selectedTransition: null, preview: null, ppf: 4, scrollX: 0 };
  beforeEach(() => {
    setTimelineWidth(800);
    ui().set({ ...fresh, following: null, dialog: null });
    vi.stubGlobal('requestAnimationFrame', () => 0);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    ui().set({ ...fresh, following: null, dialog: null });
  });
  const host = (at = 0, canEdit = true) => {
    const { store, seq, pic } = staged();
    return { store, seq, pic, host: { ...hostOf(store, deck(at)), canEdit } };
  };

  it('names a clip that was moved and the track it is on, and leads there', () => {
    const { store, host: h } = host();
    const was = store.get();
    const [clip] = Object.values(was.clips).filter((c) => c.type === 'video' && c.seqId === null);
    const to = Object.values(was.tracks).find((t) => t.kind === 'video' && t.id !== clip.trackId)!;
    store.commit([
      { op: 'updateTrack', id: to.id, patch: { name: 'Cutaways' } },
      { op: 'updateClip', id: clip.id, patch: { trackId: to.id, name: 'dusk.mp4', start: 900 } },
    ]);
    expect(trackChanges(was, store.get())).toEqual([clip.id]);
    const item: PresenceNews = { id: 'n', kind: 'moved', ids: [clip.id] };
    const notice = noticeOf(h, 'Bo', item)!;
    expect(notice.text).toBe('“dusk.mp4” landed on another clip and was moved to Cutaways.');
    // Whoever moved it is told in the same words.
    expect(noticeOf(h, null, item)!.text).toBe(notice.text);
    expect(notice.action!.label).toBe('Show');
    ui().set({ following: 7 });
    notice.action!.run();
    expect(ui().selection).toEqual([clip.id]);
    expect(ui().following).toBeNull();
    expect(h.player.getFrame()).toBe(900);
    expect(ui().scrollX).toBeGreaterThan(0);
  });

  it('counts several, and says nothing to somebody who does not edit or of clips that have gone', () => {
    const { store, host: h } = host();
    const ids = Object.keys(store.get().clips).slice(0, 2);
    expect(noticeOf(h, 'Bo', { id: 'n', kind: 'moved', ids })!.text).toBe(
      '2 clips that landed on others were moved to free tracks.',
    );
    expect(noticeOf({ ...h, canEdit: false }, 'Bo', { id: 'n', kind: 'moved', ids })).toBeNull();
    expect(noticeOf(h, 'Bo', { id: 'n', kind: 'moved', ids: ['gone'] })).toBeNull();
    // Who took something away is said where it is missed.
    expect(noticeOf(h, 'Bo', { id: 'n', kind: 'took', ids })).toBeNull();
    expect(showClips(h, ['gone'])).toBe(false);
  });

  it('goes into the compound clip a clip lies in, and out of one that is open', () => {
    const { store, seq, pic, host: h } = host();
    const [inside] = Object.keys(store.get().sequences[seq].clips);
    expect(showClips(h, [inside])).toBe(true);
    expect(store.looking()).toBe(seq);
    expect(ui().selection).toEqual([inside]);
    expect(showClips(h, [pic])).toBe(true);
    expect(store.looking()).toBe(MAIN);
    expect(ui().selection).toEqual([pic]);
  });

  it('leaves the playhead where it is when that is on the clip', () => {
    const { store, host: h } = host();
    const clip = Object.values(store.get().clips).find((c) => c.duration > 10)!;
    h.player.seek(clip.start + 5);
    showClips(h, [clip.id]);
    expect(h.player.getFrame()).toBe(clip.start + 5);
  });

  it('says who restored a version, and where what was there before is', () => {
    const { host: h } = host();
    const notice = noticeOf(h, 'Bo', { id: 'n', kind: 'restored', name: 'Rough cut' })!;
    expect(notice.text).toBe('Bo restored “Rough cut”. The project as it was before is kept as a version.');
    notice.action!.run();
    expect(ui().dialog).toBe('versions');
    expect(noticeOf(h, 'Bo', { id: 'n', kind: 'replaced', name: 'Trailer' })!.text).toBe(
      'Bo replaced everything in this project with the project file “Trailer”.',
    );
    // Whoever did it has been told by what they pressed.
    expect(noticeOf(h, null, { id: 'n', kind: 'restored', name: 'Rough cut' })).toBeNull();
  });
});

describe('asking before a version is restored', () => {
  it('names who else is here, each once, and not oneself in another tab', () => {
    const here = othersHere([person('Bo', 1), person('Bo', 9), person('Me', 2), person('Cleo', 3)], 'me');
    expect(here).toEqual(['Bo', 'Cleo']);
    const names = (n: number): ID[] => ['Bo', 'Cleo', 'Dan', 'Eve', 'Finn'].slice(0, n);
    expect([0, 1, 2, 3, 4, 5].map((n) => namesIn(names(n)))).toEqual([
      '',
      'Bo',
      'Bo and Cleo',
      'Bo, Cleo and Dan',
      'Bo, Cleo and 2 others',
      'Bo, Cleo and 3 others',
    ]);
    expect(restoreQuestion(here)).toBe(
      'The project as it is now is saved as a version first, and then replaced for everyone in it. ' +
        'Bo and Cleo are here right now and will be told that it was you. You can undo it.',
    );
    expect(restoreQuestion(['Bo'])).toContain('Bo is here right now');
    expect(restoreQuestion([])).not.toContain('here right now');
  });

  it('keeps the name of the version it makes within what the server takes', () => {
    expect(beforeRestoring('Rough cut')).toBe('Before restoring “Rough cut”');
    // There and back again.
    const again = beforeRestoring(beforeRestoring('Rough cut'));
    expect(again).toBe('Before restoring an earlier state');
    expect(beforeRestoring(again)).toBe(again);
    expect(beforeRestoring('n'.repeat(200))).toHaveLength(200);
    expect(beforeRestoring('n'.repeat(200)).endsWith('n”')).toBe(true);
  });
});
