/** Holes in the picture and an end that runs on: what the export dialog finds, and how it is repaired. */
import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  DEFAULT_TEXT,
  applyEdits,
  clipEnd,
  emptyProject,
  isRefused,
  makeClip,
  makeCompound,
  makeTrack,
  rootOf,
  sequenceEnd,
  viewOf,
  type Asset,
  type Clip,
  type ClipType,
  type Edit,
  type ID,
  type Project,
  type Track,
  type TrackKind,
} from '@tandem/core';
import {
  describeBlack,
  describeBlacks,
  describeLength,
  findBlack,
  soundEnd,
  type Black,
} from '../src/features/export/black';
import {
  closeAllBlack,
  closeBlack,
  enableEdits,
  endAt,
  showEdits,
} from '../src/features/export/blackRepairs';

const asset = (id: ID, init: Partial<Asset> = {}): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.mp4`,
  kind: 'video',
  duration: 600,
  width: 1920,
  height: 1080,
  fps: 30,
  hasVideo: true,
  hasAudio: true,
  createdAt: 1,
  ...init,
});
const track = (id: ID, kind: TrackKind, order: number): Edit => ({
  op: 'addTrack',
  track: { ...makeTrack(kind, order), id },
});
/** Thirty frames a second, two tracks of each kind. */
const EMPTY = applyEdits(emptyProject(), [
  { op: 'addAsset', asset: asset('film') },
  { op: 'addAsset', asset: asset('logo', { kind: 'image', width: 200, height: 200 }) },
  { op: 'addAsset', asset: asset('banner', { kind: 'image', width: 1920, height: 200 }) },
  track('v1', 'video', 0),
  track('v2', 'video', 1),
  track('a1', 'audio', 0),
  track('a2', 'audio', 1),
]);

const put = (type: ClipType, on: ID, id: ID, from: number, to: number, init: Partial<Clip> = {}): Edit => ({
  op: 'addClip',
  clip: makeClip(type, on, {
    id,
    start: from,
    duration: to - from,
    ...(type === 'video' || type === 'audio' ? { assetId: 'film' } : {}),
    ...init,
  }),
});
const shot = (id: ID, from: number, to: number, init: Partial<Clip> = {}) =>
  put('video', init.trackId ?? 'v1', id, from, to, init);
const music = (id: ID, from: number, to: number, init: Partial<Clip> = {}) =>
  put('audio', init.trackId ?? 'a2', id, from, to, init);
const title = (id: ID, from: number, to: number, init: Partial<Clip> = {}) =>
  put('text', init.trackId ?? 'v2', id, from, to, { text: { ...DEFAULT_TEXT, content: 'Title' }, ...init });
const film = (...edits: Edit[]): Project => applyEdits(EMPTY, edits);
/** Keyframes of a clip, each a frame of it and the value there. */
const keys = (...at: [t: number, v: number][]) => at.map(([t, v]) => ({ t, v, e: 'linear' as const }));
const set = (p: Project, id: ID, patch: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch }]);

/** `100-130 middle gap` for each. */
const said = (list: Black[]): string[] => list.map((b) => `${b.from}-${b.to} ${b.place} ${b.cause.kind}`);
const found = (p: Project, from?: number, to?: number): string[] => said(findBlack(p, from, to));

/** The clips `ids` made into a compound clip. Its picture has the id that comes back. */
function wrapped(p: Project, ids: ID[]): { p: Project; pic: ID; seq: ID } {
  const made = makeCompound(p, ids, { name: 'Scene', now: 1_700_000_000_000 });
  if (isRefused(made)) throw new Error(made.refused);
  const q = applyEdits(p, made.edits);
  const pic = Object.values(q.clips).find((c) => c.type === 'video' && c.seqId !== null)!;
  return { p: q, pic: pic.id, seq: pic.seqId! };
}
const inside = (p: Project, seq: ID, ...edits: Edit[]): Project => rootOf(applyEdits(viewOf(p, seq), edits));

describe('holes in the picture', () => {
  it('are found between two shots, before the first, and nowhere else', () => {
    expect(found(film(shot('a', 0, 100), shot('b', 130, 200)))).toEqual(['100-130 middle gap']);
    expect(found(film(shot('a', 40, 100), shot('b', 100, 200)))).toEqual(['0-40 start gap']);
    expect(found(film(shot('a', 0, 100), shot('b', 100, 200)))).toEqual([]);
    // One frame is a flash, and the hardest to see on the timeline.
    expect(found(film(shot('a', 0, 100), shot('b', 101, 200)))).toEqual(['100-101 middle gap']);
    expect(found(EMPTY)).toEqual([]);
  });

  it('are where no track has a picture', () => {
    const two = [shot('a', 0, 100), shot('b', 200, 300)];
    expect(found(film(...two, shot('over', 90, 210, { trackId: 'v2' })))).toEqual([]);
    expect(found(film(...two, shot('over', 120, 210, { trackId: 'v2' })))).toEqual(['100-120 middle gap']);
    expect(found(film(...two, put('solid', 'v2', 'red', 100, 200)))).toEqual([]);
    // What nobody sees fills nothing.
    expect(found(film(...two, put('adjustment', 'v2', 'grade', 100, 200)))).toEqual(['100-200 middle gap']);
    expect(found(film(...two, shot('over', 100, 200, { trackId: 'v2', opacity: 0 })))).toHaveLength(1);
    const never = { trackId: 'v2', keyframes: { opacity: keys([0, 0], [99, 0]) } };
    expect(found(film(...two, shot('over', 100, 200, never)))).toHaveLength(1);
    expect(found(film(...two, music('m', 0, 300)))).toEqual(['100-200 middle gap']);
  });

  it('are held within the stretch that is exported, and know how far they reach', () => {
    const p = film(shot('a', 0, 100), shot('b', 200, 300));
    expect(findBlack(p, 150, 400)).toEqual([
      { from: 150, to: 200, start: 100, end: 200, place: 'middle', cause: { kind: 'gap' } },
    ]);
    expect(found(p, 0, 100)).toEqual([]);
    expect(found(p, 200, 300)).toEqual([]);
  });

  it('say so where a clip is there that is switched off, or on a hidden track', () => {
    const three = film(shot('a', 0, 100), shot('b', 100, 160), shot('c', 160, 200));
    expect(findBlack(set(three, 'b', { enabled: false }))[0]).toMatchObject({
      from: 100,
      to: 160,
      cause: { kind: 'off', clipIds: ['b'] },
    });
    const p = film(shot('a', 0, 100), shot('b', 100, 160, { trackId: 'v2' }), shot('c', 160, 200));
    const hidden = applyEdits(p, [{ op: 'updateTrack', id: 'v2', patch: { hidden: true } }]);
    expect(findBlack(hidden)[0].cause).toEqual({ kind: 'hidden', trackId: 'v2' });
    // Several of them, on either way of not being seen, make up one hole between them.
    const many = film(...[0, 50, 100, 150].map((at) => shot(`s${at}`, at, at + 50)));
    const off = set(set(many, 's50', { enabled: false }), 's100', { enabled: false });
    expect(findBlack(off)[0].cause).toEqual({ kind: 'off', clipIds: ['s50', 's100'] });
    const all = applyEdits(many, [{ op: 'updateTrack', id: 'v1', patch: { hidden: true } }]);
    expect(findBlack(all).map((b) => [b.from, b.to, b.cause])).toEqual([
      [0, 200, { kind: 'hidden', trackId: 'v1' }],
    ]);
    // A scrap of a clip in a long hole is not what belongs there.
    const scrap = film(shot('a', 0, 100), shot('x', 100, 110, { enabled: false }), shot('b', 200, 300));
    expect(found(scrap)).toEqual(['100-200 middle gap']);
    // Nor is a caption, or a clip that would not be seen on its hidden track either.
    const off100 = { trackId: 'v2', enabled: false };
    const holed = [shot('a', 0, 100), shot('b', 200, 300)];
    const under = (patch: Partial<Track>, clip: Edit) =>
      applyEdits(film(...holed, clip), [{ op: 'updateTrack', id: 'v2', patch }]);
    expect(found(under({ name: 'Captions' }, title('t', 100, 200, off100)))).toEqual(['100-200 middle gap']);
    expect(found(under({ hidden: true }, shot('x', 100, 200, off100)))).toEqual(['100-200 middle gap']);
  });

  it('are the whole film where nothing in it has a picture', () => {
    expect(found(film(music('m', 0, 300)))).toEqual(['0-300 all gap']);
    const off = film(shot('a', 0, 100, { enabled: false }), music('m', 0, 100));
    expect(found(off)).toEqual(['0-100 all off']);
  });
});

describe('black that somebody wanted', () => {
  const fade = { type: 'dissolve', duration: 30, params: {} };

  it('is a fade out of black or into it', () => {
    expect(found(film(shot('a', 0, 100, { transIn: fade, transOut: fade })))).toEqual([]);
    // And a pause of up to two seconds beside one, at either side, by a transition or by keyframes.
    expect(found(film(shot('a', 0, 100, { transOut: fade }), shot('b', 150, 300)))).toEqual([]);
    expect(found(film(shot('a', 0, 100), shot('b', 160, 300, { transIn: fade })))).toEqual([]);
    expect(found(film(shot('a', 0, 100), shot('b', 161, 300, { transIn: fade })))).toHaveLength(1);
    const keyed = shot('b', 130, 300, { keyframes: { opacity: keys([0, 0], [20, 1]) } });
    expect(found(film(shot('a', 0, 100), keyed))).toEqual([]);
    const out = shot('a', 0, 100, { keyframes: { opacity: keys([80, 1], [99, 0]) } });
    expect(found(film(out, shot('b', 130, 300)))).toEqual([]);
    expect(found(film(shot('a', 0, 100, { transOut: fade }), music('m', 0, 140)))).toEqual([]);
    // It is enough that one of those that end or begin there fades.
    const v2 = { trackId: 'v2' };
    const [a, b] = [shot('a', 0, 100), shot('b', 150, 300)];
    expect(found(film(a, shot('c', 50, 100, { ...v2, transOut: fade }), b))).toEqual([]);
    expect(found(film(a, b, shot('c', 150, 200, { ...v2, transIn: fade })))).toEqual([]);
  });

  it('is a title on black, with a pause before it and after it', () => {
    expect(found(film(title('t', 0, 90), shot('a', 90, 200)))).toEqual([]);
    expect(found(film(title('t', 30, 90), shot('a', 120, 200)))).toEqual([]);
    expect(found(film(shot('a', 0, 100), title('t', 100, 400), music('m', 0, 420)))).toEqual([]);
    expect(found(film(shot('a', 0, 100), title('t', 130, 190), shot('b', 300, 400)))).toEqual([
      '190-300 middle gap',
    ]);
    // A title without a word is none.
    const blank = { text: { ...DEFAULT_TEXT, content: '  ' } };
    expect(found(film(title('t', 0, 90, blank), shot('a', 90, 200)))).toEqual(['0-90 start gap']);
  });

  it('is a film of nothing but words', () => {
    const words = [title('one', 60, 120), title('two', 300, 360), music('m', 0, 900)];
    expect(found(film(...words))).toEqual([]);
    const p = film(title('line', 60, 120), music('m', 0, 900));
    expect(found(applyEdits(p, [{ op: 'updateTrack', id: 'v2', patch: { name: 'Captions' } }]))).toEqual([]);
  });

  it('is not what lies under captions, or under a logo that stays in the corner', () => {
    const holed = [shot('a', 0, 100), shot('b', 130, 200)];
    const captions = applyEdits(film(...holed, title('t', 90, 125)), [
      { op: 'updateTrack', id: 'v2', patch: { name: 'Captions' } },
    ]);
    expect(found(captions)).toEqual(['100-130 middle gap']);
    const logo = (from: number, to: number, init: Partial<Clip> = {}) =>
      put('image', 'v2', 'logo', from, to, { assetId: 'logo', fit: 'none', ...init });
    expect(found(film(...holed, logo(0, 200)))).toEqual(['100-130 middle gap']);
    expect(found(film(...holed, logo(20, 180)))).toEqual(['100-130 middle gap']);
    // It is a picture where it is as large as one, and fills the hole where it was put into it.
    expect(found(film(...holed, logo(0, 200, { fit: 'contain' })))).toEqual([]);
    expect(found(film(...holed, logo(100, 130)))).toEqual([]);
    // It counts by what is seen of it, and as a picture where its size changes.
    expect(found(film(...holed, logo(0, 200, { assetId: 'banner', fit: 'contain' })))).toHaveLength(1);
    const strip = { trackId: 'v2', cropL: 0.5, cropR: 0.3 };
    expect(found(film(...holed, shot('strip', 0, 200, strip)))).toHaveLength(1);
    const grows = { keyframes: { scaleX: keys([0, 1], [199, 9]) } };
    expect(found(film(...holed, logo(0, 200, grows)))).toEqual([]);
    // To the end of the music, under the logo alone.
    expect(found(film(shot('a', 0, 100), logo(0, 300), music('m', 0, 300)))).toEqual(['100-300 end gap']);
  });
});

describe('an end that runs on', () => {
  it('begins with the last picture', () => {
    const p = film(shot('a', 0, 100), music('m', 0, 400));
    expect(found(p)).toEqual(['100-400 end gap']);
    expect(soundEnd(p)).toBe(400);
    // Something that is neither seen nor heard makes a film longer as well.
    const silent = film(shot('a', 0, 100), music('m', 0, 400, { enabled: false }));
    expect(found(silent)).toEqual(['100-400 end gap']);
    expect(soundEnd(silent)).toBe(0);
  });

  it('ends with the picture: what sounds across it is cut there and fades out', () => {
    const p = film(shot('a', 0, 300), music('m', 0, 900), music('b', 240, 310, { trackId: 'a1' }));
    const q = applyEdits(p, endAt(p, 300));
    expect(sequenceEnd(q)).toBe(300);
    expect(found(q)).toEqual([]);
    expect(q.clips.m).toMatchObject({ start: 0, duration: 300, fadeOut: 60, sourceIn: 0 });
    // No longer than what was cut off, nor than half of what is left.
    expect(q.clips.b).toMatchObject({ start: 240, duration: 60, fadeOut: 10 });
    expect(q.clips.a).toEqual(p.clips.a);
    // A fade that was there stays as long as it was.
    const faded = set(p, 'm', { fadeOut: 15 });
    expect(applyEdits(faded, endAt(faded, 300)).clips.m.fadeOut).toBe(15);
  });

  it('is left alone where that would not end the film', () => {
    const p = film(shot('a', 0, 300), music('m', 0, 900));
    expect(
      endAt(film(shot('a', 0, 300), music('m', 0, 900), music('n', 400, 500, { trackId: 'a1' })), 300),
    ).toEqual([]);
    const locked = applyEdits(p, [{ op: 'updateTrack', id: 'a2', patch: { locked: true } }]);
    expect(endAt(locked, 300)).toEqual([]);
    expect(
      endAt(film(shot('a', 0, 300), shot('x', 300, 400, { enabled: false }), music('m', 0, 900)), 300),
    ).toEqual([]);
    expect(endAt(p, 900)).toEqual([]);
  });
});

describe('a compound clip', () => {
  const base = film(shot('x', 0, 100), shot('a', 100, 160), shot('b', 190, 250), shot('y', 250, 300));

  it('has its holes inside, and says where to look for them', () => {
    expect(found(base)).toEqual(['160-190 middle gap']);
    const { p, pic, seq } = wrapped(base, ['a', 'b']);
    expect(findBlack(p)).toEqual([
      {
        from: 160,
        to: 190,
        start: 160,
        end: 190,
        place: 'middle',
        cause: { kind: 'inside', clipId: pic, seq, at: 160 },
      },
    ]);
    // Whichever way it is played, and however fast.
    const fast = set(p, pic, { speed: 2, duration: 75 });
    expect(found(fast)).toEqual(['130-145 middle inside', '175-250 middle gap']);
    const back = findBlack(set(p, pic, { reverse: true }));
    expect(said(back)).toEqual(['160-190 middle inside']);
    expect(back[0].cause).toMatchObject({ at: 189 });
  });

  it('is judged by what is in it, like the timeline itself', () => {
    const { p, seq } = wrapped(base, ['a', 'b']);
    const v = Object.values(viewOf(p, seq).clips).find((c) => c.id === 'a' || c.start === 100)!.trackId;
    expect(found(inside(p, seq, put('solid', v, 'red', 160, 190)))).toEqual([]);
    const over = applyEdits(p, [shot('over', 150, 200, { trackId: 'v2' })]);
    expect(found(over)).toEqual([]);
    const fade = { type: 'dissolve', duration: 10, params: {} };
    const b = Object.values(viewOf(p, seq).clips).find((c) => c.start === 190)!;
    expect(found(inside(p, seq, { op: 'updateClip', id: b.id, patch: { transIn: fade } }))).toEqual([]);
    // A title card that was made into a compound clip is one still.
    const card = wrapped(film(title('t', 0, 90), shot('a', 90, 200)), ['t']);
    expect(found(card.p)).toEqual([]);
  });

  it('fades where what is seen of its contents does, whichever way it is played', () => {
    const fade = { type: 'dissolve', duration: 10, params: {} };
    const parts = [shot('x', 0, 60), shot('a', 100, 160), shot('b', 160, 250, { transOut: fade })];
    const { p, pic } = wrapped(film(...parts), ['a', 'b']);
    expect(found(p)).toEqual(['60-100 middle gap']);
    // Backwards the fade comes first, right behind the hole.
    expect(found(set(p, pic, { reverse: true }))).toEqual([]);
    // Cut off with the first frames of the clip, a fade is not seen.
    const [x, a, b] = [shot('x', 0, 60), shot('a', 100, 160, { transIn: fade }), shot('b', 160, 250)];
    const w = wrapped(film(x, a, b), ['a', 'b']);
    expect(found(w.p)).toEqual([]);
    const later = w.p.clips[w.pic].sourceIn + 20 / 30;
    const cut = set(w.p, w.pic, { start: 100, duration: 130, sourceIn: later });
    expect(found(cut)).toEqual(['60-100 middle gap']);
  });

  it('that holds a title lies on the picture like the title', () => {
    const parts = [shot('a', 0, 100), shot('b', 130, 200), title('t', 0, 200)];
    expect(found(film(...parts))).toEqual(['100-130 middle gap']);
    expect(found(wrapped(film(...parts), ['t']).p)).toHaveLength(1);
  });

  it('is told of once for a hole, whatever begins on another track meanwhile', () => {
    const { p, pic } = wrapped(film(shot('a', 0, 100), shot('b', 200, 300)), ['a', 'b']);
    // A second one over a part of the hole in the first, with nothing in it.
    const { seq, p: other } = wrapped(film(shot('n', 150, 180)), ['n']);
    const withBoth = applyEdits(p, [
      { op: 'addSequence', sequence: other.sequences[seq] },
      put('video', 'v2', 'second', 150, 180, { assetId: null, seqId: seq }),
    ]);
    expect(findBlack(withBoth).map((b) => [b.from, b.to, b.cause])).toEqual([
      [100, 200, { kind: 'inside', clipId: pic, seq: p.clips[pic].seqId, at: 100 }],
    ]);
  });

  it('is told apart from the timeline where a hole goes on beyond it', () => {
    const { p, pic } = wrapped(film(shot('a', 0, 100), music('m', 0, 130), shot('b', 160, 200)), ['a', 'm']);
    expect(clipEnd(p.clips[pic])).toBe(130);
    expect(found(p)).toEqual(['100-130 middle inside', '130-160 middle gap']);
  });

  it('that has lost its contents, or shows itself, is no hole', () => {
    const { p, pic } = wrapped(base, ['a', 'b']);
    expect(found(set(p, pic, { seqId: 'gone' }))).toEqual([]);
    // Emptied, it is one.
    const { p: q, seq } = wrapped(base, ['a']);
    const ids = Object.keys(viewOf(q, seq).clips);
    const empty = inside(q, seq, ...ids.map((id): Edit => ({ op: 'removeClip', id })));
    expect(found(empty)).toEqual(['100-160 middle inside', '160-190 middle gap']);
  });

  it('is looked into to an end, however much is nested in it', () => {
    let p = film(...Array.from({ length: 40 }, (_, i) => shot(`s${i}`, i * 20, i * 20 + 10)));
    for (let depth = 0; depth < 4; depth++) {
      const { p: q, seq } = wrapped(p, Object.keys(p.clips));
      const length = sequenceEnd(q);
      const again = (i: number): Edit =>
        shot(`d${depth}-${i}`, i * length, (i + 1) * length, { assetId: null, seqId: seq });
      p = applyEdits(
        q,
        Array.from({ length: 12 }, (_, i) => again(i + 1)),
      );
    }
    // A million holes. The first ones are found, and the search does not go through all of them.
    const list = findBlack(p);
    expect(said(list.slice(0, 1))).toEqual(['10-20 middle inside']);
    expect(list.length).toBeLessThan(6000);
  });
});

describe('closing holes', () => {
  const holed = film(
    shot('a', 0, 100),
    shot('b', 130, 200),
    shot('c', 260, 300),
    title('t', 270, 290),
    music('m', 0, 300),
  );

  it('takes one away, with everything after it', () => {
    const r = closeBlack(holed, findBlack(holed)[0]);
    expect(r).toMatchObject({ refused: null, spans: [{ from: 100, by: -30 }] });
    const q = applyEdits(holed, r.edits);
    expect(['a', 'b', 'c', 't', 'm'].map((id) => q.clips[id].start)).toEqual([0, 100, 230, 240, 0]);
    expect(found(q)).toEqual(['170-230 middle gap', '270-300 end gap']);
  });

  it('takes all of them away in one step', () => {
    const list = findBlack(holed);
    const r = closeAllBlack(holed, list);
    expect(r.closed).toBe(2);
    expect(r.spans).toEqual([
      { from: 200, by: -60 },
      { from: 100, by: -30 },
    ]);
    // Every clip is moved once, to where it belongs.
    expect(new Set(r.edits.map((e) => (e.op === 'updateClip' ? e.id : ''))).size).toBe(r.edits.length);
    const q = applyEdits(holed, r.edits);
    expect(['a', 'b', 'c', 't', 'm'].map((id) => q.clips[id].start)).toEqual([0, 100, 170, 180, 0]);
    expect(found(q)).toEqual(['210-300 end gap']);
  });

  it('leaves the ones that cannot be, and says why of each', () => {
    const locked = applyEdits(holed, [{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    expect(closeBlack(locked, findBlack(locked)[0])).toEqual({
      edits: [],
      refused: 'Unlock V1 to close this gap.',
      spans: [],
    });
    expect(closeAllBlack(locked, findBlack(locked))).toMatchObject({ edits: [], closed: 0 });
  });
});

describe('a clip that is switched off', () => {
  it('is switched on, with its sound', () => {
    const p = film(
      shot('a', 0, 100),
      shot('b', 100, 200, { enabled: false, linkId: 'l' }),
      music('s', 100, 200, { enabled: false, linkId: 'l' }),
      shot('c', 200, 300),
    );
    const r = enableEdits(p, ['b']);
    expect(r.refused).toBeNull();
    const q = applyEdits(p, r.edits);
    expect([q.clips.b.enabled, q.clips.s.enabled]).toEqual([true, true]);
    expect(found(q)).toEqual([]);
    const locked = applyEdits(p, [{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    expect(enableEdits(locked, ['b'])).toEqual({ edits: [], refused: 'Unlock V1 to enable this clip.' });
  });
});

describe('what is said of them', () => {
  const words = (p: Project, from = 0, to = sequenceEnd(p)): string[] => {
    const list = findBlack(p, from, to);
    return [describeBlacks(p, list, from, to), ...list.map((b) => describeBlack(p, b, soundEnd(p)))];
  };

  it('is how long they are and where', () => {
    const at = { fpsNum: 30, fpsDen: 1 };
    expect([1, 3, 30, 45, 100, 1798, 1800, 1920].map((n) => describeLength(n, at))).toEqual([
      '1 frame',
      '3 frames',
      '1 s',
      '1.5 s',
      '3.3 s',
      '59.9 s',
      '1:00',
      '1:04',
    ]);
    expect(words(film(shot('a', 15, 100), shot('b', 190, 300), music('m', 0, 2220)))).toEqual([
      'The picture is black in 3 places.',
      '15 frames at the start',
      '3 s between two clips',
      '1:04 at the end, while the sound goes on',
    ]);
    expect(words(film(shot('a', 0, 100), music('m', 0, 130, { enabled: false })))).toEqual([
      'The picture is black in one place.',
      '1 s at the end, without a sound',
    ]);
  });

  it('is what is the matter there, by the name it has on the timeline', () => {
    const p = film(shot('a', 0, 100), shot('b', 100, 160, { name: 'dusk.mp4' }), shot('c', 160, 200));
    const off = set(p, 'b', { enabled: false });
    expect(words(off)[1]).toBe('2 s, where “dusk.mp4” is disabled');
    expect(words(set(off, 'c', { enabled: false }))[1]).toBe('3.3 s at the end, where 2 clips are disabled');
    const hidden = applyEdits(p, [{ op: 'updateTrack', id: 'v1', patch: { hidden: true } }]);
    expect(words(hidden)).toEqual([
      'The picture is black from start to end.',
      '6.7 s, where track V1 is hidden',
    ]);
    expect(found(applyEdits(hidden, showEdits('v1')))).toEqual([]);
    const holed = film(shot('a', 0, 100), shot('b', 130, 200));
    expect(words(wrapped(holed, ['a', 'b']).p)[1]).toBe('1 s inside “Scene”');
  });

  it('speaks of what is exported, and does not call another colour black', () => {
    const p = film(shot('a', 0, 100), shot('b', 200, 300));
    expect(words(p, 100, 130)).toEqual(['The picture is black from start to end.', '1 s between two clips']);
    const blue = applyEdits(p, [{ op: 'settings', patch: { background: '#1020ff' } }]);
    expect(words(blue)[0]).toBe('Only the background is seen in one place.');
  });
});
