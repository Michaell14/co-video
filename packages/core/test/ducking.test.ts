import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DUCK,
  VoiceMeter,
  applyEdits,
  audioPlan,
  clipEnd,
  duckDips,
  duckLine,
  duckPress,
  duckingOf,
  duckingOnTrack,
  makeClip,
  speechFiles,
  speechGuess,
  speechIn,
  viewOf,
} from '../src';
import type { Asset, Clip, Hearing, ID, Project, Spans, Track, TrackDuck } from '../src';
import { MEDIA, clip, make, put, stage } from './compound-helpers';
import { add, filtered, noise, scaled, voice } from './signals';

const RATE = 48000;

/** Where a `VoiceMeter` finds speech in a sound, given in blocks. */
function found(x: Float32Array | Float32Array[], rate = RATE, block = 1024): Spans {
  const planes = Array.isArray(x) ? x : [x];
  const meter = new VoiceMeter(rate, planes.length);
  for (let i = 0; i < planes[0].length; i += block) meter.push(planes.map((p) => p.subarray(i, i + block)));
  return meter.spans();
}

/** Whether two lists of spans are the same within `within` seconds. */
function expectSpans(got: Spans, wanted: [number, number][], within = 0.06): void {
  expect(got, JSON.stringify(got)).toHaveLength(wanted.length);
  got.forEach(([from, to], i) => {
    expect(Math.abs(from - wanted[i][0]), JSON.stringify(got)).toBeLessThanOrEqual(within);
    expect(Math.abs(to - wanted[i][1]), JSON.stringify(got)).toBeLessThanOrEqual(within);
  });
}

