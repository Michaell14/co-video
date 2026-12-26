/** How loud the whole video is: measured once, true for as long as it sounds the same, and the button. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  isRefused,
  makeClip,
  makeCompound,
  makeTrack,
  MixProfiler,
  type Edit,
  type MixProfile,
  type Project,
  type Role,
} from '@tandem/core';
import { measureMix } from '@tandem/engine';
import { voice } from '../../../packages/core/test/signals';
import { currentSession } from '../src/session/hooks';
import { cmd } from '../src/state/commands';
import { crackles, decibels, isFresh, Loudness, loudnessOf, lufsText } from '../src/state/loudness';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { NOW, storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));
vi.mock('@tandem/engine', async (original) => ({
  ...(await original<object>()),
  measureMix: vi.fn(),
}));

type Options = NonNullable<Parameters<typeof measureMix>[2]>;
const said = (): string[] =>
  vi
    .mocked(toast)
    .mock.calls.map(([text]) => String(text))
    .splice(0);

const RATE = 8000;
/** The profile of a voice, `times` as loud as it is. */
function profileOf(times: number, seconds = 6): MixProfile {
  const x = voice(seconds, [[0, seconds]], RATE).map((v) => v * times);
  const profiler = new MixProfiler(RATE, seconds);
  profiler.push([x, x]);
  return profiler.profile();
}
const plain = profileOf(0.6);

/** One sound on one track, two seconds long. */
function project(edits: Edit[] = []): Project {
  const track = { ...makeTrack('audio', 0), id: 'a1' };
  return applyEdits(emptyProject(), [
    { op: 'addTrack', track: makeTrack('video', 0) },
    { op: 'addTrack', track },
    {
      op: 'addAsset',
      asset: { ...ASSET_DEFAULTS, id: 'f', name: 'f.wav', kind: 'audio', duration: 9, hasAudio: true },
    },
    { op: 'addClip', clip: makeClip('audio', 'a1', { id: 's', assetId: 'f', start: 0, duration: 60 }) },
    ...edits,
  ]);
}

/** The project in an open session that can measure. What is measured comes from `measureMix`. */
function stage(p = project(), role?: Role) {
  const store = storeOf(p);
  const player = open(store, 0, role);
  const loudness = new Loudness({
    project: () => store.get(),
    library: {} as never,
    speech: {} as never,
  });
  Object.assign(currentSession()!, { loudness });
  return { store, loudness, player, settings: () => store.get().settings };
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(measureMix).mockReset().mockResolvedValue(plain);
  useUI.getState().set({ workspace: 'edit', mixerDrawer: null });
  vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900 });
});

describe('what is written', () => {
  it('has a real minus, a plus, and neither for nothing', () => {
    expect([3.5, -9, 0, 0.04, -0.04].map(decibels)).toEqual([
      '+3.5 dB',
      '−9.0 dB',
      '0.0 dB',
      '0.0 dB',
      '0.0 dB',
    ]);
    expect([-14.23, 0.5, null, -Infinity].map(lufsText)).toEqual([
      '−14.2 LUFS',
      '0.5 LUFS',
      '– LUFS',
      '– LUFS',
    ]);
  });
});

