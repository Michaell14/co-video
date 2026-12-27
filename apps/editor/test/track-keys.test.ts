import { afterEach, describe, expect, it } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  clipAtFps,
  clipEnd,
  emptyProject,
  freezeFrame,
  makeClip,
  makeCompound,
  makeTrack,
  ProjectStore,
  trackVolumeAt,
  viewOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
  type Track,
  type TrackKey,
} from '@tandem/core';
import { closeAllBlack, closeBlack } from '../src/features/export/blackRepairs';
import { insertMove } from '../src/features/timeline/moves';
import {
  closeGapOn,
  duplicateClips,
  openGapAt,
  rippleDeleteClips,
  rippleDeleteRange,
  roomAt,
  trimEdge,
  type RippleSpan,
} from '../src/state/edits';
import { withMarkers } from '../src/state/follow';
import { speedEdits, speedGesture, speedStepped } from '../src/state/timing';
import { trackKeyEdits } from '../src/state/trackKeys';
import { useUI } from '../src/state/ui';
import { seeded } from '../../../packages/core/test/compound-random';

const FPS = 30;

const points = (...list: [t: number, v: number, e?: TrackKey['e']][]): TrackKey[] =>
  list.map(([t, v, e = 'linear']) => ({ t, v, e }));

/** A clip by its name, on a track, over the seconds `[from, to)`. */
type Placing = [id: string, track: string, from: number, to: number];

/** Shots on V, and sound on A and M, each at whole seconds of a film of 30 pictures a second. */
function film(clips: Placing[], keys: Record<string, TrackKey[]>, more: Partial<Project['settings']> = {}) {
  const tracks: Track[] = [
    { ...makeTrack('video', 0), id: 'V' },
    { ...makeTrack('audio', 0), id: 'A' },
    { ...makeTrack('audio', 1), id: 'M' },
  ].map((t) => ({ ...t, volumeKeys: keys[t.id] ?? null }));
  return applyEdits(emptyProject({ fpsNum: FPS, fpsDen: 1, ...more }), [
    { op: 'addAsset', asset: { ...ASSET_DEFAULTS, id: 'x', name: 'x.mp4', kind: 'video', duration: 600 } },
    ...tracks.map((track): Edit => ({ op: 'addTrack', track })),
    ...clips.map(([id, trackId, from, to]): Edit => {
      const init = { id, start: from * FPS, duration: (to - from) * FPS, assetId: 'x' };
      return { op: 'addClip', clip: makeClip(trackId === 'V' ? 'video' : 'audio', trackId, init) };
    }),
  ]);
}

const shots = (n: number, length = 10): Placing[] =>
  Array.from({ length: n }, (_, i) => [`s${i}`, 'V', i * length, (i + 1) * length]);

type Rippled = { edits: Edit[]; spans: RippleSpan[]; refused?: string | null };

function rippled(p: Project, r: Rippled): Project {
  expect(r.refused ?? null).toBeNull();
  expect(r.edits.length).toBeGreaterThan(0);
  return applyEdits(p, withMarkers(p, r));
}

const keysOf = (p: Project, id = 'M'): [number, number][] =>
  (p.tracks[id].volumeKeys ?? []).map((k) => [+k.t.toFixed(6), +k.v.toFixed(3)]);

/** The volume over a clip, from its first frame to its last, whatever the clip's place. */
const over = (p: Project, id: ID): number[] => {
  const c: Clip = p.clips[id];
  return Array.from({ length: c.duration }, (_, f) =>
    trackVolumeAt(p.tracks[c.trackId], (c.start + f) / FPS),
  );
};

/** That two lines are one, to a hundredth of a decibel. */
function sameLine(a: number[], b: number[]): void {
  expect(a.length).toBe(b.length);
  expect(Math.max(...a.map((v, i) => Math.abs(v - b[i])))).toBeLessThan(0.011);
}

afterEach(() => useUI.setState({ markersFollow: true }));

