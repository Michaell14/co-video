import type { Page } from '@playwright/test';
import { openLab } from './helpers';

/** Open the lab with a few tools for building projects and comparing renders on `window.kit`. */
export async function openSoundLab(page: Page): Promise<void> {
  await openLab(page);
  await page.evaluate(() => {
    const { lab } = window as any;
    const { core, engine } = lab;
    const kit = {
      /** A 32-bit float WAV file, one array per channel: nothing is rounded on the way in. */
      floatWav(channels: Float32Array[], rate: number): Blob {
        const n = channels[0].length;
        const size = n * channels.length * 4;
        const buf = new ArrayBuffer(44 + size);
        const v = new DataView(buf);
        const text = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
        text(0, 'RIFF');
        v.setUint32(4, 36 + size, true);
        text(8, 'WAVEfmt ');
        v.setUint32(16, 16, true);
        v.setUint16(20, 3, true);
        v.setUint16(22, channels.length, true);
        v.setUint32(24, rate, true);
        v.setUint32(28, rate * channels.length * 4, true);
        v.setUint16(32, channels.length * 4, true);
        v.setUint16(34, 32, true);
        text(36, 'data');
        v.setUint32(40, size, true);
        for (let i = 0; i < n; i++)
          for (let c = 0; c < channels.length; c++)
            v.setFloat32(44 + (i * channels.length + c) * 4, channels[c][i], true);
        return new Blob([buf], { type: 'audio/wav' });
      },
      /** `seconds` of noise, never silent: every sample is its own, so anything read otherwise shows. */
      noise(rate: number, seconds: number, seed: number): Float32Array {
        return Float32Array.from({ length: Math.round(rate * seconds) }, () => {
          seed = (seed * 1103515245 + 12345) & 0x7fffffff;
          return ((seed % 16001) + 0.5) / 16001 - 0.5;
        });
      },
      /**
       * Three files of noise for a project at `rate`, as its assets: `mono` and `stereo` at the
       * project's rate, which the mixer plays sample for sample, and `other` at the other common
       * rate, which it converts.
       */
      async files(rate: number, seconds = 8) {
        const add = (id: string, channels: Float32Array[], at: number) =>
          lab.addFile(id, URL.createObjectURL(kit.floatWav(channels, at)), `${id}.wav`);
        return [
          await add('mono', [kit.noise(rate, seconds, 1)], rate),
          await add('stereo', [kit.noise(rate, seconds, 2), kit.noise(rate, seconds, 3)], rate),
          await add(
            'other',
            [kit.noise(rate === 48000 ? 44100 : 48000, seconds, 4)],
            rate === 48000 ? 44100 : 48000,
          ),
        ];
      },
      /**
       * A project with one picture track and the sound tracks `lanes` (what each differs in from a
       * plain track), named `a0`, `a1` and so on, holding the sound clips `clips`: props for
       * `makeClip`, with `lane` for the track.
       */
      project(assets: unknown[], lanes: object[], clips: any[], settings = {}) {
        const v1 = core.makeTrack('video', 0);
        const tracks = lanes.map((init, i) => ({ ...core.makeTrack('audio', i), id: `a${i}`, ...init }));
        const made = clips.map(({ lane = 0, ...props }) => core.makeClip('audio', `a${lane}`, props));
        return core.applyEdits(core.emptyProject({ width: 160, height: 90, ...settings }), [
          { op: 'addTrack', track: v1 },
          ...tracks.map((track) => ({ op: 'addTrack', track })),
          ...assets.map((asset) => ({ op: 'addAsset', asset })),
          ...made.map((clip: unknown) => ({ op: 'addClip', clip })),
        ]);
      },
      /** `p` with the clips `ids` made into one compound clip: the project, the clip's sound and its sequence. */
      make(p: any, ids: string[]) {
        const r = core.makeCompound(p, ids, { now: 1 });
        if (core.isRefused(r)) throw new Error(r.refused);
        const q = core.applyEdits(p, r.edits);
        const C: string = r.created.find((id: string) => q.clips[id].type === 'audio');
        return { q, C, seq: r.seq as string, tracks: Object.keys(core.sequenceOf(q, r.seq).tracks) };
      },
      /**
       * `seconds` of the project's sound from `start`, rendered as an export renders a chunk: the
       * left channel, then the right. `problems` gets what the mixer reports; `hearing` knows where
       * somebody speaks.
       */
      async render(
        project: any,
        start: number,
        seconds: number,
        runs?: unknown,
        problems?: unknown[],
        hearing?: unknown,
      ) {
        const out: AudioBuffer = await engine.renderAudioChunk(
          project,
          lab.library,
          start,
          seconds,
          project.settings.sampleRate,
          undefined,
          problems ? (problem: unknown) => problems.push(problem) : undefined,
          runs,
          undefined,
          hearing,
        );
        const both = new Float32Array(2 * out.length);
        both.set(out.getChannelData(0), 0);
        both.set(out.getChannelData(1), out.length);
        return both;
      },
      /** `seconds` from the start, rendered `each` seconds at a time as an export does, and joined. */
      async chunked(project: any, seconds: number, each: number, carry: boolean, hearing?: unknown) {
        const rate = project.settings.sampleRate;
        const runs = carry ? new engine.AudioRuns(seconds) : undefined;
        const joined = new Float32Array(2 * Math.round(seconds * rate));
        const half = joined.length / 2;
        for (let at = 0; at < seconds - 1e-9; at += each) {
          const part = await kit.render(project, at, Math.min(each, seconds - at), runs, undefined, hearing);
          const n = part.length / 2;
          joined.set(part.subarray(0, n), Math.round(at * rate));
          joined.set(part.subarray(n), half + Math.round(at * rate));
        }
        runs?.dispose();
        return joined;
      },
      /** The largest difference between two renders, over the samples `[from, to)` of each channel when given. */
      apart(a: Float32Array, b: Float32Array, from = 0, to = a.length / 2): number {
        if (a.length !== b.length) return Infinity;
        const half = a.length / 2;
        let most = 0;
        for (const base of [0, half])
          for (let i = base + from; i < base + to; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
        return most;
      },
      peak(x: Float32Array, from = 0, to = x.length / 2): number {
        const half = x.length / 2;
        let most = 0;
        for (const base of [0, half])
          for (let i = base + from; i < base + to; i++) most = Math.max(most, Math.abs(x[i]));
        return most;
      },
      /** A render with everything outside the samples `[from, to)` of each channel silent, moved `by` samples later. */
      only(x: Float32Array, from: number, to: number, by = 0): Float32Array {
        const half = x.length / 2;
        const out = new Float32Array(x.length);
        for (const base of [0, half])
          for (let i = Math.max(0, from); i < Math.min(half - by, to); i++) out[base + i + by] = x[base + i];
        return out;
      },
      /**
       * A render with the last 5 ms before the sample `end` taken down, as they are where a sound
       * breaks off: what is behind `end` is another matter.
       */
      soft(x: Float32Array, end: number, rate: number): Float32Array {
        const out = x.slice();
        const ms = 0.005 * rate;
        for (const base of [0, x.length / 2])
          for (let i = Math.max(0, Math.ceil(end - ms)); i < end; i++) out[base + i] *= (end - i) / ms;
        return out;
      },
      /**
       * `p` with the compound clip `id` cut at each of `frames`, by the operation an editor cuts
       * with: the project, and the pieces from first to last.
       */
      pieces(p: any, id: string, frames: number[]) {
        let cut = p;
        const ids = [id];
        for (const frame of frames) {
          const r = core.splitClips(cut, [ids[ids.length - 1]], frame);
          cut = core.applyEdits(cut, r.edits);
          ids.push(r.created[0]);
        }
        return { cut, ids: ids as string[] };
      },
      /** The first output sample at or after the time frame `frame` begins at, counted in whole numbers. */
      sampleOf(frame: number, settings: { sampleRate: number; fpsNum: number; fpsDen: number }): number {
        const num = frame * settings.fpsDen * settings.sampleRate;
        const rest = num % settings.fpsNum;
        return (num - rest) / settings.fpsNum + (rest ? 1 : 0);
      },
      edit: (p: any, edits: unknown[]) => core.applyEdits(p, edits),
      patch: (p: any, id: string, patch: object) => core.applyEdits(p, [{ op: 'updateClip', id, patch }]),
      /** A track's EQ and compressor, switched on and set to be heard. */
      eq: { ...core.DEFAULT_EQ, enabled: true, low: 4, mid: -3, high: 2 },
      comp: { ...core.DEFAULT_COMPRESSOR, enabled: true, threshold: -30, makeup: 3 },
    };
    (window as any).kit = kit;
  });
}

/** A difference in decibels below full scale, for reading a measurement; nothing for none. */
export const db = (x: number): string => (x === 0 ? 'none' : `${(20 * Math.log10(x)).toFixed(1)} dB`);