describe('where somebody speaks in a sound', () => {
  it('is found to a few hundredths of a second, with a short pause as one stretch and a longer one as two', () => {
    expectSpans(
      found(
        voice(
          5,
          [
            [1, 2],
            [2.2, 3],
          ],
          RATE,
        ),
      ),
      [[1, 3]],
    );
    expectSpans(
      found(
        voice(
          5,
          [
            [1, 2],
            [2.5, 3.5],
          ],
          RATE,
        ),
      ),
      [
        [1, 2],
        [2.5, 3.5],
      ],
    );
  });

  it('is the same however the sound is cut into blocks, at any rate, on any channel and at any level', () => {
    const wanted: [number, number][] = [
      [0.5, 1.5],
      [2.5, 3.2],
    ];
    const x = voice(4, wanted, RATE);
    const whole = found(x, RATE, x.length);
    expectSpans(whole, wanted);
    for (const block of [1, 137, 4096]) expect(found(x, RATE, block)).toEqual(whole);
    for (const rate of [8000, 11025, 16000, 22050, 44100, 96000])
      expectSpans(found(voice(4, wanted, rate), rate), wanted, 0.08);
    // On one side of a stereo file, 24 dB quieter, and a child's voice.
    expectSpans(found([new Float32Array(x.length), x]), wanted);
    expectSpans(found(scaled(x, 0.063)), wanted);
    expectSpans(found(voice(4, wanted, RATE, 0.3, 330)), wanted);
  });

  it('is nowhere in what has no pitch: noise, wind, a click, silence', () => {
    expect(found(noise(RATE * 5, 1, 0.1))).toEqual([]);
    // Waves and wind: deep noise that swells.
    const sea = filtered(noise(RATE * 8, 2, 0.4), 'low', 600, RATE).map(
      (v, i) => v * (0.3 + 0.7 * Math.sin(i / 40000) ** 2),
    );
    const down = found(sea).reduce((sum, [a, b]) => sum + b - a, 0);
    expect(down).toBeLessThan(0.4);
    // A click of 60 ms is no word, whatever is in it.
    expect(found(voice(3, [[1, 1.06]], RATE))).toEqual([]);
    expect(found(new Float32Array(RATE))).toEqual([]);
    expect(found(new Float32Array(0))).toEqual([]);
  });

  it('is found among other sound, and in a long shot in which hardly anything is said', () => {
    const wanted: [number, number][] = [
      [2, 3],
      [5, 6.5],
    ];
    const speech = voice(8, wanted, RATE);
    expectSpans(found(add(speech, noise(speech.length, 3, 0.012))), wanted, 0.08);
    // Two seconds of a minute, with the sea behind them.
    const shot = add(voice(60, [[30, 32]], RATE), filtered(noise(RATE * 60, 4, 0.1), 'low', 500, RATE));
    expectSpans(found(shot), [[30, 32]], 0.25);
  });

  it('goes on after a sample that is no number', () => {
    const x = voice(
      4,
      [
        [1, 2],
        [3, 3.5],
      ],
      RATE,
    );
    x[100] = NaN;
    x[RATE * 2.5] = Infinity;
    expectSpans(found(x), [
      [1, 2],
      [3, 3.5],
    ]);
  });

  it('takes no longer over the silence after a sound than over the sound', () => {
    const sound = voice(6, [[0, 6]], RATE);
    const silence = sound.map((v, i) => (i < RATE / 2 ? v : 0));
    // One after the other, and the quickest of several: a busy machine slows down both.
    const took = [sound, silence].map(() => Infinity);
    for (let k = 0; k < 4; k++)
      [sound, silence].forEach((x, i) => {
        const began = performance.now();
        found(x);
        took[i] = Math.min(took[i], performance.now() - began);
      });
    // Without an end to the ringing of its filters it is about five times as long.
    expect(took[1]).toBeLessThan(2.5 * took[0]);
  });

  it('goes by the loudness of the voice itself, and leaves out what is far below it', () => {
    // Fifty steps to a second: a loud second, a second of murmuring 30 dB lower, one 20 dB lower.
    const step = (level: number, pitch: number): [number, number][] =>
      Array.from({ length: 50 }, () => [level, pitch]);
    const notes = [...step(-20, 0.9), ...step(-90, 0), ...step(-50, 0.9), ...step(-90, 0), ...step(-40, 0.9)];
    const spans = speechIn({ levels: notes.map(([l]) => l), pitches: notes.map(([, p]) => p) });
    expect(spans).toEqual([
      [0, 1],
      [4, 5],
    ]);
  });

  it('is nothing that is as quiet as the noise of a recording, however quiet the voice is', () => {
    const notes = [...Array(50).fill(-45), ...Array(50).fill(-90), ...Array(50).fill(-63)];
    expect(speechIn({ levels: notes, pitches: notes.map((l) => (l > -90 ? 0.9 : 0)) })).toEqual([[0, 1]]);
  });

  it('is a word of several short vowels, and not a single one as short', () => {
    // Two steps with a pitch, and between them five that have none.
    const vowels = (n: number) => {
      const notes = Array.from({ length: n }, () => [-20, -20, -50, -50, -50, -50, -50]).flat();
      const levels = [...Array(20).fill(-90), ...notes, ...Array(20).fill(-90)];
      return speechIn({ levels, pitches: levels.map((l) => (l === -20 ? 0.9 : 0)) });
    };
    expect(vowels(3)).toEqual([[0.4, 0.72]]);
    // Loud enough beside another word, but three steps of it are a click.
    const levels = [
      ...Array(50).fill(-20),
      ...Array(50).fill(-90),
      ...Array(3).fill(-20),
      ...Array(50).fill(-90),
    ];
    expect(speechIn({ levels, pitches: levels.map((l) => (l === -20 ? 0.9 : 0)) })).toEqual([[0, 1]]);
  });

  it('takes along the s and the t around a vowel, and no word made of them alone', () => {
    const notes = (...steps: [n: number, level: number, pitch: number][]) => {
      const all = steps.flatMap(([n, level, pitch]) => Array.from({ length: n }, () => [level, pitch]));
      return { levels: all.map(([l]) => l), pitches: all.map(([, p]) => p) };
    };
    // Fifteen steps of hiss, of which ten go along, a vowel, and five that all do.
    const word = notes([20, -90, 0], [15, -25, 0], [20, -20, 0.9], [5, -25, 0], [20, -90, 0]);
    expect(speechIn(word)).toEqual([[0.5, 1.2]]);
    // Loud all the time, and now and then a moment that has a pitch: a tenth of it is too little.
    const rattle = Array.from({ length: 12 }, (): [number, number, number][] => [
      [1, -20, 0.9],
      [9, -20, 0],
    ]);
    expect(speechIn(notes(...rattle.flat()))).toEqual([]);
  });
});

