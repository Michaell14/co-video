import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAUSES,
  DEFAULT_TEXT,
  VoiceMeter,
  applyEdits,
  clipEnd,
  clipsOnTrack,
  linkedIds,
  mediaAt,
  pauseFiles,
  planPauses,
  removePauses,
  saidIn,
  speechIn,
  talkFiles,
  talkIn,
  talkOn,
  viewOf,
} from '../src';
import type {
  Asset,
  Clip,
  Edit,
  ID,
  PausePlan,
  PauseRequest,
  Project,
  Spans,
  TalkHearing,
  Track,
  WordHearing,
} from '../src';
import { MEDIA, clip as clipOf, make, stage } from './compound-helpers';
import { FRAME_RATES, overlaps, random, randomRamp } from './helpers';
import { add, filtered, noise, scaled, voice } from './signals';

const RATE = 16000;

// ─────────────────────────────────────────────────────────── listening ──

/** What `talkIn` finds in a sound, and where `speechIn` finds words. */
function heard(x: Float32Array): { talk: Spans; words: Spans } {
  const meter = new VoiceMeter(RATE, 1);
  meter.push([x]);
  return { talk: talkIn(meter.notes()), words: speechIn(meter.notes()) };
}

/** `x` in the seconds `[from, to)` of a silence of `seconds`, in and out within a hundredth. */
function during(seconds: number, from: number, to: number, x: Float32Array): Float32Array {
  const out = new Float32Array(seconds * RATE);
  const [a, b] = [Math.round(from * RATE), Math.round(to * RATE)];
  for (let i = a; i < b; i++) out[i] = x[i] * Math.min(1, (i - a) / 160, (b - i) / 160);
  return out;
}

describe('what may not be cut into', () => {
  const words: [number, number][] = [
    [1, 2.4],
    [4.5, 6],
    [8, 9.4],
  ];
  const said = voice(11, words, RATE);
  const air = filtered(noise(11 * RATE, 3, 1), 'high', 1500, RATE);

  it('is the words alone in a clean recording, to the twentieth of a second', () => {
    const { talk } = heard(said);
    expect(talk).toHaveLength(3);
    talk.forEach(([from, to], i) => {
      expect(Math.abs(from - words[i][0])).toBeLessThan(0.05);
      expect(Math.abs(to - words[i][1])).toBeLessThan(0.05);
    });
  });

  it.each([
    ['in silence', new Float32Array(1)],
    ['over the hum of the mains', add(voice(11, [[0, 11]], RATE, 0.02, 50), noise(11 * RATE, 8, 0.0002))],
  ])('is also the soft h and the breath before a word, and the soft s after one, %s', (_, under) => {
    const soft = add(
      said,
      during(11, 4.25, 4.5, scaled(air, 0.008)),
      during(11, 7.6, 7.95, scaled(air, 0.004)),
      during(11, 6, 6.25, scaled(air, 0.0025)),
      under,
    );
    const { talk } = heard(soft);
    expect(talk).toHaveLength(3);
    expect(talk[1][0]).toBeLessThan(4.29);
    expect(talk[1][1]).toBeGreaterThan(6.18);
    expect(talk[2][0]).toBeLessThan(7.66);
    // And no more than half a second of anything.
    expect(talk[2][0]).toBeGreaterThan(7.45);
  });

  it('is also what else is heard in a pause: a laugh without a voice, a clap', () => {
    const laugh = [0, 1, 2, 3].map((i) => during(11, 6.9 + i * 0.16, 6.98 + i * 0.16, scaled(air, 0.05)));
    const { talk, words: plain } = heard(add(said, ...laugh));
    expect(plain).toHaveLength(3);
    expect(talk).toHaveLength(4);
    expect(talk[2][0]).toBeLessThan(6.93);
    expect(talk[2][1]).toBeGreaterThan(7.43);
  });

  it('is not the noise of a fan, nor the room that is always there, however loud', () => {
    const fan = filtered(filtered(noise(11 * RATE, 5, 1), 'low', 400, RATE), 'low', 1500, RATE);
    for (const under of [scaled(fan, 0.02), scaled(fan, 0.08), noise(11 * RATE, 6, 0.01)]) {
      const { talk } = heard(add(said, under));
      const quiet = 11 - talk.reduce((sum, [a, b]) => sum + b - a, 0);
      // There are 6.7 seconds in which nobody says anything.
      expect(quiet).toBeGreaterThan(5.6);
      for (const [from, to] of words)
        expect(talk.some(([a, b]) => a < from + 0.06 && b > to - 0.06)).toBe(true);
    }
  });

  it('is not a noise that somebody switches on between two sentences', () => {
    const blown = during(11, 6.3, 7.9, noise(11 * RATE, 7, 0.02));
    const { talk } = heard(add(said, noise(11 * RATE, 6, 0.0005), blown));
    expect(talk).toHaveLength(3);
    expect(talk[2][0] - talk[1][1]).toBeGreaterThan(1.5);
  });

  it('is nothing where nobody speaks, whatever is heard', () => {
    expect(heard(noise(5 * RATE, 4, 0.1)).talk).toEqual([]);
    expect(heard(new Float32Array(5 * RATE)).talk).toEqual([]);
    expect(talkIn({ levels: [], pitches: [] })).toEqual([]);
  });
});

