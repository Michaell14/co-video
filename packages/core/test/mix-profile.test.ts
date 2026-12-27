import { describe, expect, it } from 'vitest';
import {
  LOUDNESS_TARGETS,
  LoudnessMeter,
  MasterChain,
  MixProfiler,
  applyEdits,
  audioPlan,
  dbToGain,
  faderFor,
  loudestMoment,
  loudnessTarget,
  loudnessVerdict,
  makeClip,
  profileThrough,
  soundsTheSame,
  viewOf,
} from '../src';
import type { Clip, MixProfile, Project, Track } from '../src';
import { clip, graph, make, put, stage, track } from './compound-helpers';
import { add, db, drums, filtered, noise, scaled, sine, voice, waveHeight } from './signals';

const RATE = 48000;
const YOUTUBE = loudnessTarget('youtube');

/** A mix brought to a loudness, as a stereo pair. */
function broughtTo(x: Float32Array, lufs: number, rate = RATE): Float32Array {
  const meter = new LoudnessMeter(rate, 2);
  meter.push([x, x]);
  return scaled(x, dbToGain(lufs - meter.result().lufs));
}

function profileOf(left: Float32Array, right = left, rate = RATE, block = 9600): MixProfile {
  const profiler = new MixProfiler(rate, 1);
  for (let i = 0; i < left.length; i += block)
    profiler.push([left.subarray(i, i + block), right.subarray(i, i + block)]);
  return profiler.profile();
}

/** What the master itself makes of a mix. */
function mastered(
  x: Float32Array,
  volume: number,
  ceiling = -1,
): { lufs: number; reduction: number; peak: number } {
  const chain = new MasterChain(RATE);
  chain.set({ limiter: true, ceilingDb: ceiling });
  const out = new Float32Array(x.length + chain.latency);
  out.set(scaled(x, dbToGain(volume)));
  chain.process([out, new Float32Array(out)]);
  const sound = out.subarray(chain.latency);
  const meter = new LoudnessMeter(RATE, 2);
  meter.push([sound, sound]);
  return { lufs: meter.result().lufs, reduction: -db(chain.take().least), peak: db(waveHeight(sound)) };
}

const speech = voice(
  10,
  [
    [0, 3.1],
    [3.6, 6],
    [6.8, 10],
  ],
  RATE,
  0.5,
);
const music = add(
  sine(RATE * 10, 220, RATE, 0.2).map((v, i) => v * (0.6 + 0.4 * Math.sin(i / 30000))),
  sine(RATE * 10, 329.6, RATE, 0.15),
  filtered(noise(RATE * 10, 3, 0.05), 'low', 5000, RATE),
);

