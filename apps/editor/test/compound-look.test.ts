import { describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  audibleTracks,
  clipEnd,
  clipGainAt,
  clipsOnTrack,
  dbToGain,
  emptyProject,
  everySequence,
  innerFrameAt,
  instanceState,
  makeClip,
  makeTrack,
  mediaAt,
  projectOf,
  secondsToFrame,
  sequenceSpan,
  tracksOf,
  viewOf,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import {
  emptyStretches,
  arrivalFor,
  filesOf,
  insideOf,
  lacksFile,
  pictureIn,
  sameInside,
  shownThrough,
  soundColumns,
  tilePicture,
} from '../src/features/timeline/compoundLook';
import { crumbsShown } from '../src/features/timeline/crumbTrail';
import { drawLane } from '../src/features/timeline/laneCanvas';
import { tileTime } from '../src/features/timeline/laneTimes';
import type { TimelineMedia } from '../src/features/timeline/mediaCache';
import { PictureMarks } from '../src/features/timeline/pictureLoss';
import { compound, staged } from './compound-stage';

/** The same numbers from 0 to 1 every time, for projects put together by chance. */
function chance(seed: number): (below: number) => number {
  let s = seed;
  return (below) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 2 ** 32) * below);
  };
}

const film = (id: ID): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.mp4`,
  kind: 'video',
  duration: 40,
  width: 1920,
  height: 1080,
  fps: 30,
  hasVideo: true,
  hasAudio: true,
});

/**
 * Two compound clips' worth of clips laid down by chance, on tracks that are hidden, muted, soloed
 * and turned down by chance: `outer` shows `inner` here and there, and the main timeline shows
 * `outer` once, as `pic` and `snd` over 40–340.
 */
function byChance(seed: number, half: Partial<Clip> = {}): Project {
  const pick = chance(seed);
  const edits: Edit[] = [
    { op: 'addAsset', asset: film('x') },
    { op: 'addAsset', asset: film('y') },
    { op: 'addAsset', asset: { ...film('still'), kind: 'image', duration: 0, hasAudio: false } },
  ];
  for (const seq of ['inner', 'outer']) {
    edits.push({ op: 'addSequence', sequence: { id: seq, name: seq, createdAt: 1 } });
    for (let t = 0; t < 3; t++) {
      for (const kind of ['video', 'audio'] as const) {
        const track = `${seq}-${kind}-${t}`;
        edits.push({
          op: 'addTrack',
          track: {
            ...makeTrack(kind, t, undefined, seq),
            id: track,
            hidden: pick(5) === 0,
            muted: pick(6) === 0,
            solo: pick(9) === 0,
            volume: -pick(12),
          },
        });
        for (let at = pick(40), i = 0; at < 300; i++) {
          const duration = 5 + pick(60);
          const nested = seq === 'outer' && pick(3) === 0;
          const still = kind === 'video' && pick(4) === 0;
          edits.push({
            op: 'addClip',
            clip: makeClip(nested ? kind : still ? 'image' : kind, track, {
              id: `${track}-${i}`,
              start: at,
              duration,
              seqId: nested ? 'inner' : null,
              assetId: nested ? null : still ? 'still' : pick(2) ? 'x' : 'y',
              sourceIn: pick(150) / 30,
              speed: pick(4) === 0 ? 0.5 + pick(3) : 1,
              reverse: pick(6) === 0,
              enabled: pick(8) > 0,
              audioMuted: pick(9) === 0,
              volume: -pick(10),
              fadeIn: pick(3) * 4,
              fadeOut: pick(3) * 4,
            }),
          });
          // On by a little less than its length now and then: clips of a document can overlap.
          at += duration + (pick(5) === 0 ? -3 : pick(20));
        }
      }
    }
  }
  const shown = { seqId: 'outer', start: 40, duration: 300, linkId: 'l', ...half };
  edits.push(
    { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v' } },
    { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a' } },
    { op: 'addClip', clip: makeClip('video', 'v', { id: 'pic', ...shown }) },
    { op: 'addClip', clip: makeClip('audio', 'a', { id: 'snd', ...shown }) },
  );
  return applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), edits);
}

/** How often the clips of `p` are read, on every timeline: see `counting` of the core's tests. */
function counted(p: Project): { project: Project; looks: () => number } {
  let looks = 0;
  const watch = (clips: Project['clips']): Project['clips'] =>
    new Proxy(
      Object.fromEntries(
        Object.entries(clips).map(([id, clip]) => [
          id,
          new Proxy(clip, {
            get(target, key, receiver) {
              looks++;
              return Reflect.get(target, key, receiver);
            },
          }),
        ]),
      ),
      {
        ownKeys(target) {
          const ids = Reflect.ownKeys(target);
          looks += ids.length;
          return ids;
        },
      },
    );
  const sequences = Object.fromEntries(
    Object.entries(everySequence(p)).map(([id, s]) => [id, { ...s, clips: watch(s.clips) }]),
  );
  return {
    project: { ...p, clips: sequences[p.seq].clips, sequences },
    looks: () => looks,
  };
}

describe('what is inside a compound clip', () => {
  it('is the same object until something inside changes, however much changes elsewhere', () => {
    const { store, seq } = staged();
    const before = insideOf(store.get(), seq);
    expect([...before.pictures]).toEqual(['inner']);
    expect([...before.sounds]).toEqual(['inner']);
    store.commit([{ op: 'updateClip', id: 'a', patch: { start: 90 } }]);
    expect(insideOf(store.get(), seq)).toBe(before);
    store.commit([{ op: 'updateClip', id: 'b', patch: { duration: 50 } }]);
    const after = insideOf(store.get(), seq);
    expect(after).not.toBe(before);
    // Seen from inside it is the same as from outside.
    expect(insideOf(viewOf(store.get(), seq), seq)).toBe(after);
  });

  it('goes all the way down, and takes sequences that show each other', () => {
    const p = byChance(3);
    const inside = insideOf(p, 'outer');
    expect(inside.records).toHaveLength(4);
    expect([...inside.pictures].sort()).toEqual(['still', 'x', 'y']);
    const loop = applyEdits(p, [
      {
        op: 'addClip',
        clip: makeClip('video', 'inner-video-0', { id: 'back', seqId: 'outer', start: 900, duration: 9 }),
      },
    ]);
    expect(insideOf(loop, 'outer').records).toHaveLength(4);
    expect(insideOf(loop, 'nowhere').records).toEqual([]);
  });

  it('says of a clip how far its file is that somebody sends: of several inside, the last to come', () => {
    const { store, pic, snd } = staged();
    const p = store.get();
    const inner = { who: 'Ada', percent: 60 };
    const outer = { who: 'Bo', percent: 5 };
    const awaited = new Map([
      ['outer', outer],
      ['inner', inner],
    ]);
    expect(arrivalFor(p, p.clips[pic], new Map())).toBeNull();
    // One on the timeline goes by its own file, and a compound clip by those inside it.
    expect(arrivalFor(p, p.clips.a, awaited)).toBe(outer);
    expect(arrivalFor(p, p.clips[pic], awaited)).toBe(inner);
    store.commit([{ op: 'updateClip', id: 's', patch: { assetId: 'spare' } }]);
    const parted = store.get();
    const spare = { who: 'Ada', percent: 10 };
    awaited.set('spare', spare);
    expect(arrivalFor(parted, parted.clips[snd], awaited)).toBe(spare);
    expect(arrivalFor(parted, parted.clips[pic], awaited)).toBe(inner);
  });

  it('says which clips lack a file: each half by the files of its own kind', () => {
    const { store, pic, snd } = staged();
    const p = store.get();
    expect([...filesOf(p, p.clips[pic])]).toEqual(['inner']);
    expect(filesOf(p, p.clips.a).size).toBe(0);
    const none = new Set<ID>();
    expect(lacksFile(p, p.clips[pic], none)).toBe(false);
    expect(lacksFile(p, p.clips[pic], new Set(['outer']))).toBe(false);
    expect(lacksFile(p, p.clips[pic], new Set(['inner']))).toBe(true);
    const gone = { ...p, assets: { outer: p.assets.outer } };
    expect(lacksFile(gone, p.clips[snd], none)).toBe(true);
    // A file of sound alone is missed by the sound and not by the picture, and the other way about.
    store.commit([{ op: 'updateClip', id: 's', patch: { assetId: 'spare' } }]);
    const parted = store.get();
    expect([...filesOf(parted, parted.clips[pic])]).toEqual(['inner']);
    expect([...filesOf(parted, parted.clips[snd])]).toEqual(['spare']);
    expect(lacksFile(parted, parted.clips[pic], new Set(['spare']))).toBe(false);
    expect(lacksFile(parted, parted.clips[snd], new Set(['spare']))).toBe(true);
    expect(lacksFile(parted, parted.clips[snd], new Set(['inner']))).toBe(false);
    // The sequence itself can be gone, taken out by someone else.
    expect(lacksFile(p, { ...p.clips[pic], seqId: 'gone' }, none)).toBe(true);
  });

  it('asks for a new picture of a clip when what is behind that clip has changed, and only then', () => {
    const { store, pic } = staged();
    const none = new Set<ID>();
    const at = (offline: ReadonlySet<ID> = none) => ({ project: store.get(), offline });
    const before = at();
    const clip = store.get().clips[pic];
    store.commit([{ op: 'updateClip', id: 'a', patch: { start: 80 } }]);
    store.commit([{ op: 'updateAsset', id: 'outer', patch: { name: 'other.mp4' } }]);
    expect(sameInside(before, at(), clip)).toBe(true);
    expect(sameInside(before, at(new Set(['outer'])), clip)).toBe(true);
    expect(sameInside(before, at(new Set(['inner'])), clip)).toBe(false);
    const again = at();
    store.commit([{ op: 'updateAsset', id: 'inner', patch: { duration: 30 } }]);
    expect(sameInside(again, at(), clip)).toBe(false);
    const third = at();
    // Asked of two canvases that were painted at different times, it is told of each.
    store.commit([{ op: 'updateAsset', id: 'outer', patch: { name: 'third.mp4' } }]);
    const now = at();
    expect([sameInside(again, now, clip), sameInside(third, now, clip)]).toEqual([false, true]);
    store.commit([{ op: 'removeClip', id: 'c' }]);
    expect(sameInside(third, at(), clip)).toBe(false);
  });
});

describe('the part of a compound clip that shows nothing', () => {
  /** Frame by frame, as the renderer asks. */
  const slow = (p: Project, c: Clip): boolean[] => {
    const span = instanceState(p, c) === 'ok' ? sequenceSpan(p, c.seqId!) : null;
    return Array.from({ length: c.duration }, (_, f) => {
      const inner = innerFrameAt(c, f, p);
      return !span || inner < span.start || inner >= span.end;
    });
  };

  it('is found as going through every frame finds it, at any speed and in both directions', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const pick = chance(seed);
      const p = byChance(seed, {
        sourceIn: (pick(300) - 60) / 30,
        duration: 1 + pick(500),
        speed: [1, 1, 0.5, 2, 3.25][pick(5)],
        reverse: pick(3) === 0,
        freeze: pick(9) === 0,
      });
      const c = p.clips.pic;
      const found = Array.from({ length: c.duration }, (_, f) =>
        emptyStretches(p, c).some((s) => f >= s.from && f < s.to),
      );
      const wanted = slow(p, c);
      // The very last frame holds the picture before it where the arithmetic would step past the
      // end, which is not a stretch of its own.
      expect(found.slice(0, -1), `seed ${seed}`).toEqual(wanted.slice(0, -1));
    }
  });

  it('is the whole of a clip that can show nothing, and none of an ordinary one', () => {
    const { store, seq, pic } = staged();
    const p = store.get();
    const clip = p.clips[pic];
    expect(emptyStretches(p, clip)).toEqual([]);
    expect(emptyStretches(p, p.clips.a)).toEqual([]);
    const all = [{ from: 0, to: clip.duration }];
    expect(emptyStretches(p, { ...clip, seqId: 'gone' })).toEqual(all);
    expect(emptyStretches(viewOf(p, seq), clip)).toEqual(all);
    store.commit(['b', 'c', 't', 's'].map((id) => ({ op: 'removeClip', id })));
    expect(emptyStretches(store.get(), clip)).toEqual(all);
  });
});

describe('the frames that are seen through the clip a compound clip was opened through', () => {
  const { store, seq, pic } = staged();
  const via = (patch: Partial<Clip>, path = [{ seq, via: pic as ID | null }]) =>
    shownThrough(applyEdits(store.get(), [{ op: 'updateClip', id: pic, patch }]), path);

  it('are the ones from its first to its last', () => {
    // What the clips were made into a compound clip at is where they are inside it.
    expect(via({})).toEqual({ from: 200, to: 320 });
    expect(via({ sourceIn: 1, duration: 40, start: 500 })).toEqual({ from: 30, to: 70 });
    // The same from inside, which is where it is asked.
    const inside = viewOf(store.get(), seq);
    expect(shownThrough(inside, [{ seq, via: pic }])).toEqual({ from: 200, to: 320 });
  });

  it('go by the clip on the timeline that was left last, not by one of the main timeline', () => {
    const { store, seq, pic, snd } = staged();
    const outer = compound(store, [pic, snd, 'a'], 'Outer');
    const [through] = outer.created;
    const path = [
      { seq: outer.seq, via: through },
      { seq, via: pic },
    ];
    store.commit([{ op: 'updateClip', id: pic, patch: { duration: 50 } }]);
    expect(shownThrough(store.get(), path)).toEqual({ from: 200, to: 250 });
    expect(shownThrough(viewOf(store.get(), seq), path)).toEqual({ from: 200, to: 250 });
    // The one on the main timeline is of the timeline in between.
    expect(shownThrough(store.get(), path.slice(0, 1))).toEqual({ from: 100, to: 320 });
  });

  it('cannot be said of a clip on another clock, of none, and of one that is gone', () => {
    expect(via({ speed: 2 })).toBeNull();
    expect(via({ reverse: true })).toBeNull();
    expect(via({ freeze: true })).toBeNull();
    expect(via({}, [{ seq, via: null }])).toBeNull();
    expect(via({}, [{ seq, via: 'gone' }])).toBeNull();
    expect(via({}, [])).toBeNull();
    // The clip shows another compound clip by now.
    expect(via({ seqId: 'other' })).toBeNull();
  });
});

describe('the way back out of a compound clip', () => {
  const words = (count: number) =>
    crumbsShown(count)
      .map((part) => (part.kind === 'part' ? String(part.at) : `(${part.hidden.join(' ')})`))
      .join(' ');

  it('names every step up to five, and past that the first and the last three', () => {
    expect(words(2)).toBe('0 1');
    expect(words(5)).toBe('0 1 2 3 4');
    expect(words(6)).toBe('0 (1 2) 3 4 5');
    expect(words(9)).toBe('0 (1 2 3 4 5) 6 7 8');
  });
});

describe('the picture of a tile', () => {
  /** What is on top at a frame, by looking at every clip: a file and the second of it, or a still. */
  function slow(p: Project, frame: number, path: ID[]): { asset: ID; time: number | null } | null {
    for (const track of [...tracksOf(p).video].reverse()) {
      if (track.hidden) continue;
      const over = Object.values(p.clips)
        .filter((c) => c.trackId === track.id && c.enabled && c.start <= frame && clipEnd(c) > frame)
        .sort((a, b) => b.start - a.start);
      if (!over.length) continue;
      const [c] = over;
      if (c.seqId != null) {
        if (instanceState(p, c, [...path, p.seq]) !== 'ok') continue;
        const inner = slow(viewOf(p, c.seqId), innerFrameAt(c, frame - c.start, p), [...path, p.seq]);
        if (inner) return inner;
        continue;
      }
      if (c.type === 'image') return { asset: c.assetId!, time: null };
      return { asset: c.assetId!, time: tileTime(c, p, frame - c.start) };
    }
    return null;
  }

  it('is that of the topmost film or still inside, however deep, at the frame that is shown there', () => {
    let some = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const pick = chance(seed + 500);
      const p = byChance(seed, {
        sourceIn: pick(100) / 30,
        speed: [1, 1, 2, 0.5][pick(4)],
        reverse: pick(3) === 0,
      });
      const c = p.clips.pic;
      for (let f = 0; f < c.duration; f += 7) {
        const found = tilePicture(p, c, f, 20);
        const wanted = slow(viewOf(p, 'outer'), innerFrameAt(c, f, p), ['main']);
        expect(
          found && { asset: found.asset.id, time: found.at?.time ?? null },
          `seed ${seed} at ${f}`,
        ).toEqual(wanted);
        if (wanted) some++;
      }
    }
    // The projects made by chance are not all of them empty where they are looked at.
    expect(some).toBeGreaterThan(500);
  });

  it('is asked for as fine as the tile needs it: coarser where the clip runs through more', () => {
    const { store, pic } = staged();
    const at = (speed: number) => {
      const p = applyEdits(store.get(), [{ op: 'updateClip', id: pic, patch: { speed } }]);
      return tilePicture(p, p.clips[pic], 0, 25)!.at!.step;
    };
    expect(at(4)).toBeGreaterThan(at(1));
  });

  it('is none for a compound clip that is broken or comes round to itself, and none of a title', () => {
    const { store, seq, pic } = staged();
    const p = store.get();
    expect(tilePicture(p, { ...p.clips[pic], seqId: 'gone' }, 0, 10)).toBeNull();
    expect(tilePicture(viewOf(p, seq), p.clips[pic], 0, 10)).toBeNull();
    // `t` lies over `b`: a title has no picture of its own, and the film under it is seen.
    expect(tilePicture(p, p.clips[pic], 0, 10)?.asset.id).toBe('inner');
    store.commit(['b', 'c'].map((id) => ({ op: 'removeClip', id })));
    expect(tilePicture(store.get(), store.get().clips[pic], 0, 10)).toBeNull();
    expect(pictureIn(viewOf(p, seq), 270, 1)?.asset.id).toBe('inner');
  });

  it('gives up on a document whose ways down multiply, instead of going down all of them', () => {
    // Four levels, and on each a hundred tracks that show the next one, with nothing at the end.
    const edits: Edit[] = [];
    const levels = ['l0', 'l1', 'l2', 'l3'];
    levels.forEach((seq, i) => {
      edits.push({ op: 'addSequence', sequence: { id: seq, name: seq, createdAt: 1 } });
      for (let t = 0; t < 100; t++) {
        const track = `${seq}-${t}`;
        edits.push(
          { op: 'addTrack', track: { ...makeTrack('video', t, undefined, seq), id: track } },
          {
            op: 'addClip',
            clip: makeClip(i < 3 ? 'video' : 'solid', track, {
              id: `${track}c`,
              start: 0,
              duration: 50,
              seqId: levels[i + 1] ?? null,
            }),
          },
        );
      }
    });
    edits.push(
      { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v' } },
      { op: 'addClip', clip: makeClip('video', 'v', { id: 'top', seqId: 'l0', start: 0, duration: 50 }) },
    );
    const { project, looks } = counted(applyEdits(emptyProject(), edits));
    // The first asks what order the clips of each track are in.
    expect(tilePicture(project, project.clips.top, 0, 10)).toBeNull();
    const before = looks();
    expect(tilePicture(project, project.clips.top, 20, 10)).toBeNull();
    expect(looks() - before).toBeLessThan(400 * 40);
  });
});

describe('the waveform of a compound clip', () => {
  /** A file's peaks, a different run of numbers for each. */
  const peaksOf = (id: ID) => {
    const pick = chance(id.charCodeAt(0));
    return Float32Array.from({ length: 4000 }, () => pick(1000) / 1000);
  };
  const waves = { x: peaksOf('x'), y: peaksOf('y') } as Record<ID, Float32Array>;
  const waveOf = (asset: Asset) => ({ peaks: waves[asset.id], perSecond: 100, loaded: 40, done: true });

  /** Column by column, by going down into the sequences for each one. */
  function slow(p: Project, c: Clip, x0: number, from: number, to: number, ppf: number): number[] {
    const loudest = (view: Project, by: number, a: number, b: number, gain: number, path: ID[]): number => {
      let most = 0;
      const audible = audibleTracks(view);
      for (const clip of Object.values(view.clips)) {
        if (clip.type !== 'audio' || !clip.enabled || clip.audioMuted || !audible.has(clip.trackId)) continue;
        const start = clip.start + by;
        const lo = Math.max(a, start);
        const hi = Math.min(b, start + clip.duration);
        if (hi <= lo) continue;
        const at = (lo + hi) / 2 - start;
        const here = gain * dbToGain(view.tracks[clip.trackId].volume);
        if (clip.seqId != null) {
          if (clip.speed !== 1 || clip.reverse || instanceState(view, clip, path) !== 'ok') continue;
          const shift = start - secondsToFrame(clip.sourceIn, p.settings);
          // Where the inside ends within the column its own fades are those of where it is heard.
          const deeper = loudestOver(viewOf(p, clip.seqId), shift, lo, hi, [...path, clip.seqId], (f) =>
            clipGainAt(clip, f - start),
          );
          most = Math.max(most, deeper * here);
          continue;
        }
        const edge = [lo - start, hi - start].map((f) =>
          mediaAt(clip, clip.reverse ? clip.duration - f : f, p),
        );
        const peaks = waves[clip.assetId!];
        let peak = 0;
        for (let i = 0; i < peaks.length; i++) {
          // The hundredth of a second that this peak is of, and whether the column plays any of it.
          const inIt = Math.min(Math.max(...edge), (i + 1) / 100) - Math.max(Math.min(...edge), i / 100);
          if (inIt > 1e-7) peak = Math.max(peak, peaks[i]);
        }
        most = Math.max(most, peak * here * clipGainAt(clip, at));
      }
      return most;
    };
    // A nested one is asked clip by clip, since its gain is that of the middle of each clip in it.
    const loudestOver = (
      view: Project,
      by: number,
      a: number,
      b: number,
      path: ID[],
      gainAt: (frame: number) => number,
    ): number => {
      let most = 0;
      for (const clip of Object.values(view.clips)) {
        const lo = Math.max(a, clip.start + by);
        const hi = Math.min(b, clipEnd(clip) + by);
        if (hi <= lo) continue;
        // Its track is asked for mute and solo among all of them, so they all come along.
        const only: Project = { ...view, clips: { [clip.id]: clip } };
        most = Math.max(most, loudest(only, by, lo, hi, 1, path) * gainAt((lo + hi) / 2));
      }
      return most;
    };
    const by = c.start - secondsToFrame(c.sourceIn, p.settings);
    const inside = viewOf(p, c.seqId!);
    return Array.from({ length: to - from }, (_, i) => {
      const a = Math.max(c.start, c.start + (from + i - x0) / ppf);
      const b = Math.min(clipEnd(c), c.start + (from + i + 1 - x0) / ppf);
      return b > a ? loudest(inside, by, a, b, 1, ['main', 'outer']) : 0;
    });
  }

  it('is the loudest of what is heard under each column, as going down for every column finds it', () => {
    let some = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const pick = chance(seed + 900);
      const p = byChance(seed, { sourceIn: pick(60) / 30 });
      const c = p.clips.snd;
      const ppf = [0.37, 1, 2.6][pick(3)];
      const [x0, from, to] = [-pick(200), 0, 220];
      const found = soundColumns(p, c, { x0, from, to, ppf }, waveOf);
      const wanted = slow(p, c, x0, from, to, ppf);
      expect(found.peaks).toHaveLength(wanted.length);
      wanted.forEach((peak, i) =>
        expect(Math.abs(found.peaks[i] - peak), `seed ${seed}, column ${i}`).toBeLessThan(1e-4),
      );
      some += wanted.filter((peak) => peak > 0).length;
      expect([...found.pending].some(Boolean)).toBe(false);
    }
    expect(some).toBeGreaterThan(500);
  });

  it('is drawn for a clip that is muted, and one beside a solo, as if it were heard', () => {
    const p = byChance(2);
    const columns = { x0: 0, from: 0, to: 300, ppf: 1 };
    const heard = soundColumns(p, p.clips.snd, columns, waveOf).peaks;
    expect(Math.max(...heard)).toBeGreaterThan(0);
    const quiet = [
      applyEdits(p, [{ op: 'updateClip', id: 'snd', patch: { audioMuted: true } }]),
      applyEdits(p, [{ op: 'updateClip', id: 'snd', patch: { enabled: false } }]),
      applyEdits(p, [{ op: 'updateTrack', id: 'a', patch: { muted: true } }]),
      applyEdits(p, [{ op: 'addTrack', track: { ...makeTrack('audio', 1), id: 'b', solo: true } }]),
    ];
    for (const q of quiet) expect(soundColumns(q, q.clips.snd, columns, waveOf).peaks).toEqual(heard);
  });

  it('leaves the clip its own volume and fades to whoever draws it, and is flat at another speed', () => {
    const p = byChance(2);
    const columns = { x0: 0, from: 0, to: 300, ppf: 1 };
    const heard = soundColumns(p, p.clips.snd, columns, waveOf).peaks;
    const turned = applyEdits(p, [
      { op: 'updateClip', id: 'snd', patch: { volume: -20, fadeIn: 60 } },
      { op: 'updateTrack', id: 'a', patch: { volume: -12 } },
    ]);
    expect(soundColumns(turned, turned.clips.snd, columns, waveOf).peaks).toEqual(heard);
    const fast = applyEdits(p, [{ op: 'updateClip', id: 'snd', patch: { speed: 2 } }]);
    expect(Math.max(...soundColumns(fast, fast.clips.snd, columns, waveOf).peaks)).toBe(0);
  });

  it('follows the volume points of the tracks inside, where they lie on this timeline', () => {
    const { store, snd } = staged();
    const made = store.get();
    const c = made.clips[snd];
    // Moved along by fifty frames, so that a second inside is another one than on this timeline.
    const p = applyEdits(made, [{ op: 'updateClip', id: snd, patch: { start: c.start + 50 } }]);
    const { trackId } = p.sequences[c.seqId!].clips.s;
    // From nothing taken off to 20 dB less, over the four seconds that the compound clip shows.
    const volumeKeys = [
      { t: c.sourceIn, v: 0, e: 'linear' as const },
      { t: c.sourceIn + 4, v: -20, e: 'linear' as const },
    ];
    const q = applyEdits(p, [{ op: 'updateTrack', id: trackId, patch: { volume: -60, volumeKeys } }]);
    const columns = { x0: 0, from: 0, to: 100, ppf: 1 };
    const even = () => ({ peaks: new Float32Array(2000).fill(0.5), perSecond: 100, loaded: 20, done: true });
    const level = soundColumns(p, p.clips[snd], columns, even).peaks;
    const found = soundColumns(q, q.clips[snd], columns, even).peaks;
    expect(level[90]).toBeGreaterThan(0);
    for (const x of [0, 30, 90])
      expect(20 * Math.log10(found[x] / level[x])).toBeCloseTo((-20 * (x + 0.5)) / 120, 2);
  });

  it('marks the columns whose file has not been read that far', () => {
    const { store, snd } = staged();
    const p = store.get();
    // `s` is all of it, 120 frames of `inner` from its start; two seconds have been read.
    const found = soundColumns(p, p.clips[snd], { x0: 0, from: 0, to: 120, ppf: 1 }, () => ({
      peaks: new Float32Array(1000).fill(0.5),
      perSecond: 100,
      loaded: 2,
      done: false,
    }));
    expect([...found.pending].indexOf(1)).toBe(60);
    expect([...found.pending].lastIndexOf(0)).toBe(59);
    const none = soundColumns(p, p.clips[snd], { x0: 0, from: 0, to: 120, ppf: 1 }, () => null);
    expect(Math.max(...none.peaks)).toBe(0);
  });
});

describe('what the look of a compound clip costs', () => {
  /** Four thousand clips inside, one after another on a picture and a sound track, and forty clips that show them. */
  function long(): Project {
    const edits: Edit[] = [
      { op: 'addAsset', asset: film('x') },
      { op: 'addSequence', sequence: { id: 'long', name: 'Long', createdAt: 1 } },
      { op: 'addTrack', track: { ...makeTrack('video', 0, undefined, 'long'), id: 'lv' } },
      { op: 'addTrack', track: { ...makeTrack('audio', 0, undefined, 'long'), id: 'la' } },
      { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v' } },
      { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a' } },
    ];
    for (let i = 0; i < 2000; i++)
      for (const [type, track] of [
        ['video', 'lv'],
        ['audio', 'la'],
      ] as const)
        edits.push({
          op: 'addClip',
          clip: makeClip(type, track, { id: `${track}${i}`, assetId: 'x', start: i * 10, duration: 10 }),
        });
    for (let i = 0; i < 40; i++)
      for (const [type, track] of [
        ['video', 'v'],
        ['audio', 'a'],
      ] as const)
        edits.push({
          op: 'addClip',
          clip: makeClip(type, track, {
            id: `${track}${i}`,
            seqId: 'long',
            start: i * 30000,
            duration: 20000,
          }),
        });
    return applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), edits);
  }
  const peaks = new Float32Array(4000).fill(0.5);
  const waveOf = () => ({ peaks, perSecond: 100, loaded: 40, done: true });

  it('is a handful of looks for a tile, however many clips there are inside', () => {
    const { project: p, looks } = counted(long());
    const c = p.clips.v7;
    tilePicture(p, c, 0, 40);
    const before = looks();
    for (let i = 0; i < 100; i++) expect(tilePicture(p, c, i * 190, 40)).not.toBeNull();
    // A search by halving among 2000, and the few fields of the clip that is found.
    expect((looks() - before) / 100).toBeLessThan(80);
  });

  it('grows for a waveform with what is in view, and not with all there is inside', () => {
    const { project: p, looks } = counted(long());
    // The one that begins where its contents do: the plan has the clips themselves for it, which
    // are the ones that are counted, and copies of them for the others.
    const c = p.clips.a0;
    const paint = (to: number) =>
      soundColumns(p, c, { x0: -4000, from: 0, to, ppf: 2 }, waveOf).peaks.filter((v) => v > 0).length;
    paint(100);
    const before = looks();
    expect(paint(800)).toBe(800);
    const wide = looks() - before;
    // Forty clips of ten frames lie under the 800 columns: some looks for each column, and none
    // for the nineteen hundred and sixty clips beside them.
    expect(wide).toBeGreaterThan(800);
    expect(wide).toBeLessThan(800 * 60);
    expect(paint(200)).toBe(200);

    expect(looks() - before - wide).toBeLessThan(wide / 3);
  });

  it('is, for a whole lane that is painted, what is in view: not the clips inside, nor those far off', () => {
    // Five thousand clips on one lane; and on another fifty compound clips of a hundred clips each.
    const edits: Edit[] = [
      { op: 'addAsset', asset: film('x') },
      { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v' } },
      { op: 'addTrack', track: { ...makeTrack('video', 1), id: 'w' } },
      { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a' } },
    ];
    for (let i = 0; i < 5000; i++)
      edits.push({
        op: 'addClip',
        clip: makeClip('video', 'v', { id: `v${i}`, assetId: 'x', start: i * 20, duration: 20 }),
      });
    for (let s = 0; s < 50; s++) {
      const seq = `seq${s}`;
      edits.push({ op: 'addSequence', sequence: { id: seq, name: seq, createdAt: 1 } });
      for (const [type, track, outer] of [
        ['video', `${seq}v`, 'w'],
        ['audio', `${seq}a`, 'a'],
      ] as const) {
        edits.push({
          op: 'addTrack',
          track: { ...makeTrack(type, 0, undefined, seq), id: track },
        });
        for (let i = 0; i < 100; i++)
          edits.push({
            op: 'addClip',
            clip: makeClip(type, track, { id: `${track}${i}`, assetId: 'x', start: i * 20, duration: 20 }),
          });
        edits.push({
          op: 'addClip',
          clip: makeClip(type, outer, { id: `${outer}${s}`, seqId: seq, start: s * 2000, duration: 2000 }),
        });
      }
    }
    const { project: p, looks } = counted(applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), edits));
    vi.stubGlobal('document', {
      createElement: () => ({ style: {}, remove() {} }),
    });
    vi.stubGlobal('getComputedStyle', () => ({ color: '#000', getPropertyValue: () => '1' }));
    // A canvas that takes every call and draws nothing.
    let pictures = 0;
    const ctx = new Proxy(
      { canvas: { appendChild() {} }, drawImage: () => void pictures++ } as Record<string | symbol, unknown>,
      { get: (t, key) => t[key] ?? (() => {}), set: () => true },
    ) as unknown as CanvasRenderingContext2D;
    const still = { width: 160, height: 90 };
    // A stretch of the file behind every clip has no picture.
    const marks = new PictureMarks(() => {});
    marks.files.lose('x', { from: 1, to: 2 });
    const media = {
      film: { viewing() {}, get: () => still },
      wave: { get: waveOf },
      poster: () => still,
      pictureLost: (c: Clip, on: Project) => marks.of(c, on),
      soundLost: () => [],
    } as unknown as TimelineMedia;
    const lane = (track: ID) => clipsOnTrack(p, track);
    const none = new Set<string>();
    /** The clips looked at to paint `track` with `ppf` pixels to the frame, once what is kept is there. */
    const cost = (track: ID, ppf: number, scrollX: number): number => {
      const view = { scrollX, ppf, width: 1200, height: 64, dpr: 2, offline: none };
      drawLane(ctx, p, lane(track), view, media);
      const before = looks();
      drawLane(ctx, p, lane(track), view, media);
      return looks() - before;
    };
    try {
      for (const ppf of [0.05, 0.5, 4]) {
        for (const at of [0, 20000, 61000]) {
          // The lanes of compound clips: some tens of looks for each tile and each column in view.
          expect(cost('w', ppf, at * ppf), `pictures at ${ppf}, ${at}`).toBeLessThan(4000);
          expect(cost('a', ppf, at * ppf), `sound at ${ppf}, ${at}`).toBeLessThan(1200 * 45);
        }
      }
      // The lane without any is gone over once, a few looks for each clip that is out of view.
      expect(cost('v', 4, 80000)).toBeLessThan(5000 * 6);
      expect(pictures).toBeGreaterThan(100);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('is nothing for an edit that leaves the inside alone, however many clips show it', () => {
    const { project: p, looks } = counted(long());
    const none = new Set<ID>();
    const shown = Object.values(p.clips);
    for (const c of shown) sameInside({ project: p, offline: none }, { project: p, offline: none }, c);
    const moved: Project = { ...p, clips: { ...p.clips, other: makeClip('video', 'v', { id: 'other' }) } };
    // What the new record of the main timeline costs is counted apart from what is asked of each clip.
    insideOf(moved, 'long');
    const before = looks();
    for (const c of shown)
      expect(sameInside({ project: p, offline: none }, { project: moved, offline: none }, c)).toBe(true);
    // Its own fields: which sequence it shows, and nothing of what is in there.
    expect(looks() - before).toBeLessThan(shown.length * 10);
  });

  it('is nothing at all where there is no compound clip', () => {
    const p = projectOf({
      clips: { a: makeClip('video', 'v', { id: 'a', assetId: 'x', start: 0, duration: 9 }) },
    });
    const { project, looks } = counted(p);
    const none = new Set<ID>();
    const before = looks();
    expect(
      sameInside({ project, offline: none }, { project: { ...project }, offline: none }, project.clips.a),
    ).toBe(true);
    expect(emptyStretches(project, project.clips.a)).toEqual([]);
    expect(looks() - before).toBeLessThan(6);
  });
});