describe('the volume points of a track under a ripple', () => {
  const song: Placing[] = [
    ['one', 'M', 0, 20],
    ['two', 'M', 20, 30],
    ['three', 'M', 30, 50],
  ];

  it('stay before the edit and come up after it', () => {
    const p = film([...shots(5), ...song], { M: points([5, -6], [12, 0], [30, 0], [35, -20], [42.01, 0]) });
    const after = rippled(p, rippleDeleteClips(p, ['s2', 'two']));
    expect(after.clips.three.start).toBe(20 * FPS);
    expect(keysOf(after)).toEqual([
      [5, -6],
      [12, 0],
      [20, 0],
      [25, -20],
      // A point keeps its fraction of a frame.
      [32.01, 0],
    ]);
  });

  it('leave both sides of a cut as loud as they were where the line runs across it', () => {
    const p = film([...shots(5), ...song], { M: points([12, 0], [36, -24]) });
    const after = rippled(p, rippleDeleteClips(p, ['s2', 'two']));
    sameLine(over(after, 'one'), over(p, 'one'));
    sameLine(over(after, 'three'), over(p, 'three'));
    // The last frame before the cut and the first behind it, and no more than those.
    expect(keysOf(after)).toEqual([
      [12, 0],
      [+(20 - 1 / FPS).toFixed(6), +(-8 + 1 / FPS).toFixed(3)],
      [20, -18],
      [26, -24],
    ]);
  });

  it('that were in the time taken out go, and the sound to both sides of the cut is as it was', () => {
    // Quiet from 18 s to 28 s, half of it over the clip that goes.
    const p = film([...shots(5), ...song], {
      M: points([17, 0], [18, -20], [28, -20], [29, -4], [40, -4], [41, 0]),
    });
    const after = rippled(p, rippleDeleteClips(p, ['s2', 'two']));
    sameLine(over(after, 'one').slice(0, -1), over(p, 'one').slice(0, -1));
    sameLine(over(after, 'three'), over(p, 'three'));
    expect(keysOf(after)).toEqual([
      [17, 0],
      [18, -20],
      // The last frame before the cut, and the first behind it.
      [+(20 - 1 / FPS).toFixed(6), -20],
      [20, -4],
      [30, -4],
      [31, 0],
    ]);
  });

  it('go with the time that a range deleted across clips takes out', () => {
    const p = film([...shots(5), ...song], { M: points([12, 0], [16, -10], [24, -30], [34, 0]) });
    const r = rippleDeleteRange(p, 15 * FPS, 25 * FPS);
    const after = rippled(p, r);
    const line = (q: Project, sec: number): number => trackVolumeAt(q.tracks.M, sec);
    for (const sec of [0, 11, 13, 14, 14.9]) expect(line(after, sec)).toBeCloseTo(line(p, sec), 1);
    for (const sec of [25, 27, 30, 33, 36]) expect(line(after, sec - 10)).toBeCloseTo(line(p, sec), 1);
    // The last frame before the join, the join and the point behind it.
    expect(keysOf(after).map(([t]) => t)).toEqual([12, +(15 - 1 / FPS).toFixed(6), 15, 24]);
  });

  it('move behind time that is put in', () => {
    const p = film([...shots(5), ...song], { M: points([5, -6], [20, 0], [25, -12]) });
    const after = rippled(p, openGapAt(p, 20 * FPS, 90, ['V']));
    sameLine(over(after, 'one'), over(p, 'one'));
    sameLine(over(after, 'two'), over(p, 'two'));
    expect(keysOf(after)).toEqual([
      [5, -6],
      // The way up ends where it ended, and not at the end of the time that was put in.
      [20, 0],
      [23, 0],
      [28, -12],
    ]);
  });

  it('stay over music that lies across time that is put in, and move behind it', () => {
    const clips: Placing[] = [...shots(5), ['bed', 'M', 0, 30], ['next', 'M', 30, 40]];
    const p = film(clips, { M: points([5, -6], [25, 0], [30, 0], [35, -12]) });
    const after = rippled(p, openGapAt(p, 20 * FPS, 90, ['V']));
    expect(after.clips.bed).toBe(p.clips.bed);
    sameLine(over(after, 'bed'), over(p, 'bed'));
    sameLine(over(after, 'next'), over(p, 'next'));
    // The point where the one ends and the other begins belongs to the one that begins there.
    expect(keysOf(after)).toEqual([
      [5, -6],
      [25, 0],
      [33, 0],
      [38, -12],
    ]);
  });

  it('put none where time is put in under a line that stands still', () => {
    const p = film([...shots(5), ...song], { M: points([5, -6], [12, 0], [30, 0], [35, -20]) });
    expect(keysOf(rippled(p, openGapAt(p, 20 * FPS, 90, ['V'])))).toEqual([
      [5, -6],
      [12, 0],
      [33, 0],
      [38, -20],
    ]);
  });

  it('stay over music that the ripple leaves where it is', () => {
    const keys = points([5, -6], [15, 0], [33, -12]);
    const p = film([...shots(5), ['bed', 'M', 0, 50]], { M: keys });
    const r = rippleDeleteClips(p, ['s1']);
    const after = rippled(p, r);
    expect(after.clips.bed).toEqual(p.clips.bed);
    expect(after.tracks.M.volumeKeys).toBe(p.tracks.M.volumeKeys);
    expect(trackKeyEdits(p, r.edits, r.spans)).toEqual([]);
  });

  it('are not pulled out of a pause onto a clip that stays, whose sound is as it was', () => {
    // A song up to 58 s, a pause, a jingle from 70 s. The song lies across the cut and stays.
    const p = film([...shots(8), ['song', 'M', 0, 58], ['jingle', 'M', 70, 76]], {
      M: points([50, -12], [56, 0], [59, -30], [61, -30], [71, 0]),
    });
    const after = rippled(p, rippleDeleteClips(p, ['s1']));
    expect([clipEnd(after.clips.song), after.clips.jingle.start]).toEqual([58 * FPS, 60 * FPS]);
    sameLine(over(after, 'song'), over(p, 'song'));
    sameLine(over(after, 'jingle'), over(p, 'jingle'));
    expect(keysOf(after)).toEqual([
      [50, -12],
      [56, 0],
      [58, -20],
      [60, -3],
      [61, 0],
    ]);
  });

  it('keep the levels of two clips that come to touch', () => {
    const p = film([...shots(8), ['song', 'M', 0, 58], ['jingle', 'M', 68, 76]], {
      M: points([50, -12], [59, -30], [66, -30], [70, 0]),
    });
    const after = rippled(p, rippleDeleteClips(p, ['s1']));
    expect(after.clips.jingle.start).toBe(58 * FPS);
    sameLine(over(after, 'song'), over(p, 'song'));
    sameLine(over(after, 'jingle'), over(p, 'jingle'));
  });

  it('are not carried past a clip that stays', () => {
    // The stretch that goes is longer than the song: what lay behind it would come to lie before it.
    const p = film([...shots(6), ['song', 'M', 5, 11], ['jingle', 'M', 26, 34]], {
      M: points([6, -7], [12, -30], [23, -19], [30, 0]),
    });
    const after = rippled(p, rippleDeleteClips(p, ['s0']));
    expect([after.clips.song.start, after.clips.jingle.start]).toEqual([5 * FPS, 16 * FPS]);
    sameLine(over(after, 'song'), over(p, 'song'));
    sameLine(over(after, 'jingle'), over(p, 'jingle'));
    expect(keysOf(after).map(([t]) => t)).toEqual([6, 11, 13, 20]);
  });

  it('leave the clips beside a pause they come closer in as they were, whatever goes or comes', () => {
    const random = seeded(7);
    const whole = (from: number, to: number): number => from + Math.floor(random() * (to - from));
    let looked = 0;
    for (let n = 0; n < 400; n++) {
      // Three pieces of sound with a pause around each, in which a point lies, and points anywhere.
      const at = [...new Set(Array.from({ length: 6 }, () => whole(1, 59)))].sort((a, b) => a - b);
      if (at.length < 6) continue;
      const sound = [0, 2, 4].map((i): Placing => [`m${i}`, 'M', at[i], at[i + 1]]);
      const pauses = [0, ...at, 60].flatMap((t, i, all) => (i % 2 ? [] : [(t + all[i + 1]) / 2]));
      const times = [...pauses, ...Array.from({ length: 4 }, () => whole(0, 600) / 10)];
      const keys = [...new Set(times)].sort((a, b) => a - b).map((t): [number, number] => [t, -whole(0, 30)]);
      const p = film([...shots(6), ...sound], { M: points(...keys) });
      const r: Rippled =
        n % 3
          ? rippleDeleteClips(p, [`s${whole(0, 6)}`])
          : openGapAt(p, whole(1, 60) * FPS, 95, [n % 2 ? 'V' : 'M']);
      if (r.refused || !r.edits.length) continue;
      const after = rippled(p, r);
      for (const [id] of sound) {
        if (after.clips[id]?.duration !== p.clips[id].duration) continue;
        looked++;
        const [now, then] = [over(after, id), over(p, id)];
        const worst = Math.max(...now.map((v, i) => Math.abs(v - then[i])));
        expect(worst, `${n} ${id}`).toBeLessThan(0.011);
      }
    }
    expect(looked).toBeGreaterThan(300);
  });

  it('never change how loud a clip is that keeps its length, wherever they lie', () => {
    const random = seeded(11);
    const whole = (from: number, to: number): number => from + Math.floor(random() * (to - from));
    const seen = { stayed: 0, moved: 0 };
    for (let n = 0; n < 600; n++) {
      const sound: Placing[] = [];
      for (let at = whole(0, 9), i = 0; i < 5; i++) {
        const to = at + whole(1, 16);
        sound.push([`m${i}`, 'M', at, to]);
        at = to + (random() < 0.5 ? 0 : whole(1, 8));
      }
      const times = [...new Set(Array.from({ length: 7 }, () => whole(0, 700)))].sort((a, b) => a - b);
      const keys = times.map((t): [number, number, TrackKey['e']] => [
        t / 10,
        -whole(0, 30),
        random() < 0.3 ? 'hold' : 'linear',
      ]);
      const p = film([...shots(6), ...sound], { M: points(...keys) });
      const at = whole(1, 60) * FPS;
      const r: Rippled = [
        () => rippleDeleteClips(p, [`s${whole(0, 6)}`]),
        () => rippleDeleteClips(p, [`m${whole(0, 5)}`]),
        () => rippleDeleteRange(p, at, at + whole(1, 90)),
        () => openGapAt(p, at, whole(1, 200), [n % 8 < 4 ? 'V' : 'M']),
      ][n % 4]();
      if (r.refused || !r.edits.length) continue;
      const after = rippled(p, r);
      for (const [id] of sound) {
        if (after.clips[id]?.duration !== p.clips[id].duration) continue;
        seen[after.clips[id].start === p.clips[id].start ? 'stayed' : 'moved']++;
        const [now, then] = [over(after, id), over(p, id)];
        expect(Math.max(...now.map((v, i) => Math.abs(v - then[i]))), `${n} ${id}`).toBeLessThan(0.011);
      }
    }
    expect(Math.min(seen.stayed, seen.moved)).toBeGreaterThan(400);
  });

  it('go along with a clip that is put in between others, past the points of those', () => {
    const p = film(song, { M: points([5, -6], [15, 0], [22, -8], [28, -3], [40, -20]) });
    const after = rippled(p, insertMove(p, [{ id: 'two', trackId: 'M', start: 0 }]));
    expect([after.clips.two.start, after.clips.one.start]).toEqual([0, 10 * FPS]);
    for (const id of ['one', 'two', 'three']) sameLine(over(after, id), over(p, id));
    expect(keysOf(after).filter(([t]) => [2, 8, 15, 25, 40].includes(t))).toEqual([
      [2, -8],
      [8, -3],
      [15, -6],
      [25, 0],
      [40, -20],
    ]);
  });

  it('are not left under a clip that is put into the pause they were in', () => {
    const p = film(
      [
        ['one', 'M', 0, 10],
        ['two', 'M', 10, 15],
        ['three', 'M', 30, 40],
      ],
      {
        M: points([4, -6], [12, 0], [20, -30], [35, -3]),
      },
    );
    const after = rippled(p, insertMove(p, [{ id: 'one', trackId: 'M', start: 18 * FPS }], 18 * FPS));
    expect(after.clips.one.start).toBe(8 * FPS);
    for (const id of ['one', 'two', 'three']) sameLine(over(after, id), over(p, id));
  });

  /** How loud the tracks make every frame of their sound, by the frame of the file it plays. */
  const heard = (p: Project, but: readonly ID[]): Map<string, number> => {
    const sounds = Object.values(p.clips).filter((c) => c.type === 'audio' && !but.includes(c.id));
    return new Map(
      sounds.flatMap((c) =>
        over(p, c.id).map((v, f) => [`${c.trackId} ${Math.round(c.sourceIn * FPS) + f}`, v] as const),
      ),
    );
  };

  it('leave every frame of sound as loud as it was, whatever goes in between or closes up', () => {
    const random = seeded(23);
    const whole = (from: number, to: number): number => from + Math.floor(random() * (to - from));
    const row = (name: string, track: string): Placing[] => {
      let at = whole(0, 5);
      return Array.from({ length: 5 }, (_, i) => {
        const from = at;
        const to = from + whole(1, 12);
        at = to + (random() < 0.6 ? 0 : whole(1, 8));
        return [`${name}${i}`, track, from, to];
      });
    };
    const line = (): TrackKey[] =>
      points(
        ...[...new Set(Array.from({ length: 7 }, () => whole(0, 600)))]
          .sort((a, b) => a - b)
          .map((t): [number, number, TrackKey['e']] => [
            t / 10,
            -whole(0, 30),
            random() < 0.3 ? 'hold' : 'linear',
          ]),
      );
    const moved = (p: Project, ids: ID[]): Rippled => {
      const by = whole(-20, 20) * FPS;
      return insertMove(
        p,
        ids.map((id) => ({ id, trackId: p.clips[id].trackId, start: p.clips[id].start + by })),
      );
    };
    const edits: ((p: Project) => Rippled & { created?: ID[] })[] = [
      (p) => moved(p, [`${['s', 'a', 'm'][whole(0, 3)]}${whole(0, 5)}`]),
      // On two tracks where others lie beside them: room is made, and a clip can be cut for it.
      (p) => moved(p, [`s${whole(0, 5)}`, `a${whole(0, 5)}`]),
      (p) => roomAt(p, whole(0, 60) * FPS, whole(1, 200), [['V', 'A', 'M'][whole(0, 3)]]),
      (p) => closeGapOn(p, ['V', 'A', 'M'][whole(0, 3)], whole(0, 50) * FPS),
      (p) => {
        const shots = Object.values(p.clips).filter((c) => c.type === 'video');
        const blacks = shots.slice(1).map((c, i) => ({
          from: clipEnd(shots[i]),
          to: c.start,
          start: clipEnd(shots[i]),
          end: c.start,
          place: 'middle' as const,
          cause: { kind: 'gap' as const },
        }));
        return closeAllBlack(p, blacks);
      },
      (p) => duplicateClips(p, [`s${whole(0, 5)}`, `m${whole(0, 5)}`]),
      (p) => {
        const { id, start, duration } = p.clips[`s${whole(0, 5)}`];
        const at = start + Math.floor(duration / 2);
        return { edits: freezeFrame(p, id, at, 60).edits, spans: [{ from: at, by: 60 }] };
      },
    ];
    const ran = edits.map(() => 0);
    for (let n = 0; n < 700; n++) {
      const clips = [...row('s', 'V'), ...row('a', 'A'), ...row('m', 'M')];
      const p = applyEdits(
        film(clips, { A: line(), M: line() }),
        // Every clip plays another stretch of the file, so that a frame of it is known again.
        clips.map(([id], i): Edit => ({ op: 'updateClip', id, patch: { sourceIn: i * 40 } })),
      );
      const kind = n % edits.length;
      const r = edits[kind](p);
      if (r.refused || !r.edits.length) continue;
      ran[kind]++;
      const then = heard(p, []);
      let worst = 0;
      for (const [frame, v] of heard(rippled(p, r), r.created ?? []))
        worst = Math.max(worst, Math.abs(v - (then.get(frame) ?? v)));
      expect(worst, `${n}`).toBeLessThan(0.011);
    }
    expect(Math.min(...ran)).toBeGreaterThan(10);
  });

  it('go on along their way where that came by a level at which the line would wait', () => {
    // At 30 s, on its way from 0 to -20, the line is where the point at 5 s has it wait.
    const p = film([...shots(5), ...song], { M: points([5, -10, 'hold'], [22, 0], [38, -20]) });
    const after = rippled(p, rippleDeleteClips(p, ['s2', 'two']));
    sameLine(over(after, 'one').slice(0, -1), over(p, 'one').slice(0, -1));
    sameLine(over(after, 'three'), over(p, 'three'));
  });

  it('are none too many on a track that did not lie where time was taken out', () => {
    const p = film(
      [
        ['a', 'V', 14.4, 16.5],
        ['b', 'V', 31.9, 33.8],
        ['song', 'M', 4.6, 28.8],
        ['jingle', 'M', 33.1, 44.3],
      ],
      { M: points([9.6, -30, 'hold'], [12.8, -23, 'hold'], [30.2, 3, 'hold'], [42.4, -10]) },
    );
    const after = rippled(p, rippleDeleteClips(p, ['a', 'b']));
    expect([after.clips.song.start, after.clips.jingle.start]).toEqual([4.6 * FPS, 31 * FPS]);
    sameLine(over(after, 'song'), over(p, 'song'));
    sameLine(over(after, 'jingle'), over(p, 'jingle'));
    expect(keysOf(after)).toEqual([
      [9.6, -30],
      [12.8, -23],
      [31, 3],
      [40.3, -10],
    ]);
  });

  it('are not put where the line goes straight on through', () => {
    // Behind the point that waits, both sides of the cut lie on the one way to the last point.
    const p = film(
      [
        ['one', 'M', 0, 11.6],
        ['two', 'M', 18.3, 42],
        ['three', 'M', 44, 57.7],
      ],
      { M: points([1.2, 5], [13.1, -30, 'hold'], [21.1, -11, 'hold'], [40, 3], [54.4, -30]) },
    );
    const after = rippled(p, rippleDeleteClips(p, ['two']));
    for (const id of ['one', 'three']) sameLine(over(after, id), over(p, id));
    expect(keysOf(after)).toHaveLength(4);
    // One that somebody has put there stays, whatever way it lies on.
    const own = film([...shots(5), ...song], { M: points([2, 0], [5, -3], [8, -6], [35, -6], [40, 0]) });
    expect(keysOf(rippled(own, rippleDeleteClips(own, ['s2', 'two'])))).toEqual([
      [2, 0],
      [5, -3],
      [8, -6],
      [25, -6],
      [30, 0],
    ]);
  });

  it('do not go with a clip to another track, nor over the clip that comes to lie on their place', () => {
    const p = film([...song, ['four', 'M', 60, 70]], { M: points([5, -6], [25, -30], [55, -20], [65, 0]) });
    const moves = (id: ID, to: number, trackId = 'M'): Edit => ({
      op: 'updateClip',
      id,
      patch: { start: to * FPS, trackId },
    });
    // Time closes from 20 s to 30 s, and the clip that lay there has gone to the other track.
    const gone: Rippled = {
      edits: [moves('two', 30, 'A'), moves('three', 20), moves('four', 50)],
      spans: [{ from: 20 * FPS, by: -10 * FPS }],
    };
    const after = rippled(p, gone);
    expect(keysOf(after).map(([t]) => t)).not.toContain(35);
    for (const id of ['one', 'three', 'four']) sameLine(over(after, id), over(p, id));
    // The last clip comes closer than time does: it would lie under the point of the pause before it.
    const near: Rippled = { edits: [moves('four', 51)], spans: [{ from: 50 * FPS, by: -3 * FPS }] };
    const closer = rippled(p, near);
    expect(keysOf(closer).map(([t]) => t)).not.toContain(52);
    for (const id of ['three', 'four']) sameLine(over(closer, id), over(p, id));
  });

  it('stay on their frame to the last digit', () => {
    const p = film([...shots(5), ...song], { M: points([5, -6], [31 + 4e-15, 0], [35.01, -20]) });
    expect(p.tracks.M.volumeKeys![1].t).not.toBe(31);
    const [, on, beside] = rippled(p, rippleDeleteClips(p, ['s2', 'two'])).tracks.M.volumeKeys!.slice(-3);
    expect(on.t).toBe(21);
    expect(beside.t).toBeCloseTo(25.01, 9);
  });

  it('do not move on a track that has not moved', () => {
    const keys = points([5, -6], [13, 0], [18, -12]);
    const p = film([...shots(3), ['late', 'M', 20, 28]], { M: keys });
    // Time closes on another track alone.
    const r: Rippled = { edits: [{ op: 'updateClip', id: 's2', patch: { start: 450 } }], spans: [] };
    r.spans = [{ from: 300, by: -150 }];
    expect(rippled(p, r).tracks.M.volumeKeys).toBe(p.tracks.M.volumeKeys);
  });

  it('follow a clip that is trimmed at either end', () => {
    const p = film([...shots(5), ...song], { M: points([12, 0], [22, -8], [28, 0], [35, -20]) });
    const head = rippled(p, trimEdge(p, ['s2', 'two'], 'start', 4 * FPS, true));
    expect(head.clips.three.start).toBe(26 * FPS);
    sameLine(over(head, 'three'), over(p, 'three'));
    sameLine(over(head, 'two'), over(p, 'two').slice(4 * FPS));
    const tail = rippled(p, trimEdge(p, ['s2', 'two'], 'end', -4 * FPS, true));
    sameLine(over(tail, 'three'), over(p, 'three'));
    sameLine(over(tail, 'two').slice(0, -1), over(p, 'two').slice(0, -4 * FPS - 1));
    // Let out again, there is nothing to take out.
    const longer = rippled(tail, trimEdge(tail, ['s2', 'two'], 'end', 2 * FPS, true));
    sameLine(over(longer, 'three'), over(p, 'three'));
  });

  it('stay on the sound of an L cut that runs on past the picture that is trimmed', () => {
    // The picture ends at 10 s, its sound at 13, and both lose their last four seconds.
    const p = film(
      [
        ['s0', 'V', 0, 10],
        ['s1', 'V', 10, 20],
        ['a0', 'A', 0, 13],
        ['a1', 'A', 13, 20],
      ],
      { A: points([0, 0], [5, 0], [7, -10], [8, -20], [12, -5], [14, -3], [18, -8]) },
    );
    const linked = applyEdits(
      p,
      ['s0', 'a0'].map((id): Edit => ({ op: 'updateClip', id, patch: { linkId: 'L' } })),
    );
    const q = rippled(linked, trimEdge(linked, ['s0', 'a0'], 'end', -4 * FPS, true));
    expect(clipEnd(q.clips.a0)).toBe(9 * FPS);
    sameLine(over(q, 'a0'), over(linked, 'a0').slice(0, 9 * FPS));
    sameLine(over(q, 'a1'), over(linked, 'a1'));
    // And at the head, where the sound of a J cut begins before its picture.
    const j = applyEdits(linked, [
      { op: 'updateClip', id: 'a0', patch: { linkId: null, duration: 7 * FPS } },
      { op: 'updateClip', id: 'a1', patch: { linkId: 'M', start: 7 * FPS, duration: 13 * FPS, sourceIn: 5 } },
      { op: 'updateClip', id: 's1', patch: { linkId: 'M', sourceIn: 8 } },
    ]);
    const r = rippled(j, trimEdge(j, ['s1', 'a1'], 'start', 2 * FPS, true));
    sameLine(over(r, 'a1'), over(j, 'a1').slice(2 * FPS));
    sameLine(over(r, 'a0'), over(j, 'a0'));
  });

  it('wait at their level where the way to the next one is "hold"', () => {
    const p = film([...shots(5), ...song], { M: points([15, -10, 'hold'], [25, 0, 'hold'], [35, -5]) });
    const after = rippled(p, rippleDeleteClips(p, ['s2', 'two']));
    sameLine(over(after, 'one').slice(0, -1), over(p, 'one').slice(0, -1));
    sameLine(over(after, 'three'), over(p, 'three'));
  });

  it('follow whether or not comments and markers do, and not on a locked track', () => {
    const p = applyEdits(film([...shots(5), ...song], { M: points([35, -20], [42, 0]) }), [
      { op: 'setMarker', marker: { id: 'm', frame: 1200, name: '', color: '#fff', note: '' } },
    ]);
    useUI.setState({ markersFollow: false });
    const after = rippled(p, rippleDeleteClips(p, ['s2', 'two']));
    expect(keysOf(after)).toEqual([
      [25, -20],
      [32, 0],
    ]);
    expect(after.markers.m.frame).toBe(1200);
    const locked = applyEdits(p, [{ op: 'updateTrack', id: 'M', patch: { locked: true } }]);
    const r = rippleDeleteClips(locked, ['s4']);
    expect(trackKeyEdits(locked, r.edits, r.spans)).toEqual([]);
  });

  it('follow a ripple inside a compound clip', () => {
    const p = film([...shots(5), ...song, ['say', 'A', 0, 5]], { M: points([5, -6], [30, -6], [35, -20]) });
    const made = makeCompound(p, Object.keys(p.clips), { now: 0, name: 'Scene' });
    if ('refused' in made) throw new Error(made.refused);
    const outside = applyEdits(p, made.edits);
    const inside = viewOf(outside, made.seq);
    const M = Object.values(inside.tracks).find((t) => t.volumeKeys)!;
    const named = (trackId: ID, start: number): ID =>
      Object.values(inside.clips).find((c) => c.trackId === trackId && c.start === start * FPS)!.id;
    const V = Object.values(inside.tracks).find((t) => t.kind === 'video')!;
    const after = rippled(inside, rippleDeleteClips(inside, [named(V.id, 20), named(M.id, 20)]));
    expect(keysOf(after, M.id)).toEqual([
      [5, -6],
      [20, -6],
      [25, -20],
    ]);
  });

  /** The film in a document. */
  const stored = (p: Project): ProjectStore => {
    const store = new ProjectStore();
    store.commit([
      ...Object.values(p.assets).map((asset): Edit => ({ op: 'addAsset', asset })),
      ...Object.values(p.tracks).map((track): Edit => ({ op: 'addTrack', track })),
      ...Object.values(p.clips).map((clip): Edit => ({ op: 'addClip', clip })),
    ]);
    return store;
  };

  it('follow on the main timeline when a gap of it is closed while a compound clip is open', () => {
    const cut: Placing[] = [
      ['s0', 'V', 0, 10],
      ['s1', 'V', 14, 30],
    ];
    const sound: Placing[] = [
      ['one', 'M', 0, 10],
      ['two', 'M', 14, 30],
      ['say', 'A', 14, 20],
    ];
    const store = stored(film([...cut, ...sound], { M: points([5, -6], [14, 0], [20, -12]) }));
    const made = makeCompound(store.get(), ['say'], { now: 0, name: 'Scene' });
    if ('refused' in made) throw new Error(made.refused);
    store.commit(made.edits);
    store.look(made.seq);
    // As the export dialog does it, which goes by the main timeline whatever is open.
    const p = store.root();
    store.commit(withMarkers(p, closeBlack(p, { start: 10 * FPS, end: 14 * FPS })));
    expect(store.looking()).toBe(made.seq);
    expect(store.root().clips.two.start).toBe(10 * FPS);
    expect(keysOf(store.root()).slice(-2)).toEqual([
      [10, 0],
      [16, -12],
    ]);
    for (const id of ['one', 'two']) sameLine(over(store.root(), id), over(p, id));
    store.undo();
    expect(keysOf(store.root())).toEqual(keysOf(p));
  });

  it('come back as they were with one undo', () => {
    const p = film([...shots(5), ...song], { M: points([12, 0], [22, -8], [35, -20]) });
    const store = stored(p);
    const was = store.get().tracks.M.volumeKeys;
    expect(was).toEqual(p.tracks.M.volumeKeys);
    store.commit(withMarkers(store.get(), rippleDeleteClips(store.get(), ['s2', 'two'])));
    expect(store.get().tracks.M.volumeKeys).not.toEqual(was);
    store.undo();
    expect(store.get().tracks.M.volumeKeys).toEqual(was);
  });
});

