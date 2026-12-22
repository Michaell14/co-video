import { expect, test, type Page } from '@playwright/test';
import { commit, group, inPage, lay, localProject, problems, root } from './compound-stage';
import { noReloads, openLab, trackErrors } from './helpers';

/**
 * Compound clips in an export, driven through the engine lab page: the file an export writes for a
 * project whose clips were made into a compound clip against the file it writes for the clips
 * themselves, sample by sample, and what an export says it could not find against what its
 * pre-flight said beforehand. The sound that is compared is noise made here, each sample its own.
 */

/** Open the lab with a few tools for building projects and exporting them on `window.kit`. */
async function openExportLab(page: Page): Promise<void> {
  await openLab(page);
  await page.evaluate(() => {
    const { lab } = window as any;
    const { core, engine } = lab;
    let exports = 0;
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
      async files(rate: number, seconds: number) {
        const add = (id: string, channels: Float32Array[], at: number) =>
          lab.addFile(id, URL.createObjectURL(kit.floatWav(channels, at)), `${id}.wav`);
        const second = rate === 48000 ? 44100 : 48000;
        return [
          await add('mono', [kit.noise(rate, seconds, 1)], rate),
          await add('stereo', [kit.noise(rate, seconds, 2), kit.noise(rate, seconds, 3)], rate),
          await add('other', [kit.noise(second, seconds, 4)], second),
        ];
      },
      /**
       * A project with the picture tracks `v0`, `v1` and the sound tracks `lanes` (what each
       * differs in from a plain track), named `a0`, `a1` and so on, holding `clips`: props for
       * `makeClip`, with `type` when it is not a sound and `lane` for the track.
       */
      project(assets: unknown[], lanes: object[], clips: any[], settings = {}) {
        const pictures = [0, 1].map((i) => ({ ...core.makeTrack('video', i), id: `v${i}` }));
        const tracks = lanes.map((init, i) => ({ ...core.makeTrack('audio', i), id: `a${i}`, ...init }));
        const made = clips.map(({ lane = 0, type = 'audio', ...props }) =>
          core.makeClip(type, `${type === 'audio' ? 'a' : 'v'}${lane}`, props),
        );
        return core.applyEdits(core.emptyProject({ width: 160, height: 90, ...settings }), [
          ...[...pictures, ...tracks].map((track) => ({ op: 'addTrack', track })),
          ...assets.map((asset) => ({ op: 'addAsset', asset })),
          ...made.map((clip: unknown) => ({ op: 'addClip', clip })),
        ]);
      },
      /** `p` with the clips `ids` made into one compound clip: the project, the clip's two halves and its sequence. */
      make(p: any, ids: string[]) {
        const r = core.makeCompound(p, ids, { now: 1 });
        if (core.isRefused(r)) throw new Error(r.refused);
        const q = core.applyEdits(p, r.edits);
        const half = (type: string): string => r.created.find((id: string) => q.clips[id].type === type);
        return { q, sound: half('audio'), picture: half('video'), seq: r.seq as string };
      },
      /** `p` with the compound clip `ids` (one half, or both) cut at `frame`: the project, and what came after the cut. */
      cut(p: any, ids: string[], frame: number) {
        const r = core.splitClips(p, ids, frame);
        return { q: core.applyEdits(p, r.edits), after: r.created as string[] };
      },
      settings(patch: object = {}) {
        return {
          container: 'wav',
          videoCodec: 'vp9',
          audioCodec: 'pcm-s16',
          width: 160,
          height: 90,
          fpsNum: 30,
          fpsDen: 1,
          videoBitrate: 300_000,
          audioBitrate: 96_000,
          range: null,
          includeVideo: false,
          includeAudio: true,
          dynamicRange: 'sdr',
          keyFrameInterval: 1,
          hardwareAcceleration: 'no-preference',
          ...patch,
        };
      },
      /**
       * The sound of the project as a WAV file an export writes: the samples as the file has
       * them, 16-bit and left and right in turn, and the whole file as text for telling two apart.
       */
      async wav(project: any, patch: object = {}) {
        const out = await engine.exportProject(project, lab.resolver, kit.settings(patch));
        const bytes = new Uint8Array(await out.blob.arrayBuffer());
        const v = new DataView(bytes.buffer);
        const name = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
        if (name(0) !== 'RIFF' || name(8) !== 'WAVE') throw new Error('not a WAV file');
        let at = 12;
        while (name(at) !== 'data') at += 8 + v.getUint32(at + 4, true) + (v.getUint32(at + 4, true) % 2);
        const samples = new Int16Array(bytes.buffer.slice(at + 8, at + 8 + v.getUint32(at + 4, true)));
        let file = '';
        for (let i = 0; i < bytes.length; i += 0x8000)
          file += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { samples, file, warnings: out.warnings };
      },
      /**
       * The sound of the project as an export writes it unrounded, 32-bit float in a Matroska
       * file, read back by the reader the engine reads every file with: left and right in turn.
       */
      async float(project: any, patch: object = {}) {
        const settings = kit.settings({ container: 'mkv', audioCodec: 'pcm-f32', ...patch });
        const out = await engine.exportProject(project, lab.resolver, settings);
        // Every export is a file of its own to the library.
        const id = `export-${++exports}`;
        lab.files.set(id, out.blob);
        const media = await lab.library.open(id);
        if (typeof media === 'string' || !media.audio)
          throw new Error(`the export cannot be read back: ${media}`);
        const sound = new engine.Sound(id, media.audio);
        const parts: { at: number; data: Float32Array[] }[] = [];
        const troubles: unknown[] = [];
        let rate = 0;
        let end = 0;
        for await (const { buffer, timestamp } of sound.buffers(undefined, undefined, (t: unknown) =>
          troubles.push(t),
        )) {
          rate = buffer.sampleRate;
          const at = Math.round(timestamp * rate);
          parts.push({ at, data: [buffer.getChannelData(0).slice(), buffer.getChannelData(1).slice()] });
          end = Math.max(end, at + buffer.length);
        }
        if (troubles.length) throw new Error(`the export did not decode: ${JSON.stringify(troubles)}`);
        const samples = new Float32Array(2 * end);
        for (const { at, data } of parts)
          for (let i = 0; i < data[0].length; i++) {
            samples[2 * (at + i)] = data[0][i];
            samples[2 * (at + i) + 1] = data[1][i];
          }
        return { samples, warnings: out.warnings };
      },
      /** The largest difference between the samples of two files; endless when one is longer. */
      apart(a: ArrayLike<number>, b: ArrayLike<number>): number {
        if (a.length !== b.length) return Infinity;
        let most = 0;
        for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
        return most;
      },
      peak(x: ArrayLike<number>): number {
        let most = 0;
        for (let i = 0; i < x.length; i++) most = Math.max(most, Math.abs(x[i]));
        return most;
      },
      /** A track's EQ and compressor, switched on and set to be heard. */
      eq: { ...core.DEFAULT_EQ, enabled: true, low: 4, mid: -3, high: 2 },
      comp: { ...core.DEFAULT_COMPRESSOR, enabled: true, threshold: -30, makeup: 3 },
    };
    (window as any).kit = kit;
  });
}

