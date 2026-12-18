import { describe, expect, it } from 'vitest';
import {
  MAIN,
  type ProjectStore,
  addCompoundToTimeline,
  clipEnd,
  deleteClips,
  deleteSequence,
  instanceState,
  makeCompound,
  makeTrack,
  overlappingPairs,
  pasteClips,
  placeClips,
  rippleDelete,
  roundedTogether,
  secondsToFrame,
  splitClips,
  takeApart,
  tracksOf,
  trimClips,
  viewOf,
} from '../src';
import type { Clip, ID, MadeCompound } from '../src';
import { NOW, done, sequenceOfEach } from './compound-store-helpers';
import { agree, fork, race, scene, sceneOf, sync } from './store-sequences-helpers';

const TAKEN = { changed: true, dropped: 0 };
const NOTHING_LEFT = { changed: false, dropped: 1 };

/** What the tests call the things whose ids are made up: a sequence, or a clip. */
type Names = Map<ID, string>;

/**
 * What a store holds, written out to read: for each sequence its tracks, picture then sound, with
 * the clips on each in order and the frames they are on, and last the clips that are shown nowhere.
 *
 * A compound clip is called after its sequence, `X.pic` and `X.snd`, with the frame of the sequence
 * it begins on, and with what is wrong with it when it shows nothing. A clip with a made-up id is
 * called after the clip it is a piece or a copy of, with a stroke: `v1b'`.
 */
function drawn(s: ProjectStore, names: Names): Record<string, string[]> {
  const p = s.root();
  const sequenceName = (id: ID): string => names.get(id) ?? id;
  const label = (c: Clip): string => {
    const known = names.get(c.id);
    if (known) return known;
    if (c.seqId != null) return `${sequenceName(c.seqId)}.${c.type === 'video' ? 'pic' : 'snd'}`;
    return c.name && c.name !== c.id ? `${c.name}'` : c.id;
  };
  const place = (c: Clip): string => {
    const state = instanceState(p, c);
    const inside = c.seqId != null ? ` @${secondsToFrame(c.sourceIn, p.settings)}` : '';
    return `${label(c)} ${c.start}-${clipEnd(c)}${inside}${state === 'ok' ? '' : ` (${state})`}`;
  };
  const inOrder = (clips: Clip[]): string[] =>
    clips.sort((a, b) => a.start - b.start || (label(a) < label(b) ? -1 : 1)).map(place);
  const out: Record<string, string[]> = {};
  for (const [id, q] of Object.entries(p.sequences)) {
    const lanes = tracksOf(viewOf(p, id));
    const rows: string[] = [];
    for (const [letter, tracks] of [
      ['V', lanes.video],
      ['A', lanes.audio],
    ] as const) {
      tracks.forEach((t, i) => {
        const on = inOrder(Object.values(q.clips).filter((c) => c.trackId === t.id));
        rows.push(lane(`${letter}${i + 1}`, ...on));
      });
    }
    out[id === MAIN ? 'main' : sequenceName(id)] = rows;
  }
  const lost = inOrder(s.hiddenClips());
  if (lost.length) out.hidden = lost;
  return out;
}

/** A track as `drawn` writes it. Whatever is not a clip is left out. */
const lane = (name: string, ...clips: (string | false)[]): string =>
  `${name}: ${clips.filter(Boolean).join(', ')}`.trimEnd();

/**
 * The frames of the timeline over which a compound clip shows nothing, because its sequence has no
 * clip of its kind there: where the editor draws hatching.
 */
function bare(s: ProjectStore, id: ID): string[] {
  const found = Object.values(s.root().sequences).find((q) => Object.hasOwn(q.clips, id));
  const c = found?.clips[id] as Clip;
  const inside = Object.values(s.root().sequences[c.seqId as ID]?.clips ?? {});
  const from = secondsToFrame(c.sourceIn, s.root().settings);
  const covered = (frame: number): boolean =>
    inside.some(
      (x) => (x.type === 'audio') === (c.type === 'audio') && x.start <= frame && frame < clipEnd(x),
    );
  const out: string[] = [];
  let open: number | null = null;
  for (let i = 0; i <= c.duration; i++) {
    const empty = i < c.duration && !covered(from + i);
    if (empty && open === null) open = i;
    if (!empty && open !== null) {
      out.push(`${c.start + open}-${c.start + i}`);
      open = null;
    }
  }
  return out;
}

/** Two people on the same project (see `scene`), the first written under `first`. */
function pair(first: number, second: number): { a: ProjectStore; b: ProjectStore; names: Names } {
  const { s: a } = scene(first);
  return { a, b: fork(a, second), names: new Map() };
}

/** `s` makes a compound clip of the clips `ids` of the timeline it looks at, called `label` here. */
function make(s: ProjectStore, ids: ID[], label: string, names: Names, undoable = true): MadeCompound {
  const r = done(makeCompound(s.get(), ids, { now: NOW }));
  s.commit(r.edits, { undoable });
  names.set(r.seq, label);
  return r;
}

/** The picture (`video`) or the sound (`audio`) among the clips an operation made. */
const half = (s: ProjectStore, created: ID[], type: Clip['type']): ID =>
  created.find((id) => s.root().clips[id]?.type === type) as ID;