// ───────────────────────────────────────────────────────────────── dips ──

const FPS = 30;
const ducks = (change: Partial<TrackDuck> = {}): Partial<Track> => ({
  duck: { ...DEFAULT_DUCK, enabled: true, ...change },
});

/** What is known of files: the spans given, and nothing of any other file. */
const knows = (files: Record<ID, Spans>, version = 1): Hearing => ({
  of: (id) => files[id] ?? null,
  version,
});
/** Somebody speaks in the file of the tests from its second 2 to 3 and from 6 to 8. */
const SAID: Spans = [
  [2, 3],
  [6, 8],
];
const TALK = knows({ [MEDIA.id]: SAID });

/** Speech on `a1`, over frames 0 to 300 or as `change` says, and music on `a2`, which goes down. */
const scene = (change: Partial<Clip> = {}, set: Record<ID, Partial<Track>> = {}): Project =>
  put(
    stage({ a1: { speech: true, ...set.a1 }, a2: { ...ducks(), ...set.a2 }, ...rest(set) }),
    clip('said', 'audio', 'a1', 0, 300, change),
    clip('music', 'audio', 'a2', 0, 900, { assetId: 'tune' }),
  );
const rest = ({ a1: _1, a2: _2, ...others }: Record<ID, Partial<Track>>): Record<ID, Partial<Track>> =>
  others;

/** Where the track is down, to a hundredth of a second. */
const dipsOf = (p: Project, key = 'a2', heard: Hearing = TALK): [number, number][] =>
  (duckingOnTrack(p, key, heard)?.dips ?? []).map((d) => [
    Math.round(d.from * 100) / 100,
    Math.round(d.to * 100) / 100,
  ]);