describe('measuring', () => {
  it('is done once however many ask, and says how far it is', async () => {
    const { loudness } = stage();
    let finish = (_: MixProfile): void => {};
    let tell: Options['onProgress'];
    vi.mocked(measureMix).mockImplementation((_p, _l, o) => {
      tell = o!.onProgress;
      return new Promise((resolve) => (finish = resolve));
    });
    const [a, b] = [loudness.measure(), loudness.measure()];
    expect(a).toBe(b);
    tell!(0.4, 'listening');
    expect(loudness.get().running).toEqual({ phase: 'listening', part: 0.4 });
    finish(plain);
    expect((await a)?.profile).toBe(plain);
    expect(loudness.get()).toMatchObject({ running: null, measured: { profile: plain } });
    expect(measureMix).toHaveBeenCalledTimes(1);
  });

  it('can be given up, keeps what was known before, and is begun anew after it', async () => {
    const { loudness } = stage();
    await loudness.measure();
    vi.mocked(measureMix).mockImplementation(
      (_p, _l, o) =>
        new Promise((_, reject) =>
          o!.signal!.addEventListener('abort', () => reject(o!.signal!.reason as Error)),
        ),
    );
    const given = loudness.measure();
    loudness.cancel();
    expect(loudness.get().running).toBeNull();
    expect(loudness.get().measured?.profile).toBe(plain);
    const quieter = profileOf(0.1);
    let finish = (_: MixProfile): void => {};
    vi.mocked(measureMix).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const next = loudness.measure();
    expect(await given).toBeNull();
    // The end of the one that was given up is not the end of this one.
    expect(loudness.get().running).not.toBeNull();
    finish(quieter);
    expect((await next)?.profile).toBe(quieter);
    expect(loudness.get().running).toBeNull();
  });

  it('keeps nothing of one that was given up and came to its end all the same', async () => {
    const { loudness } = stage();
    let finish = (_: MixProfile): void => {};
    vi.mocked(measureMix).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const given = loudness.measure();
    loudness.cancel();
    finish(plain);
    expect(await given).toBeNull();
    expect(loudness.get().measured).toBeNull();
  });

  it('holds until the sound changes, and not until the picture or the master does', async () => {
    const { loudness, store } = stage();
    const m = (await loudness.measure())!;
    expect(isFresh(m, store.get())).toBe(true);
    store.commit([{ op: 'settings', patch: { masterVolume: -6, width: 640 } }]);
    expect(isFresh(m, store.get())).toBe(true);
    expect(loudnessOf(m, store.get().settings)).toBeCloseTo(
      loudnessOf(m, { ...store.get().settings, masterVolume: 0 }) - 6,
      1,
    );
    store.commit([{ op: 'updateClip', id: 's', patch: { volume: -3 } }]);
    expect(isFresh(m, store.get())).toBe(false);
    store.undoManager.undo();
    expect(isFresh(m, store.get())).toBe(true);
  });

  it('is out of date once a file has come that was not in it', async () => {
    const { loudness, store } = stage();
    vi.mocked(measureMix).mockImplementation(async (_p, _l, o) => {
      o!.onProblem?.({ clipId: 's', assetId: 'f', reason: 'missing' });
      o!.onProblem?.({ clipId: 's', assetId: 'g', reason: 'undecodable' });
      return plain;
    });
    await loudness.measure();
    loudness.arrived('g');
    expect(isFresh(loudness.get().measured!, store.get())).toBe(true);
    loudness.arrived('f');
    expect(isFresh(loudness.get().measured!, store.get())).toBe(false);
  });

  it('is out of date from the start where a file came while it was played', async () => {
    const { loudness, store } = stage();
    vi.mocked(measureMix).mockImplementation(async (_p, _l, o) => {
      o!.onProblem?.({ clipId: 's', assetId: 'f', reason: 'missing' });
      loudness.arrived('f');
      return plain;
    });
    const m = (await loudness.measure())!;
    expect(isFresh(m, store.get())).toBe(false);
    // What came before the next one was begun does not count against that, also where it is gone again.
    vi.mocked(measureMix).mockImplementation(async (_p, _l, o) => {
      o!.onProblem?.({ clipId: 's', assetId: 'f', reason: 'missing' });
      return plain;
    });
    expect(isFresh((await loudness.measure())!, store.get())).toBe(true);
  });

  it('is said aloud, with what is missing, and opens the drawer it is shown in', async () => {
    stage(project(), 'viewer');
    vi.mocked(measureMix).mockImplementation(async (_p, _l, o) => {
      for (const assetId of ['f', 'g', 'f']) o!.onProblem?.({ clipId: 's', assetId, reason: 'missing' });
      return plain;
    });
    await cmd.measureLoudness();
    expect(useUI.getState()).toMatchObject({ workspace: 'audio', mixerDrawer: { kind: 'master' } });
    expect(said()).toEqual([
      expect.stringMatching(
        /^The whole video plays at −\d+\.\d LUFS\. \d+\.\d dB quieter than YouTube wants\. YouTube will not turn it up\. Measured without 2 files that are not here\.$/,
      ),
    ]);
  });

  it('says that the file will crackle where the limiter is off and it goes over', async () => {
    vi.mocked(measureMix).mockResolvedValue(profileOf(3));
    const { store, loudness } = stage(
      project([{ op: 'settings', patch: { limiter: false, masterVolume: 6 } }]),
    );
    await cmd.measureLoudness();
    expect(said()).toEqual([
      expect.stringMatching(
        / The limiter is off: the loudest moment is \d\.\d dB too loud and will crackle\.$/,
      ),
    ]);
    const { settings } = store.get();
    const m = loudness.get().measured!;
    expect(crackles(m, { ...settings, limiter: true })).toBeNull();
    expect(crackles(m, { ...settings, masterVolume: -12 })).toBeNull();
  });

  it('says where there is nothing to measure, and that it did not work', async () => {
    stage(emptyProject());
    await cmd.measureLoudness();
    expect(said()).toEqual(['There is no sound to measure.']);
    expect(measureMix).not.toHaveBeenCalled();

    stage();
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    vi.mocked(measureMix).mockRejectedValue(new Error('no decoder'));
    vi.mocked(toast).mockClear();
    await cmd.measureLoudness();
    expect(said()).toEqual([expect.stringMatching(/^The sound could not be measured\./)]);
  });
});