/**
 * Everyone who is there moves apart the clips that fall to them, until nobody has one left to move.
 * Returns how many clips were moved. Nobody is left with two clips on the same frames of a track,
 * and no clip is in another sequence than it was, or shown where it was not, or the other way round.
 */
function repair(all: ProjectStore[], a: ProjectStore, b: ProjectStore): number {
  const here = [a.doc.clientID, b.doc.clientID];
  const before = sequenceOfEach(a);
  let moved = 0;
  for (let pass = 0; ; pass++) {
    expect(pass).toBeLessThan(3);
    const n = a.resolveOverlaps(here) + b.resolveOverlaps(here);
    sync(...all);
    if (!n) break;
    moved += n;
  }
  agree(...all);
  expect(sequenceOfEach(a)).toEqual(before);
  const root = a.root();
  for (const seq of Object.keys(root.sequences)) {
    expect(overlappingPairs(viewOf(root, seq)).filter(([x, y]) => !roundedTogether(x, y))).toEqual([]);
  }
  return moved;
}

/**
 * One of them does something, everyone hears of it, and all have the same project, with no two
 * clips left on the same frames of a track.
 */
function then<T>(all: ProjectStore[], a: ProjectStore, b: ProjectStore, work: () => T): T {
  const result = work();
  sync(...all);
  agree(...all);
  expect(repair(all, a, b)).toBe(0);
  return result;
}

const ORDERS = [
  [10, 20],
  [20, 10],
];

