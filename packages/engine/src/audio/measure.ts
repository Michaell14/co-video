/** How loud a whole video is, before anybody has played it. */
import {
  MixProfiler,
  framesToSeconds,
  rootOf,
  sequenceEnd,
  speechFiles,
  type MixProfile,
  type Project,
} from '@tandem/core';
import type { MediaLibrary } from '../media/library';
import { AudioRuns, renderAudioChunk } from './graph';
import { SpeechFinder } from './speech';

/** Seconds that are rendered at a time. The time it takes grows with the square of it. */
const CHUNK_SECONDS = 4;

/**
 * Render the sound of the main timeline once, from its beginning to its end, and note how loud and
 * how high it is all along, before the project's fader. What the fader and the limiter make of that
 * is then worked out at once and as often as somebody moves them (`profileThrough`, `faderFor`).
 *
 * `speech` is who knows where somebody speaks; without one the files are listened to here. Aborting
 * `signal` ends it with its reason. `onProgress` hears how far it is, from 0 to 1.
 */
export async function measureMix(
  given: Project,
  library: MediaLibrary,
  o: { speech?: SpeechFinder; signal?: AbortSignal; onProgress?: (part: number) => void } = {},
): Promise<MixProfile> {
  const project = rootOf(given);
  const { sampleRate } = project.settings;
  const seconds = framesToSeconds(sequenceEnd(project), project.settings);
  const profiler = new MixProfiler(sampleRate, seconds);
  const runs = new AudioRuns(seconds);
  const own = o.speech ? null : new SpeechFinder(library);
  const speech = o.speech ?? own!;
  try {
    await speech.ready(speechFiles(project), o.signal);
    for (let from = 0; from < seconds; from += CHUNK_SECONDS) {
      o.signal?.throwIfAborted();
      o.onProgress?.(from / seconds);
      const chunk = await renderAudioChunk(
        project,
        library,
        from,
        Math.min(CHUNK_SECONDS, seconds - from),
        sampleRate,
        undefined,
        undefined,
        runs,
        o.signal,
        speech,
      );
      profiler.push([chunk.getChannelData(0), chunk.getChannelData(1)]);
    }
    o.onProgress?.(1);
    return profiler.profile();
  } finally {
    runs.dispose();
    own?.dispose();
  }
}