interface Measured {
  /** The loudest sample of the export of the clips themselves, and how many samples it has. */
  peak: number;
  samples: number;
  /** The largest difference from that export: of a second export of the same clips, … */
  itself: number;
  /** … of the clips made into a compound clip, … */
  made: number;
  /** … of that compound clip cut in two, … */
  cut: number;
  /** … and of the compound clip exported from inside its own sequence. */
  inside: number;
  /** Whether the files are the same byte for byte, where a file can be: in the order above. */
  bytes?: boolean[];
}

test.describe('an export of compound clips', () => {
  test('writes the sound of the clips they were made of, to the sample: in one piece, cut in two, and started from inside', async ({
    page,
  }, info) => {
    test.setTimeout(240_000);
    const errors = trackErrors(page);
    await noReloads(page);
    const measured: Record<string, Measured> = {};
    for (const rate of [48000, 44100]) {
      // A page of its own for each rate: the files are named alike and are not the same files.
      await openExportLab(page);
      const r = await page.evaluate(async (rate) => {
        const { lab, kit } = window as any;
        const { core } = lab;
        const out: Record<string, unknown> = {};
        lab.init(160, 90);
        const assets = await kit.files(rate, 12);
        for (const [fpsNum, fpsDen] of [
          [30, 1],
          [30000, 1001],
        ]) {
          const settings = { sampleRate: rate, fpsNum, fpsDen };
          const keys = {
            volume: [
              { t: 5, v: -9, e: 'linear' },
              { t: 60, v: 2, e: 'linear' },
            ],
            pan: [
              { t: 0, v: -1, e: 'linear' },
              { t: 90, v: 1, e: 'linear' },
            ],
          };
          // One track with everything on it set and three clips each shaped its own way, the last
          // from a file at another rate: the compound clip takes their place on that track.
          const lane = { volume: -4, pan: 0.3, eq: kit.eq, compressor: kit.comp };
          const one = kit.project(
            assets,
            [lane],
            [
              { id: 'a', assetId: 'mono', start: 5, duration: 95, sourceIn: 0.25, fadeIn: 10, pan: -0.5 },
              { id: 'b', assetId: 'stereo', start: 100, duration: 90, sourceIn: 1, keyframes: keys },
              { id: 'c', assetId: 'other', start: 190, duration: 100, sourceIn: 0.5, volume: -2 },
            ],
            settings,
          );
          // Two tracks that sound at once, each with its own settings, one clip at another speed:
          // the tracks of the sequence take the settings over, and the compound clip lies on a
          // new plain track.
          const two = kit.project(
            assets,
            [
              { volume: -9, pan: -0.4, eq: kit.eq },
              { volume: -8, compressor: kit.comp },
            ],
            [
              { id: 'a', lane: 0, assetId: 'mono', start: 0, duration: 130, fadeIn: 8 },
              { id: 'b', lane: 0, assetId: 'other', start: 130, duration: 160, speed: 1.5 },
              { id: 'c', lane: 1, assetId: 'stereo', start: 10, duration: 140, pan: 0.7, keyframes: keys },
              { id: 'd', lane: 1, assetId: 'mono', start: 150, duration: 140, sourceIn: 1 },
            ],
            settings,
          );
          // Every track sounds up to frame 290, and no export goes that far: what an EQ rings out
          // after the last clip of its track is not the same from one render to the next. Each
          // export is longer than the four seconds an export renders at a time, twice over.
          const ranges = { 'from the start': { in: 0, out: 280 }, 'from the middle': { in: 37, out: 265 } };
          for (const [scene, flat, ids, at] of [
            ['one track', one, ['a', 'b', 'c'], 140],
            ['two tracks', two, ['a', 'b', 'c', 'd'], 123],
          ] as const) {
            const made = kit.make(flat, ids);
            // Cut inside a clip, away from where one stretch of the export ends and the next begins.
            const cut = kit.cut(made.q, [made.sound], at);
            const inside = core.viewOf(made.q, made.seq);
            for (const [span, range] of Object.entries(ranges)) {
              for (const kind of ['wav', 'float'] as const) {
                const all = [];
                for (const p of [flat, flat, made.q, cut.q, inside]) all.push(await kit[kind](p, { range }));
                const [first, ...rest] = all;
                const [itself, whole, pieces, within] = rest.map((x) => kit.apart(first.samples, x.samples));
                const m: Record<string, unknown> = {
                  peak: kit.peak(first.samples),
                  samples: first.samples.length,
                  itself,
                  made: whole,
                  cut: pieces,
                  inside: within,
                };
                if (kind === 'wav') m.bytes = rest.map((x) => x.file === first.file);
                if (all.some((x) => x.warnings.length)) throw new Error('an export had something to warn of');
                out[`${scene}, ${span}, ${kind} at ${rate} Hz, ${fpsNum}/${fpsDen}`] = m;
              }
            }
          }
        }
        return out;
      }, rate);
      Object.assign(measured, r);
    }
    await info.attach('measured', {
      body: JSON.stringify(measured, null, 1),
      contentType: 'application/json',
    });
    expect(Object.keys(measured).length).toBe(32);
    for (const [name, m] of Object.entries(measured)) {
      // Two channels of at least seven and a half seconds, loud, and nowhere so loud that a
      // 16-bit file would cut the tops off and hide a difference there.
      const full = name.includes('wav') ? 32767 : 1;
      expect(m.samples, name).toBeGreaterThan(2 * 7.5 * 44100);
      expect(m.peak, name).toBeGreaterThan(full / 10);
      expect(m.peak, name).toBeLessThan(full);
      expect([m.itself, m.made, m.cut, m.inside], name).toEqual([0, 0, 0, 0]);
      if (m.bytes) expect(m.bytes, name).toEqual([true, true, true, true]);
    }
    expect(errors).toEqual([]);
  });

  test('tells of files inside that are missing, will not open or cannot be decoded as its pre-flight did, warning for warning', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await noReloads(page);
    await openExportLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      lab.init(160, 90);
      const vid = await lab.addFile('vid', '/fixtures/testsrc.webm', 'testsrc.webm');
      const gone = await lab.addFile('gone', '/fixtures/testsrc.mp4', 'holiday.mp4');
      const bad = await lab.addFile('bad', '/fixtures/testsrc.mp4', 'damaged.mp4');
      const odd = await lab.addFile('odd', '/fixtures/sweep-vorbis.webm', 'sweep.webm');
      lab.files.delete('gone');
      // On this device, but no longer media: a damaged or truncated file.
      lab.files.set('bad', new Blob(['not a video file at all'.repeat(50)], { type: 'video/mp4' }));
      // And a browser that decodes no Vorbis, which is what the last file's sound is.
      const real = AudioDecoder.isConfigSupported.bind(AudioDecoder);
      AudioDecoder.isConfigSupported = async (config) =>
        /vorbis/i.test(config.codec) ? { supported: false, config } : real(config);

      // Three takes one after the other, each a picture linked to its sound, and a sound alone
      // under them: all of it made into one compound clip, which has a picture and a sound.
      const takes = ['vid', 'gone', 'bad'].flatMap((assetId, i) => [
        { id: `${assetId}-picture`, type: 'video', assetId, start: 12 * i, duration: 12, linkId: assetId },
        { id: `${assetId}-sound`, assetId, start: 12 * i, duration: 12, linkId: assetId },
      ]);
      const flat = kit.project(
        [vid, gone, bad, odd],
        [{}, {}],
        [...takes, { id: 'odd-sound', lane: 1, assetId: 'odd', start: 6, duration: 24 }],
      );
      const ids = Object.keys(flat.clips);
      const made = kit.make(flat, ids);
      const film = { container: 'webm', audioCodec: 'opus', includeVideo: true };
      /** What the pre-flight says and what the export then says, each as `clip part:reason@frame:file`, in order. */
      const both = async (p: any, patch: object = {}, names: Record<string, string> = {}) => {
        const settings = kit.settings({ ...film, ...patch });
        const before = await engine.checkExportMedia(p, lab.resolver, settings);
        const told: unknown[] = [];
        const out = await engine.exportProject(p, lab.resolver, settings, {
          onWarning: (w: unknown) => told.push(w),
        });
        const root = core.rootOf(p);
        const brief = (list: any[]) =>
          list
            .map((w) => `${names[w.clipId] ?? w.clipId} ${w.part}:${w.reason}@${w.frame}:${w.assetId}`)
            .sort();
        const whole = (list: any[]) =>
          JSON.stringify([...list].sort((a, b) => (brief([a])[0] < brief([b])[0] ? -1 : 1)));
        return {
          before: brief(before),
          during: brief(out.warnings),
          // Clip, file, part, reason, frame and sentence: every field of every warning.
          alike: whole(before) === whole(out.warnings),
          reported: whole(told) === whole(out.warnings),
          onTimeline: out.warnings.every((w: any) => !!root.clips[w.clipId]),
          messages: out.warnings.map((w: any) => w.message as string),
          frames: out.frames,
        };
      };
      const name = { [made.picture]: 'picture', [made.sound]: 'sound' };
      const whole = await both(made.q, {}, name);
      const inside = await both(core.viewOf(made.q, made.seq), {}, name);
      const sound = await both(
        made.q,
        { container: 'wav', audioCodec: 'pcm-s16', includeVideo: false },
        name,
      );
      // Cut in two, both halves, in the middle of the second take.
      const cut = kit.cut(made.q, [made.picture, made.sound], 18);
      const after = Object.fromEntries(
        cut.after.map((id: string) => [
          id,
          `later ${cut.q.clips[id].type === 'video' ? 'picture' : 'sound'}`,
        ]),
      );
      const pieces = await both(cut.q, {}, { ...name, ...after });
      const tail = await both(cut.q, { range: { in: 20, out: 36 } }, { ...name, ...after });
      // And inside a compound clip of its own.
      const outer = kit.make(made.q, [made.picture, made.sound]);
      const deep = await both(outer.q, {}, { [outer.picture]: 'picture', [outer.sound]: 'sound' });
      const clean = await both(
        kit.make(kit.project([vid], [{}], takes.slice(0, 2)), ['vid-picture', 'vid-sound']).q,
      );
      return { whole, inside, sound, pieces, tail, deep, clean };
    });
    const expected = [
      'picture video:missing@12:gone',
      'picture video:unreadable@24:bad',
      'sound audio:missing@12:gone',
      'sound audio:undecodable@6:odd',
      'sound audio:unreadable@24:bad',
    ];
    for (const [name, m] of Object.entries(r)) {
      // The export says what the pre-flight said: the same clips, files, parts, reasons, frames and sentences.
      expect(m.during, name).toEqual(m.before);
      expect(m.alike, name).toBe(true);
      expect(m.reported, name).toBe(true);
      expect(m.onTimeline, name).toBe(true);
    }
    expect(r.whole.before).toEqual(expected);
    expect(r.whole.frames).toBe(36);
    expect(
      r.whole.messages.filter((m: string) => m.includes('“holiday.mp4” is not on this device')),
    ).toHaveLength(2);
    expect(
      r.whole.messages.filter((m: string) => m.includes('“damaged.mp4” could not be opened')),
    ).toHaveLength(2);
    expect(r.whole.messages).toContain(
      'This browser cannot decode the audio in “sweep.webm”, so it is missing from the export.',
    );
    // Whichever timeline the export is handed, and two deep, under the clip of the main timeline.
    expect(r.inside.before).toEqual(expected);
    expect(r.deep.before).toEqual(expected);
    expect(r.sound.before).toEqual(expected.filter((line) => line.startsWith('sound')));
    // Each piece of the picture is a clip that shows the take. The pieces of the sound play their
    // sequence once between them, and a file is told of under the piece it first sounds in.
    expect(r.pieces.before).toEqual([
      'later picture video:missing@18:gone',
      'later picture video:unreadable@24:bad',
      'later sound audio:unreadable@24:bad',
      'picture video:missing@12:gone',
      'sound audio:missing@12:gone',
      'sound audio:undecodable@6:odd',
    ]);
    expect(r.tail.before).toEqual([
      'later picture video:missing@20:gone',
      'later picture video:unreadable@24:bad',
      'later sound audio:missing@20:gone',
      'later sound audio:undecodable@20:odd',
      'later sound audio:unreadable@24:bad',
    ]);
    expect(r.clean.before).toEqual([]);
    expect(r.clean.frames).toBe(12);
  });
});