describe('two people at the same moment, one of them making a compound clip with the real operation', () => {
  for (const [first, second] of ORDERS) {
    const makerWins = first > second;
    const who = `(the maker's client id is the ${makerWins ? 'greater' : 'smaller'})`;

    it(`and the other moving one of the clips in time: it goes inside at the frames it was moved to ${who}`, () => {
      const { a, b, names } = pair(first, second);
      let x = {} as MadeCompound;
      const all = race(
        a,
        b,
        (s) => (x = make(s, ['v1a', 'v1b'], 'X', names)),
        (s) => {
          const { v1a, a1a } = s.get().clips;
          s.commit(
            placeClips(s.get(), [
              { id: 'v1a', start: 200, trackId: v1a.trackId },
              { id: 'a1a', start: 200, trackId: a1a.trackId },
            ]),
          );
        },
      );
      agree(...all);
      // The compound clip covers the frames its maker saw the clips on, and shows nothing over
      // those the moved clip has left.
      const made = {
        main: ['V1: X.pic 0-60 @0', 'V2: v2a 100-130', 'A1: X.snd 0-60 @0', 'A2:'],
        X: ['V1: v1b 30-60, v1a 200-230', 'A1: a1b 30-60, a1a 200-230'],
      };
      expect(drawn(a, names)).toEqual(made);
      expect(bare(a, half(a, x.created, 'video'))).toEqual(['0-30']);
      expect(bare(a, half(a, x.created, 'audio'))).toEqual(['0-30']);
      expect(repair(all, a, b)).toBe(0);

      // The maker takes it back: the clips are on the timeline again, where the other moved them.
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual({
        main: ['V1: v1b 30-60, v1a 200-230', 'V2: v2a 100-130', 'A1: a1b 30-60, a1a 200-230', 'A2:'],
      });
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(made);
      // The other takes the move back while the clip is inside.
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual({
        main: made.main,
        X: ['V1: v1a 0-30, v1b 30-60', 'A1: a1a 0-30, a1b 30-60'],
      });
    });

    it(`and the other moving one of the clips to another track: it is inside or outside for everyone, and comes back with the rest ${who}`, () => {
      const { a, b, names } = pair(first, second);
      const all = race(
        a,
        b,
        (s) => make(s, ['v1a', 'v1b'], 'X', names),
        (s) => s.commit(placeClips(s.get(), [{ id: 'v1a', start: 10, trackId: s.get().clips.v2a.trackId }])),
      );
      agree(...all);
      const main = ['V1: X.pic 0-60 @0', 'V2: v2a 100-130', 'A1: X.snd 0-60 @0', 'A2:'];
      const sound = 'A1: a1a 0-30, a1b 30-60';
      if (!makerWins) {
        // The track the other chose stands: the clip is outside, and the compound clip without it.
        const made = {
          main: ['V1: X.pic 0-60 @0', 'V2: v1a 10-40, v2a 100-130', 'A1: X.snd 0-60 @0', 'A2:'],
          X: ['V1: v1b 30-60', sound],
        };
        expect(drawn(a, names)).toEqual(made);
        expect(repair(all, a, b)).toBe(0);
        expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
        expect(drawn(b, names)).toEqual({
          main: ['V1: v1b 30-60', 'V2: v1a 10-40, v2a 100-130', sound, 'A2:'],
        });
        expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
        expect(drawn(b, names)).toEqual(made);
        return;
      }
      // The track the maker chose stands, and the frame the other chose: the clip is inside, on
      // frames of the clip next to it.
      expect(drawn(a, names)).toEqual({ main, X: ['V1: v1a 10-40, v1b 30-60', sound] });
      // One of the two gives way to a track that is added inside the compound clip.
      expect(repair(all, a, b)).toBe(1);
      const made = { main, X: ['V1: v1a 10-40', 'V2: v1b 30-60', sound] };
      expect(drawn(a, names)).toEqual(made);
      for (const s of all) expect(s.root()).toEqual(a.root());

      // The maker takes it back. The clip that gave way is on a track nobody of this step put it
      // on, and still it comes back to the timeline with the other, and gives way there too.
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual({
        main: ['V1: v1a 10-40', 'V2: v1b 30-60, v2a 100-130', sound, 'A2:'],
      });
      // Made again, it is all as it was, the clip on the track it had given way to.
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(made);
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(Object.keys(b.root().sequences)).toEqual([MAIN]);
      expect(b.hiddenClips()).toEqual([]);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(made);
    });

    it(`and the other making one of some of the same clips: both are made, and each clip is in the one whose maker has the greater id ${who}`, () => {
      const { a, b, names } = pair(first, second);
      let x = {} as MadeCompound;
      let y = {} as MadeCompound;
      const all = race(
        a,
        b,
        (s) => (x = make(s, ['v1a'], 'X', names)),
        (s) => (y = make(s, ['v1a', 'v1b'], 'Y', names)),
      );
      agree(...all);
      // The first of the two has all it was made of, or nothing: it is then an empty compound clip.
      const xp = `X.pic 0-30 @0${makerWins ? '' : ' (empty)'}`;
      const xs = `X.snd 0-30 @0${makerWins ? '' : ' (empty)'}`;
      const yp = 'Y.pic 0-60 @0';
      const ys = 'Y.snd 0-60 @0';
      const inside = makerWins
        ? { X: ['V1: v1a 0-30', 'A1: a1a 0-30'], Y: ['V1: v1b 30-60', 'A1: a1b 30-60'] }
        : { X: ['V1:', 'A1:'], Y: ['V1: v1a 0-30, v1b 30-60', 'A1: a1a 0-30, a1b 30-60'] };
      expect(drawn(a, names)).toEqual({
        main: [lane('V1', xp, yp), 'V2: v2a 100-130', lane('A1', xs, ys), 'A2:'],
        ...inside,
      });
      // The second covers the frames its maker saw, and shows nothing where the clip it lost was.
      expect(bare(a, half(a, y.created, 'video'))).toEqual(makerWins ? ['0-30'] : []);

      // The two compound clips are on the same frames. Of each two, the one with the greater id
      // gives way to another track of the main timeline.
      expect(repair(all, a, b)).toBe(2);
      const yPicUp = half(a, y.created, 'video') > half(a, x.created, 'video');
      const ySndUp = half(a, y.created, 'audio') > half(a, x.created, 'audio');
      const made = {
        main: [
          lane('V1', yPicUp ? xp : yp),
          lane('V2', yPicUp ? yp : xp, 'v2a 100-130'),
          lane('A1', ySndUp ? xs : ys),
          lane('A2', ySndUp ? ys : xs),
        ],
        ...inside,
      };
      expect(drawn(a, names)).toEqual(made);

      // The first is taken back. A clip it held comes back to its track, or to the next one when
      // the other compound clip is in its place.
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      const withoutX = {
        main: [
          lane('V1', makerWins && yPicUp && 'v1a 0-30', !yPicUp && yp),
          lane('V2', makerWins && !yPicUp && 'v1a 0-30', yPicUp && yp, 'v2a 100-130'),
          lane('A1', makerWins && ySndUp && 'a1a 0-30', !ySndUp && ys),
          lane('A2', makerWins && !ySndUp && 'a1a 0-30', ySndUp && ys),
        ],
        Y: inside.Y,
      };
      expect(drawn(b, names)).toEqual(withoutX);
      // Then the second: every clip is on the timeline again.
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual({
        main: [
          lane('V1', (!makerWins || yPicUp) && 'v1a 0-30', 'v1b 30-60'),
          lane('V2', makerWins && !yPicUp && 'v1a 0-30', 'v2a 100-130'),
          lane('A1', (!makerWins || ySndUp) && 'a1a 0-30', 'a1b 30-60'),
          lane('A2', makerWins && !ySndUp && 'a1a 0-30'),
        ],
      });
      // And both are made again, in the other order.
      expect(then(all, a, b, () => b.redo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual(withoutX);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(made);
    });

    it(`and the other splitting one of the clips: the piece after the cut stays outside ${who}`, () => {
      const { a, b, names } = pair(first, second);
      let x = {} as MadeCompound;
      let pieces: ID[] = [];
      const all = race(
        a,
        b,
        (s) => (x = make(s, ['v1a', 'v1b'], 'X', names)),
        (s) => {
          const cut = splitClips(s.get(), ['v1b', 'a1b'], 45);
          pieces = cut.created;
          s.commit(cut.edits);
        },
      );
      agree(...all);
      const xp = 'X.pic 0-60 @0';
      const xs = 'X.snd 0-60 @0';
      const vp = "v1b' 45-60";
      const ap = "a1b' 45-60";
      const inside = ['V1: v1a 0-30, v1b 30-45', 'A1: a1a 0-30, a1b 30-45'];
      expect(drawn(a, names)).toEqual({
        main: [lane('V1', xp, vp), 'V2: v2a 100-130', lane('A1', xs, ap), 'A2:'],
        X: inside,
      });
      // The compound clip is as long as its maker saw the clips, and shows nothing after the cut.
      expect(bare(a, half(a, x.created, 'video'))).toEqual(['45-60']);
      expect(bare(a, half(a, x.created, 'audio'))).toEqual(['45-60']);
      // The pieces that stayed outside are linked to each other as the clip they are cut from was.
      const [right, rightSound] = [half(a, pieces, 'video'), half(a, pieces, 'audio')];
      expect(a.root().clips[right].linkId).toBe(a.root().clips[rightSound].linkId);
      expect(a.root().clips[right].linkId).not.toBe(a.root().sequences[x.seq].clips.v1b.linkId);

      // Each piece is on frames of the compound clip: one of the two gives way.
      expect(repair(all, a, b)).toBe(2);
      const picUp = half(a, x.created, 'video') > right;
      const sndUp = half(a, x.created, 'audio') > rightSound;
      const made = {
        main: [
          lane('V1', picUp ? vp : xp),
          lane('V2', picUp ? xp : vp, 'v2a 100-130'),
          lane('A1', sndUp ? ap : xs),
          lane('A2', sndUp ? xs : ap),
        ],
        X: inside,
      };
      expect(drawn(a, names)).toEqual(made);

      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual({
        main: [
          lane('V1', 'v1a 0-30', 'v1b 30-45', picUp && vp),
          lane('V2', !picUp && vp, 'v2a 100-130'),
          lane('A1', 'a1a 0-30', 'a1b 30-45', sndUp && ap),
          lane('A2', !sndUp && ap),
        ],
      });
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(made);
      // The split is taken back while its first piece is inside: the clip is whole in there.
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual({
        main: [
          lane('V1', !picUp && xp),
          lane('V2', picUp && xp, 'v2a 100-130'),
          lane('A1', !sndUp && xs),
          lane('A2', sndUp && xs),
        ],
        X: ['V1: v1a 0-30, v1b 30-60', 'A1: a1a 0-30, a1b 30-60'],
      });
      expect(bare(a, half(a, x.created, 'video'))).toEqual([]);
    });

    it(`and the other closing a gap earlier on the timeline: what is inside moves, and the compound clip does not ${who}`, () => {
      const { a, b, names } = pair(first, second);
      // The clip a compound clip is made of, and one after it, are on the track the gap is on.
      a.commit(
        [
          { op: 'updateClip', id: 'v2a', patch: { trackId: a.get().clips.v1a.trackId } },
          {
            op: 'addClip',
            clip: { ...a.get().clips.v1a, id: 'v1c', start: 130, duration: 20, linkId: null },
          },
        ],
        { undoable: false },
      );
      a.commit([{ op: 'updateClip', id: 'v1c', patch: { name: 'v1c' } }], { undoable: false });
      sync(a, b);
      let x = {} as MadeCompound;
      const all = race(
        a,
        b,
        (s) => (x = make(s, ['v2a'], 'X', names)),
        (s) => s.commit(rippleDelete(s.get(), ['v1a', 'a1a']).edits),
      );
      agree(...all);
      const xp = 'X.pic 100-130 @100';
      const pic = half(a, x.created, 'video');
      // Both moved 30 frames to the left: the clip inside, and the clip after it. The compound
      // clip stayed, so it shows the frames after its clip, where there is nothing, and the clip
      // that came after it is on its frames.
      expect(drawn(a, names)).toEqual({
        main: [lane('V1', 'v1b 0-30', xp, 'v1c 100-120'), 'V2:', 'A1: a1b 0-30', 'A2:'],
        X: ['V1: v2a 70-100'],
      });
      expect(bare(a, pic)).toEqual(['100-130']);

      expect(repair(all, a, b)).toBe(1);
      const picUp = pic > 'v1c';
      const made = {
        main: [
          lane('V1', 'v1b 0-30', picUp ? 'v1c 100-120' : xp),
          lane('V2', picUp ? xp : 'v1c 100-120'),
          'A1: a1b 0-30',
          'A2:',
        ],
        X: ['V1: v2a 70-100'],
      };
      expect(drawn(a, names)).toEqual(made);

      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual({
        main: [
          lane('V1', 'v1b 0-30', 'v2a 70-100', picUp && 'v1c 100-120'),
          lane('V2', !picUp && 'v1c 100-120'),
          'A1: a1b 0-30',
          'A2:',
        ],
      });
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(made);
      // The gap is opened again: the clip inside is back under the compound clip.
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual({
        main: [
          lane('V1', 'v1a 0-30', 'v1b 30-60', picUp ? 'v1c 130-150' : xp),
          lane('V2', picUp ? xp : 'v1c 130-150'),
          'A1: a1a 0-30, a1b 30-60',
          'A2:',
        ],
        X: ['V1: v2a 100-130'],
      });
      expect(bare(a, pic)).toEqual([]);
    });
  }
});

describe('two people at the same moment, with a compound clip that is there', () => {
  const whole = ['V1: v1a 0-30, v1b 30-60', 'A1: a1a 0-30, a1b 30-60'];
  const shown = ['V1: X.pic 0-60 @0', 'V2: v2a 100-130', 'A1: X.snd 0-60 @0', 'A2:'];

  /** The two of them, and the compound clip X of the two clips on V1 and their sound. */
  function withCompound(first: number, second: number) {
    const { a, b, names } = pair(first, second);
    const x = make(a, ['v1a', 'v1b'], 'X', names, false);
    sync(a, b);
    return { a, b, names, x, pic: half(a, x.created, 'video'), snd: half(a, x.created, 'audio') };
  }

  for (const [first, second] of ORDERS) {
    const who = `(the first one's client id is the ${first > second ? 'greater' : 'smaller'})`;

    it(`who both take it apart, one by its picture and one by its sound: one set of copies ${who}`, () => {
      const { a, b, names, pic, snd } = withCompound(first, second);
      expect(drawn(a, names)).toEqual({ main: shown, X: whole });
      let mine: ID[] = [];
      let theirs: ID[] = [];
      const all = race(
        a,
        b,
        (s) => {
          const r = done(takeApart(s.get(), pic));
          mine = r.created;
          s.commit(r.edits);
        },
        (s) => {
          const r = done(takeApart(s.get(), snd));
          theirs = r.created;
          s.commit(r.edits);
        },
      );
      agree(...all);
      // The copies have ids that follow from the compound clip, so both made the same four.
      expect([...theirs].sort()).toEqual([...mine].sort());
      const apart = {
        main: ["V1: v1a' 0-30, v1b' 30-60", 'V2: v2a 100-130', "A1: a1a' 0-30, a1b' 30-60", 'A2:'],
        X: whole,
      };
      expect(drawn(a, names)).toEqual(apart);
      expect(Object.keys(a.root().clips).sort()).toEqual([...mine, 'v2a'].sort());
      expect(repair(all, a, b)).toBe(0);

      if (first > second) {
        // The copies that stand are the first one's: taking them back gives the compound clip
        // back as it was, and leaves the other nothing to take back.
        expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
        expect(drawn(b, names)).toEqual({ main: shown, X: whole });
        expect(then(all, a, b, () => b.undo())).toEqual(NOTHING_LEFT);
        expect(drawn(a, names)).toEqual({ main: shown, X: whole });
        expect(then(all, a, b, () => b.redo())).toEqual({ changed: false, dropped: 0 });
        expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
        expect(drawn(b, names)).toEqual(apart);
        return;
      }
      // The copies that stand are the other one's. The first one's undo brings the compound clip
      // back and leaves them: it gives way to other tracks, and what is inside shows twice until
      // the other one takes the copies back too, or the first takes it apart again.
      const both = {
        main: [
          "V1: v1a' 0-30, v1b' 30-60",
          'V2: X.pic 0-60 @0, v2a 100-130',
          "A1: a1a' 0-30, a1b' 30-60",
          'A2: X.snd 0-60 @0',
        ],
        X: whole,
      };
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(both);
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual({
        main: ['V1:', 'V2: X.pic 0-60 @0, v2a 100-130', 'A1:', 'A2: X.snd 0-60 @0'],
        X: whole,
      });
      expect(then(all, a, b, () => b.redo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual(both);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(apart);
    });

    it(`one deleting it from the library, the other placing it once more: that one shows nothing until the deletion is taken back ${who}`, () => {
      const { a, b, names, x } = withCompound(first, second);
      const all = race(
        a,
        b,
        (s) => s.commit(deleteSequence(s.get(), x.seq)),
        (s) => {
          const r = done(addCompoundToTimeline(s.get(), x.seq, { frame: 300 }));
          s.commit(r.edits);
          names.set(half(s, r.created, 'video'), 'X.pic2').set(half(s, r.created, 'audio'), 'X.snd2');
        },
      );
      agree(...all);
      const deleted = {
        main: [
          'V1: X.pic2 300-360 @0 (missing)',
          'V2: v2a 100-130',
          'A1: X.snd2 300-360 @0 (missing)',
          'A2:',
        ],
      };
      expect(drawn(a, names)).toEqual(deleted);
      expect(repair(all, a, b)).toBe(0);
      // Taking the deletion back brings back everything: the compound clip, what is inside it,
      // and what showed it.
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual({
        main: [
          'V1: X.pic 0-60 @0, X.pic2 300-360 @0',
          'V2: v2a 100-130',
          'A1: X.snd 0-60 @0, X.snd2 300-360 @0',
          'A2:',
        ],
        X: whole,
      });
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(deleted);
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual({ main: ['V1:', 'V2: v2a 100-130', 'A1:', 'A2:'] });
    });

    it(`one deleting it from the library, the other working inside it: the deletion stands, and taken back it gives what its maker saw ${who}`, () => {
      const { a, b, names, x } = withCompound(first, second);
      const all = race(
        a,
        b,
        (s) => s.commit(deleteSequence(s.get(), x.seq)),
        (s) => {
          s.commit(trimClips(viewOf(s.get(), x.seq), ['v1b', 'a1b'], 'end', -10));
          const inside = viewOf(s.get(), x.seq);
          s.commit(pasteClips(inside, [inside.clips.v1a], 100).edits);
        },
      );
      agree(...all);
      // What the other pasted inside is in the document, on a track that is gone: shown nowhere.
      const deleted = { main: ['V1:', 'V2: v2a 100-130', 'A1:', 'A2:'], hidden: ["v1a' 100-130"] };
      expect(drawn(a, names)).toEqual(deleted);
      expect(repair(all, a, b)).toBe(0);
      // The deletion is taken back: the clips are as the one who deleted them had them, so the
      // other one's trim is lost, and what the other one pasted is inside.
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      const back = { main: shown, X: ["V1: v1a 0-30, v1b 30-60, v1a' 100-130", 'A1: a1a 0-30, a1b 30-60'] };
      expect(drawn(b, names)).toEqual(back);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(deleted);
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(back);
      // The other takes the paste back, and has nothing left of the trim to take back.
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual({ main: shown, X: whole });
      expect(then(all, a, b, () => b.undo())).toEqual(NOTHING_LEFT);
      expect(drawn(a, names)).toEqual({ main: shown, X: whole });
    });
  }
});

describe('taking back a compound clip made with the real operation, after others have used it', () => {
  for (const [first, second] of ORDERS) {
    const who = `(the maker's client id is the ${first > second ? 'greater' : 'smaller'})`;

    it(`leaves what shows it showing nothing and what was added inside unseen, until it is made again ${who}`, () => {
      const { a, b, names } = pair(first, second);
      const x = make(a, ['v1a', 'v1b'], 'X', names);
      sync(a, b);
      // The other places it once more, trims a clip inside and pastes one there.
      const placed = done(addCompoundToTimeline(b.get(), x.seq, { frame: 300 }));
      b.commit(placed.edits);
      names.set(half(b, placed.created, 'video'), 'X.pic2').set(half(b, placed.created, 'audio'), 'X.snd2');
      b.look(x.seq);
      b.commit(trimClips(b.get(), ['v1b', 'a1b'], 'end', -10));
      b.commit(pasteClips(b.get(), [b.get().clips.v1a], 100).edits);
      const all = [a, b, fork(a, 903)];
      sync(...all);
      agree(...all);
      const used = {
        main: [
          'V1: X.pic 0-60 @0, X.pic2 300-360 @0',
          'V2: v2a 100-130',
          'A1: X.snd 0-60 @0, X.snd2 300-360 @0',
          'A2:',
        ],
        X: ["V1: v1a 0-30, v1b 30-50, v1a' 100-130", 'A1: a1a 0-30, a1b 30-50'],
      };
      expect(drawn(a, names)).toEqual(used);
      const before = a.root();

      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      // The clips it was made of are on the timeline as the other trimmed them. What the other
      // placed shows a compound clip that is not there, and what the other pasted is unseen.
      expect(drawn(b, names)).toEqual({
        main: [
          'V1: v1a 0-30, v1b 30-50, X.pic2 300-360 @0 (missing)',
          'V2: v2a 100-130',
          'A1: a1a 0-30, a1b 30-50, X.snd2 300-360 @0 (missing)',
          'A2:',
        ],
        hidden: ["v1a' 100-130"],
      });
      // The other was looking at it, and looks at the main timeline now.
      expect(b.looking()).toBe(MAIN);
      // Someone who joins now reads the same.
      const late = fork(a, 904);
      all.push(late);
      agree(...all);

      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(late, names)).toEqual(used);
      for (const s of all) expect(s.root()).toEqual(before);
      // And the other can still take back what they did in there.
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual({
        main: used.main,
        X: ['V1: v1a 0-30, v1b 30-50', 'A1: a1a 0-30, a1b 30-50'],
      });
    });

    it(`brings back a clip that someone has put on another track inside ${who}`, () => {
      const { a, b, names } = pair(first, second);
      const x = make(a, ['v1a', 'v1b'], 'X', names);
      sync(a, b);
      // The other adds a track inside and moves one of the clips up to it.
      b.look(x.seq);
      const upper = makeTrack('video', 1, undefined, x.seq);
      b.commit([{ op: 'addTrack', track: upper }]);
      b.commit(placeClips(b.get(), [{ id: 'v1b', start: 40, trackId: upper.id }]));
      const all = [a, b, fork(a, 903)];
      sync(...all);
      agree(...all);
      const used = {
        main: ['V1: X.pic 0-60 @0', 'V2: v2a 100-130', 'A1: X.snd 0-60 @0', 'A2:'],
        X: ['V1: v1a 0-30', 'V2: v1b 40-70', 'A1: a1a 0-30, a1b 30-60'],
      };
      expect(drawn(a, names)).toEqual(used);
      const before = a.root();

      // Its maker takes it back: the clip is on the track it was taken from, at the frames the
      // other gave it, and not left on a track that is shown nowhere.
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual({
        main: ['V1: v1a 0-30, v1b 40-70', 'V2: v2a 100-130', 'A1: a1a 0-30, a1b 30-60', 'A2:'],
      });
      expect(a.hiddenClips()).toEqual([]);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(used);
      for (const s of all) expect(s.root()).toEqual(before);
      // The other's move has been written over twice by then, and is no longer theirs to take back.
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(a.hiddenClips()).toEqual([]);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      for (const s of all) expect(s.root()).toEqual(before);
    });

    it(`brings back a clip that someone has deleted inside and then brought back ${who}`, () => {
      const { a, b, names } = pair(first, second);
      const x = make(a, ['v1a', 'v1b'], 'X', names);
      const all = [a, b, fork(a, 903)];
      sync(...all);
      // The other deletes a clip inside, with its sound, and takes that back: the same two clips,
      // but other entries of the document than the ones the maker moved.
      b.look(x.seq);
      then(all, a, b, () => b.commit(deleteClips(b.get(), ['v1b', 'a1b'])));
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      const used = {
        main: ['V1: X.pic 0-60 @0', 'V2: v2a 100-130', 'A1: X.snd 0-60 @0', 'A2:'],
        X: ['V1: v1a 0-30, v1b 30-60', 'A1: a1a 0-30, a1b 30-60'],
      };
      expect(drawn(a, names)).toEqual(used);
      const before = a.root();

      // Its maker takes it back: all four clips are on the timeline again, where they were taken
      // from, and none is left on a track that is shown nowhere.
      const start = {
        main: ['V1: v1a 0-30, v1b 30-60', 'V2: v2a 100-130', 'A1: a1a 0-30, a1b 30-60', 'A2:'],
      };
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(start);
      for (const s of all) expect(s.hiddenClips()).toEqual([]);
      // Someone who joins now reads the same.
      const late = fork(a, 904);
      all.push(late);
      agree(...all);
      // Made again, it holds them again, and all of that a second time.
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(late, names)).toEqual(used);
      for (const s of all) expect(s.root()).toEqual(before);
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(late, names)).toEqual(start);
      for (const s of all) expect(s.hiddenClips()).toEqual([]);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      for (const s of all) expect(s.root()).toEqual(before);
    });

    it(`brings back every clip when someone has closed them all up inside and then brought them back ${who}`, () => {
      const { a, b, names } = pair(first, second);
      const x = make(a, ['v1a', 'v1b'], 'X', names);
      const all = [a, b, fork(a, 903)];
      sync(...all);
      b.look(x.seq);
      then(all, a, b, () => b.commit(rippleDelete(b.get(), ['v1a', 'a1a', 'v1b', 'a1b']).edits));
      expect(drawn(a, names).X).toEqual(['V1:', 'A1:']);
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      const before = a.root();

      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual({
        main: ['V1: v1a 0-30, v1b 30-60', 'V2: v2a 100-130', 'A1: a1a 0-30, a1b 30-60', 'A2:'],
      });
      for (const s of all) expect(s.hiddenClips()).toEqual([]);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      for (const s of all) expect(s.root()).toEqual(before);
    });

    it(`brings such a clip back beside what has come to its frames, at the frames it was given inside ${who}`, () => {
      const { a, b, names } = pair(first, second);
      const x = make(a, ['v1b'], 'X', names);
      const all = [a, b, fork(a, 903)];
      sync(...all);
      // The other deletes the clip inside, brings it back, and moves it to frames that, on the
      // timeline it came from, belong to the clip before it.
      b.look(x.seq);
      then(all, a, b, () => b.commit(rippleDelete(b.get(), ['v1b', 'a1b']).edits));
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      then(all, a, b, () =>
        b.commit(
          placeClips(
            b.get(),
            ['v1b', 'a1b'].map((id) => ({ id, start: 10, trackId: b.get().clips[id].trackId })),
          ),
        ),
      );
      const used = {
        main: ['V1: v1a 0-30, X.pic 30-60 @30', 'V2: v2a 100-130', 'A1: a1a 0-30, X.snd 30-60 @30', 'A2:'],
        X: ['V1: v1b 10-40', 'A1: a1b 10-40'],
      };
      expect(drawn(a, names)).toEqual(used);
      const before = a.root();

      // Taken back, it is on the timeline at those frames, on the next track that has room.
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual({
        main: ['V1: v1a 0-30', 'V2: v1b 10-40, v2a 100-130', 'A1: a1a 0-30', 'A2: a1b 10-40'],
      });
      for (const s of all) expect(s.hiddenClips()).toEqual([]);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(used);
      for (const s of all) expect(s.root()).toEqual(before);
    });

    it(`leaves such a clip where it came back to when its maker takes back an earlier move of it ${who}`, () => {
      const { a, b, names } = pair(first, second);
      // The maker moves a clip up a track, and then makes a compound clip of it and its neighbour.
      a.commit(placeClips(a.get(), [{ id: 'v1b', start: 30, trackId: sceneOf(a).v2.id }]));
      const x = make(a, ['v1a', 'v1b'], 'X', names);
      const all = [a, b, fork(a, 903)];
      sync(...all);
      b.look(x.seq);
      then(all, a, b, () => b.commit(deleteClips(b.get(), ['v1b', 'a1b'])));
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      const before = a.root();

      // Taken back, the clip is on the track the compound clip took it from: the upper one.
      const moved = {
        main: ['V1: v1a 0-30', 'V2: v1b 30-60, v2a 100-130', 'A1: a1a 0-30, a1b 30-60', 'A2:'],
      };
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(moved);
      // The move before that was of an entry that is deleted. There is nothing of it to take back,
      // and the clip keeps its track.
      expect(then(all, a, b, () => a.undo())).toEqual(NOTHING_LEFT);
      expect(drawn(b, names)).toEqual(moved);
      for (const s of all) expect(s.hiddenClips()).toEqual([]);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      for (const s of all) expect(s.root()).toEqual(before);
    });

    it(`brings back a clip its maker deleted inside and brought back, and someone then put on another track ${who}`, () => {
      const { a, b, names } = pair(first, second);
      const x = make(a, ['v1a', 'v1b'], 'X', names);
      a.look(x.seq);
      a.commit(deleteClips(a.get(), ['v1b', 'a1b']));
      expect(a.undo()).toEqual(TAKEN);
      a.look(MAIN);
      const all = [a, b, fork(a, 903)];
      sync(...all);
      b.look(x.seq);
      const upper = makeTrack('video', 1, undefined, x.seq);
      b.commit([{ op: 'addTrack', track: upper }]);
      then(all, a, b, () => b.commit(placeClips(b.get(), [{ id: 'v1b', start: 40, trackId: upper.id }])));
      const used = {
        main: ['V1: X.pic 0-60 @0', 'V2: v2a 100-130', 'A1: X.snd 0-60 @0', 'A2:'],
        X: ['V1: v1a 0-30', 'V2: v1b 40-70', 'A1: a1a 0-30, a1b 30-60'],
      };
      expect(drawn(a, names)).toEqual(used);
      const before = a.root();

      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual({
        main: ['V1: v1a 0-30, v1b 40-70', 'V2: v2a 100-130', 'A1: a1a 0-30, a1b 30-60', 'A2:'],
      });
      for (const s of all) expect(s.hiddenClips()).toEqual([]);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual(used);
      for (const s of all) expect(s.root()).toEqual(before);
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      for (const s of all) expect(s.hiddenClips()).toEqual([]);
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      for (const s of all) expect(s.root()).toEqual(before);
    });

    it(`leaves the clips of a compound clip that someone made inside it unseen once both are taken back, until either is made again ${who}`, () => {
      const { a, b, names } = pair(first, second);
      const x = make(a, ['v1a', 'v1b'], 'X', names);
      const all = [a, b, fork(a, 903)];
      sync(...all);
      // The other makes a compound clip of the second clip, inside the first one.
      b.look(x.seq);
      const y = then(all, a, b, () => make(b, ['v1b'], 'Y', names));
      names.set(half(b, y.created, 'video'), 'Y.pic').set(half(b, y.created, 'audio'), 'Y.snd');
      const nested = {
        main: ['V1: X.pic 0-60 @0', 'V2: v2a 100-130', 'A1: X.snd 0-60 @0', 'A2:'],
        X: ['V1: v1a 0-30, Y.pic 30-60 @30', 'A1: a1a 0-30, Y.snd 30-60 @30'],
        Y: ['V1: v1b 30-60', 'A1: a1b 30-60'],
      };
      expect(drawn(a, names)).toEqual(nested);
      const before = a.root();

      // The maker of the outer one takes it back. The clip that is still in it comes back. The
      // inner one stays in the library with its clips, and what showed it is unseen.
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names)).toEqual({
        main: ['V1: v1a 0-30', 'V2: v2a 100-130', 'A1: a1a 0-30', 'A2:'],
        Y: nested.Y,
        hidden: ['Y.pic 30-60 @30', 'Y.snd 30-60 @30'],
      });
      // Then the other takes back the inner one. Its clips go where it took them from, which is a
      // track of the outer one, and that is not there: they are in nobody's timeline, and the
      // document still has them.
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      const waiting = {
        main: ['V1: v1a 0-30', 'V2: v2a 100-130', 'A1: a1a 0-30', 'A2:'],
        hidden: ['a1b 30-60', 'v1b 30-60'],
      };
      expect(drawn(a, names)).toEqual(waiting);
      const late = fork(a, 904);
      all.push(late);
      agree(...all);

      // The outer one made again holds them, as it did before the inner one was made.
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(drawn(late, names)).toEqual({
        main: nested.main,
        X: ['V1: v1a 0-30, v1b 30-60', 'A1: a1a 0-30, a1b 30-60'],
      });
      // And with the inner one made again as well, everything is as it was.
      expect(then(all, a, b, () => b.redo())).toEqual(TAKEN);
      expect(drawn(late, names)).toEqual(nested);
      for (const s of all) expect(s.root()).toEqual(before);

      // The other way round: the inner one made again first shows them in the library.
      expect(then(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(then(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual(waiting);
      expect(then(all, a, b, () => b.redo())).toEqual(TAKEN);
      expect(drawn(late, names)).toEqual({
        main: waiting.main,
        Y: nested.Y,
        hidden: ['Y.pic 30-60 @30', 'Y.snd 30-60 @30'],
      });
      expect(then(all, a, b, () => a.redo())).toEqual(TAKEN);
      for (const s of all) expect(s.root()).toEqual(before);
    });
  }
});
