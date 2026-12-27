import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  clipEnd,
  clipsOnTrack,
  crossfadeAt,
  cutTransitionWindow,
  handles,
  mediaAt,
  mediaExtent,
  slideClips,
  slideRange,
  slipClips,
  slipRange,
  sourceTimeAt,
  type Clip,
  type ID,
  type Project,
} from '../src';
import { clip, make, MEDIA, put, random, stage } from './compound-helpers';
import { overlaps, randomRamp } from './helpers';

const KINDS = ['plain', 'fast', 'reversed', 'ramp', 'ramp reversed', 'frozen', 'still', 'compound'] as const;
type Kind = (typeof KINDS)[number];

/** A stage with a compound clip of 240 frames far behind everything, whose sequence rows can show. */
const [STAGE, SCENE] = ((): [Project, Clip] => {
  const inner = [0, 1, 2].map((i) => clip(`in${i}`, 'solid', 'v3', 9000 + i * 80, 80));
  const { q, pic } = make(put(stage(), ...inner), ['in0', 'in1', 'in2']);
  return [q, pic!];
})();

/** What a clip shows at a frame of the timeline, in seconds of its file. */
const shows = (p: Project, c: Clip, frame: number): number => sourceTimeAt(c, frame - c.start, p);

/** Clips `k0`, `k1`, … on V1, of kinds that chance has chosen: each touches the next, or has a gap before it. */
function row(rng: () => number, n: number, gaps: boolean): { p: Project; ids: ID[]; kinds: Kind[] } {
  const int = (a: number, b: number): number => a + Math.floor(rng() * (b - a + 1));
  const kinds = Array.from({ length: n }, () => KINDS[int(0, KINDS.length - 1)]);
  let at = int(0, 40);
  const clips = kinds.map((kind, i) => {
    const duration = int(10, 60);
    if (gaps && rng() < 0.4) at += int(1, 30);
    const start = at;
    at += duration;
    if (kind === 'still') return clip(`k${i}`, 'image', 'v1', start, duration);
    if (kind === 'compound')
      return clip(`k${i}`, 'video', 'v1', start, duration, {
        assetId: null,
        seqId: SCENE.seqId,
        sourceIn: SCENE.sourceIn + int(0, 180) / 30,
      });
    return clip(`k${i}`, 'video', 'v1', start, duration, {
      // Near enough to the ends of the file for them to be met.
      sourceIn: rng() < 0.5 ? int(0, 40) / 30 : 590 + int(0, 30) / 30,
      speed: kind === 'fast' ? 2 : 1,
      reverse: kind.endsWith('reversed'),
      freeze: kind === 'frozen',
      ramp: kind.startsWith('ramp') ? randomRamp(rng) : null,
    });
  });
  return { p: put(STAGE, ...clips), ids: clips.map((c) => c.id), kinds };
}

/** Whether a clip shows nothing that its file does not have, at any of its frames. */
function onMedia(p: Project, c: Clip): boolean {
  const extent = mediaExtent(p, c);
  if (!extent || c.freeze) return true;
  const { head, tail } = handles(c, extent, p);
  const ends = [shows(p, c, c.start), shows(p, c, clipEnd(c) - 1)];
  return head >= 0 && tail >= 0 && ends.every((s) => s >= extent.start - 1e-3 && s <= extent.end + 1e-3);
}