test.describe('more compound clips on one frame than are drawn', () => {
  test('are told of by an export and by a still, under the clip that is not whole and from where it begins', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openExportLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const solid = (id: string, track: string, start: number, fill: string) =>
        core.makeClip('solid', track, { id, start, duration: 6, shape: { ...core.DEFAULT_SHAPE, fill } });
      const lanes = Array.from({ length: core.FRAME_LIMIT + 1 }, (_, i) => `s${i}`);
      const show = (id: string, track: string, seqId: string, start: number, duration: number) =>
        core.makeClip('video', track, { id, seqId, start, duration });
      const p = core.applyEdits(kit.project([], [], []), [
        { op: 'addSequence', sequence: { id: 'S', name: 'Crowded', createdAt: 1 } },
        { op: 'addSequence', sequence: { id: 'T', name: 'Small', createdAt: 1 } },
        ...lanes.map((id, i) => ({ op: 'addTrack', track: { ...core.makeTrack('video', i), id, seq: 'S' } })),
        { op: 'addTrack', track: { ...core.makeTrack('video', 0), id: 't0', seq: 'T' } },
        { op: 'addClip', clip: solid('inside', 's0', 0, '#ff0000') },
        { op: 'addClip', clip: solid('small', 't0', 0, '#00ff00') },
        { op: 'addClip', clip: show('crowded', 'v0', 'S', 2, 4) },
        { op: 'addClip', clip: show('whole', 'v1', 'T', 0, 6) },
      ]);
      const brief = (list: any[]) => list.map((w) => `${w.clipId} ${w.part}:${w.reason}@${w.frame}`);
      const settings = kit.settings({ container: 'webm', includeVideo: true, includeAudio: false });
      const said: any[] = [];
      const out = await engine.exportProject(p, lab.resolver, settings, {
        onWarning: (w: any) => said.push(w),
      });
      const still: any[] = [];
      await engine.renderStill(p, lab.resolver, 4, (w: any) => still.push(w));
      const before: any[] = [];
      await engine.renderStill(p, lab.resolver, 1, (w: any) => before.push(w));
      return {
        frames: out.frames,
        export: brief(out.warnings),
        said: brief(said),
        message: out.warnings[0]?.message,
        still: brief(still),
        before: brief(before),
      };
    });
    expect(r).toEqual({
      frames: 6,
      export: ['crowded compound:many@2'],
      said: ['crowded compound:many@2'],
      message:
        'There are too many compound clips on one frame, so the export leaves some of them out. Disable or delete a few.',
      still: ['crowded compound:many@4'],
      before: [],
    });
    expect(errors).toEqual([]);
  });
});