describe('where a track goes down', () => {
  const plain: [number, number][] = [
    [1.92, 3.16],
    [5.92, 8.16],
  ];

  it('is around what is said, a little before it and a little after', () => {
    expect(dipsOf(scene())).toEqual(plain);
    // A track that does not go down has none, and neither has one that goes down for nobody.
    expect(duckingOnTrack(scene({}, { a2: { duck: null } }), 'a2', TALK)).toBeNull();
    expect(duckingOnTrack(scene({}, { a2: ducks({ enabled: false }) }), 'a2', TALK)).toBeNull();
    expect(dipsOf(scene({}, { a1: { speech: false } }))).toEqual([]);
    // While the file is still being listened to, the music plays at its level.
    expect(dipsOf(scene(), 'a2', knows({}))).toEqual([]);
  });

  it('follows the clip: where it lies, what of the file it plays, and how fast', () => {
    expect(dipsOf(scene({ start: 90 }))).toEqual([
      [4.92, 6.16],
      [8.92, 11.16],
    ]);
    // From second 2.5 to 7 of the file: the first word is half gone.
    expect(dipsOf(scene({ sourceIn: 2.5, duration: 135 }))).toEqual([
      [-0.08, 0.66],
      [3.42, 4.66],
    ]);
    // Twice as fast, the pause is too short for the music to come back in.
    expect(dipsOf(scene({ speed: 2, duration: 150 }))).toEqual([[0.92, 4.16]]);
    expect(dipsOf(scene({ speed: 0.5, duration: 600 }))).toEqual([
      [3.92, 6.16],
      [11.92, 16.16],
    ]);
    // Backwards the last word comes first: of 10 seconds, second 2 is heard at second 8.
    expect(dipsOf(scene({ reverse: true }))).toEqual([
      [1.92, 4.16],
      [6.92, 8.16],
    ]);
    // On a ramp from normal speed to three times that.
    const ramp = [
      { m: 0, v: 1 },
      { m: 10, v: 3 },
    ];
    const [first, ...more] = dipsOf(scene({ ramp, duration: 200 }));
    const last = more.at(-1) ?? first;
    expect(first[0]).toBeGreaterThan(1);
    expect(first[0]).toBeLessThan(1.92);
    expect(last[1]).toBeLessThan(6);
    // A picture that stands still has no sound, also in the middle of a word.
    expect(dipsOf(scene({ freeze: true }))).toEqual([]);
    expect(dipsOf(scene({ freeze: true, sourceIn: 2.5 }))).toEqual([]);
  });

  it('is not where nobody hears the voice: muted, switched off, faded out, or 60 dB down', () => {
    expect(dipsOf(scene({ enabled: false }))).toEqual([]);
    expect(dipsOf(scene({ audioMuted: true }))).toEqual([]);
    expect(dipsOf(scene({}, { a1: { muted: true } }))).toEqual([]);
    expect(dipsOf(scene({ volume: -45 }))).toEqual([]);
    expect(dipsOf(scene({}, { a1: { volume: -45 } }))).toEqual([]);
    // Together they are below what counts, one alone is not.
    expect(dipsOf(scene({ volume: -25 }, { a1: { volume: -25 } }))).toEqual([]);
    expect(dipsOf(scene({ volume: -25 }))).toEqual(plain);
    // Only the first word is heard: the clip is turned down from second 4 on.
    const keyframes = {
      volume: [
        { t: 120, v: 0, e: 'linear' as const },
        { t: 150, v: -50, e: 'linear' as const },
      ],
    };
    expect(dipsOf(scene({ keyframes }))).toEqual([plain[0]]);
    const volumeKeys = [
      { t: 4, v: 0, e: 'linear' as const },
      { t: 5, v: -50, e: 'linear' as const },
    ];
    expect(dipsOf(scene({}, { a1: { volumeKeys } }))).toEqual([plain[0]]);
    // Solo on the music: the voice is not heard, and the music plays at its level.
    expect(dipsOf(scene({}, { a2: { solo: true } }))).toEqual([]);
  });

  it('begins and ends where a voice that comes and goes slowly is loud enough', () => {
    // Somebody speaks all the time, and comes up from 60 dB down within ten seconds.
    const always = knows({ [MEDIA.id]: [[0, 10]] });
    const line = [
      { t: 0, v: -60, e: 'linear' as const },
      { t: 300, v: 0, e: 'linear' as const },
    ];
    // At 6 dB a second, 40 dB down is reached after 3.33.
    expect(dipsOf(scene({ keyframes: { volume: line } }), 'a2', always)).toEqual([[3.25, 10.16]]);
    const back = line.map((k, i) => ({ ...k, v: line[1 - i].v }));
    expect(dipsOf(scene({ keyframes: { volume: back } }), 'a2', always)).toEqual([[-0.08, 6.83]]);
    // On the track it is the same, and with both it is heard in the middle alone.
    const volumeKeys = [
      { t: 0, v: 0, e: 'linear' as const },
      { t: 10, v: -60, e: 'linear' as const },
    ];
    expect(dipsOf(scene({}, { a1: { volumeKeys } }), 'a2', always)).toEqual([[-0.08, 6.83]]);
    expect(dipsOf(scene({ fadeIn: 300 }), 'a2', always)).toEqual([[-0.02, 10.16]]);
  });

  it('is not for the scrap of a word that a cut has left, but for a word cut into scraps', () => {
    // The clip ends 0.03 seconds into the second word.
    expect(dipsOf(scene({ duration: 181 }))).toEqual([plain[0]]);
    expect(dipsOf(scene({ duration: 182 }))).toHaveLength(2);
    const scraps = Array.from({ length: 30 }, (_, i) =>
      clip(`w${i}`, 'audio', 'a1', 60 + i, 1, { sourceIn: 2 + i / FPS }),
    );
    expect(dipsOf(put(scene({ enabled: false }), ...scraps))).toEqual([plain[0]]);
  });

  it('is one stretch over a pause in which the music could not come back for half a second', () => {
    const pause = (seconds: number): [number, number][] =>
      dipsOf(
        scene(),
        'a2',
        knows({
          [MEDIA.id]: [
            [2, 3],
            [3 + seconds + 0.24, 8],
          ],
        }),
      );
    // Down in 0.3 and up in 0.6 seconds, and half a second at its level.
    expect(pause(1.35)).toEqual([[1.92, 8.16]]);
    expect(pause(1.45)).toHaveLength(2);
  });

  it('is not for what is heard on the track itself', () => {
    const p = scene({ trackId: 'a2' }, { a2: { speech: true } });
    expect(dipsOf(p)).toEqual([]);
    // Two people on two tracks that go down for one another.
    const both = put(
      stage({ a1: { speech: true, ...ducks() }, a2: { speech: true, ...ducks() } }),
      clip('one', 'audio', 'a1', 0, 120),
      clip('two', 'audio', 'a2', 300, 120),
    );
    expect(dipsOf(both, 'a1')).toEqual([[11.92, 13.16]]);
    expect(dipsOf(both, 'a2')).toEqual([[1.92, 3.16]]);
  });

  it('is the crossfade of a voice as well, over the frames it is heard in', () => {
    // The clip begins in the middle of a word, and its crossfade lets half of the word before in.
    const p = put(
      scene({
        start: 60,
        sourceIn: 2.5,
        duration: 60,
        transIn: { type: 'crossfade', duration: 18, params: {} },
      }),
      clip('before', 'audio', 'a1', 0, 60, { sourceIn: 12 }),
    );
    // The word is heard from 0.3 seconds before the cut on, but there it is still too quiet.
    const [[from]] = dipsOf(p);
    expect(from).toBeGreaterThanOrEqual(1.62);
    expect(from).toBeLessThan(1.92);
  });
});

