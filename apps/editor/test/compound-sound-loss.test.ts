import { describe, expect, it, vi, afterEach } from 'vitest';
import { applyEdits, viewOf, type Clip, type Project } from '@tandem/core';
import type { AudioProblem } from '@tandem/engine';
import { TimelineMedia } from '../src/features/timeline/mediaCache';
import { SoundLosses } from '../src/features/timeline/soundLoss';
import { staged } from './compound-stage';

const CAUSE = 'EncodingError: Decoding error.';

/**
 * At thirty frames a second: the sound `s` of the file `inner`, over 200–320 inside the compound
 * clip whose sound half lies over 200–320 of the main timeline.
 */
const { store, seq, snd } = staged();
const p = store.get();

const change = (on: Project, id: string, patch: Partial<Clip>): Project =>
  applyEdits(on, [{ op: 'updateClip', id, patch }]);

/** What the mixer says of `s`, heard through `through`, when sound is lost at a frame of the timeline. */
const lost = (frame: number, how: AudioProblem['lost'] = 'stretch', through = snd): AudioProblem => ({
  clipId: through,
  key: `${through}/s`,
  assetId: 'inner',
  reason: 'decode-error',
  lost: how,
  at: frame / 30,
  cause: CAUSE,
});

const frames = (losses: SoundLosses, on: Project, id = snd) =>
  losses.of(on.clips[id], on).map((gap) => `${gap.lost} ${gap.frame}`);

describe('sound a compound clip was played without', () => {
  it('is said of the clip on the timeline, at the frame it falls silent, and once', () => {
    const losses = new SoundLosses();
    expect(losses.note(lost(230), p)).toBe(true);
    expect(losses.of(p.clips[snd], p)).toEqual([{ lost: 'stretch', frame: 230, cause: CAUSE }]);
    expect(losses.note(lost(230), p)).toBe(false);
    expect(losses.note(lost(290, 'all'), p)).toBe(true);
    expect(frames(losses, p)).toEqual(['stretch 230', 'rest 290']);
  });

  it('is said of the clip inside when the compound clip is opened, on its own clock', () => {
    const losses = new SoundLosses();
    // The compound clip has been moved on by 100 frames, and what is inside has not.
    const moved = change(p, snd, { start: 300 });
    losses.note(lost(330), moved);
    expect(frames(losses, moved)).toEqual(['stretch 330']);
    expect(frames(losses, viewOf(moved, seq), 's')).toEqual(['stretch 230']);
  });

  it('is said by every clip that plays the place, wherever it lies and however it is cut', () => {
    const losses = new SoundLosses();
    losses.note(lost(230), p);
    // The first twenty frames, which end before the place; the rest, which has it ten frames in;
    // and a second clip of the same sequence elsewhere.
    const own = p.clips[snd];
    const cut = applyEdits(p, [
      { op: 'updateClip', id: snd, patch: { duration: 20 } },
      {
        op: 'addClip',
        clip: { ...own, id: 'tail', start: 220, duration: 100, sourceIn: own.sourceIn + 20 / 30 },
      },
      { op: 'addClip', clip: { ...own, id: 'again', start: 900 } },
    ]);
    expect(frames(losses, cut)).toEqual([]);
    expect(frames(losses, cut, 'tail')).toEqual(['stretch 230']);
    expect(frames(losses, cut, 'again')).toEqual(['stretch 930']);
  });

  it('counts, where decoding stopped, for a part that begins after that place as well', () => {
    const losses = new SoundLosses();
    losses.note(lost(230, 'rest'), p);
    losses.note(lost(230), p);
    const own = p.clips[snd];
    const late = change(p, snd, { start: 250, duration: 70, sourceIn: own.sourceIn + 50 / 30 });
    // The stretch lies before the part that is left; everything after the stop is silent in it.
    expect(frames(losses, late)).toEqual(['rest 250']);
  });

  it('keeps what a later edit inside may bring forward: two stretches, the first one cut away', () => {
    const losses = new SoundLosses();
    expect(losses.note(lost(230), p)).toBe(true);
    expect(losses.note(lost(280), p)).toBe(true);
    expect(frames(losses, p)).toEqual(['stretch 230']);
    const own = p.clips[snd];
    const late = change(p, snd, { start: 250, duration: 70, sourceIn: own.sourceIn + 50 / 30 });
    expect(frames(losses, late)).toEqual(['stretch 280']);
  });

  it('is not said of the picture, of a clip at a speed at which none of it is heard, or once muted inside', () => {
    const losses = new SoundLosses();
    losses.note(lost(230), p);
    const picture = Object.values(p.clips).find((c) => c.seqId === seq && c.type === 'video')!;
    expect(losses.of(picture, p)).toEqual([]);
    expect(frames(losses, change(p, snd, { speed: 2 }))).toEqual([]);
    const inside = applyEdits(viewOf(p, seq), [{ op: 'updateClip', id: 's', patch: { audioMuted: true } }]);
    expect(frames(losses, viewOf(inside, 'main'))).toEqual([]);
  });

  it('is kept while the compound clip is open or closed, and forgotten with the clip inside', () => {
    const losses = new SoundLosses();
    losses.note(lost(230), p);
    expect(losses.keep(viewOf(p, seq))).toBe(false);
    expect(losses.keep(p)).toBe(false);
    const without = viewOf(applyEdits(viewOf(p, seq), [{ op: 'removeClip', id: 's' }]), 'main');
    expect(losses.keep(without)).toBe(true);
    expect(frames(losses, p)).toEqual([]);
    losses.note(lost(230), p);
    expect(losses.forgetAsset('outer')).toBe(false);
    expect(losses.forgetAsset('inner')).toBe(true);
    expect(frames(losses, p)).toEqual([]);
  });

  it('takes nothing of a voice the project has no more', () => {
    const losses = new SoundLosses();
    expect(losses.note({ ...lost(230), key: `${snd}/gone` }, p)).toBe(false);
    expect(losses.note({ ...lost(230), assetId: 'outer' }, p)).toBe(false);
    expect(losses.note({ ...lost(230), clipId: 'gone', key: 'gone/s' }, p)).toBe(false);
  });
});

describe('what the timeline’s media knows of it', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('tells whoever shows the compound clip, and forgets when the file inside is read anew', () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const media = new TimelineMedia(async () => null);
    let told = 0;
    media.subscribeFaults(() => told++);
    for (let play = 0; play < 3; play++) media.heard(lost(230), p);
    expect(told).toBe(1);
    expect(media.soundLost(p.clips[snd], p)).toEqual([{ lost: 'stretch', frame: 230, cause: CAUSE }]);
    media.refresh('outer');
    expect(told).toBe(1);
    media.refresh('inner');
    expect(told).toBe(2);
    expect(media.soundLost(p.clips[snd], p)).toEqual([]);
    media.dispose();
  });
});