describe('the profile of a mix', () => {
  it.each([
    ['speech', speech, 0.1],
    ['music', music, 0.1],
    ['drums', drums(RATE * 10, 5, RATE), 0.3],
  ])('tells how loud %s comes out of the master, at any place of the fader', (_, x, within) => {
    const mix = broughtTo(x, -16);
    const profile = profileOf(mix);
    for (const volume of [-12, 0, 6, 12, 18]) {
      const said = profileThrough(profile, { masterVolume: volume, limiter: true, ceiling: -1 });
      const real = mastered(mix, volume);
      expect(Math.abs(said.lufs - real.lufs), `${volume}`).toBeLessThan(within);
      expect(Math.abs(said.reduction - real.reduction), `${volume}`).toBeLessThan(0.5);
      expect(said.truePeak).toBeLessThan(-0.8);
    }
  });

  it('tells for how much of the time the limiter takes more than six decibels', () => {
    for (const every of [2400, 9600]) {
      // Knocks of two samples on a faint tone, 7 dB too high.
      const x = sine(RATE * 4, 300, RATE, 0.05);
      for (let i = 1000; i < x.length; i += every) x.set([1.8, -1.8], i);
      // What the limiter does is read off the other channel, which is the same all the time.
      const flat = new Float32Array(x.length).fill(0.01);
      const chain = new MasterChain(RATE);
      const planes = [Float32Array.from(x), flat];
      for (let i = 0; i < x.length; i += 128) chain.process(planes.map((p) => p.subarray(i, i + 128)));
      const hard = flat.subarray(chain.latency).filter((v) => v < 0.01 * dbToGain(-6)).length;
      const { squashed } = profileThrough(profileOf(x), { masterVolume: 0, limiter: true, ceiling: -1 });
      expect(Math.abs(squashed - hard / (x.length - chain.latency)), `${every}`).toBeLessThan(0.008);
    }
  });

  it('sees a knock wherever it lies, with quiet all around it', () => {
    // Half a minute in thousandths of a second, and one of them twice as high as the ceiling lets by.
    const at = (step: number) => {
      const peaks = new Float32Array(30_000).fill(0.1);
      peaks[step] = 2 * dbToGain(-1);
      return profileThrough(
        { peaks, energies: peaks.map((p) => p * p * 0.1) },
        { masterVolume: 0, limiter: true, ceiling: -1 },
      );
    };
    const one = at(12_350);
    expect(one.reduction).toBeCloseTo(6.02, 2);
    expect(one.truePeak).toBeCloseTo(-1, 6);
    for (const step of [0, 1, 4, 5, 99, 100, 12_300, 12_301, 12_304, 12_305, 12_394, 12_399, 29_999]) {
      const { lufs, ...rest } = at(step);
      expect(rest, `${step}`).toEqual({ ...one, lufs: undefined, squashed: rest.squashed });
      expect(Math.abs(lufs - one.lufs)).toBeLessThan(0.02);
    }
  });

  it('counts only where there is sound, to say how much of it is squashed', () => {
    const squashed = (steps: number, sound: (i: number) => boolean): number => {
      const peaks = Float32Array.from({ length: steps }, (_, i) => (sound(i) ? 0.5 : 1e-4));
      // A moment that is far too loud, near the end.
      peaks.fill(4, steps - 5000, steps - 4900);
      const profile = { peaks, energies: peaks.map((p) => p * p * 0.1) };
      return profileThrough(profile, { masterVolume: 0, limiter: true, ceiling: 0 }).squashed;
    };
    // Ten seconds with next to nothing in them, ten in which every other moment has sound, ten full.
    const some = squashed(30_000, (i) => i >= 20_000 || (i >= 10_000 && i % 2 === 0));
    expect(some).toBeCloseTo(
      squashed(15_000, () => true),
      10,
    );
    expect(some * 15).toBeGreaterThan(0.1);
  });

  it('is the mix itself where the limiter has nothing to do, or is switched off', () => {
    const mix = broughtTo(music, -30);
    const profile = profileOf(mix);
    const quiet = profileThrough(profile, { masterVolume: 0, limiter: true, ceiling: -1 });
    expect(quiet.lufs).toBeCloseTo(-30, 1);
    expect(quiet).toMatchObject({ reduction: 0, squashed: 0 });
    expect(quiet.truePeak).toBeCloseTo(db(waveHeight(mix)), 1);
    const off = profileThrough(profile, { masterVolume: 40, limiter: false, ceiling: -1 });
    expect(off.lufs).toBeCloseTo(10, 1);
    expect(off.truePeak).toBeCloseTo(quiet.truePeak + 40, 4);
  });

  it('has a peak in the thousandth of a second it is in, and a loudness for less than it takes to measure one', () => {
    // On the last sample of a step: what the measure knows only later belongs to the time before.
    const knock = new Float32Array(RATE);
    knock[48 * 501 - 1] = 0.5;
    const { peaks } = profileOf(knock);
    expect(peaks.indexOf(Math.max(...peaks))).toBe(500);
    // A quarter of a second has no block of 400 ms.
    const x = sine(RATE / 4, 1000, RATE, 0.1);
    const meter = new LoudnessMeter(RATE, 2);
    meter.push([x, x]);
    expect(
      profileThrough(profileOf(x), { masterVolume: 6, limiter: true, ceiling: -1 }).lufs -
        meter.result().lufs,
    ).toBeCloseTo(6, 1);
  });

  it('does not hear how the mix comes, and keeps the time at rates that do not divide', () => {
    expect(profileOf(speech, speech, RATE, 777)).toEqual(profileOf(speech, speech, RATE, speech.length));
    const late = new Float32Array(44100 * 3);
    late[Math.round(44100 * 2.345)] = 0.9;
    const profile = profileOf(late, late, 44100);
    expect(profile.peaks.length).toBe(3000);
    expect(loudestMoment(profile)).toBeCloseTo(2.345, 2);
  });
});