describe('where a track goes down for a voice in a compound clip, or in one itself', () => {
  /** The same, with what `chosen` names made into one. */
  const nested = (chosen: ID[], set: Record<ID, Partial<Track>> = {}): ReturnType<typeof make> =>
    make(scene({}, set), chosen);
  const plain: [number, number][] = [
    [1.92, 3.16],
    [5.92, 8.16],
  ];
  const setTrack = (p: Project, id: ID, patch: Partial<Track>): Project =>
    applyEdits(p, [{ op: 'updateTrack', id, patch }]);
  const dipsInside = (p: Project): [number, number][] => {
    const bus = audioPlan(p).buses.find((b) => b.into !== null && b.track.duck)!;
    return duckDips(p, bus, TALK).map((d) => [Math.round(d.from * 100) / 100, Math.round(d.to * 100) / 100]);
  };

  it('is the same with the voice inside, and with both inside', () => {
    const voiceIn = nested(['said']);
    expect(dipsOf(voiceIn.q)).toEqual(plain);
    const both = nested(['said', 'music']);
    expect(dipsInside(both.q)).toEqual(plain);
    // Half as far into the timeline, the line inside goes along with the clip.
    const moved = applyEdits(both.q, [{ op: 'updateClip', id: both.snd!.id, patch: { start: 60 } }]);
    expect(dipsInside(moved)).toEqual(plain.map(([a, b]) => [a + 2, b + 2]));
    // Opened, it is the timeline that is played.
    const inside = viewOf(both.q, both.seq);
    const [bus] = audioPlan(inside).buses.filter((b) => b.track.duck);
    expect(dipsOf(inside, bus.key)).toEqual(plain);
  });

  it('is the same with the music inside alone, by the track the sound of the compound clip is on', () => {
    const m = nested(['music']);
    expect(m.notes).toEqual([]);
    expect(dipsOf(m.q, m.snd!.trackId)).toEqual(plain);
    // With two tracks of music that go down alike, too.
    const two = put(
      scene({}, { a3: { kind: 'audio', order: 2, ...ducks() } }),
      clip('more', 'audio', 'a3', 0, 900, { assetId: 'tune' }),
    );
    const n = make(two, ['music', 'more']);
    expect(n.notes).toEqual([]);
    expect(n.q.tracks[n.snd!.trackId].duck).toEqual({ ...DEFAULT_DUCK, enabled: true });
    expect(dipsOf(n.q, n.snd!.trackId)).toEqual(plain);
    // In different ways, no one track can do it, and that is said.
    const other = make(setTrack(two, 'a3', ducks({ amount: -6 })), ['music', 'more']);
    expect(other.notes).toEqual([
      'The music in the compound clip no longer goes down while somebody speaks outside it.',
    ]);
    // Unless nobody speaks out there over it.
    const later = applyEdits(setTrack(two, 'a3', ducks({ amount: -6 })), [
      { op: 'updateClip', id: 'said', patch: { start: 900 } },
    ]);
    expect(make(later, ['music', 'more']).notes).toEqual([]);
  });

  it('counts a compound clip on a track somebody speaks on as a whole, unless tracks inside are marked', () => {
    // Two files inside, no track marked there, on a track that is.
    const p = put(
      scene({}, { a1: { speech: false }, a3: { kind: 'audio', order: 2 } }),
      clip('other', 'audio', 'a3', 0, 300, { assetId: 'other' }),
    );
    const m = make(p, ['said', 'other']);
    const heard = knows({ [MEDIA.id]: [[2, 3]], other: [[6, 8]] });
    expect(dipsOf(m.q, 'a2', heard)).toEqual([]);
    const marked = setTrack(m.q, m.snd!.trackId, { speech: true });
    expect(dipsOf(marked, 'a2', heard)).toEqual(plain);
    const inner = Object.values(viewOf(m.q, m.seq).clips).find((c) => c.assetId === 'other')!.trackId;
    // Marked inside, only that one counts, wherever the compound clip lies.
    expect(dipsOf(setTrack(marked, inner, { speech: true }), 'a2', heard)).toEqual([plain[1]]);
    expect(dipsOf(setTrack(m.q, inner, { speech: true }), 'a2', heard)).toEqual([plain[1]]);
    // One that is marked and muted says that the other is not speech.
    const muted = setTrack(setTrack(marked, inner, { speech: true }), inner, { muted: true });
    expect(dipsOf(muted, 'a2', heard)).toEqual([]);
  });

  it('is not where the compound clip itself is silent or turned far down', () => {
    const { q, snd } = nested(['said']);
    const at = (patch: Partial<Clip>): Project => applyEdits(q, [{ op: 'updateClip', id: snd!.id, patch }]);
    expect(dipsOf(at({ volume: -50 }))).toEqual([]);
    expect(dipsOf(at({ duration: 120 }))).toEqual([plain[0]]);
    // Cut in two, with the second half turned down.
    const half = { ...snd!, id: 'half', start: 150, duration: 150, sourceIn: 5, volume: -50 };
    const cut = applyEdits(at({ duration: 150 }), [{ op: 'addClip', clip: half }]);
    expect(audioPlan(cut).sends.every((s) => s.mix)).toBe(true);
    expect(dipsOf(cut)).toEqual([plain[0]]);
  });
});

