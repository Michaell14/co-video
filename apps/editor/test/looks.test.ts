import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  emptyProject,
  lookOf,
  makeClip,
  makeTrack,
  withLook,
  type Clip,
  type Edit,
  type Keyframe,
  type Project,
} from '@tandem/core';
import {
  hasOthersForLook,
  lookEdits,
  lookForAll,
  lookForAllNotice,
  lookNotice,
  lookSwitched,
  lookTargets,
  sharedLook,
} from '../src/state/looks';
import { concerning } from '../src/features/library/concerned';

const switched = (p: Project, id: string, on: boolean): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch: lookSwitched(p.clips[id], on) }]);

/**
 * From the top: a title over the first clip, a logo, an adjustment layer, two videos one after the
 * other, and the sound of the first.
 */
function film() {
  const tracks = [0, 1, 2, 3].map((i) => makeTrack('video', i));
  const sound = makeTrack('audio', 0);
  const [below, layer, above, top] = tracks;
  const put = (type: Clip['type'], track: string, start: number, duration: number, id: string): Clip =>
    makeClip(type, track, { id, start, duration });
  const clips = [
    put('video', below.id, 0, 100, 'one'),
    put('video', below.id, 100, 100, 'two'),
    put('adjustment', layer.id, 0, 300, 'layer'),
    put('image', above.id, 50, 20, 'logo'),
    put('text', top.id, 0, 30, 'title'),
    put('audio', sound.id, 0, 100, 'sound'),
  ];
  const p = applyEdits(emptyProject(), [
    ...[...tracks, sound].map((track): Edit => ({ op: 'addTrack', track })),
    ...clips.map((clip): Edit => ({ op: 'addClip', clip })),
  ]);
  return { p, below, layer, above, top, sound };
}

const key = (t: number, v: number): Keyframe => ({ t, v, e: 'linear' });
const change = (p: Project, id: string, patch: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch }]);
const looks = (p: Project): (unknown | null)[] =>
  ['one', 'two', 'layer', 'logo', 'title'].map((id) => lookOf(p.clips[id])?.params.look ?? null);

describe('what the tiles of the looks are about', () => {
  it('goes by the selected clips, and shows the picture under the playhead', () => {
    const { p } = film();
    const about = concerning();
    // Nothing selected: the clip that is found under the playhead.
    expect(about(p, [], 10)).toEqual({
      clips: ['one'],
      look: null,
      dressed: false,
      seen: true,
      bare: ['one'],
    });
    expect(about(p, [], 120)).toMatchObject({ clips: ['two'], seen: true, bare: ['two'] });
    // The selected one is not in the frame: the tiles show the one that is.
    expect(about(p, ['one'], 120)).toMatchObject({ clips: ['one'], seen: false, bare: ['two'] });
    expect(about(p, ['one'], 10)).toMatchObject({ clips: ['one'], seen: true, bare: ['one'] });
    // Both have a look, and another one each.
    const dressed = applyEdits(p, [...lookEdits(p, ['one'], 'vivid'), ...lookEdits(p, ['two'], 'mono')]);
    expect(about(dressed, ['one', 'two'], 10)).toMatchObject({ look: undefined, dressed: true });
    expect(about(dressed, ['one'], 10)).toMatchObject({ look: 'vivid', dressed: true });
    expect(about(switched(dressed, 'one', false), ['one'], 10)).toMatchObject({ look: undefined });
    // At the very end the last frame is seen, and far behind it nothing is.
    const short = change(p, 'layer', { duration: 200 });
    expect(about(short, ['one'], 200).bare).toEqual(['two']);
    expect(about(short, ['one'], 5000).bare).toBeNull();
    expect(
      about(applyEdits(p, [{ op: 'updateTrack', id: p.clips.one.trackId, patch: { hidden: true } }]), [], 10),
    ).toMatchObject({ clips: ['title'] });
  });

  it('is the same answer until it is another one, and does not go through the selection for each frame', () => {
    const { p } = film();
    const about = concerning();
    let looked = 0;
    const selection = new Proxy(['one', 'two', 'layer'], {
      get: (ids, key, all) => (looked++, Reflect.get(ids, key, all)),
    });
    const first = about(p, selection, 0);
    expect(looked).toBeGreaterThan(0);
    looked = 0;
    for (let frame = 0; frame < 200; frame++) expect(about(p, selection, frame)).toBe(first);
    expect(looked).toBe(0);
    // Another project with the same clips in it says the same. One with another look does not.
    expect(about({ ...p }, selection, 5)).toBe(first);
    const second = about(applyEdits(p, lookEdits(p, ['one', 'two', 'layer'], 'mono')), selection, 5);
    expect(second).toEqual({ ...first, look: 'mono', dressed: true });
  });
});