describe('looking for the place of the fader', () => {
  it('lands on what is asked, to a tenth, from below and from above', () => {
    for (const from of [-25, -20, -10]) {
      const mix = broughtTo(speech, from);
      const profile = profileOf(mix);
      for (const target of LOUDNESS_TARGETS) {
        const found = faderFor(profile, target, -1)!;
        expect(found.held, `${from} to ${target.id}`).toBe('none');
        expect(Math.abs(found.lufs - target.lufs), `${from} to ${target.id}`).toBeLessThan(0.11);
        expect(Math.abs(mastered(mix, found.volume, found.ceiling).lufs - target.lufs)).toBeLessThan(0.2);
        expect(found.volume).toBe(Math.round(found.volume * 10) / 10);
        // American television takes no more than −2, whatever the ceiling was.
        expect(found.ceiling).toBe(target.id === 'tv-us' ? -2 : -1);
      }
    }
  });

  it('is not held back by one loud moment, and says where that is', () => {
    // A minute of quiet talk with one door that slams half-way.
    const talk = new Float32Array(RATE * 60);
    const said = broughtTo(speech, -25);
    for (let i = 0; i < talk.length; i++) talk[i] = said[i % said.length];
    const slam = noise(RATE * 0.3, 70, 0.33);
    for (let i = 0; i < slam.length; i++)
      talk[30 * RATE + i] = Math.max(
        -1,
        Math.min(1, talk[30 * RATE + i] + slam[i] * Math.exp(-i / (0.05 * RATE))),
      );
    const profile = profileOf(talk);
    const found = faderFor(profile, YOUTUBE, -1)!;
    expect(found.held).toBe('none');
    expect(found.lufs).toBeCloseTo(-14, 0);
    expect(found.reduction).toBeGreaterThan(8);
    expect(loudestMoment(profile)).toBeGreaterThan(29.9);
    expect(loudestMoment(profile)).toBeLessThan(30.1);
  });

  it('stops where the limiter would squash the sound, and at the end of the fader', () => {
    const beats = faderFor(
      profileOf(broughtTo(drums(RATE * 10, 5, RATE), -24)),
      { ...YOUTUBE, lufs: -9 },
      -1,
    )!;
    expect(beats.held).toBe('limiter');
    expect(beats.lufs).toBeLessThan(-9.1);
    expect(beats.squashed).toBeLessThanOrEqual(0.01);
    const faint = faderFor(profileOf(broughtTo(music, -40)), YOUTUBE, -1)!;
    expect(faint).toMatchObject({ held: 'fader', volume: 12 });
    expect(faint.lufs).toBeCloseTo(-28, 1);
    expect(faderFor(profileOf(new Float32Array(RATE)), YOUTUBE, -1)).toBeNull();
    expect(faderFor(profileOf(new Float32Array(0)), YOUTUBE, -1)).toBeNull();
  });

  it('is quick for a long film', () => {
    // An hour of it, with something for the limiter to do all the time.
    const peaks = Float32Array.from({ length: 3_600_000 }, (_, i) => 0.3 + 0.7 * Math.abs(Math.sin(i / 90)));
    const energies = peaks.map((p) => p * p * 0.1);
    const began = performance.now();
    profileThrough({ peaks, energies }, { masterVolume: 6, limiter: true, ceiling: -1 });
    expect(performance.now() - began).toBeLessThan(2000);
  });
});

describe('what is said of a loudness', () => {
  it('names the place, how far off it is and what will happen there', () => {
    expect(loudnessVerdict(-16.4, YOUTUBE)).toBe(
      '2.4 dB quieter than YouTube wants. YouTube will not turn it up.',
    );
    expect(loudnessVerdict(-11.6, YOUTUBE)).toBe(
      '2.4 dB louder than YouTube wants. YouTube will turn it down.',
    );
    expect(loudnessVerdict(-13.2, YOUTUBE)).toBe('Just right for YouTube.');
    expect(loudnessVerdict(-14.5, loudnessTarget('social'))).toBe('Just right there.');
    expect(loudnessVerdict(-20, loudnessTarget('tv-eu'))).toBe(
      '3.0 dB louder than television in Europe allows.',
    );
    // One of a later version is shown as the first, and the project keeps it.
    expect(loudnessTarget('cinema')).toBe(YOUTUBE);
  });
});