describe('the line of a track that goes down', () => {
  const duck: TrackDuck = { enabled: true, amount: -12, down: 0.3, up: 0.6 };

  it('is straight in dB: level, down before the first word, up after the last', () => {
    const line = duckLine([{ from: 2, to: 3 }], duck);
    expect(line.marks).toEqual([1.7, 2, 3, 3.6]);
    for (const [sec, level] of [
      [0, 0],
      [1.7, 0],
      [1.85, -6],
      [2, -12],
      [2.5, -12],
      [3, -12],
      [3.3, -6],
      [3.6, 0],
      [100, 0],
    ])
      expect(line.at(sec), `${sec}`).toBeCloseTo(level, 9);
    expect(duckLine([], duck)).toMatchObject({ marks: [] });
    expect(duckLine([], duck).at(3)).toBe(0);
    // Without any time to go down in, it still does not jump.
    expect(duckLine([{ from: 2, to: 3 }], { ...duck, down: 0, up: 0 }).marks).toEqual([1.995, 2, 3, 3.005]);
  });

  it('is found at any place of a long one at once', () => {
    const dips = Array.from({ length: 10_000 }, (_, i) => ({ from: i * 5 + 1, to: i * 5 + 2 }));
    const line = duckLine(dips, duck);
    let sum = 0;
    const began = performance.now();
    for (let i = 0; i < 200_000; i++) sum += line.at((i * 7919) % 50_000);
    expect(performance.now() - began).toBeLessThan(1000);
    expect(sum).toBeLessThan(0);
    expect(line.at(5 * 7000 + 1.5)).toBe(-12);
    expect(line.at(5 * 7000 + 4)).toBe(0);
  });

  it('is the same object until something moves it, so that the mixer writes nothing anew', () => {
    const p = scene();
    const bus = (q: Project) => audioPlan(q).buses.find((b) => b.key === 'a2')!;
    const was = duckingOf(p, bus(p), TALK)!;
    expect(duckingOf(p, bus(p), TALK)).toBe(was);
    // Something else changes, on the same timeline.
    const q = applyEdits(p, [{ op: 'updateClip', id: 'music', patch: { volume: -3 } }]);
    expect(duckingOf(q, bus(q), TALK)).toBe(was);
    const moved = applyEdits(p, [{ op: 'updateClip', id: 'said', patch: { start: 3 } }]);
    expect(duckingOf(moved, bus(moved), TALK)).not.toBe(was);
    // When more has been listened to, it is looked at again.
    const files: Record<ID, Spans> = {};
    const finder = { of: (id: ID) => files[id] ?? null, version: 1 };
    expect(duckingOf(p, bus(p), finder)!.dips).toEqual([]);
    files[MEDIA.id] = SAID;
    finder.version++;
    expect(duckingOf(p, bus(p), finder)!.dips).toEqual(was.dips);
  });

  it('is worked out quickly for a long film cut out of one long recording', () => {
    const spans = Array.from({ length: 900 }, (_, i): [number, number] => [i * 6, i * 6 + 2.5]);
    const p = put(
      stage({ a1: { speech: true }, a2: ducks() }),
      ...Array.from({ length: 1000 }, (_, i) =>
        clip(`c${i}`, 'audio', 'a1', i * 108, 108, { sourceIn: ((i * 37) % 1000) * 5.4 }),
      ),
      clip('music', 'audio', 'a2', 0, 108_000, { assetId: 'tune' }),
    );
    const heard = knows({ [MEDIA.id]: spans });
    audioPlan(p);
    const began = performance.now();
    expect(dipsOf(p, 'a2', heard).length).toBeGreaterThan(100);
    expect(performance.now() - began).toBeLessThan(300);
  });
});