// ──────────────────────────────────────────────────────────── the plan ──

const hearing = (files: Record<ID, Spans>, unheard: ID[] = []): TalkHearing => ({
  talk: (id) => files[id] ?? null,
  unheard: (id) => unheard.includes(id),
});

/** A clip whose id says which it is, on one of the tracks of `stage`. */
const clip = (id: ID, trackId: ID, start: number, duration: number, init: Partial<Clip> = {}): Clip =>
  clipOf(id, trackId[0] === 'a' ? 'audio' : 'video', trackId, start, duration, init);

/** A title. */
const title = (id: ID, start: number, duration: number, trackId = 'v2'): Clip =>
  clipOf(id, 'text', trackId, start, duration, { text: { ...DEFAULT_TEXT, content: id } });

/** `p` with these files and clips added. */
const put = (p: Project, clips: Clip[], files: Asset[] = []): Project =>
  applyEdits(p, [
    ...files.map((asset): Edit => ({ op: 'addAsset', asset })),
    ...clips.map((c): Edit => ({ op: 'addClip', clip: c })),
  ]);

/** A file by another name than `MEDIA`. */
const file = (id: ID, init: Partial<typeof MEDIA> = {}) => ({ ...MEDIA, id, name: `${id}.mp4`, ...init });

/** Somebody who says something in the seconds 1 to 3, 5 to 6, 6.4 to 8 and 11 to 14 of the file. */
const TALK: Spans = [
  [1, 3],
  [5, 6],
  [6.4, 8],
  [11, 14],
];
const HEARD = hearing({ asset1: TALK });

/** The picture `v` on `v1` and its sound `a` on `a1`, linked: 15 seconds from the beginning of the file. */
const camera = (init: Partial<Clip> = {}): [Clip, Clip] => [
  clip('v', 'v1', 0, 450, { linkId: 'l', ...init }),
  clip('a', 'a1', 0, 450, { linkId: 'l', ...init }),
];

const plan = (p: Project, request: PauseRequest, by: TalkHearing = HEARD): PausePlan => {
  const got = planPauses(p, request, by);
  expect(got).not.toBeNull();
  return got!;
};
const frames = (of: PausePlan): [number, number][] => of.pauses.map(({ from, to }) => [from, to]);
/** The frames on a track from the first of each clip to its last. */
const laid = (p: Project, trackId: ID): [number, number][] =>
  clipsOnTrack(p, trackId).map((c) => [c.start, clipEnd(c)]);