describe('whether a measurement still holds', () => {
  const clips = (change: Partial<Clip> = {}): Clip[] => [
    makeClip('audio', 'a1', { id: 'a', assetId: 'media', start: 0, duration: 60, ...change }),
    makeClip('video', 'v1', { id: 'v', assetId: 'media', start: 0, duration: 60 }),
  ];
  const project = (change: Partial<Clip> = {}, set: Partial<Track> = {}): Project => {
    const p = graph({});
    return {
      ...p,
      tracks: { a1: track('a1', 'audio', 0, set), v1: track('v1', 'video', 0) },
      clips: Object.fromEntries(clips(change).map((c) => [c.id, c])),
    };
  };
  const same = (a: Project, b: Project): boolean => soundsTheSame(audioPlan(a), audioPlan(b));

  it('does after what changes no sound: names, colours, the picture, the master', () => {
    const p = project();
    expect(same(p, p)).toBe(true);
    expect(
      same(p, project({ name: 'Talk', label: '#fff' }, { name: 'Voice', height: 90, locked: true })),
    ).toBe(true);
    expect(same(p, { ...p, settings: { ...p.settings, masterVolume: 6, limiter: false, ceiling: -3 } })).toBe(
      true,
    );
    expect(same(p, { ...p, clips: { ...p.clips, v: { ...p.clips.v, scale: 2 } as Clip } })).toBe(true);
    // Settings of what is switched off are not heard.
    expect(same(p, project({}, { duck: { enabled: false, amount: -3, down: 1, up: 1 } }))).toBe(true);
    // A clip that was taken out and put back stands behind the others in the document.
    const later = makeClip('audio', 'a1', { id: 'later', assetId: 'tune', start: 90 });
    const both = { ...p, clips: { ...p.clips, later } };
    expect(audioPlan(both).voices.at(-1)!.key).toBe('later');
    expect(same(both, { ...p, clips: { later, ...p.clips } })).toBe(true);
    expect(same(both, p)).toBe(false);
  });

  it('does not after anything that is heard', () => {
    const p = project();
    const clip: Partial<Clip>[] = [
      { volume: -1 },
      { pan: 0.1 },
      { fadeIn: 5 },
      { fadeOut: 5 },
      { start: 1 },
      { duration: 59 },
      { sourceIn: 1 },
      { speed: 2 },
      { reverse: true },
      { enabled: false },
      { audioMuted: true },
      { clearVoice: 40 },
      { assetId: 'other' },
      { keyframes: { volume: [{ t: 0, v: -3, e: 'linear' }] } },
      { keyframes: { pan: [{ t: 0, v: -1, e: 'linear' }] } },
    ];
    for (const change of clip) expect(same(p, project(change)), JSON.stringify(change)).toBe(false);
    const set: Partial<Track>[] = [
      { volume: -1 },
      { pan: 0.1 },
      { muted: true },
      { speech: true },
      { volumeKeys: [{ t: 0, v: -3, e: 'linear' }] },
      { duck: { enabled: true, amount: -12, down: 0.3, up: 0.6 } },
    ];
    for (const change of set) expect(same(p, project({}, change)), JSON.stringify(change)).toBe(false);
    // One more track somebody speaks on, and one that is marked and muted, which says that others are not.
    const marks = (...tracks: Partial<Track>[]): Project => ({
      ...p,
      tracks: Object.fromEntries(tracks.map((t, i) => [`a${i + 1}`, track(`a${i + 1}`, 'audio', i, t)])),
    });
    expect(same(marks({}, { speech: true }), marks({ speech: true }, { speech: true }))).toBe(false);
    expect(same(marks({}, { muted: true }), marks({}, { muted: true, speech: true }))).toBe(false);
  });

  it('does not where the points of a track inside a compound clip lie over other sound than before', () => {
    const p = put(
      stage({
        a1: {
          volumeKeys: [
            { t: 0, v: -30, e: 'linear' as const },
            { t: 9, v: 0, e: 'linear' as const },
          ],
        },
      }),
      clip('a', 'audio', 'a1', 60, 120),
      clip('b', 'audio', 'a2', 60, 120),
    );
    const { q, seq, snd } = make(p, ['a', 'b']);
    // Everything inside a second later, and the compound clip a second earlier: each sound is where it was.
    const inside = Object.values(viewOf(q, seq).clips);
    const other = applyEdits(q, [
      ...inside.map((c) => ({ op: 'updateClip' as const, id: c.id, patch: { start: c.start + 30 } })),
      { op: 'updateClip', id: snd!.id, patch: { start: snd!.start - 30, duration: 150 } },
    ]);
    const heard = (r: Project) => audioPlan(r).voices.map(({ clip }) => [clip.start, clip.duration]);
    expect(heard(other)).toEqual(heard(q));
    expect(same(other, q)).toBe(false);
  });
});