describe('making the video as loud as a place wants it', () => {
  it('moves the fader in one step, measuring first, and says so with a way back', async () => {
    const { store, settings } = stage();
    const depth = store.undoManager.undoStack.length;
    await cmd.matchLoudness();
    const { masterVolume } = settings();
    expect(masterVolume).toBeGreaterThan(1);
    expect(loudnessOf(currentSession()!.loudness.get().measured!, settings())).toBeCloseTo(-14, 1);
    expect(store.undoManager.undoStack.length).toBe(depth + 1);
    expect(said()).toEqual([
      `The video now plays at −14.0 LUFS. The master fader is at ${decibels(masterVolume)}.`,
    ]);
    // What is known is not measured again, and there is nothing left to do.
    vi.mocked(toast).mockClear();
    await cmd.matchLoudness();
    expect(measureMix).toHaveBeenCalledTimes(1);
    expect(said()).toEqual(['The video plays at −14.0 LUFS already.']);
    expect(store.undoManager.undoStack.length).toBe(depth + 1);
  });

  it('goes by the place that was chosen, and lowers the ceiling where that asks for it', async () => {
    const { store, settings } = stage();
    store.commit([{ op: 'settings', patch: { loudnessTarget: 'tv-us' } }]);
    await cmd.matchLoudness();
    expect(settings().ceiling).toBe(-2);
    expect(loudnessOf(currentSession()!.loudness.get().measured!, settings())).toBeCloseTo(-24, 1);
  });

  it('switches the limiter on where the peaks need it, and leaves it off where they do not', async () => {
    const off: Edit = { op: 'settings', patch: { limiter: false, loudnessTarget: 'tv-eu' } };
    const { settings } = stage(project([off]));
    await cmd.matchLoudness();
    expect(settings().limiter).toBe(false);
    said();
    vi.mocked(toast).mockClear();

    // A click over a quiet voice: loud enough, the click goes over.
    const x = voice(6, [[0, 6]], RATE).map((v) => v * 0.6);
    x[20000] = 0.9;
    const profiler = new MixProfiler(RATE, 6);
    profiler.push([x, x]);
    vi.mocked(measureMix).mockResolvedValue(profiler.profile());
    const loud = stage(project([{ op: 'settings', patch: { limiter: false } }]));
    await cmd.matchLoudness();
    expect(loud.settings().limiter).toBe(true);
    expect(said()).toEqual([expect.stringContaining(' The limiter is on, so nothing crackles.')]);
  });

  it('goes by the sound there is at the end, not by what was changed while it was played', async () => {
    const { store, settings, loudness } = stage();
    const louder = profileOf(0.8);
    vi.mocked(measureMix)
      .mockImplementationOnce(async () => {
        store.commit([{ op: 'updateClip', id: 's', patch: { volume: 3 } }]);
        return plain;
      })
      .mockResolvedValue(louder);
    await cmd.matchLoudness();
    expect(measureMix).toHaveBeenCalledTimes(2);
    expect(loudness.get().measured!.profile).toBe(louder);
    expect(loudnessOf(loudness.get().measured!, settings())).toBeCloseTo(-14, 1);
    expect(said()).toEqual([expect.stringMatching(/^The video now plays at −14\.0 LUFS\. The master fader/)]);
    expect(said()[0]).not.toContain('not exact');
  });

  it('does not go on for ever where somebody keeps changing the sound, and says that it is not exact', async () => {
    const { store } = stage();
    let volume = 0;
    vi.mocked(measureMix).mockImplementation(async () => {
      store.commit([{ op: 'updateClip', id: 's', patch: { volume: ++volume } }]);
      return plain;
    });
    await cmd.measureLoudness();
    await cmd.matchLoudness();
    expect(measureMix).toHaveBeenCalledTimes(4);
    expect(said()).toEqual([
      expect.stringMatching(/The sound was changed while it was measured, so this is not exact\.$/),
      expect.stringMatching(/The sound was changed while it was measured, so this is not exact\.$/),
    ]);
  });

  it('says what holds it back, and takes the playhead there', async () => {
    // Sound all over that goes far above its own loudness, highest at 2.5 s.
    const x = new Float32Array(RATE * 6).map((_, i) => (i % 800 < 4 ? 0.5 * (i % 2 ? 1 : -1) : 0));
    x[RATE * 2.5] = 0.9;
    const profiler = new MixProfiler(RATE, 6);
    profiler.push([x, x]);
    vi.mocked(measureMix).mockResolvedValue(profiler.profile());
    const { player } = stage(project([{ op: 'updateClip', id: 's', patch: { duration: 180 } }]));
    await cmd.matchLoudness();
    const [[text, , action]] = vi.mocked(toast).mock.calls;
    expect(text).toMatch(/^It now plays at −\d+\.\d LUFS\. Louder would squash the loudest moments\./);
    expect(text).toMatch(/The loudest moment is at 0:02\.$/);
    expect(action?.label).toBe('Show');
    expect(text).not.toContain('with the limiter on');
    action!.run();
    expect(player.frame).toBe(75);

    // Not in another project that has been opened since.
    const other = stage();
    action!.run();
    expect(other.player.frame).toBe(0);

    // Switched on for it, it is said as well.
    vi.mocked(toast).mockClear();
    const off = stage(project([{ op: 'settings', patch: { limiter: false } }]));
    await cmd.matchLoudness();
    expect(off.settings().limiter).toBe(true);
    expect(said()).toEqual([
      expect.stringMatching(/^It now plays at −\d+\.\d LUFS, with the limiter on\. Louder/),
    ]);
  });

  it('shows the loudest moment on the main timeline, also from inside a compound clip', async () => {
    const x = new Float32Array(RATE * 6).map((_, i) => (i % 800 < 4 ? 0.5 * (i % 2 ? 1 : -1) : 0));
    x[RATE * 2.5] = 0.9;
    const profiler = new MixProfiler(RATE, 6);
    profiler.push([x, x]);
    vi.mocked(measureMix).mockResolvedValue(profiler.profile());
    const { store, player } = stage(
      project([{ op: 'updateClip', id: 's', patch: { start: 30, duration: 180 } }]),
    );
    const made = makeCompound(store.get(), ['s'], { name: 'Scene', now: NOW });
    if (isRefused(made)) throw new Error(made.refused);
    store.commit(made.edits);
    cmd.openCompound(Object.keys(store.get().clips)[0]);
    expect(useUI.getState().seqPath).toHaveLength(1);
    await cmd.matchLoudness();
    vi.mocked(toast).mock.calls.at(-1)![2]!.run();
    expect(useUI.getState().seqPath).toEqual([]);
    expect(player.frame).toBe(75);
  });

  it('says that a very quiet project has to be turned up elsewhere, and that silence has no loudness', async () => {
    vi.mocked(measureMix).mockResolvedValue(profileOf(0.002));
    const { settings } = stage();
    await cmd.matchLoudness();
    expect(settings().masterVolume).toBe(12);
    expect(said()).toEqual([expect.stringMatching(/^The sound is very quiet: .* Turn the tracks up first/)]);

    vi.mocked(toast).mockClear();
    vi.mocked(measureMix).mockResolvedValue(profileOf(0));
    const silent = stage();
    await cmd.matchLoudness();
    expect(silent.settings().masterVolume).toBe(0);
    await cmd.measureLoudness();
    expect(said()).toEqual(['There is no sound to measure.', 'There is no sound to measure.']);
  });

  it('is not for somebody who may only look', async () => {
    const { settings } = stage(project(), 'viewer');
    await cmd.matchLoudness();
    expect(measureMix).not.toHaveBeenCalled();
    expect(settings().masterVolume).toBe(0);
    expect(said()).toHaveLength(1);
  });

  it('writes nothing once it was given up', async () => {
    const { loudness, settings } = stage();
    vi.mocked(measureMix).mockImplementation(
      (_p, _l, o) =>
        new Promise((_, reject) =>
          o!.signal!.addEventListener('abort', () => reject(o!.signal!.reason as Error)),
        ),
    );
    const done = cmd.matchLoudness();
    loudness.cancel();
    await done;
    expect(settings().masterVolume).toBe(0);
    expect(said()).toEqual([]);
  });
});