describe('planning pauses', () => {
  it('finds what is longer than the shortest pause, with room left beside the words', () => {
    const p = put(stage(), camera());
    const got = plan(p, { clips: ['a'] });
    // In front of the first word and behind the last one there is one word to leave room for.
    expect(frames(got)).toEqual([
      [0, 25],
      [95, 145],
      [245, 325],
      [425, 450],
    ]);
    expect(got.frames).toBe(25 + 50 + 80 + 25);
    expect(got.refused).toBeNull();
    // The same of the picture, and of the track.
    expect(plan(p, { clips: ['v'] })).toEqual(got);
    expect(plan(p, { tracks: ['a1'] })).toEqual(got);
    expect(DEFAULT_PAUSES).toEqual({ shortest: 0.6, room: 0.15 });
  });

  it('goes by the shortest pause and the room that are asked for, within bounds', () => {
    const p = put(stage(), camera());
    // The pause of 0.4 seconds counts now.
    expect(plan(p, { clips: ['a'], shortest: 0.35, room: 0.1 }).pauses).toHaveLength(5);
    expect(frames(plan(p, { clips: ['a'], shortest: 2.5 }))).toEqual([[245, 325]]);
    expect(frames(plan(p, { clips: ['a'], shortest: 2.5, room: 0.5 }))).toEqual([[255, 315]]);
    // Without any room speech would have no rhythm, and with too much of it nothing would go.
    expect(frames(plan(p, { clips: ['a'], shortest: 2.5, room: 0 }))).toEqual([[242, 328]]);
    expect(frames(plan(p, { clips: ['a'], shortest: 2.5, room: 9 }))).toEqual([[255, 315]]);
  });

  it('keeps the pauses that are to stay, by a name that lasts when the clip moves', () => {
    const p = put(stage(), camera());
    const all = plan(p, { clips: ['a'] });
    const keep = new Set([all.pauses[1].id]);
    const got = plan(p, { clips: ['a'], keep });
    expect(got.pauses.map((x) => x.kept)).toEqual([false, true, false, false]);
    expect(got.frames).toBe(all.frames - 50);
    const later = applyEdits(p, [
      { op: 'updateClip', id: 'v', patch: { start: 77 } },
      { op: 'updateClip', id: 'a', patch: { start: 77 } },
    ]);
    expect(plan(later, { clips: ['a'], keep }).pauses.map((x) => x.kept)).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect(new Set(all.pauses.map((x) => x.id)).size).toBe(4);
    // The same take twice has every one of them twice.
    const twice = put(p, [
      clip('a2', 'a1', 450, 450, { linkId: 'm' }),
      clip('v2', 'v1', 450, 450, { linkId: 'm' }),
    ]);
    const both = plan(twice, { tracks: ['a1'] }).pauses.map((x) => x.id);
    expect(new Set(both).size).toBe(both.length);
    expect(both.slice(0, 3)).toEqual(all.pauses.slice(0, 3).map((x) => x.id));
  });

  it('counts the pauses as they last on the timeline: faster, slower, on a ramp and backwards', () => {
    const at = (init: Partial<Clip>, seconds = 15): [number, number][] =>
      frames(plan(put(stage(), camera({ duration: seconds * 30, ...init })), { clips: ['a'] }));
    // Twice as fast the two seconds of a pause are one, and the room is as long as ever.
    expect(at({ speed: 2 }, 7.5)).toEqual([
      [50, 70],
      [125, 160],
    ]);
    // At half the speed the pause of 0.4 seconds is one of 0.8.
    expect(at({ speed: 0.5 }, 30)).toHaveLength(5);
    // Backwards the end of the file comes first.
    expect(at({ reverse: true })).toEqual([
      [0, 25],
      [125, 205],
      [305, 355],
      [425, 450],
    ]);
    const ramp = [
      { m: 0, v: 1 },
      { m: 4, v: 1 },
      { m: 4.001, v: 2 },
    ];
    const steep = put(stage(), camera({ duration: 240, ramp }));
    // The second after 4 takes half as long, so the pause from 3 to 5 ends at 4.5 seconds.
    const [, second] = frames(plan(steep, { clips: ['a'] }));
    expect(second).toEqual([95, 130]);
  });

  it('takes only what nobody else talks in, whoever it is and however they are heard', () => {
    const other = file('b');
    const by = hearing({ asset1: TALK, b: [[3.5, 4.6]] });
    const beside = clip('b', 'a2', 0, 450, { assetId: 'b' });
    const of = (tracks: Record<ID, Partial<Track>>, init: Partial<Clip> = {}) => {
      const p = put(stage(tracks), [...camera(), { ...beside, ...init }], [other]);
      return frames(plan(p, { clips: ['a'] }, by));
    };
    // Nothing says that somebody talks there: it could be music.
    expect(of({})).toContainEqual([95, 145]);
    // On a track that is marked, or with a picture of its own, it is somebody.
    expect(of({ a2: { speech: true } })).not.toContainEqual([95, 145]);
    expect(of({ a2: { speech: true } })).toHaveLength(3);
    expect(of({}, { linkId: 'other' })).toHaveLength(3);
    // Nobody hears it there.
    expect(of({ a2: { speech: true, muted: true } })).toHaveLength(4);
    // Asked for as well it counts in any case.
    const p = put(stage(), [...camera(), beside], [other]);
    expect(plan(p, { clips: ['a', 'b'] }, by).pauses).toHaveLength(4);
    const both = put(stage({ a1: { speech: true }, a2: { speech: true } }), [...camera(), beside], [other]);
    expect(plan(both, { clips: ['a', 'b'] }, by).pauses).toHaveLength(3);
  });

  it('leaves the music alone where a whole timeline is asked for', () => {
    const song = file('song', { hasVideo: false, kind: 'audio' });
    const p = put(stage(), [...camera(), clip('m', 'a2', 0, 450, { assetId: 'song' })], [song]);
    // A singer in it does not count, and nobody has to listen to it.
    expect(pauseFiles(p, { clips: Object.keys(p.clips) })).toEqual(['asset1']);
    expect(plan(p, { clips: Object.keys(p.clips) }).cut).toEqual(new Set(['v', 'a']));
    // Asked for by itself it is meant.
    expect(pauseFiles(p, { clips: ['m'] })).toContain('song');
  });

  it('looks through compound clips', () => {
    const p0 = put(stage(), camera());
    const { q: p, snd } = make(p0, ['v', 'a']);
    const sound = snd!;
    const got = plan(p, { clips: [sound.id] });
    expect(frames(got)).toEqual(frames(plan(p0, { clips: ['a'] })));
    expect(got.cut).toEqual(new Set(linkedIds(p, sound.id)));
    // One in which nobody speaks stays whole over the talk, although its picture is asked for as well.
    const shot = [
      clip('bv', 'v2', 60, 200, { assetId: 'b', linkId: 'b' }),
      clip('ba', 'a2', 60, 200, { assetId: 'b', linkId: 'b' }),
    ];
    const wordless = make(put(p0, shot, [file('b')]), ['bv', 'ba']).q;
    const by = hearing({ asset1: TALK, b: [] });
    expect(plan(wordless, { clips: Object.keys(wordless.clips) }, by).cut).toEqual(new Set(['v', 'a']));
    // And inside one.
    const inside = viewOf(p, sound.seqId!);
    expect(plan(inside, { clips: Object.keys(inside.clips) }).pauses).toHaveLength(4);
  });

  it('leaves a clip in which nobody says a word, also beside somebody who has pauses', () => {
    const p = put(
      stage(),
      [
        ...camera(),
        clip('w', 'v1', 450, 90, { assetId: 'b', linkId: 'w' }),
        clip('x', 'a1', 450, 90, { assetId: 'b', linkId: 'w' }),
      ],
      [file('b')],
    );
    const by = hearing({ asset1: TALK, b: [] });
    const got = plan(p, { tracks: ['a1'] }, by);
    expect(got.wordless).toEqual(['x']);
    expect(Math.max(...frames(got).flat())).toBe(450);
    // The same shot over the talk, with the sound of the street in it: it is asked for, and stays whole.
    const over = applyEdits(p, [
      { op: 'updateClip', id: 'w', patch: { trackId: 'v2', start: 90 } },
      { op: 'updateClip', id: 'x', patch: { trackId: 'a2', start: 90 } },
    ]);
    const all = plan(over, { tracks: ['a1', 'a2'] }, by);
    expect([all.cut, all.whole]).toEqual([new Set(['v', 'a']), ['w']]);
    expect(plan(p, { clips: ['x'] }, by).refused).toBe(
      'Nobody speaks in these clips, so there are no pauses to remove.',
    );
  });

  it('leaves no picture that only flashes up beside a cut', () => {
    // The picture begins four frames before the sound does, and another take ends there.
    const [v, a] = camera();
    const p = put(stage(), [
      { ...v, start: 96, duration: 454, sourceIn: 0 },
      { ...a, start: 100, sourceIn: 4 / 30 },
      clip('v0', 'v1', 0, 96, { linkId: 'k', sourceIn: 1 }),
      clip('a0', 'a1', 0, 100, { linkId: 'k', sourceIn: 1 }),
    ]);
    const got = plan(p, { tracks: ['a1'] });
    const q = applyEdits(p, removePauses(p, got).edits);
    expect(Math.min(...clipsOnTrack(q, 'v1').map((c) => c.duration))).toBeGreaterThan(6);
    expect(overlaps(q)).toEqual([]);
    // A cut two frames behind the last word, and one three frames in front of the next.
    const parts = [0, 92, 148, 450];
    const cut = parts.slice(1).flatMap((to, i) =>
      (['v', 'a'] as const).map((kind) =>
        clip(`${kind}${i}`, `${kind}1`, parts[i], to - parts[i], {
          linkId: `l${i}`,
          sourceIn: parts[i] / 30,
        }),
      ),
    );
    const three = put(stage(), cut);
    expect(frames(plan(three, { tracks: ['a1'] }))[1]).toEqual([92, 148]);
  });

  it('is null while a file is being listened to, and says so where one cannot be', () => {
    const p = put(stage(), camera());
    expect(planPauses(p, { clips: ['a'] }, hearing({}))).toBeNull();
    expect(plan(p, { clips: ['a'] }, hearing({ asset1: [] }, ['asset1']))).toMatchObject({
      refused: '“take.mp4” cannot be listened to, so its pauses are not known.',
      unheard: 'asset1',
    });
  });

  it('says why it cannot be done', () => {
    const p = put(stage(), camera());
    const locked = applyEdits(p, [{ op: 'updateTrack', id: 'a1', patch: { locked: true } }]);
    expect(plan(locked, { clips: ['a'] }).refused).toBe('Unlock A1 to remove its pauses.');
    const half = applyEdits(p, [{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    expect(plan(half, { clips: ['a'] }).refused).toBe(
      'Unlock V1 to remove the pauses: a clip on it has to move too.',
    );
    expect(plan(p, { clips: ['nobody'] }).refused).toBe('There is no clip here to remove pauses from.');
    const muted = applyEdits(p, [{ op: 'updateTrack', id: 'a1', patch: { muted: true } }]);
    expect(plan(muted, { clips: ['a'] }).refused).toBe('No sound is heard in these clips.');
    for (const refused of [locked, half, muted])
      expect(removePauses(refused, plan(refused, { clips: ['a'] })).edits).toEqual([]);
  });

  it('gives clips that hold numbers that are none no pauses, and does not go on for ever', () => {
    for (const init of [
      { speed: NaN },
      { sourceIn: NaN },
      { speed: 0 },
      { duration: 0 },
    ] as Partial<Clip>[]) {
      const p = put(stage(), camera());
      const odd = { ...p, clips: { ...p.clips, a: { ...p.clips.a, ...init }, v: { ...p.clips.v, ...init } } };
      expect(() => planPauses(odd, { clips: ['a'] }, HEARD)).not.toThrow();
    }
  });
});

// ───────────────────────────────────────────────────────── taking them out ──

/** Take the pauses out, and give back the project after it. */
function without(p: Project, request: PauseRequest, by: TalkHearing = HEARD) {
  const planned = plan(p, request, by);
  const done = removePauses(p, planned);
  const q = applyEdits(p, done.edits);
  expect(overlaps(q)).toEqual([]);
  return { q, planned, done };
}

/** Another camera, whose microphone was further away: it has the same words, a little shorter. */
const SECOND = hearing({
  asset1: TALK,
  b: [
    [1.1, 2.9],
    [5.2, 7.8],
    [11.1, 13.7],
  ],
});

describe('taking pauses out', () => {
  it('cuts picture and sound alike, and links each piece with its own', () => {
    const p = put(stage(), camera());
    const { q, planned } = without(p, { clips: ['a'] });
    const wanted = [
      [0, 70],
      [70, 170],
      [170, 270],
    ];
    expect(laid(q, 'v1')).toEqual(wanted);
    expect(laid(q, 'a1')).toEqual(wanted);
    expect(clipsOnTrack(q, 'a1').map((c) => Math.round(c.sourceIn * 30))).toEqual([25, 145, 325]);
    for (const c of clipsOnTrack(q, 'v1')) expect(linkedIds(q, c.id)).toHaveLength(2);
    expect(planned.frames).toBe(180);
  });

  it('gives edits that change nothing where there is no pause left', () => {
    const p = put(stage(), camera());
    const { q } = without(p, { clips: ['a'] });
    expect(plan(q, { tracks: ['a1'] }).pauses).toEqual([]);
    expect(removePauses(q, plan(q, { tracks: ['a1'] })).edits).toEqual([]);
  });

  it('keeps music in one piece, and ends it with the film', () => {
    const song = file('song', { hasVideo: false, kind: 'audio' });
    const p = put(
      stage(),
      [...camera(), clip('m', 'a2', 0, 450, { assetId: 'song', fadeOut: 60, volume: -12 })],
      [song],
    );
    const { q, done } = without(p, { clips: ['a'] });
    expect(laid(q, 'a2')).toEqual([[0, 270]]);
    expect(q.clips.m).toMatchObject({ sourceIn: 0, fadeOut: 60, volume: -12 });
    expect(done.shortened).toEqual(['m']);
    // A piece in the middle stays as long as it is, and starts at the word it started at.
    const middle = without(put(p, [clip('n', 'a2', 460, 30, { assetId: 'song' })]), { clips: ['a'] }).q;
    expect(laid(middle, 'a2')).toEqual([
      [0, 270],
      [280, 310],
    ]);
    const short = put(put(stage(), camera()), [clip('m', 'a2', 160, 100, { assetId: 'song' })], [song]);
    expect(laid(without(short, { clips: ['a'] }).q, 'a2')).toEqual([[85, 185]]);
    // One that was longer than the film stays that way.
    const long = put(put(stage(), camera()), [clip('m', 'a2', 0, 900, { assetId: 'song' })], [song]);
    expect(laid(without(long, { clips: ['a'] }).q, 'a2')).toEqual([[0, 900]]);
  });

  it('keeps a title over its words, and takes one that begins in a pause to the cut', () => {
    const p = put(stage(), [
      ...camera(),
      title('over', 60, 100),
      title('in', 250, 60),
      title('after', 330, 60),
    ]);
    const { q, done } = without(p, { clips: ['a'] });
    // From 60 on, over 95 to 145, up to 160.
    expect([q.clips.over.start, clipEnd(q.clips.over)]).toEqual([35, 85]);
    // It begins where the pause was, and is there up to the next title, five frames after the cut.
    expect([q.clips.in.start, clipEnd(q.clips.in)]).toEqual([170, 175]);
    expect(q.clips.after.start).toBe(330 - 155);
    expect(q.clips.after.duration).toBe(60);
    expect(new Set(done.shortened)).toEqual(new Set(['over', 'in']));
    // With room behind it, it stays as long as it was.
    const alone = without(put(stage(), [...camera(), title('in', 250, 60)]), { clips: ['a'] }).q;
    expect([alone.clips.in.start, alone.clips.in.duration]).toEqual([170, 60]);
    // At the end of the film too, where all of it lay in the pause, but not where it lay over words.
    const card = without(put(stage(), [...camera(), title('card', 430, 20)]), { clips: ['a'] }).q;
    expect([card.clips.card.start, card.clips.card.duration]).toEqual([270, 20]);
    const over = without(put(stage(), [...camera(), title('over', 300, 150)]), { clips: ['a'] }).q;
    expect([over.clips.over.start, clipEnd(over.clips.over)]).toEqual([170, 270]);
    // One of which next to nothing would be left is seen for half a second, where there is room.
    const last = without(put(stage(), [...camera(), title('last', 240, 82)]), { clips: ['a'] }).q;
    expect([last.clips.last.start, last.clips.last.duration]).toEqual([165, 15]);
  });

  it('takes away only what has no place left at all', () => {
    const p = put(stage(), [...camera(), title('one', 250, 20), title('two', 270, 20)]);
    const { q, done } = without(p, { clips: ['a'] });
    expect(done.gone).toEqual(['one']);
    expect([q.clips.two.start, q.clips.two.duration]).toEqual([170, 20]);
  });

  it('keeps a picture over the talk whole and in sync with its own sound', () => {
    // Its sound begins ten frames before the picture, and the pause lies between the two.
    const p = put(
      stage(),
      [
        ...camera(),
        clip('bv', 'v2', 100, 130, { assetId: 'b', linkId: 'b', sourceIn: 2 + 10 / 30 }),
        clip('ba', 'a2', 90, 140, { assetId: 'b', linkId: 'b', sourceIn: 2 }),
      ],
      [file('b')],
    );
    const { q, planned } = without(p, { clips: ['a'] }, hearing({ asset1: TALK, b: [] }));
    expect(planned.cut).toEqual(new Set(['a', 'v']));
    expect(clipsOnTrack(q, 'v2')).toHaveLength(1);
    const apart = (r: Project): number =>
      r.clips.bv.start - r.clips.bv.sourceIn * 30 - (r.clips.ba.start - r.clips.ba.sourceIn * 30);
    expect(apart(q)).toBeCloseTo(apart(p), 9);
    expect(clipEnd(q.clips.bv)).toBe(230 - 75);
    expect(clipEnd(q.clips.ba)).toBe(230 - 75);
  });

  it('cuts a second camera along, heard or not', () => {
    const p = put(
      stage({ a2: { muted: true } }),
      [
        ...camera(),
        clip('bv', 'v2', 0, 450, { assetId: 'b', linkId: 'b' }),
        clip('ba', 'a2', 0, 450, { assetId: 'b', linkId: 'b' }),
      ],
      [file('b')],
    );
    const { q, planned } = without(p, { clips: ['a'] }, SECOND);
    expect(planned.pauses).toHaveLength(4);
    for (const id of ['v2', 'a2', 'v1']) expect(laid(q, id)).toEqual(laid(q, 'a1'));
  });

  it('knows a second camera that was cut up by all of its pieces together', () => {
    // Of the first piece and the last one alone nothing could be told: there is no word in either.
    const at = [0, 24, 130, 255, 320, 430, 450];
    const pieces = at
      .slice(1)
      .map((to, i) => clip(`b${i}`, 'v2', at[i], to - at[i], { assetId: 'b', sourceIn: at[i] / 30 }));
    const p = put(stage(), [...camera(), ...pieces], [file('b')]);
    const { q, planned } = without(p, { clips: ['a'] }, SECOND);
    expect(planned.whole).toEqual([]);
    for (let f = 0; f < 270; f++) {
      const [one, two] = ['v1', 'v2'].map((id) => {
        const c = clipsOnTrack(q, id).find((d) => d.start <= f && f < clipEnd(d))!;
        return Math.round((c.sourceIn + (f - c.start) / 30) * 30);
      });
      expect(two, `frame ${f}`).toBe(one);
    }
  });

  it('tells a camera that was there from a picture that was not by the sound of its file, which is gone', () => {
    // The voice was recorded apart, and the sound of the camera was thrown away.
    const parts = [clip('a', 'a1', 0, 450), clip('bv', 'v1', 0, 450, { assetId: 'b' })];
    const p = put(stage(), parts, [file('b')]);
    expect(pauseFiles(p, { clips: ['a'] })).toEqual(['asset1', 'b']);
    const { q } = without(p, { clips: ['a'] }, SECOND);
    expect(laid(q, 'v1')).toEqual(laid(q, 'a1'));
    // Somebody else talks in this one, somewhere else: it stays whole, and that is said.
    const elsewhere = hearing({
      asset1: TALK,
      b: [
        [0, 1.4],
        [2.6, 5.3],
        [7.5, 11.6],
        [13.5, 15],
      ],
    });
    const other = without(p, { clips: ['a', 'bv'] }, elsewhere);
    expect(laid(other.q, 'v1')).toEqual([[0, 270]]);
    expect(other.planned.whole).toEqual(['bv']);
    // Whoever sees that it is one asks for it.
    const asked = without(p, { clips: ['a'], along: ['bv'] }, elsewhere);
    expect(laid(asked.q, 'v1')).toEqual(laid(asked.q, 'a1'));
    expect(asked.planned.whole).toEqual([]);
    // Nothing is known of a file that is not here. That is no reason to leave the pauses in.
    expect(plan(p, { clips: ['a'] }, { ...HEARD, ...hearing({ asset1: TALK, b: [] }, ['b']) }).whole).toEqual(
      ['bv'],
    );
  });

  it('cuts a picture that never had a sound only where it was asked for as well', () => {
    const p = put(
      stage(),
      [clip('a', 'a1', 0, 450), clip('bv', 'v1', 0, 450, { assetId: 'b' })],
      [file('b', { hasAudio: false })],
    );
    expect(pauseFiles(p, { clips: ['a', 'bv'] })).toEqual(['asset1']);
    expect(laid(without(p, { clips: ['a'] }).q, 'v1')).toEqual([[0, 270]]);
    expect(laid(without(p, { clips: ['a', 'bv'] }).q, 'v1')).toHaveLength(3);
    // One that is locked would stay behind.
    const locked = applyEdits(p, [{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    expect(plan(locked, { clips: ['a', 'bv'] }).refused).toBe(
      'Unlock V1 to remove the pauses: a clip on it has to move too.',
    );
  });

  it('leaves a locked track as it is and names it', () => {
    const p = put(stage({ v3: { locked: true } }), [...camera(), title('t', 300, 60, 'v3')]);
    const { q, planned, done } = without(p, { clips: ['a'] });
    expect(planned.stay).toEqual(['v3']);
    expect(q.clips.t).toBe(p.clips.t);
    expect(done.edits.some((e) => e.op === 'updateClip' && e.id === 't')).toBe(false);
    const early = put(stage({ v3: { locked: true } }), camera({ sourceIn: 1 }));
    expect(plan(early, { clips: ['a'] }).stay).toEqual([]);
  });

  it('does not touch the tracks that are left to somebody else', () => {
    const p = put(stage(), [...camera(), title('t', 300, 60, 'v3')]);
    const { edits } = removePauses(p, plan(p, { clips: ['a'] }), new Set(['v3']));
    expect(edits.some((e) => 'id' in e && e.id === 't')).toBe(false);
  });

  it('says what it did to time, the last pause first', () => {
    const p = put(stage(), camera());
    expect(removePauses(p, plan(p, { clips: ['a'] })).spans).toEqual([
      { from: 425, by: -25 },
      { from: 245, by: -80 },
      { from: 95, by: -50 },
      { from: 0, by: -25 },
    ]);
  });

  it('plays every frame that stays as it was played, at any rate, speed, ramp and turn', () => {
    const rnd = random(20);
    const files = ['asset1', 'b', 'c'];
    for (let round = 0; round < 120; round++) {
      const [fpsNum, fpsDen] = FRAME_RATES[round % FRAME_RATES.length];
      const talks: Record<ID, Spans> = {};
      for (const id of files) {
        const spans: [number, number][] = [];
        for (let t = rnd() * 2; t < 600;) {
          const to = t + 0.1 + rnd() * 3;
          spans.push([t, to]);
          t = to + 0.05 + rnd() * rnd() * 4;
        }
        talks[id] = spans;
      }
      const clips: Clip[] = [];
      for (const [k, lane] of ['1', '2'].entries()) {
        let at = Math.floor(rnd() * 40);
        for (let i = 0; i < 4; i++) {
          const duration = 40 + Math.floor(rnd() * 500);
          const how: Partial<Clip> = {
            assetId: files[Math.floor(rnd() * 3)],
            sourceIn: rnd() * 60,
            speed: rnd() < 0.5 ? 1 : 0.25 + rnd() * 3,
            reverse: rnd() < 0.3,
            ramp: rnd() < 0.3 ? randomRamp(rnd) : null,
            linkId: `${k}${i}`,
          };
          clips.push(clip(`v${k}${i}`, `v${lane}`, at, duration, how));
          clips.push(clip(`a${k}${i}`, `a${lane}`, at, duration, how));
          at += duration + (rnd() < 0.5 ? 0 : Math.floor(rnd() * 50));
        }
      }
      const p = put(stage({}, { fpsNum, fpsDen }), clips, [file('b'), file('c')]);
      const request = { tracks: ['a1', 'a2'], shortest: 0.3 + rnd(), room: 0.05 + rnd() * 0.1 };
      const by = hearing(talks);
      const { q, planned } = without(p, request, by);
      const holes = planned.pauses;
      /** Frames of the timeline that go before the frame `f`; null for one of them. */
      const went = (f: number): number | null =>
        holes.some((h) => h.from <= f && f < h.to)
          ? null
          : holes.reduce((sum, h) => sum + (h.to <= f ? h.to - h.from : 0), 0);
      const plays = (r: Project, trackId: ID, f: number): string | null => {
        const c = clipsOnTrack(r, trackId).find((one) => one.start <= f && f < clipEnd(one));
        if (!c) return null;
        const u = f - c.start;
        const at = c.reverse ? mediaAt(c, c.duration - u, r) : mediaAt(c, u, r);
        return `${c.assetId} ${at.toFixed(5)}`;
      };
      const end = Math.max(...clips.map(clipEnd));
      const fps = fpsNum / fpsDen;
      for (let f = 0; f < end; f += 1 + Math.floor(rnd() * 5)) {
        const gone = went(f);
        for (const id of ['v1', 'a1', 'v2', 'a2']) {
          // One in which nobody says a word for all of the time it is on is not cut.
          const on = clipsOnTrack(p, id).find((c) => c.start <= f && f < clipEnd(c));
          if (!on || !planned.cut.has(on.id)) continue;
          if (gone === null) {
            // Nobody says anything in a frame that went.
            const playing = plays(p, id, f)?.split(' ');
            if (!playing || id[0] === 'v') continue;
            const second = Number(playing[1]);
            const spoken = talks[playing[0]].some(([a, b]) => a + 0.02 < second && second < b - 0.02);
            expect(spoken, `round ${round}, frame ${f}`).toBe(false);
          } else expect(plays(q, id, f - gone), `round ${round}, frame ${f}`).toBe(plays(p, id, f));
        }
      }
      // What is left of a pause is shorter than the shortest that was asked for.
      const again = plan(q, request, by);
      expect(again.pauses, `round ${round}, ${fps}`).toEqual([]);
    }
  });
});

// ─────────────────────────────────────────────────────── who speaks when ──

describe('where something is said', () => {
  /** Eight words with pauses of 0.25 to 0.6 seconds between them. */
  const words: [number, number][] = [];
  for (let [at, i] = [1, 0]; i < 8; i++) {
    words.push([at, at + 0.9]);
    at += 0.9 + 0.25 + 0.05 * i;
  }
  const said = voice(12, words, RATE);
  /** A knock in the silence at the end: it is loud, and has no pitch. */
  const knock = during(12, 11.6, 11.7, noise(12 * RATE, 4, 0.2));
  const parts = (x: Float32Array): Spans => {
    const meter = new VoiceMeter(RATE, 1);
    meter.push([x]);
    return saidIn(meter.notes(), talkIn(meter.notes()));
  };

  it.each([
    ['in silence', 0],
    ['over a noise', 0.03],
    ['over a loud noise', 0.06],
  ])('is parted by every short pause, %s', (_, level) => {
    const x = add(said, knock, noise(12 * RATE, 9, level));
    const found = parts(x);
    expect(found).toHaveLength(words.length);
    found.forEach(([from, to], i) => {
      expect(Math.abs(from - words[i][0])).toBeLessThan(0.05);
      expect(Math.abs(to - words[i][1])).toBeLessThan(0.05);
    });
    // Whoever cuts is told of fewer pauses over a noise: the end of a word can be hidden in it.
    if (level) expect(heard(x).talk.length).toBeLessThan(words.length);
  });

  it('is not parted by a stop or a hiss within a word', () => {
    const air = filtered(noise(4 * RATE, 3, 1), 'high', 2500, RATE);
    const [stop, hiss] = [
      voice(
        4,
        [
          [1, 1.5],
          [1.64, 2.2],
        ],
        RATE,
      ),
      add(
        voice(
          4,
          [
            [1, 1.5],
            [1.8, 2.4],
          ],
          RATE,
        ),
        during(4, 1.5, 1.8, scaled(air, 0.03)),
      ),
    ];
    for (const x of [stop, hiss]) expect(parts(add(x, noise(4 * RATE, 2, 0.0004)))).toHaveLength(1);
  });

  it('is nothing where nobody speaks', () => {
    expect(parts(noise(4 * RATE, 5, 0.1))).toEqual([]);
    expect(saidIn({ levels: [], pitches: [] }, [])).toEqual([]);
  });
});

describe('where somebody speaks on the timeline', () => {
  const knows = (files: Record<ID, Spans>): WordHearing => ({ said: (id) => files[id] ?? null });
  const HEARS = knows({ asset1: TALK });
  const cam = put(stage(), camera());

  it('is told in frames', () => {
    expect(talkFiles(cam, { tracks: ['a1'] })).toEqual(['asset1']);
    expect(talkOn(cam, { tracks: ['a1'] }, HEARS)).toEqual([
      [30, 90],
      [150, 180],
      [192, 240],
      [330, 420],
    ]);
    // The picture stands for its sound.
    expect(talkOn(cam, { clips: ['v'] }, HEARS)).toEqual(talkOn(cam, { tracks: ['a1'] }, HEARS));
  });

  it('goes by the cut, the speed and the turn of the clips', () => {
    const cut = put(stage(), [
      clip('one', 'a1', 100, 60, { sourceIn: 5 }),
      clip('fast', 'a1', 300, 100, { sourceIn: 1, speed: 2 }),
    ]);
    expect(talkOn(cut, { tracks: ['a1'] }, HEARS)).toEqual([
      [100, 130],
      [142, 160],
      [300, 330],
      [360, 375],
      [381, 400],
    ]);
  });

  it('is of what was asked for alone, of a locked track as well, and of nobody who is not heard', () => {
    const music = put(cam, [clip('m', 'a2', 0, 450, { assetId: 'other' })], [file('other')]);
    const all = knows({ asset1: TALK, other: [[3.5, 4]] });
    expect(talkOn(music, { tracks: ['a1'] }, all)).toHaveLength(4);
    expect(talkOn(music, { tracks: ['a1', 'a2'] }, all)).toHaveLength(5);
    const locked = applyEdits(music, [{ op: 'updateTrack', id: 'a1', patch: { locked: true } }]);
    expect(talkOn(locked, { tracks: ['a1'] }, all)).toHaveLength(4);
    const muted = applyEdits(music, [{ op: 'updateTrack', id: 'a1', patch: { muted: true } }]);
    expect([talkFiles(muted, { tracks: ['a1'] }), talkOn(muted, { tracks: ['a1'] }, all)]).toEqual([[], []]);
    expect(talkOn(music, { tracks: ['a2'] }, HEARS)).toBeNull();
  });
});