test.describe('compound clips that show nothing, in the export dialog', () => {
  test('are named before an export and after it: one whose contents are gone, and one it lies inside', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await commit(page, [{ op: 'settings', patch: { width: 320, height: 180 } }]);
    await lay(page, [
      { id: 'a', type: 'solid', track: 'v1', start: 0, duration: 10, fill: '#ff0000' },
      { id: 'b', type: 'solid', track: 'v1', start: 20, duration: 10, fill: '#00ff00' },
      { id: 'c', type: 'solid', track: 'v1', start: 40, duration: 10, fill: '#0000ff' },
    ]);
    const gone = await group(page, ['b'], 'Gone');
    const outer = await group(page, ['a', gone.pic], 'Outer');
    const alone = await group(page, ['c'], 'Alone');
    // The contents of two of them go, as when someone else deletes them at the same moment.
    await commit(page, [
      { op: 'removeSequence', id: gone.seq },
      { op: 'removeSequence', id: alone.seq },
    ]);
    const on = Object.keys((await root(page)).clips).sort();
    expect(on).toEqual([outer.pic, alone.pic].sort());

    await inPage(page, (t) => t.ui.getState().set({ dialog: 'export' }));
    const warning = page.locator('.exp .callout--warn');
    await expect(warning.locator('.exp__problems li')).toHaveCount(1);
    await expect(warning).toContainText('The contents of a compound clip no longer exist');
    await expect(warning.locator('.exp__place .mono')).toHaveText(['00:00:00:20', '00:00:01:10']);
    await expect(warning.locator('.exp__place').first()).toContainText('in “Outer”');
    const button = page.locator('.dialog__foot .btn--primary');
    await expect(button).toHaveText('Export anyway');

    // A place leads to the clip on the main timeline.
    await warning.locator('.exp__place').first().click();
    await expect(page.locator('.exp')).toHaveCount(0);
    expect(await inPage(page, (t) => t.ui.getState().selection)).toEqual([outer.pic]);

    await inPage(page, (t) => t.ui.getState().set({ dialog: 'export' }));
    await expect(button).toHaveText('Export anyway');
    const download = page.waitForEvent('download');
    await button.click();
    await download;
    const done = page.locator('.dialog');
    await expect(done).toContainText('Exported with gaps', { timeout: 60_000 });
    await expect(done.locator('.exp__problems li')).toHaveCount(1);
    await expect(done.locator('.exp__place .mono')).toHaveText(['00:00:00:20', '00:00:01:10']);
    expect(problems(errors)).toEqual([]);
  });
});
