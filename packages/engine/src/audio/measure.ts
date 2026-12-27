/** How loud a whole video is, before anybody has played it. */
import {
  MixProfiler,
  clearVoiceFiles,
  framesToSeconds,
  rootOf,
  sequenceEnd,
  speechFiles,
  type MixProfile,
  type Project,
} from '@tandem/core';
import type { MediaLibrary } from '../media/library';
import { AudioRuns, renderAudioChunk, type AudioProblem } from './graph';
import { SpeechFinder } from './speech';

/** Seconds that are rendered at a time. The time it takes grows with the square of it. */
const CHUNK_SECONDS = 4;

/**
 * Render the sound of the main timeline once, from its beginning to its end, and note how loud and
 * how high it is all along, before the project's fader. What the fader and the limiter make of that
 * is then worked out at once and as often as somebody moves them (`profileThrough`, `faderFor`).
 *
 * `speech` is who knows where somebody speaks; without one the files are listened to here. Aborting
 * `signal` ends it with its reason. `onProgress` hears how far it is, from 0 to 1: with listening for
 * speech, where a track goes down for that and it is not known yet, and to the noise under a clip with
 * Clear voice, and then with measuring.
 * `onProblem` is told of sound that is not part of it, because its file is missing or does not decode,
 * once for each stretch that is rendered (see `renderAudioChunk`).
 */
export async function measureMix(
  given: Project,
  library: MediaLibrary,
  o: {
    speech?: SpeechFinder;
    signal?: AbortSignal;
    onProgress?: (part: number, phase: 'listening' | 'measuring') => void;
    onProblem?: (problem: AudioProblem) => void;
  } = {},
): Promise<MixProfile> {
  const project = rootOf(given);
  const { sampleRate } = project.settings;
  const seconds = framesToSeconds(sequenceEnd(project), project.settings);
  const profiler = new MixProfiler(sampleRate, seconds);
  const runs = new AudioRuns(seconds);
  const own = o.speech ? null : new SpeechFinder(library);
  const speech = o.speech ?? own!;
  try {
    const files = speechFiles(project);
    const noisy = clearVoiceFiles(project);
    if (!files.every((id) => speech.known(id)) || !noisy.every((id) => speech.knownPrint(id))) {
      const tell = (): void => o.onProgress?.(speech.progress(), 'listening');
      const off = speech.subscribe(tell);
      try {
        const ready = speech.ready(files, o.signal, noisy);
        tell();
        await ready;
      } finally {
        off();
      }
    }
    for (let from = 0; from < seconds; from += CHUNK_SECONDS) {
      o.signal?.throwIfAborted();
      o.onProgress?.(from / seconds, 'measuring');
      const chunk = await renderAudioChunk(
        project,
        library,
        from,
        Math.min(CHUNK_SECONDS, seconds - from),
        sampleRate,
        undefined,
        o.onProblem,
        runs,
        o.signal,
        speech,
      );
      profiler.push([chunk.getChannelData(0), chunk.getChannelData(1)]);
    }
    o.onProgress?.(1, 'measuring');
    return profiler.profile();
  } finally {
    runs.dispose();
    own?.dispose();
  }
}