describe('the clips a look goes on', () => {
  it('are the selected ones that have a picture', () => {
    const { p } = film();
    expect(lookTargets(p, ['title'], 0)).toEqual({ clips: ['title'], found: false, locked: false });
    expect(lookTargets(p, ['two', 'sound', 'gone', 'layer'], 0).clips).toEqual(['two', 'layer']);
  });

  it('with none selected are what is seen of the film at the playhead, and not the title over it', () => {
    const { p } = film();
    expect(lookTargets(p, [], 10)).toEqual({ clips: ['one'], found: true, locked: false });
    expect(lookTargets(p, [], 60).clips).toEqual(['logo']);
    expect(lookTargets(p, [], 150).clips).toEqual(['two']);
    // Sound alone is no picture to put it on.
    expect(lookTargets(p, ['sound'], 150)).toEqual({ clips: ['two'], found: true, locked: false });
  });

  it('with none selected are not the logo in its corner, nor when the film under it is locked', () => {
    const { p, below } = film();
    const corner = change(p, 'logo', { scaleX: 0.2, scaleY: 0.2, x: 0.38, y: -0.38 });
    expect(lookTargets(corner, [], 60).clips).toEqual(['one']);
    expect(lookTargets(corner, ['logo'], 60).clips).toEqual(['logo']);
    const locked = applyEdits(corner, [{ op: 'updateTrack', id: below.id, patch: { locked: true } }]);
    expect(lookTargets(locked, [], 60)).toEqual({ clips: [], found: true, locked: true });
    // With nothing else of the film there it is what is meant.
    expect(lookTargets(change(corner, 'one', { enabled: false }), [], 60).clips).toEqual(['logo']);
  });

  it('are the last ones of the film with the playhead at its very end, where the last picture stays', () => {
    const { p } = film();
    expect(lookTargets(change(p, 'layer', { duration: 200 }), [], 200).clips).toEqual(['two']);
    expect(lookTargets(change(p, 'layer', { duration: 200 }), [], 201).clips).toEqual([]);
  });

  it('are another clip with a picture only where nothing of the film is', () => {
    const { p } = film();
    expect(lookTargets(p, [], 250).clips).toEqual(['layer']);
    expect(lookTargets(p, [], 400)).toEqual({ clips: [], found: true, locked: false });
  });

  it('leave out what is hidden or switched off', () => {
    const { p, above } = film();
    const hidden = applyEdits(p, [{ op: 'updateTrack', id: above.id, patch: { hidden: true } }]);
    expect(lookTargets(hidden, [], 60).clips).toEqual(['one']);
    expect(lookTargets(change(p, 'logo', { enabled: false }), [], 60).clips).toEqual(['one']);
  });

  it('leave out locked tracks, and say when that leaves none', () => {
    const { p, below, above, layer } = film();
    const lock = (q: Project, ...ids: string[]): Project =>
      applyEdits(
        q,
        ids.map((id): Edit => ({ op: 'updateTrack', id, patch: { locked: true } })),
      );
    expect(lookTargets(lock(p, above.id), [], 60).clips).toEqual(['one']);
    expect(lookTargets(lock(p, below.id), ['one', 'logo'], 0)).toEqual({
      clips: ['logo'],
      found: false,
      locked: false,
    });
    expect(lookTargets(lock(p, below.id), ['one'], 0)).toEqual({ clips: [], found: false, locked: true });
    const nothing = { clips: [], found: true, locked: true };
    expect(lookTargets(lock(p, below.id, layer.id), [], 150)).toEqual(nothing);
    // The title over a locked film is not what somebody means either.
    expect(lookTargets(lock(p, below.id), [], 10)).toEqual(nothing);
  });
});

describe('putting a look on', () => {
  it('writes only where something changes, and takes it off again', () => {
    const { p } = film();
    const given = applyEdits(p, lookEdits(p, ['one', 'title', 'gone'], 'winter'));
    expect(looks(given)).toEqual(['winter', null, null, null, 'winter']);
    expect(lookEdits(given, ['one', 'title'], 'winter')).toEqual([]);
    expect(lookEdits(given, ['one', 'two'], 'winter').map((e) => 'id' in e && e.id)).toEqual(['two']);
    expect(looks(applyEdits(given, lookEdits(given, ['one', 'title'], null)))).toEqual(looks(p));
    expect(lookEdits(p, ['one'], null)).toEqual([]);
  });

  it('knows what the clips have in common', () => {
    const { p } = film();
    expect(sharedLook(p, ['one', 'two'])).toEqual({ look: null, on: false });
    expect(sharedLook(p, [])).toEqual({ look: null, on: false });
    const given = applyEdits(p, lookEdits(p, ['one', 'title'], 'winter'));
    expect(sharedLook(given, ['one', 'title', 'gone'])).toEqual({ look: 'winter', on: true });
    expect(sharedLook(given, ['one', 'two'])).toBeNull();
    const effects = given.clips.one.effects.map((e) => ({ ...e, enabled: false }));
    expect(sharedLook(change(given, 'one', { effects }), ['one', 'title'])).toEqual({
      look: 'winter',
      on: false,
    });
  });
});

describe('switching a look off', () => {
  it('leaves it and its strength on the clip, and writes only where something changes', () => {
    const { p } = film();
    const given = applyEdits(p, lookEdits(p, ['one', 'two'], 'winter'));
    const off = switched(given, 'one', false);
    expect(looks(off)).toEqual(['winter', 'winter', null, null, null]);
    expect([off.clips.one, off.clips.two].map((c) => lookOf(c)!.enabled)).toEqual([false, true]);
    expect(lookSwitched(off.clips.one, false)).toEqual({});
    expect(lookSwitched(off.clips.title, false)).toEqual({});
    expect(lookSwitched(off.clips.two, true)).toEqual({});
    expect(switched(off, 'one', true).clips).toEqual(given.clips);
  });
});

