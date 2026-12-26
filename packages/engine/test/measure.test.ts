/**
 * Measuring a whole video without playing it: what is rendered for it, and what whoever waits for it
 * hears meanwhile. What the numbers come to is in core's `mix-profile.test.ts`, and that they are
 * those of an exported file in `e2e/engine-sound.spec.ts`.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { profileThrough, viewOf, type Project } from '@tandem/core';
import { clip, make, put, stage } from '../../core/test/compound-helpers';
import { noise } from '../../core/test/signals';
import { type AudioProblem, renderAudioChunk } from '../src/audio/graph';
import { measureMix } from '../src/audio/measure';
import type { SpeechFinder } from '../src/audio/speech';
import type { MediaLibrary } from '../src/media/library';

vi.mock('../src/audio/graph', async (original) => ({
  ...(await original<typeof import('../src/audio/graph')>()),
  renderAudioChunk: vi.fn(),
}));

const library = {} as MediaLibrary;
const GONE: AudioProblem = { clipId: 'm', assetId: 'gone', reason: 'missing' };

beforeEach(() => {
  vi.mocked(renderAudioChunk).mockImplementation(async (_p, _l, _from, seconds, rate, _pre, onProblem) => {
    onProblem?.(GONE);
    const x = noise(Math.round(seconds * rate), 3, 0.1);
    return { getChannelData: () => x } as unknown as AudioBuffer;
  });
});
afterEach(() => {
  vi.clearAllMocks();
});

/** Nine seconds of music that goes down for a voice, and a second of silence before both. */
const film = (): Project =>
  put(
    stage({ a1: { speech: true }, a2: { duck: { enabled: true, amount: -12, down: 0.3, up: 0.6 } } }),
    clip('v', 'audio', 'a1', 30, 60),
    clip('m', 'audio', 'a2', 30, 270),
  );

/** Somebody who listens, and is told by hand how far that has got. */
function listener(known: boolean) {
  const fns = new Set<() => void>();
  let part = known ? 1 : 0;
  let done = (): void => {};
  const asked: string[][] = [];
  const finder = {
    version: 0,
    known: () => (part === 1 ? [] : null),
    of: () => (part === 1 ? [] : null),
    progress: () => part,
    subscribe: (fn: () => void) => {
      fns.add(fn);
      return () => fns.delete(fn);
    },
    ready: (ids: string[], signal?: AbortSignal) => {
      asked.push(ids);
      return new Promise<void>((resolve, reject) => {
        done = resolve;
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    },
  };
  return {
    speech: finder as unknown as SpeechFinder,
    asked,
    fns,
    gets(to: number) {
      part = to;
      for (const fn of fns) fn();
      if (to === 1) done();
    },
  };
}

it('renders the main timeline from its beginning to its end, whichever is open', async () => {
  const p = film();
  const speech = listener(true).speech;
  const profile = await measureMix(p, library, { speech });
  const spans = vi.mocked(renderAudioChunk).mock.calls.map(([, , from, seconds]) => [from, seconds]);
  expect(spans).toEqual([
    [0, 4],
    [4, 4],
    [8, 2],
  ]);
  const { lufs } = profileThrough(profile, p.settings);
  expect(lufs).toBeGreaterThan(-30);
  // Inside a compound clip it is still the whole video that is measured.
  vi.mocked(renderAudioChunk).mockClear();
  const { q, seq } = make(p, ['v']);
  await measureMix(viewOf(q, seq), library, { speech });
  expect(vi.mocked(renderAudioChunk).mock.calls.at(-1)![2]).toBe(8);
});

it('says how far the listening is, and then how far the measuring is', async () => {
  const l = listener(false);
  const told: [number, string][] = [];
  const measured = measureMix(film(), library, {
    speech: l.speech,
    onProgress: (part, phase) => told.push([part, phase]),
  });
  await vi.waitFor(() => expect(l.asked).toHaveLength(1));
  // At once, and not only when there is something new.
  expect(told).toEqual([[0, 'listening']]);
  l.gets(0.4);
  expect(told.splice(0)).toEqual([
    [0, 'listening'],
    [0.4, 'listening'],
  ]);
  expect(renderAudioChunk).not.toHaveBeenCalled();
  l.gets(1);
  await measured;
  expect(told.map(([part, phase]) => [Number(part.toFixed(2)), phase])).toEqual([
    [1, 'listening'],
    [0, 'measuring'],
    [0.4, 'measuring'],
    [0.8, 'measuring'],
    [1, 'measuring'],
  ]);
  expect(l.fns.size).toBe(0);
});

it('says which sound is no part of it', async () => {
  const problems: AudioProblem[] = [];
  await measureMix(film(), library, { speech: listener(true).speech, onProblem: (x) => problems.push(x) });
  expect(new Set(problems.map((x) => x.assetId))).toEqual(new Set(['gone']));
});

it('ends when it is called off, while it listens and while it measures', async () => {
  const l = listener(false);
  const first = new AbortController();
  const listening = measureMix(film(), library, { speech: l.speech, signal: first.signal });
  await vi.waitFor(() => expect(l.asked).toHaveLength(1));
  first.abort(new Error('enough'));
  await expect(listening).rejects.toThrow('enough');
  expect(renderAudioChunk).not.toHaveBeenCalled();
  expect(l.fns.size).toBe(0);

  const second = new AbortController();
  const measuring = measureMix(film(), library, {
    speech: listener(true).speech,
    signal: second.signal,
    onProgress: (part) => part > 0.3 && second.abort(new Error('enough')),
  });
  await expect(measuring).rejects.toThrow('enough');
});