describe('how far clips can be slipped', () => {
  it('is what the one with the least left over has, so that a pair stays together', () => {
    // The sound begins at the start of the file, the picture ten frames on.
    const p = put(
      stage(),
      clip('pic', 'video', 'v1', 0, 60, { sourceIn: 10 / 30 }),
      clip('snd', 'audio', 'a1', 0, 60, { sourceIn: 0 }),
    );
    expect(slipRange(p, ['pic'])).toEqual({ min: -10, max: MEDIA.duration * 30 - 70 });
    expect(slipRange(p, ['pic', 'snd'])).toEqual({ min: 0, max: MEDIA.duration * 30 - 70 });
    expect(slipClips(p, ['pic', 'snd'], slipRange(p, ['pic', 'snd']).min)).toEqual([]);
  });

  it('is nothing for what has no file or stands still, which does not hold the others up', () => {
    const p = put(
      stage(),
      clip('still', 'image', 'v1', 0, 60),
      clip('held', 'video', 'v1', 60, 60, { sourceIn: 3, freeze: true }),
      clip('pic', 'video', 'v1', 120, 60, { sourceIn: 1 }),
    );
    expect(slipRange(p, ['still', 'held'])).toEqual({ min: 0, max: 0 });
    expect(slipRange(p, [])).toEqual({ min: 0, max: 0 });
    expect(slipRange(p, ['still', 'held', 'pic'])).toEqual(slipRange(p, ['pic']));
  });

  it('ends at the beginning of a file whose length is not known', () => {
    const lost = { assetId: 'gone', sourceIn: 1 };
    const p = put(
      stage(),
      clip('on', 'video', 'v1', 0, 60, lost),
      clip('back', 'video', 'v1', 60, 60, { ...lost, reverse: true }),
      clip('ramp', 'video', 'v1', 120, 60, {
        ...lost,
        ramp: [
          { m: 0, v: 1 },
          { m: 2, v: 2 },
        ],
      }),
    );
    expect(slipRange(p, ['on'])).toEqual({ min: -30, max: 1e9 });
    expect(slipRange(p, ['back'])).toEqual({ min: -1e9, max: 30 });
    // On its way to twice the speed the ramp comes to the first second of the file sooner than that.
    const { min, max } = slipRange(p, ['ramp']);
    expect([shows(p, p.clips.ramp, 120 + min) >= 0, mediaAt(p.clips.ramp, min - 1, p) < 0, max]).toEqual([
      true,
      true,
      1e9,
    ]);
  });

  it('is what every kind of clip can be slipped by to the frame, and not a frame more', () => {
    const rng = random(7);
    const met = new Set<string>();
    for (let n = 0; n < 1500; n++) {
      const { p, ids, kinds } = row(rng, 1, false);
      const [id] = ids;
      const was = p.clips[id];
      const range = slipRange(p, ids);
      if (kinds[0] === 'still' || kinds[0] === 'frozen') {
        expect(range).toEqual({ min: 0, max: 0 });
        continue;
      }
      // Chance can lay a clip past the end of its file, where nothing is to be measured.
      if (!onMedia(p, was)) continue;
      const side = rng() < 0.5 ? range.min : range.max;
      const near = Math.abs(side) <= 200;
      const by = near ? side : Math.round((rng() - 0.5) * 100);
      if (by < range.min || by > range.max) continue;
      const now = applyEdits(p, slipClips(p, ids, by)).clips[id];
      for (let f = was.start; f < clipEnd(was); f += 7)
        expect(shows(p, now, f), `${n} ${kinds[0]} by ${by}`).toBeCloseTo(shows(p, was, f + by), 2);
      expect(onMedia(p, now), `${n} ${kinds[0]} by ${by}`).toBe(true);
      if (!near) continue;
      // Beyond the range the file ends: it moves on by less than a frame, however fast it runs there.
      const over = applyEdits(p, slipClips(p, ids, by + Math.sign(by))).clips[id];
      const frame = (was.ramp ? 10 : was.speed) / 30;
      expect(Math.abs(over.sourceIn - now.sourceIn)).toBeLessThan(frame + 1e-6);
      met.add(kinds[0]);
    }
    expect([...met].sort()).toEqual(['compound', 'fast', 'plain', 'ramp', 'ramp reversed', 'reversed']);
  });
});

