import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSET_DEFAULTS, type Asset, type Role } from '@tandem/core';
import { Arriving } from '../src/session/arriving';
import { MAX_UPLOADS, readPresence, type RemotePeer } from '../src/session/presence';
import { arrivalNotice, offlineNotice } from '../src/state/media';

const person = (name: string, uploads?: Record<string, number>, role: Role = 'editor'): RemotePeer => ({
  clientId: name.charCodeAt(0),
  user: { id: name, name, color: '#4dabf7' },
  role,
  playhead: 0,
  playing: false,
  selection: [],
  cursor: null,
  dragging: null,
  page: 'edit',
  ...(uploads ? { uploads } : {}),
});

describe('the files that others are sending', () => {
  let list: RemotePeer[] = [];
  let changed: () => void = () => {};
  const stopped = vi.fn();
  const told = vi.fn();
  let arriving: Arriving;
  const now = (...people: RemotePeer[]): void => {
    list = people;
    changed();
  };

  beforeEach(() => {
    list = [];
    arriving = new Arriving({ get: () => list, subscribe: (fn) => ((changed = fn), stopped) });
    arriving.subscribe(told);
  });
  afterEach(() => {
    arriving.destroy();
    expect(stopped).toHaveBeenCalled();
    vi.clearAllMocks();
  });

  it('are known by asset, with who sends them and how far they are, until they are there', () => {
    now(person('Ada', { dusk: 0.356, dawn: 0 }), person('Bo'));
    expect([...arriving.get()]).toEqual([
      ['dusk', { who: 'Ada', percent: 36 }],
      ['dawn', { who: 'Ada', percent: 0 }],
    ]);
    // Everything has been sent, and the server has yet to say that it has it.
    now(person('Ada', { dusk: 1 }));
    expect([...arriving.get()]).toEqual([['dusk', { who: 'Ada', percent: 99 }]]);
    now(person('Ada'));
    expect(arriving.get().size).toBe(0);
    expect(told).toHaveBeenCalledTimes(3);
  });

  it('are told of only when they say something else: a pointer that moves is no news', () => {
    now(person('Ada', { dusk: 0.35, dawn: 0.1 }));
    const held = arriving.get();
    now({ ...person('Ada', { dusk: 0.351, dawn: 0.1 }), playhead: 30 });
    expect(arriving.get()).toBe(held);
    expect(told).toHaveBeenCalledOnce();
    // The one that has not moved stays the same object, and what shows it need not be drawn again.
    now(person('Ada', { dusk: 0.36, dawn: 0.1 }));
    expect(arriving.get().get('dawn')).toBe(held.get('dawn'));
    expect(told).toHaveBeenCalledTimes(2);
  });

  it('are those of the person who is furthest when two send the same, and nothing a viewer claims', () => {
    now(person('Ada', { dusk: 0.2 }), person('Bo', { dusk: 0.6 }), person('Vic', { dusk: 0.9 }, 'viewer'));
    expect([...arriving.get()]).toEqual([['dusk', { who: 'Bo', percent: 60 }]]);
    now(person('Bo', { dusk: 0.6 }), person('Ada', { dusk: 0.3 }));
    expect([...arriving.get()]).toEqual([['dusk', { who: 'Bo', percent: 60 }]]);
  });
});

describe('what somebody says they are sending', () => {
  const read = (uploads: unknown) =>
    readPresence({ user: { id: 'a', name: 'Ada', color: '#4dabf7' }, role: 'editor', uploads })?.uploads;

  it('is read as parts of a whole, and anything else is left out', () => {
    expect(read({ dusk: 0.5, dawn: 7, noon: -1, night: 'all', noise: Number.NaN })).toEqual({
      dusk: 0.5,
      dawn: 1,
      noon: 0,
    });
    for (const odd of [undefined, null, 'dusk', 4, {}, { dusk: null }]) expect(read(odd)).toBeUndefined();
  });

  it('is cut where nobody honest gets to', () => {
    const many = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`a${i}`, 0]));
    expect(Object.keys(read(many)!)).toHaveLength(MAX_UPLOADS);
  });
});

describe('what is said of a file that is not here', () => {
  const asset = (init: Partial<Asset>): Asset => ({
    ...ASSET_DEFAULTS,
    id: 'dusk',
    name: 'dusk.mp4',
    kind: 'video',
    createdBy: 'Ada',
    ...init,
  });
  const PLACES = 'this device or the server';
  const nowhere = `Media offline: not on ${PLACES}`;

  it('is who sends it and how much of it is there', () => {
    expect(arrivalNotice({ who: 'Ada', percent: 35 })).toBe('Ada is uploading this, 35%');
    expect(arrivalNotice({ who: 'Ada', percent: 0 }, 'dusk.mp4')).toBe('Ada is uploading dusk.mp4, 0%');
  });

  it('is whose device it is on, for as long as that person is not in the project', () => {
    const waiting = 'Media offline: waiting for Ada’s device to send it';
    expect(offlineNotice(asset({}), PLACES, ['Bo'])).toBe(waiting);
    expect(offlineNotice(asset({}), PLACES, ['Bo', 'Ada'])).toBe(nowhere);
    // The server had it once and lost it, nobody is known to have it, or nobody shares this project.
    expect(offlineNotice(asset({ uploaded: true }), PLACES, ['Bo'])).toBe(nowhere);
    expect(offlineNotice(asset({ createdBy: '' }), PLACES, ['Bo'])).toBe(nowhere);
    expect(offlineNotice(asset({}), PLACES, null)).toBe(nowhere);
  });

  it('is that nobody waits for it, where a part of it cannot be read on the device it is on', () => {
    const stuck = 'Media offline: part of the file can’t be read on Ada’s computer';
    for (const here of [['Bo'], ['Bo', 'Ada'], null])
      expect(offlineNotice(asset({ partUnread: true }), PLACES, here)).toBe(
        `${stuck}. Relink it with another copy`,
      );
    expect(offlineNotice(asset({ partUnread: true }), PLACES, ['Vic'], false, false)).toBe(stuck);
    expect(offlineNotice(asset({ partUnread: true, createdBy: '' }), PLACES, null, false, false)).toBe(
      'Media offline: part of the file can’t be read where it is',
    );
    // It got to the server after all, and is not there any more.
    expect(offlineNotice(asset({ partUnread: true, uploaded: true }), PLACES, ['Bo'])).toBe(nowhere);
  });

  it('is what to do about it where it was here and can no longer be read', () => {
    const lost = 'Media offline: its file can no longer be read. Relink it in the media pool';
    for (const here of [null, ['Ada'], ['Bo']])
      expect(offlineNotice(asset({}), PLACES, here, true)).toBe(lost);
    // Somebody who may only look on has nothing to relink.
    expect(offlineNotice(asset({}), PLACES, null, true, false)).toBe(
      'Media offline: its file can no longer be read',
    );
  });
});