describe('the volume points of a track under other edits', () => {
  it('are seconds: another frame rate leaves them alone', () => {
    const p = film([['one', 'M', 0, 20]], { M: points([1 / 7, -6], [12.345678, 0]) });
    const store = new ProjectStore();
    store.commit([
      ...Object.values(p.assets).map((asset): Edit => ({ op: 'addAsset', asset })),
      ...Object.values(p.tracks).map((track): Edit => ({ op: 'addTrack', track })),
      ...Object.values(p.clips).map((clip): Edit => ({ op: 'addClip', clip })),
      { op: 'settings', patch: { fpsNum: 30, fpsDen: 1 } },
    ]);
    const text = () => JSON.stringify(store.get().tracks.M.volumeKeys);
    const was = text();
    const from = store.get();
    const to = { ...from.settings, fpsNum: 24, fpsDen: 1 };
    store.commit([
      { op: 'settings', patch: { fpsNum: 24, fpsDen: 1 } },
      ...Object.values(from.clips).map((c): Edit => {
        const { id: _, ...patch } = clipAtFps(c, from.settings, to);
        return { op: 'updateClip', id: c.id, patch };
      }),
    ]);
    expect(store.get().settings.fpsNum).toBe(24);
    expect(text()).toBe(was);
    store.undo();
    expect(text()).toBe(was);
  });

  it('go along with every step of a change of speed, and back to where they were', () => {
    const p0 = film(
      [
        ['one', 'M', 0, 10],
        ['two', 'M', 10, 20],
      ],
      { M: points([5, -6], [8, -6], [10, -6], [12, 0], [15.01, -12]) },
    );
    const was = p0.tracks.M.volumeKeys;
    let p = p0;
    let g = speedGesture(null, p, ['one'], { ripple: true, markers: false });
    const step = (speed: number): void => {
      g = speedGesture(g, p, ['one'], { ripple: true, markers: false });
      p = applyEdits(p, speedEdits(g, p, speed));
      g = speedStepped(g, p, speed);
    };
    const begun = g;
    step(2);
    expect(p.clips.two.start).toBe(5 * FPS);
    expect(p.tracks.M.volumeKeys!.slice(-2).map((k) => [+k.t.toFixed(6), k.v])).toEqual([
      [7, 0],
      [10.01, -12],
    ]);
    step(0.5);
    expect(p.clips.two.start).toBe(20 * FPS);
    expect(keysOf(p).slice(-3)).toEqual([
      [20, -6],
      [22, 0],
      [25.01, -12],
    ]);
    step(1);
    expect(p.tracks.M.volumeKeys).toEqual(was);
    expect(g.ripple!.from).toBe(begun.ripple!.from);
    // A point that somebody puts meanwhile begins the gesture anew: nothing is taken back.
    const more = points([5, -6], [12, 0], [13, -3], [15.01, -12]);
    p = applyEdits(p, [{ op: 'updateTrack', id: 'M', patch: { volumeKeys: more } }]);
    step(2);
    expect(p.tracks.M.volumeKeys!.map((k) => +k.t.toFixed(6))).toContain(8);
  });

  it('stay from the moment on that somebody locks the track, in the middle of a change of speed', () => {
    let p = film([...shots(3), ['late', 'M', 20, 30]], { M: points([22, -6], [25, -20]) });
    let g = speedGesture(null, p, ['s0'], { ripple: true, markers: false });
    const step = (speed: number): void => {
      g = speedGesture(g, p, ['s0'], { ripple: true, markers: false });
      p = applyEdits(p, speedEdits(g, p, speed));
      g = speedStepped(g, p, speed);
    };
    step(2);
    expect(keysOf(p)).toEqual([
      [17, -6],
      [20, -20],
    ]);
    const then = p.tracks.M.volumeKeys;
    p = applyEdits(p, [{ op: 'updateTrack', id: 'M', patch: { locked: true } }]);
    // Also in the step that is planned on what the gesture had found.
    expect(speedEdits(g, p, 4).filter((e) => e.op === 'updateTrack')).toEqual([]);
    step(4);
    expect(p.tracks.M.volumeKeys).toBe(then);
  });
});