describe('sliding clips between their neighbours', () => {
  it('moves the clip, and the two beside it give and take', () => {
    const p = put(
      stage(),
      clip('a', 'video', 'v1', 0, 100, { sourceIn: 1 }),
      clip('b', 'video', 'v1', 100, 50, { sourceIn: 7 }),
      clip('c', 'video', 'v1', 150, 100, { sourceIn: 2 }),
      clip('d', 'video', 'v1', 250, 50, { sourceIn: 3 }),
    );
    expect(slideRange(p, ['b'])).toEqual({ min: -60, max: 99 });
    const q = applyEdits(p, slideClips(p, ['b'], 20));
    expect(q.clips.a).toEqual({ ...p.clips.a, duration: 120 });
    expect(q.clips.b).toEqual({ ...p.clips.b, start: 120 });
    expect(q.clips.c).toMatchObject({ start: 170, duration: 80 });
    expect(q.clips.c.sourceIn).toBeCloseTo(2 + 20 / 30, 6);
    expect(q.clips.d).toBe(p.clips.d);
    // As far as it goes, and no further. The other way it is the file of the one behind that ends.
    expect(slideClips(p, ['b'], 500)).toEqual(slideClips(p, ['b'], 99));
    expect(applyEdits(p, slideClips(p, ['b'], -500)).clips.c).toMatchObject({ start: 90, sourceIn: 0 });
    expect(slideClips(p, ['b'], 0)).toEqual([]);
    expect(slideClips(p, [], 20)).toEqual([]);
    expect(slideClips(p, ['gone'], 20)).toEqual([]);
  });

  it('goes as far as the gap where there is one, and to the beginning of the timeline', () => {
    const p = put(
      stage(),
      clip('a', 'video', 'v1', 30, 50),
      clip('b', 'video', 'v1', 100, 50),
      clip('c', 'video', 'v1', 170, 50, { sourceIn: 3 }),
    );
    expect(slideRange(p, ['a'])).toEqual({ min: -30, max: 20 });
    expect(slideRange(p, ['b'])).toEqual({ min: -20, max: 20 });
    expect(slideRange(p, ['c'])).toEqual({ min: -20, max: 1e9 });
    // Nothing touches, so nothing but the clip itself changes.
    expect(slideClips(p, ['b'], 15)).toEqual([{ op: 'updateClip', id: 'b', patch: { start: 115 } }]);
  });

  it('moves clips that touch as one block, and takes along what lies between two of them', () => {
    const p = put(
      stage(),
      ...['a', 'b', 'c', 'd', 'e'].map((id, i) => clip(id, 'video', 'v1', i * 50, 50, { sourceIn: 5 + i })),
    );
    const block = applyEdits(p, slideClips(p, ['b', 'c'], 10));
    expect(['a', 'b', 'c', 'd', 'e'].map((id) => [block.clips[id].start, block.clips[id].duration])).toEqual([
      [0, 60],
      [60, 50],
      [110, 50],
      [160, 40],
      [200, 50],
    ]);
    // `c` lies between the two: both its cuts go along, and every frame of the timeline that it still
    // covers shows what it showed.
    const around = applyEdits(p, slideClips(p, ['b', 'd'], 10));
    expect(
      ['a', 'b', 'c', 'd', 'e'].map((id) => [around.clips[id].start, around.clips[id].duration]),
    ).toEqual([
      [0, 60],
      [60, 50],
      [110, 50],
      [160, 50],
      [210, 40],
    ]);
    expect(shows(p, around.clips.c, 120)).toBeCloseTo(shows(p, p.clips.c, 120), 6);
    expect(slideRange(p, ['b', 'd'])).toEqual({ min: -49, max: 49 });
    // It keeps its length, so however short it is, that is no limit.
    const short = put(
      stage(),
      ...[0, 50, 100, 103, 153].map((start, i) =>
        clip('abcde'[i], 'video', 'v1', start, i === 2 ? 3 : 50, { sourceIn: 5 + i }),
      ),
    );
    expect(slideRange(short, ['b', 'd'])).toEqual({ min: -49, max: 49 });
  });

  it('stops for picture and sound where the first of them has to', () => {
    // The sound in front has only five frames of its file left over.
    const p = put(
      stage(),
      clip('a', 'video', 'v1', 0, 100),
      clip('b', 'video', 'v1', 100, 50, { sourceIn: 7 }),
      clip('c', 'video', 'v1', 150, 100, { sourceIn: 4 }),
      clip('as', 'audio', 'a1', 0, 100, { sourceIn: MEDIA.duration - 105 / 30 }),
      clip('bs', 'audio', 'a1', 100, 50, { sourceIn: 7 }),
    );
    expect(slideRange(p, ['b'])).toMatchObject({ max: 99 });
    expect(slideRange(p, ['b', 'bs']).max).toBe(5);
    const q = applyEdits(p, slideClips(p, ['b', 'bs'], 50));
    expect([q.clips.b.start, q.clips.bs.start]).toEqual([105, 105]);
  });

  it('keeps keyframes and fades where they were on the picture', () => {
    const fade = { t: 5, v: 0, e: 'linear' } as const;
    const p = put(
      stage(),
      clip('a', 'video', 'v1', 0, 100, { fadeOut: 90 }),
      clip('b', 'video', 'v1', 100, 50, {
        keyframes: { opacity: [{ ...fade, id: 'x' }] } as unknown as Clip['keyframes'],
      }),
      clip('c', 'video', 'v1', 150, 100, {
        sourceIn: 4,
        keyframes: { opacity: [{ ...fade, id: 'y', t: 40 }] } as unknown as Clip['keyframes'],
      }),
    );
    const q = applyEdits(p, slideClips(p, ['b'], -30));
    expect(q.clips.a).toMatchObject({ duration: 70, fadeOut: 70 });
    expect(q.clips.b.keyframes).toEqual(p.clips.b.keyframes);
    // What `c` shows more of at its beginning puts its keyframe as much later in the clip.
    expect(q.clips.c.keyframes.opacity![0].t).toBe(70);
  });

  it('takes the dissolves and the crossfades of both cuts along, as long as they were', () => {
    const over = (type: string, duration: number): Clip['transIn'] => ({ type, duration, params: {} });
    const p = put(
      stage(),
      ...(['video', 'audio'] as const).flatMap((type) => {
        const [track, s, cut] = type === 'video' ? ['v1', '', 'dissolve'] : ['a1', 's', 'crossfade'];
        return [
          clip(`a${s}`, type, track, 0, 100, { sourceIn: 20 }),
          clip(`b${s}`, type, track, 100, 60, { sourceIn: 60, transIn: over(cut, 12) }),
          clip(`c${s}`, type, track, 160, 100, { sourceIn: 90, transIn: over(cut, 20) }),
        ];
      }),
    );
    const cuts = (q: Project) => [
      ...['ab', 'bc'].map(([l, r]) => cutTransitionWindow(q.clips[l], q.clips[r])),
      ...['ab', 'bc'].map(([l, r]) => crossfadeAt(q.clips[`${l}s`], q.clips[`${r}s`], q)),
    ];
    const before = cuts(p);
    expect(before).toMatchObject([
      { duration: 12, before: 6 },
      { duration: 20, before: 10 },
      { before: 6, after: 6 },
      { before: 10, after: 10 },
    ]);
    for (const by of [25, -40]) {
      const q = applyEdits(p, slideClips(p, ['b', 'bs'], by));
      expect([q.clips.b.start, q.clips.cs.start]).toEqual([100 + by, 160 + by]);
      expect(cuts(q)).toEqual(before);
      expect(cuts(applyEdits(q, slipClips(q, ['b', 'bs'], 10)))).toEqual(before);
    }
  });

  it('leaves no gap, no overlap and no frame that the file does not have, whatever is beside it', () => {
    const rng = random(23);
    const met = new Set<string>();
    let limits = 0;
    for (let n = 0; n < 1500; n++) {
      const { p, ids, kinds } = row(rng, 5, rng() < 0.4);
      if (Object.values(p.clips).some((c) => !onMedia(p, c))) continue;
      const chosen = ids.slice(1, 4).filter(() => rng() < 0.5);
      if (!chosen.length) chosen.push('k2');
      const wanted = Math.round((rng() - 0.5) * 200);
      const range = slideRange(p, chosen);
      expect(range.min).toBeLessThanOrEqual(0);
      expect(range.max).toBeGreaterThanOrEqual(0);
      const d = Math.max(range.min, Math.min(range.max, wanted)) || 0;
      if (d !== wanted) limits++;
      const q = applyEdits(p, slideClips(p, chosen, wanted));
      const why = `${n} ${kinds.join(' ')} slide ${chosen.join(' ')} by ${d} of ${wanted}`;
      expect(overlaps(q), why).toEqual([]);
      // The ends of the row stay, where they are not slid themselves.
      expect(
        clipsOnTrack(q, 'v1').map((c) => c.id),
        why,
      ).toEqual(clipsOnTrack(p, 'v1').map((c) => c.id));
      ids.forEach((id, i) => {
        const [was, now] = [p.clips[id], q.clips[id]];
        met.add(kinds[i]);
        expect(now.duration, why).toBeGreaterThan(0);
        expect(onMedia(q, now), why).toBe(true);
        if (chosen.includes(id)) return expect(now, why).toEqual({ ...was, start: was.start + d });
        if (kinds[i] === 'still') return;
        // The others show at every frame they still cover what they showed there.
        const from = Math.max(was.start, now.start);
        for (let f = from; f < Math.min(clipEnd(was), clipEnd(now)); f += 5)
          expect(shows(q, now, f), why).toBeCloseTo(shows(p, was, f), 2);
      });
      // A cut stays a cut, and a gap stays a gap or is closed.
      for (let i = 1; i < ids.length; i++)
        if (clipEnd(p.clips[ids[i - 1]]) === p.clips[ids[i]].start)
          expect(clipEnd(q.clips[ids[i - 1]]), why).toBe(q.clips[ids[i]].start);
    }
    expect(met.size).toBe(KINDS.length);
    expect(limits).toBeGreaterThan(100);
  });
});