describe('which files are listened to', () => {
  it('are those somebody may speak in for a track that goes down, and no others', () => {
    const files = { [MEDIA.id]: MEDIA, tune: { ...MEDIA, id: 'tune' } as Asset };
    const p = { ...scene(), assets: files };
    expect(speechFiles(p)).toEqual([MEDIA.id]);
    expect(speechFiles({ ...scene({}, { a2: { duck: null } }), assets: files })).toEqual([]);
    expect(speechFiles({ ...scene({}, { a1: { muted: true } }), assets: files })).toEqual([]);
    expect(speechFiles({ ...scene({ freeze: true }), assets: files })).toEqual([]);
    // One that is not in the project any more is not waited for.
    expect(speechFiles({ ...scene(), assets: {} })).toEqual([]);
    const { q } = make(p, ['said', 'music']);
    expect(speechFiles(q)).toEqual([MEDIA.id]);
  });
});

describe('who speaks, when nobody has said so', () => {
  const recorded = { ...MEDIA, id: 'rec', name: 'Voiceover 3.wav' } as Asset;
  /** A film: the picture with its sound on `a1`, music on `a2`, and a recording on `a3`. */
  const film = (set: Record<ID, Partial<Track>> = {}, ...clips: Clip[]): Project => {
    const p = put(
      stage({ a3: { kind: 'audio', order: 2 }, ...set }),
      clip('pic', 'video', 'v1', 0, 300, { linkId: 'pair' }),
      clip('camera', 'audio', 'a1', 0, 300, { linkId: 'pair' }),
      clip('music', 'audio', 'a2', 0, 300, { assetId: 'tune' }),
      ...clips,
    );
    return { ...p, assets: { ...p.assets, rec: recorded } };
  };
  const spoken = clip('spoken', 'audio', 'a3', 0, 100, { assetId: 'rec' });

  it('are the tracks that are marked, else those with a recording, else the sound of the camera', () => {
    expect(speechGuess(film({ a1: { speech: true } }, spoken), 'a2')).toEqual(['a1']);
    expect(speechGuess(film({}, spoken), 'a2')).toEqual(['a3']);
    expect(speechGuess(film(), 'a2')).toEqual(['a1']);
    // A track with nothing that sounds does not count, marked or not.
    expect(speechGuess(film({ a3: { kind: 'audio', order: 2, speech: true } }), 'a2')).toEqual(['a1']);
    expect(speechGuess(applyEdits(film(), [{ op: 'removeClip', id: 'pic' }]), 'a2')).toEqual([]);
  });

  it('decide what the one press does: on the music, and on the clip of the one who speaks', () => {
    expect(duckPress(film(), 'a2')).toEqual({ duck: ['a2'], speech: ['a1'] });
    expect(duckPress(film(), 'a1')).toEqual({ duck: ['a2'], speech: ['a1'] });
    expect(duckPress(film({}, spoken), 'a3')).toEqual({ duck: ['a1', 'a2'], speech: ['a3'] });
    expect(duckPress(film({}, spoken), 'a1')).toEqual({ duck: ['a1'], speech: ['a3'] });
    expect(duckPress(film({ a2: { speech: true } }), 'a2')).toEqual({ duck: ['a1'], speech: ['a2'] });
    // Two people: the one goes down for the other, as somebody who presses there wants it.
    expect(duckPress(film({ a1: { speech: true }, a2: { speech: true } }), 'a1')).toEqual({
      duck: ['a1'],
      speech: ['a2'],
    });
  });

  it('say why when it cannot be done', () => {
    const alone = put(stage(), clip('one', 'audio', 'a1', 0, 90));
    expect(duckPress(alone, 'a1')).toEqual({ refused: 'alone' });
    expect(duckPress(put(stage({ a1: { speech: true } }), clip('one', 'audio', 'a1', 0, 90)), 'a1')).toEqual({
      refused: 'speaks',
    });
    const two = put(alone, clip('two', 'audio', 'a2', 0, 90, { assetId: 'tune' }));
    expect(duckPress(two, 'a2')).toEqual({ refused: 'nobody' });
    expect(clipEnd(two.clips.two) / FPS).toBe(3);
  });
});