describe('what is said of it', () => {
  it('names the look, and counts more than one clip', () => {
    expect(lookNotice('goldenHour', 1)).toBe('Golden Hour added');
    expect(lookNotice('goldenHour', 4)).toBe('Golden Hour added to 4 clips');
    expect(lookNotice(null, 1)).toBe('Look removed');
    expect(lookNotice(null, 2)).toBe('Look removed from 2 clips');
    expect(lookNotice('from-tomorrow', 1)).toBe('A newer look added');
    // One that nobody had selected is named.
    expect(lookNotice('goldenHour', 1, 'beach.mp4')).toBe('Golden Hour added to “beach.mp4”');
    expect(lookNotice(null, 1, 'beach.mp4')).toBe('Look removed from “beach.mp4”');
  });

  it('says "all" only when none was left out', () => {
    expect(lookForAllNotice('winter', { clips: 12, locked: 0 })).toBe('Winter is now on all 12 clips.');
    expect(lookForAllNotice('winter', { clips: 3, locked: 1 })).toBe(
      'Winter is now on 3 clips. 1 more is on a locked track and stays as it is.',
    );
    expect(lookForAllNotice('winter', { clips: 3, locked: 2 })).toBe(
      'Winter is now on 3 clips. 2 more are on locked tracks and stay as they are.',
    );
  });
});

describe('one look for all clips', () => {
  it('goes on every other clip of the film, as strong as it is, and on nothing laid over it', () => {
    const { p } = film();
    const winter = change(p, 'one', withLook(p.clips.one, 'winter'));
    const effects = winter.clips.one.effects.map((e) => ({ ...e, params: { ...e.params, amount: 0.4 } }));
    // Somebody has animated the strength on the second clip: what it is given is what is to be seen.
    const from = change(change(winter, 'one', { effects }), 'two', {
      ...withLook(p.clips.two, 'silver'),
      keyframes: { 'fx:look:amount': [{ t: 0, v: 0, e: 'linear' }] },
    });
    const { edits, clips, locked } = lookForAll(from, 'one');
    expect([clips, locked]).toEqual([3, 0]);
    const all = applyEdits(from, edits);
    expect(looks(all)).toEqual(['winter', 'winter', null, 'winter', null]);
    expect(lookOf(all.clips.two)!.params.amount).toBe(0.4);
    expect(all.clips.two.keyframes).toEqual({});
    expect(hasOthersForLook(from, 'one')).toBe(true);
    expect(lookForAll(all, 'one').edits).toEqual([]);
    expect(hasOthersForLook(all, 'one')).toBe(false);
  });

  it('leaves the colours of a logo alone, and not somebody who is seen in a corner', () => {
    const { p, above } = film();
    const small = { scaleX: 0.3, scaleY: 0.3 };
    const face = makeClip('video', above.id, { id: 'face', start: 80, duration: 20, ...small });
    const corner = applyEdits(change(p, 'logo', small), [
      { op: 'addClip', clip: face },
      ...lookEdits(p, ['one'], 'winter'),
    ]);
    const { edits, clips } = lookForAll(corner, 'one');
    expect(clips).toBe(3);
    const all = applyEdits(corner, edits);
    expect(looks(all)).toEqual(['winter', 'winter', null, null, null]);
    expect(lookOf(all.clips.face)).toBeDefined();
    // One that grows to the whole frame is a picture of the film, wherever it begins.
    const grows = change(corner, 'logo', {
      keyframes: { scaleX: [key(0, 0.1), key(19, 1)], scaleY: [key(0, 0.1), key(19, 1)] },
    });
    expect(lookForAll(grows, 'one').clips).toBe(4);
  });

  it('leaves locked tracks as they are, and says how many clips that were', () => {
    const { p, above } = film();
    const winter = applyEdits(p, [
      ...lookEdits(p, ['one'], 'winter'),
      { op: 'updateTrack', id: above.id, patch: { locked: true } },
    ]);
    const { edits, clips, locked } = lookForAll(winter, 'one');
    expect([clips, locked]).toEqual([2, 1]);
    expect(looks(applyEdits(winter, edits))).toEqual(['winter', 'winter', null, null, null]);
  });

  it('has nothing to give from a clip without one', () => {
    const { p } = film();
    expect(lookForAll(p, 'one')).toEqual({ edits: [], clips: 0, locked: 0 });
    expect(lookForAll(p, 'gone').edits).toEqual([]);
    // Nor from one whose look is switched off: the others would show what it does not.
    const given = applyEdits(p, lookEdits(p, ['one'], 'winter'));
    const off = switched(given, 'one', false);
    expect(lookForAll(off, 'one')).toEqual({ edits: [], clips: 0, locked: 0 });
    expect(hasOthersForLook(off, 'one')).toBe(false);
  });
});
