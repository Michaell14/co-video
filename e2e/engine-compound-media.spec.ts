import { expect, test, type Page } from '@playwright/test';
import { openLab, trackErrors } from './helpers';

/**
 * Video files inside compound clips, on the engine lab page: decoding, playing and exporting them.
 *
 * A clip inside a compound clip is in the picture once for every clip that shows the compound,
 * and each of those showings is at a frame of its own. The tests here are about that: every showing
 * has the frame it should have, in a viewer that steps, rests, scrubs or plays and in an export,
 * and none of them costs the others their decoder.
 *
 * The file is `testsrc-long.mp4`: 27 seconds at 30 frames a second, as large as the frame the tests
 * draw, a different picture on every frame. What a frame should show is known from the file played
 * on its own on a plain timeline, and compared pixel for pixel: a compound clip left as it is, or
 * only cropped, shows the pixels of what is in it.
 */

/** The settings of a small export of the whole timeline, picture only. */
const EXPORT = {
  container: 'webm',
  videoCodec: 'vp9',
  audioCodec: 'opus',
  width: 160,
  height: 90,
  fpsNum: 30,
  fpsDen: 1,
  videoBitrate: 300_000,
  audioBitrate: 96_000,
  range: null,
  includeVideo: true,
  includeAudio: false,
  dynamicRange: 'sdr',
  keyFrameInterval: 1,
  hardwareAcceleration: 'no-preference',
};

/** Open the lab at 160 × 90 with the file loaded as the asset `vid`, and give the page `window.kit`. */
async function openKit(page: Page): Promise<void> {
  await openLab(page);
  await page.evaluate(async () => {
    const { lab } = window as any;
    const { core, engine } = lab;
    const [W, H] = [160, 90];
    lab.init(W, H);

    /** Counts decode pipelines started: one for every seek. */
    const decoders = { started: 0 };
    const sink = engine.VideoSampleSink.prototype;
    const samples = sink.samples;
    sink.samples = function (...args: unknown[]) {
      decoders.started++;
      return samples.apply(this, args);
    };

    const vid = await lab.addFile('vid', '/fixtures/testsrc-long.mp4', 'testsrc-long.mp4');

    const edit = {
      sequence: (id: string) => ({ op: 'addSequence', sequence: { id, name: id, createdAt: 0 } }),
      track: (track: unknown) => ({ op: 'addTrack', track }),
      asset: (asset: unknown) => ({ op: 'addAsset', asset }),
      clip: (clip: unknown) => ({ op: 'addClip', clip }),
    };
    const empty = () => core.emptyProject({ width: W, height: H, fpsNum: 30, fpsDen: 1 });

    /** A clip of the file, `duration` frames from its frame `from` on. */
    const take = (id: string, trackId: string, start: number, duration: number, from: number, init = {}) =>
      core.makeClip('video', trackId, { id, assetId: 'vid', start, duration, sourceIn: from / 30, ...init });

    /** The picture of a compound clip: a clip that shows the sequence `seq` from its frame `from` on. */
    const instance = (
      id: string,
      trackId: string,
      seq: string,
      start: number,
      duration: number,
      from: number,
      init = {},
    ) =>
      core.makeClip('video', trackId, {
        id,
        seqId: seq,
        assetId: null,
        start,
        duration,
        sourceIn: from / 30,
        ...init,
      });

    /** The sequence most tests show: the file from its first frame on, so that its frame n is the file's. */
    const X = { X: (t: any[]) => [take('c', t[0].id, 0, 780, 0)] };

    /**
     * A project with three video tracks on the main timeline and in every sequence. `main` and
     * the entries of `sequences` are given the tracks of their timeline, lowest first, and say
     * which clips lie on them. `assets` are added beside the file.
     */
    const project = (
      main: (tracks: any[]) => unknown[],
      sequences: Record<string, (tracks: any[]) => unknown[]> = X,
      assets: unknown[] = [],
    ) => {
      const three = (seq: string) => [0, 1, 2].map((i) => core.makeTrack('video', i, undefined, seq));
      const v = three('main');
      const edits: unknown[] = [edit.asset(vid), ...assets.map(edit.asset), ...v.map(edit.track)];
      const inside: unknown[] = [];
      for (const [seq, clips] of Object.entries(sequences)) {
        const t = three(seq);
        edits.push(edit.sequence(seq), ...t.map(edit.track));
        inside.push(...clips(t));
      }
      return core.applyEdits(empty(), [...edits, ...inside.map(edit.clip), ...main(v).map(edit.clip)]);
    };

    /** The frames of the file as they look on their own, by their number in the file. */
    const known = new Map<number, Uint8Array>();
    /** Have the frames `from`…`to` of the file known. The lab is new afterwards, and nothing counted. */
    const learn = async (...ranges: [number, number][]) => {
      const p = project((v) => [take('whole', v[0].id, 0, 800, 0)], {});
      for (const [from, to] of ranges)
        for (let k = from; k < to; k++) if (!known.has(k)) known.set(k, (await lab.renderFrame(p, k)).pixels);
      fresh();
    };
    /** A new compositor and new sources, and the count of decoders at nothing. */
    const fresh = () => {
      lab.init(W, H);
      decoders.started = 0;
    };

    /**
     * How many pixels of `px`, in the columns `x0`…`x1`, are not those of frame `k` of the file.
     * A frame that is not known differs everywhere.
     */
    const unlike = (px: Uint8Array, k: number, x0 = 0, x1 = W) => {
      const want = known.get(k);
      if (!want) return (x1 - x0) * H;
      let n = 0;
      for (let y = 0; y < H; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * W + x) * 4;
          if (px[i] !== want[i] || px[i + 1] !== want[i + 1] || px[i + 2] !== want[i + 2]) n++;
        }
      }
      return n;
    };
    /** The frame of the file, among `from`…`to`, that the columns `x0`…`x1` of `px` show; -1 for none. */
    const which = (px: Uint8Array, x0: number, x1: number, from: number, to: number) => {
      for (let k = from; k < to; k++) if (unlike(px, k, x0, x1) === 0) return k;
      return -1;
    };
    /** How many pixels of two frames differ. */
    const differ = (a: Uint8Array, b: Uint8Array) => {
      let n = 0;
      for (let i = 0; i < a.length; i += 4)
        if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) n++;
      return n;
    };

    /**
     * Draw the way a paused viewer does: once now, then again whenever the sources say new pixels
     * arrived, until `done()` holds or `ms` have passed. Returns the number of draws.
     */
    const view = async (p: any, frame: number, ms: number, done: () => boolean = () => false) => {
      let dirty = true;
      let draws = 0;
      lab.sources.onInvalidate = () => {
        dirty = true;
      };
      const desc = core.resolveFrame(p, frame);
      const until = performance.now() + ms;
      while (performance.now() < until) {
        if (dirty) {
          dirty = false;
          void lab.sources.prepare(p, desc, false);
          lab.compositor.render(p, desc, lab.sources, {});
          lab.sources.collect();
          draws++;
          if (done()) break;
        }
        await new Promise((r) => requestAnimationFrame(r));
      }
      return draws;
    };

    /** Export `p` and hand `look` every frame as the export drew it. */
    const exported = async (p: any, settings: unknown, look: (px: Uint8Array, frame: number) => void) => {
      const compositor = engine.Compositor.prototype;
      const render = compositor.render;
      let frame = 0;
      compositor.render = function (...args: unknown[]) {
        const stats = render.apply(this, args);
        look(this.readPixels(), frame++);
        return stats;
      };
      try {
        return await lab.exportBase64(p, settings);
      } finally {
        compositor.render = render;
      }
    };

    /** A player for `p` on a canvas of its own, at full size. `close` takes both away again. */
    const player = (p: any) => {
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      const made = new engine.Player(canvas, p, lab.resolver);
      made.setQuality(1);
      return {
        player: made,
        close: () => {
          made.dispose();
          canvas.remove();
        },
      };
    };

    /** Wait until `done()` holds, looking every few milliseconds, for `ms` at most. Says whether it came to hold. */
    const until = async (done: () => boolean, ms = 10_000) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        if (done()) return true;
        await new Promise((r) => setTimeout(r, 20));
      }
      return done();
    };

    (window as any).kit = {
      W,
      H,
      vid,
      decoders,
      edit,
      take,
      instance,
      project,
      known,
      learn,
      fresh,
      unlike,
      which,
      differ,
      view,
      exported,
      player,
      until,
    };
  });
}

test.describe('compound clips: one video clip shown by two of them at once', () => {
  /**
   * The sequence X shown twice over the same sixty frames: its frames from 30 on in the left half
   * of the picture and its frames from 300 on in the right half. `flat` says the same with two
   * clips of the file on the timeline itself.
   */
  const twice = () => {
    const { kit } = window as any;
    return {
      nested: kit.project((v: any[]) => [
        kit.instance('left', v[0].id, 'X', 0, 60, 30, { cropR: 0.5 }),
        kit.instance('right', v[1].id, 'X', 0, 60, 300, { cropL: 0.5 }),
      ]),
      flat: kit.project(
        (v: any[]) => [
          kit.take('l', v[0].id, 0, 60, 30, { cropR: 0.5 }),
          kit.take('r', v[1].id, 0, 60, 300, { cropL: 0.5 }),
        ],
        {},
      ),
    };
  };

  test('stepping frame by frame: both showings have their frame, on a decoder each, as two clips of the file would', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    await page.evaluate(`window.twice = ${twice}`);
    const r = await page.evaluate(async () => {
      const { kit, lab, twice } = window as any;
      const { nested, flat } = twice();
      await kit.learn([30, 90], [300, 360]);
      /** Frames 0…59 one after the other, then back over the last few as a viewer steps back. */
      const order = [...Array.from({ length: 60 }, (_, f) => f), 58, 57, 56, 55];
      const run = async (p: any) => {
        kit.fresh();
        const frames: Uint8Array[] = [];
        let slowest = 0;
        let missing = 0;
        for (const f of order) {
          const t0 = performance.now();
          const drawn = await lab.renderFrame(p, f);
          slowest = Math.max(slowest, performance.now() - t0);
          missing += drawn.stats.missing;
          frames.push(drawn.pixels);
        }
        return {
          frames,
          slowest,
          missing,
          started: kit.decoders.started,
          decoders: lab.sources.stats().decoders,
        };
      };
      const two = await run(flat);
      const one = await run(nested);
      let differing = 0;
      let wrongLeft = 0;
      let wrongRight = 0;
      order.forEach((f, i) => {
        differing += kit.differ(one.frames[i], two.frames[i]);
        // A few columns either side of the middle are left out: the halves meet there.
        if (kit.unlike(one.frames[i], 30 + f, 0, 78)) wrongLeft++;
        if (kit.unlike(one.frames[i], 300 + f, 82, 160)) wrongRight++;
      });
      const brief = ({ frames: _, ...rest }: any) => rest;
      return {
        differing,
        wrongLeft,
        wrongRight,
        // The two halves are different pictures, and so is every frame of the file that is used.
        apart: kit.unlike(kit.known.get(30), 300),
        distinct: new Set(Array.from(kit.known.values() as Uint8Array[], (px) => px.join())).size,
        one: brief(one),
        two: brief(two),
        keys: Array.from(lab.sources.cursors.keys()).sort(),
        glError: lab.compositor.gl.getError(),
      };
    });
    expect(r.distinct).toBe(120);
    expect(r.apart).toBeGreaterThan(5000);
    // Every pixel is the one two clips of the file give, and each half is the frame of the file
    // that its showing is at.
    expect(r.differing).toBe(0);
    expect(r.wrongLeft).toBe(0);
    expect(r.wrongRight).toBe(0);
    expect(r.one.missing).toBe(0);
    // One decoder for each showing, started once: stepping on never seeks, and the steps back are
    // served from the frames kept behind. Two clips of the file cost exactly the same.
    expect(r.keys).toEqual(['left/c', 'right/c']);
    expect(r.one.decoders).toBe(2);
    expect(r.one.started).toBe(2);
    expect(r.two).toMatchObject({ decoders: 2, started: 2, missing: 0 });
    // Neither showing waits for the other: a frame is there in a moment, not after the seconds a
    // decoder asked for two places at once takes to give up.
    expect(r.one.slowest).toBeLessThan(3000);
    expect(r.glError).toBe(0);
    expect(errors).toEqual([]);
  });

  test('at rest: the viewer comes to show both frames and then stops drawing', async ({ page }) => {
    await openKit(page);
    await page.evaluate(`window.twice = ${twice}`);
    const r = await page.evaluate(async () => {
      const { kit, lab, twice } = window as any;
      const { nested, flat } = twice();
      await kit.learn([30, 90], [300, 360]);
      const run = async (p: any) => {
        kit.fresh();
        const shown: boolean[] = [];
        const draws: number[] = [];
        // Steps on, a jump ahead, a step back, a jump back.
        for (const f of [10, 11, 12, 40, 39, 3]) {
          const shows = () => {
            const px = lab.compositor.readPixels();
            return kit.unlike(px, 30 + f, 0, 78) === 0 && kit.unlike(px, 300 + f, 82, 160) === 0;
          };
          draws.push(await kit.view(p, f, 6000, shows));
          shown.push(shows());
        }
        // Left alone on the last frame, it has nothing more to draw than what its decoders still
        // deliver as they fill up.
        const settling = await kit.view(p, 3, 1500);
        const resting = await kit.view(p, 3, 1500);
        return { shown, draws, settling, resting, started: kit.decoders.started };
      };
      return { two: await run(flat), one: await run(nested) };
    });
    expect(r.one.shown).toEqual([true, true, true, true, true, true]);
    // The one draw that begins a look at the frame, and no other: nothing asks for more.
    expect(r.one.resting).toBe(1);
    expect(r.one.settling).toBeLessThanOrEqual(12);
    // As many seeks as two clips of the file take for the same moves.
    expect(r.one.started).toBe(r.two.started);
    expect(r.one.started).toBeLessThanOrEqual(6);
    expect(r.two.shown).toEqual([true, true, true, true, true, true]);
  });

  test('playing: both showings move on together, on the two decoders they began with', async ({ page }) => {
    const errors = trackErrors(page);
    await openKit(page);
    await page.evaluate(`window.twice = ${twice}`);
    const r = await page.evaluate(async () => {
      const { kit, twice } = window as any;
      const { nested } = twice();
      await kit.learn([30, 90], [300, 360]);
      const { player, close } = kit.player(nested);
      const halves = (): [number, number] => {
        const px = player.compositor.readPixels();
        return [kit.which(px, 0, 78, 30, 90) - 30, kit.which(px, 82, 160, 300, 360) - 300];
      };
      player.seek(0);
      const settled = await kit.until(() => halves().join() === '0,0' && player.sources.stats().frames >= 8);
      kit.decoders.started = 0;
      const seen: [number, number][] = [];
      let peak = 0;
      player.play();
      const end = performance.now() + 20_000;
      while (performance.now() < end && player.getState().playing && player.getFrame() < 56) {
        await new Promise((res) => requestAnimationFrame(res));
        seen.push(halves());
        peak = Math.max(peak, player.sources.stats().decoders);
      }
      player.pause();
      const started = kit.decoders.started;
      const dropped = player.stats.dropped;
      close();
      return { settled, seen, peak, started, dropped };
    });
    expect(r.settled).toBe(true);
    const seen: [number, number][] = r.seen;
    expect(seen.length).toBeGreaterThan(20);
    // Both halves show a frame of their own showing, every time the picture is looked at,
    const known = seen.filter(([l, rt]) => l >= 0 && rt >= 0);
    expect(known.length).toBe(seen.length);
    // the same frame of the timeline in both (a decoder that is a frame late is caught up at once),
    const together = seen.filter(([l, rt]) => l === rt).length;
    expect(together).toBeGreaterThanOrEqual(seen.length * 0.9);
    // and they only ever move on, to the end.
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i][0]).toBeGreaterThanOrEqual(seen[i - 1][0]);
      expect(seen[i][1]).toBeGreaterThanOrEqual(seen[i - 1][1]);
    }
    expect(Math.max(...seen.map(([l]) => l))).toBeGreaterThanOrEqual(45);
    expect(Math.max(...seen.map(([, rt]) => rt))).toBeGreaterThanOrEqual(45);
    expect(new Set(seen.map(([l]) => l)).size).toBeGreaterThan(12);
    // Playing on from frames that are up starts nothing: no decoder is sent after another's frame.
    expect(r.started).toBe(0);
    expect(r.peak).toBe(2);
    expect(errors).toEqual([]);
  });

  test('an export: every frame has both showings right, from two decoders that never start over', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    await page.evaluate(`window.twice = ${twice}`);
    const r = await page.evaluate(async (settings) => {
      const { kit, twice } = window as any;
      const { nested } = twice();
      await kit.learn([30, 90], [300, 360]);
      await new Promise((res) => setTimeout(res, 200));
      kit.decoders.started = 0;
      let exact = 0;
      const out = await kit.exported(nested, settings, (px: Uint8Array, f: number) => {
        if (kit.unlike(px, 30 + f, 0, 78) === 0 && kit.unlike(px, 300 + f, 82, 160) === 0) exact++;
      });
      return {
        exact,
        frames: out.frames,
        warnings: out.warnings,
        seconds: out.seconds,
        started: kit.decoders.started,
        bytes: out.base64.length,
      };
    }, EXPORT);
    expect(r.frames).toBe(60);
    expect(r.exact).toBe(60);
    expect(r.warnings).toEqual([]);
    expect(r.started).toBe(2);
    // No frame was waited for until the wait ran out.
    expect(r.seconds).toBeLessThan(30);
    expect(r.bytes).toBeGreaterThan(1000);
    expect(errors).toEqual([]);
  });
});

test.describe('compound clips: backwards, faster, slower', () => {
  test('a compound clip played backwards shows its video backwards, and a reversed clip in it runs forwards again', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    const r = await page.evaluate(async (settings) => {
      const { kit, lab } = window as any;
      const { core } = lab;
      await kit.learn([100, 160]);
      // Frames 159 down to 100 of X, which are those of the file.
      const once = kit.project((v: any[]) => [
        kit.instance('rev', v[0].id, 'X', 0, 60, 100, { reverse: true }),
      ]);
      const flat = kit.project((v: any[]) => [kit.take('t', v[0].id, 0, 60, 100, { reverse: true })], {});
      // Y plays the frames 259 down to 100 of the file over its own frames 0…159. A clip that
      // plays Y's frames 159 down to 100 shows the file's frames 100…159: forwards.
      const twice = kit.project(
        (v: any[]) => [kit.instance('rev', v[0].id, 'Y', 0, 60, 100, { reverse: true })],
        {
          Y: (t: any[]) => [kit.take('c', t[0].id, 0, 160, 100, { reverse: true })],
        },
      );
      const run = async (p: any, want: (f: number) => number) => {
        kit.fresh();
        let wrong = 0;
        let slowest = 0;
        let held = 0;
        for (let f = 0; f < 60; f++) {
          const t0 = performance.now();
          const px = (await lab.renderFrame(p, f)).pixels;
          slowest = Math.max(slowest, performance.now() - t0);
          held = Math.max(held, lab.sources.stats().frames);
          if (kit.unlike(px, want(f))) wrong++;
        }
        const stepped = { wrong, slowest, held, started: kit.decoders.started };
        // And as an export draws it.
        await new Promise((res) => setTimeout(res, 200));
        kit.decoders.started = 0;
        let exact = 0;
        const out = await kit.exported(p, settings, (px: Uint8Array, f: number) => {
          if (kit.unlike(px, want(f)) === 0) exact++;
        });
        return {
          stepped,
          export: { exact, frames: out.frames, warnings: out.warnings, started: kit.decoders.started },
        };
      };
      const inner = (p: any) => core.resolveFrame(p, 0).layers[0].layer.inner.layers[0].layer;
      return {
        once: await run(once, (f) => 159 - f),
        flat: await run(flat, (f) => 159 - f),
        twice: await run(twice, (f) => 100 + f),
        layers: [once, twice].map((p) => {
          const l = inner(p);
          return { key: l.key, reverse: l.clip.reverse, backwards: l.backwards };
        }),
      };
    }, EXPORT);
    expect(r.layers).toEqual([
      { key: 'rev/c', reverse: false, backwards: true },
      { key: 'rev/c', reverse: true, backwards: false },
    ]);
    // Backwards, frame for frame, from runs decoded behind the playhead as a reversed clip of
    // the file has them: not a seek for every frame, and never a stall.
    expect(r.once.stepped.wrong).toBe(0);
    expect(r.flat.stepped.wrong).toBe(0);
    expect(r.once.stepped.started).toBe(r.flat.stepped.started);
    expect(r.once.stepped.started).toBeLessThanOrEqual(8);
    expect(r.once.stepped.slowest).toBeLessThan(3000);
    expect(r.once.stepped.held).toBeLessThanOrEqual(48);
    expect(r.once.export).toMatchObject({ exact: 60, frames: 60, warnings: [] });
    expect(r.once.export.started).toBe(r.flat.export.started);
    // Reversed twice the file runs forwards, and is decoded forwards: one decoder that never
    // starts over. Read as a file that runs backwards it would be sent back for every frame.
    expect(r.twice.stepped).toMatchObject({ wrong: 0, started: 1 });
    expect(r.twice.export).toEqual({ exact: 60, frames: 60, warnings: [], started: 1 });
    expect(errors).toEqual([]);
  });

  test('a compound clip at another speed, or held on a frame, shows the frames of its video that fall on its own', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    const r = await page.evaluate(async (settings) => {
      const { kit, lab } = window as any;
      await kit.learn([100, 190]);
      const cases: Record<string, [object, (f: number) => number]> = {
        fast: [{ speed: 2 }, (f) => 100 + 2 * f],
        slow: [{ speed: 0.5 }, (f) => 100 + Math.floor(f / 2)],
        held: [{ freeze: true }, () => 100],
      };
      const out: Record<string, unknown> = {};
      for (const [name, [init, want]] of Object.entries(cases)) {
        const p = kit.project((v: any[]) => [kit.instance('show', v[0].id, 'X', 0, 40, 100, init)]);
        kit.fresh();
        let wrong = 0;
        for (let f = 0; f < 40; f++) if (kit.unlike((await lab.renderFrame(p, f)).pixels, want(f))) wrong++;
        const started = kit.decoders.started;
        await new Promise((res) => setTimeout(res, 200));
        kit.decoders.started = 0;
        let exact = 0;
        const file = await kit.exported(p, settings, (px: Uint8Array, f: number) => {
          if (kit.unlike(px, want(f)) === 0) exact++;
        });
        out[name] = {
          wrong,
          started,
          exact,
          frames: file.frames,
          warnings: file.warnings.length,
          exportStarted: kit.decoders.started,
        };
      }
      return out;
    }, EXPORT);
    // The file moves on in order whatever the speed: one decoder, started once.
    const right = { wrong: 0, started: 1, exact: 40, frames: 40, warnings: 0, exportStarted: 1 };
    expect(r.fast).toEqual(right);
    expect(r.slow).toEqual(right);
    expect(r.held).toEqual(right);
    expect(errors).toEqual([]);
  });
});

test.describe('compound clips: moving about a timeline that has one', () => {
  /** A clip of the file, then a compound clip that shows X from its frame 100 on, then another clip of the file. */
  const around = () => {
    const { kit } = window as any;
    return {
      p: kit.project((v: any[]) => [
        kit.take('pre', v[0].id, 0, 30, 500),
        kit.instance('mid', v[0].id, 'X', 30, 60, 100),
        kit.take('post', v[0].id, 90, 30, 600),
      ]),
      /** The frame of the file at frame `f` of the timeline. */
      want: (f: number) => (f < 30 ? 500 + f : f < 90 ? 70 + f : 510 + f),
    };
  };

  test('stepping and jumping into a compound clip and out of it again shows the right frame every time', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    await page.evaluate(`window.around = ${around}`);
    const r = await page.evaluate(async () => {
      const { kit, lab, around } = window as any;
      const { p, want } = around();
      await kit.learn([100, 160], [500, 530], [600, 630]);
      // In over the first cut and back, out over the second and back, then jumps to and fro.
      const steps = [26, 27, 28, 29, 30, 31, 32, 31, 30, 29, 28, 87, 88, 89, 90, 91, 90, 89, 88];
      const jumps = [5, 60, 10, 89, 119, 30, 0, 45, 95, 29];
      let wrong = 0;
      let peak = 0;
      const keys = new Set<string>();
      for (const f of [...steps, ...jumps]) {
        if (kit.unlike((await lab.renderFrame(p, f)).pixels, want(f))) wrong++;
        peak = Math.max(peak, lab.sources.stats().decoders);
        for (const key of lab.sources.cursors.keys()) keys.add(key);
      }
      return { wrong, peak, started: kit.decoders.started, keys: Array.from(keys).sort() };
    });
    expect(r.wrong).toBe(0);
    // The clip inside the compound clip has its decoder under the clip that shows it.
    expect(r.keys).toEqual(['mid/c', 'post', 'pre']);
    // The one in the picture and the few used last: three clips never make more.
    expect(r.peak).toBeLessThanOrEqual(3);
    // A seek for a jump to another part of the file, none for a step to the frame next door.
    expect(r.started).toBeLessThanOrEqual(16);
    expect(errors).toEqual([]);
  });

  test('a scrub that crosses a compound clip many times ends on the right frame, and at rest one decoder is left', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    await page.evaluate(`window.around = ${around}`);
    const r = await page.evaluate(async () => {
      const { kit, around } = window as any;
      const { p, want } = around();
      await kit.learn([100, 160], [500, 530], [600, 630]);
      const { player, close } = kit.player(p);
      const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
      await wait(300);
      const shows = (f: number) => kit.unlike(player.compositor.readPixels(), want(f)) === 0;
      let peak = 0;
      const rests: { frame: number; shown: boolean }[] = [];
      // To and fro over the whole timeline without waiting for a picture, then a rest: inside the
      // compound clip, before it, on its last frame, on the frame after it, on its first.
      for (const rest of [45, 10, 89, 90, 30]) {
        for (let i = 0; i <= 40; i++) {
          player.seek(Math.round(59.5 + 59.5 * Math.sin(i * 0.9 + rest)));
          await wait(25);
          peak = Math.max(peak, player.sources.stats().decoders);
        }
        player.seek(rest);
        rests.push({ frame: rest, shown: await kit.until(() => shows(rest), 15_000) });
      }
      // Left alone, the decoders of the clips the scrub passed are let go.
      const alone = await kit.until(() => player.sources.stats().decoders === 1, 20_000);
      const drawn = player.drawnFrames;
      await wait(1200);
      const out = {
        rests,
        peak,
        alone,
        still: shows(30),
        redrawn: player.drawnFrames - drawn,
        keys: Array.from(player.sources.cursors.keys()),
      };
      close();
      return out;
    });
    expect(r.rests.map((rest: { shown: boolean }) => rest.shown)).toEqual([true, true, true, true, true]);
    // The clip under the playhead and the three used before it, however often the scrub crossed.
    expect(r.peak).toBeLessThanOrEqual(4);
    expect(r.alone).toBe(true);
    expect(r.keys).toEqual(['mid/c']);
    expect(r.still).toBe(true);
    expect(r.redrawn).toBe(0);
    expect(errors).toEqual([]);
  });

  test('playing towards a compound clip starts the decoders of what is in it ahead of the cut', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      await kit.learn([100, 160], [500, 545]);
      /** Play from a clip of the file into a clip that shows X from its frame 100 on, and say what was seen. */
      const towards = async (init: object, want: (f: number) => number) => {
        const p = kit.project((v: any[]) => [
          kit.take('pre', v[0].id, 0, 45, 500),
          kit.instance('next', v[0].id, 'X', 45, 45, 100, init),
        ]);
        const { player, close } = kit.player(p);
        player.seek(0);
        const settled = await kit.until(() => kit.unlike(player.compositor.readPixels(), 500) === 0);
        kit.decoders.started = 0;
        // What the player asks to have started ahead, and which decoders there are before the cut.
        const asked = new Map<string, unknown>();
        const manager = lab.engine.SourceManager.prototype;
        const prewarm = manager.prewarm;
        manager.prewarm = function (upcoming: any[]) {
          for (const u of upcoming)
            asked.set(JSON.stringify({ ...u, sourceTime: Math.round(u.sourceTime * 30) }), u);
          return prewarm.call(this, upcoming);
        };
        const before: string[][] = [];
        const off = player.onFrame((frame: number) => {
          if (frame >= 20 && frame < 45)
            before.push(Array.from(player.sources.cursors.keys() as string[]).sort());
        });
        let right = 0;
        let looked = 0;
        player.play();
        const end = performance.now() + 20_000;
        while (performance.now() < end && player.getState().playing && player.getFrame() < 85) {
          await new Promise((res) => requestAnimationFrame(res));
          const px = player.compositor.readPixels();
          looked++;
          if (kit.which(px, 0, 160, 500, 545) >= 0 || kit.which(px, 0, 160, 100, 160) >= 0) right++;
        }
        player.pause();
        const playhead = player.getFrame();
        const rested = await kit.until(
          () => kit.unlike(player.compositor.readPixels(), want(playhead)) === 0,
        );
        off();
        manager.prewarm = prewarm;
        const out = {
          settled,
          asked: Array.from(asked.keys()).sort(),
          before,
          right,
          looked,
          playhead,
          rested,
          started: kit.decoders.started,
        };
        close();
        return out;
      };
      return {
        forwards: await towards({}, (f) => (f < 45 ? 500 + f : 55 + f)),
        // Played backwards, the clip begins on the last of its frames of X: frame 144.
        backwards: await towards({ reverse: true }, (f) => (f < 45 ? 500 + f : 189 - f)),
      };
    });
    const asked = (backwards: boolean, frame: number) => [
      JSON.stringify({ key: 'next/c', assetId: 'vid', backwards, sourceTime: frame }),
    ];
    expect(r.forwards.settled).toBe(true);
    // The player asks for the clip inside the compound clip, as that showing of it, at the frame
    // of the file it will begin on and in the direction it will run.
    expect(r.forwards.asked).toEqual(asked(false, 100));
    // Well before the cut both decoders are there: the one playing, and the one the clip inside
    // the compound clip will be drawn from, under the key it will be asked for by.
    expect(r.forwards.before.length).toBeGreaterThan(3);
    expect(r.forwards.before[r.forwards.before.length - 1]).toEqual(['next/c', 'pre']);
    // The picture is a frame of one of the two clips whenever it is looked at: the cut shows no gap.
    expect(r.forwards.right).toBe(r.forwards.looked);
    expect(r.forwards.playhead).toBeGreaterThanOrEqual(70);
    expect(r.forwards.rested).toBe(true);
    // One decoder was started while playing, the one ahead of the cut, and it was not started again there.
    expect(r.forwards.started).toBe(1);

    expect(r.backwards.settled).toBe(true);
    expect(r.backwards.asked).toEqual(asked(true, 144));
    expect(r.backwards.before[r.backwards.before.length - 1]).toEqual(['next/c', 'pre']);
    expect(r.backwards.playhead).toBeGreaterThanOrEqual(70);
    expect(r.backwards.rested).toBe(true);
  });
});

test.describe('compound clips: one that was cut in two where a clip inside it begins', () => {
  test('playing over the cut: the clip that begins there has its decoder started ahead, and the clip that plays through keeps its own', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      await kit.learn([100, 190], [500, 545]);
      // The sequence Z: on its lower track the file from frame 100 on for 45 frames and then from
      // frame 500 on, and above that, in the right half of the picture, the file from frame 100 on
      // for all 90 frames. Two clips show Z, one after the other, and meet where the lower track
      // has its cut.
      const p = kit.project(
        (v: any[]) => [
          kit.instance('one', v[0].id, 'Z', 0, 45, 0),
          kit.instance('two', v[0].id, 'Z', 45, 45, 45),
        ],
        {
          Z: (t: any[]) => [
            kit.take('za', t[0].id, 0, 45, 100),
            kit.take('zb', t[0].id, 45, 45, 500),
            kit.take('zt', t[1].id, 0, 90, 100, { cropL: 0.5 }),
          ],
        },
      );
      const { player, close } = kit.player(p);
      player.seek(0);
      const left = (px: Uint8Array) =>
        kit.which(px, 0, 78, 100, 145) >= 0 || kit.which(px, 0, 78, 500, 545) >= 0;
      const right = (px: Uint8Array) => kit.which(px, 82, 160, 100, 190) >= 0;
      const settled = await kit.until(() => {
        const px = player.compositor.readPixels();
        return kit.unlike(px, 100, 0, 78) === 0 && kit.unlike(px, 100, 82, 160) === 0;
      });
      kit.decoders.started = 0;
      const asked = new Set<string>();
      const manager = lab.engine.SourceManager.prototype;
      const prewarm = manager.prewarm;
      manager.prewarm = function (upcoming: any[]) {
        for (const u of upcoming)
          asked.add(JSON.stringify({ ...u, sourceTime: Math.round(u.sourceTime * 30) }));
        return prewarm.call(this, upcoming);
      };
      const before: string[][] = [];
      const after: string[][] = [];
      const off = player.onFrame((frame: number) => {
        const keys = Array.from(player.sources.cursors.keys() as string[]).sort();
        if (frame >= 30 && frame < 45) before.push(keys);
        if (frame >= 50 && frame < 70) after.push(keys);
      });
      let looked = 0;
      let whole = 0;
      player.play();
      const end = performance.now() + 20_000;
      while (performance.now() < end && player.getState().playing && player.getFrame() < 80) {
        await new Promise((res) => requestAnimationFrame(res));
        const px = player.compositor.readPixels();
        looked++;
        if (left(px) && right(px)) whole++;
      }
      player.pause();
      const playhead = player.getFrame();
      off();
      manager.prewarm = prewarm;
      const out = {
        settled,
        asked: Array.from(asked).sort(),
        before,
        after,
        looked,
        whole,
        playhead,
        started: kit.decoders.started,
      };
      close();
      return out;
    });
    expect(r.settled).toBe(true);
    // Asked for ahead: the clip that begins at the cut, as the second piece will show it. Not the
    // clip above it, which the first piece is playing and the second takes over as it is.
    expect(r.asked).toEqual([
      JSON.stringify({ key: 'two/zb', assetId: 'vid', backwards: false, sourceTime: 500 }),
    ]);
    expect(r.before.length).toBeGreaterThan(3);
    expect(r.before[r.before.length - 1]).toEqual(['one/za', 'one/zt', 'two/zb']);
    // Past the cut: the two clips in the picture, each on one decoder, under the second piece.
    expect(r.after.length).toBeGreaterThan(3);
    expect(r.after[r.after.length - 1]).toEqual(['two/zb', 'two/zt']);
    // Both halves show a frame of their clip whenever the picture is looked at: no gap at the cut.
    expect(r.whole).toBe(r.looked);
    expect(r.playhead).toBeGreaterThanOrEqual(70);
    // One decoder was started while playing: the one ahead of the cut. The clip that plays through
    // the cut never starts over.
    expect(r.started).toBe(1);
  });
});

test.describe('compound clips: one played backwards over a cut inside it', () => {
  test('the clip before the cut has its decoder started ahead, at its last frame and running backwards', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      await kit.learn([100, 145], [500, 545]);
      // The sequence Z: the file from frame 100 on for 45 frames and then from frame 500 on. One
      // clip plays it backwards: the file's frames 544 down to 500, then 144 down to 100.
      const p = kit.project((v: any[]) => [kit.instance('back', v[0].id, 'Z', 0, 90, 0, { reverse: true })], {
        Z: (t: any[]) => [kit.take('za', t[0].id, 0, 45, 100), kit.take('zb', t[0].id, 45, 45, 500)],
      });
      const { player, close } = kit.player(p);
      player.seek(0);
      const settled = await kit.until(() => kit.unlike(player.compositor.readPixels(), 544, 0, 160) === 0);
      const asked = new Set<string>();
      const manager = lab.engine.SourceManager.prototype;
      const prewarm = manager.prewarm;
      manager.prewarm = function (upcoming: any[]) {
        for (const u of upcoming)
          asked.add(JSON.stringify({ ...u, sourceTime: Math.round(u.sourceTime * 30) }));
        return prewarm.call(this, upcoming);
      };
      const before: string[][] = [];
      const off = player.onFrame((frame: number) => {
        if (frame >= 30 && frame < 45)
          before.push(Array.from(player.sources.cursors.keys() as string[]).sort());
      });
      // What the picture shows each time it is looked at around the cut: a frame of the file, or -1.
      const seen: number[] = [];
      player.play();
      const end = performance.now() + 20_000;
      while (performance.now() < end && player.getState().playing && player.getFrame() < 70) {
        await new Promise((res) => requestAnimationFrame(res));
        const frame = player.getFrame();
        if (frame < 40 || frame >= 52) continue;
        const px = player.compositor.readPixels();
        seen.push(Math.max(kit.which(px, 0, 160, 500, 545), kit.which(px, 0, 160, 100, 145)));
      }
      player.pause();
      const playhead = player.getFrame();
      off();
      manager.prewarm = prewarm;
      const out = { settled, asked: Array.from(asked).sort(), before, seen, playhead };
      close();
      return out;
    });
    expect(r.settled).toBe(true);
    expect(r.asked).toEqual([
      JSON.stringify({ key: 'back/za', assetId: 'vid', backwards: true, sourceTime: 144 }),
    ]);
    expect(r.before.length).toBeGreaterThan(3);
    expect(r.before[r.before.length - 1]).toEqual(['back/za', 'back/zb']);
    // Around the cut the picture is a frame of one clip or the other every time it is looked at,
    // never empty, and it gets from the one to the other.
    expect(r.seen.length).toBeGreaterThan(5);
    expect(r.seen.filter((f) => f < 0)).toEqual([]);
    expect(r.seen[0]).toBeGreaterThanOrEqual(500);
    expect(r.seen[r.seen.length - 1]).toBeLessThan(145);
    expect(r.playhead).toBeGreaterThanOrEqual(60);
  });
});

test.describe('compound clips: files that are only inside one, and files that are not there', () => {
  test('a file used only inside a compound clip is exported, and the pre-flight looks for it there', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    const r = await page.evaluate(async (settings) => {
      const { kit, lab } = window as any;
      const { core, engine } = lab;
      await kit.learn([200, 240]);
      // The same pictures under two more names: one used only inside the compound clip that the
      // timeline shows, one only in a compound clip that is in the library and shown nowhere.
      const only = await lab.addFile('only', '/fixtures/testsrc-long.mp4', 'holiday.mp4');
      const spare = { ...only, id: 'spare', name: 'spare.mp4' };
      const p = kit.project(
        (v: any[]) => [kit.instance('show', v[0].id, 'Z', 20, 40, 200)],
        {
          Z: (t: any[]) => [kit.take('z', t[0].id, 0, 780, 0, { assetId: 'only' })],
          Library: (t: any[]) => [kit.take('s', t[0].id, 0, 100, 0, { assetId: 'spare' })],
        },
        [only, spare],
      );
      const used = (q: any) => Object.values(q.clips).some((c: any) => c.assetId === 'only');
      const brief = (list: any[]) =>
        list.map((w) => `${w.clipId} ${w.part}:${w.reason}@${w.frame}:${w.assetId}`).sort();
      const run = async (q: any) => {
        kit.fresh();
        let exact = 0;
        let empty = 0;
        const out = await kit.exported(q, settings, (px: Uint8Array, f: number) => {
          // Nothing is on the timeline yet: black, give or take the grain an output is given.
          if (f < 20) empty += px.every((v, i) => i % 4 === 3 || v <= 1) ? 1 : 0;
          else if (kit.unlike(px, 200 + (f - 20)) === 0) exact++;
        });
        return { exact, empty, frames: out.frames, warnings: brief(out.warnings), messages: out.warnings };
      };
      const there = {
        usedOnMain: used(p),
        usedInZ: used(core.viewOf(p, 'Z')),
        preflight: brief(await engine.checkExportMedia(p, lab.resolver, settings)),
        export: await run(p),
        // Handed the compound clip opened, an export is still of the main timeline.
        fromInside: await run(core.viewOf(p, 'Z')),
        preflightInside: brief(await engine.checkExportMedia(core.viewOf(p, 'Z'), lab.resolver, settings)),
      };
      lab.files.delete('only');
      const gone = {
        preflight: brief(await engine.checkExportMedia(p, lab.resolver, settings)),
        preflightInside: brief(await engine.checkExportMedia(core.viewOf(p, 'Z'), lab.resolver, settings)),
        cut: brief(
          await engine.checkExportMedia(p, lab.resolver, { ...settings, range: { in: 0, out: 20 } }),
        ),
        late: brief(
          await engine.checkExportMedia(p, lab.resolver, { ...settings, range: { in: 35, out: 50 } }),
        ),
        export: await run(p),
      };
      return {
        there,
        gone: {
          ...gone,
          export: { ...gone.export, messages: gone.export.messages.map((w: any) => w.message) },
          onMain: gone.export.messages.every((w: any) => !!p.clips[w.clipId]),
        },
      };
    }, EXPORT);
    expect(r.there.usedOnMain).toBe(false);
    expect(r.there.usedInZ).toBe(true);
    // Twenty frames of nothing, then the forty the compound clip shows of the file.
    const whole = { exact: 40, empty: 20, frames: 60, warnings: [], messages: [] };
    expect(r.there.preflight).toEqual([]);
    expect(r.there.preflightInside).toEqual([]);
    expect(r.there.export).toEqual(whole);
    expect(r.there.fromInside).toEqual(whole);
    // With the file gone, the pre-flight names it under the clip of the main timeline that shows
    // it, where it comes into the picture, as the export then does. The file that only a compound
    // clip in the library uses was never on this device, and nobody asks about it.
    const missing = ['show video:missing@20:only'];
    expect(r.gone.preflight).toEqual(missing);
    expect(r.gone.preflightInside).toEqual(missing);
    expect(r.gone.late).toEqual(['show video:missing@35:only']);
    expect(r.gone.cut).toEqual([]);
    expect(r.gone.export.warnings).toEqual(missing);
    expect(r.gone.export.messages).toEqual([
      '“holiday.mp4” is not on this device or the server, so it is missing from the export.',
    ]);
    expect(r.gone.onMain).toBe(true);
    expect(r.gone.export).toMatchObject({ frames: 60, empty: 20, exact: 0 });
    expect(errors).toEqual([]);
  });

  test('a file missing inside a compound clip is told of under the clip of the timeline shown, and the rest is drawn', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      await kit.learn([100, 160]);
      const gone = { ...kit.vid, id: 'gone', name: 'gone.mp4' };
      // X: the file in the left half, a clip of a file that is not there in the right half. W shows
      // X, and the main timeline shows W: the missing clip is two compound clips down.
      const p = kit.project(
        (v: any[]) => [kit.instance('outer', v[0].id, 'W', 0, 60, 0)],
        {
          X: (t: any[]) => [
            kit.take('here', t[0].id, 0, 200, 100, { cropR: 0.5 }),
            kit.take('lost', t[1].id, 0, 200, 300, { assetId: 'gone', cropL: 0.5 }),
          ],
          W: (t: any[]) => [kit.instance('inner', t[0].id, 'X', 0, 200, 0)],
        },
        [gone],
      );
      const look = async (view: any, frame: number) => {
        kit.fresh();
        const desc = core.resolveFrame(view, frame);
        const t0 = performance.now();
        const problems = await lab.sources.prepare(view, desc, true);
        const ms = performance.now() - t0;
        const stats = lab.compositor.render(view, desc, lab.sources, { skipPresent: true });
        const px = lab.compositor.readPixels();
        return {
          problems,
          ms,
          missing: stats.missing,
          left: kit.unlike(px, 100 + frame, 0, 78),
          // Nothing is drawn where the missing clip would be: the background shows.
          right: [px[(45 * 160 + 120) * 4], px[(45 * 160 + 120) * 4 + 1], px[(45 * 160 + 120) * 4 + 2]],
          known: problems.every((q: any) => !!view.clips[q.clipId]),
        };
      };
      return {
        main: await look(p, 7),
        W: await look(core.viewOf(p, 'W'), 7),
        X: await look(core.viewOf(p, 'X'), 7),
      };
    });
    const problem = { assetId: 'gone', part: 'video', reason: 'missing' };
    expect(r.main.problems).toEqual([{ clipId: 'outer', key: 'outer/inner/lost', ...problem }]);
    expect(r.W.problems).toEqual([{ clipId: 'inner', key: 'inner/lost', ...problem }]);
    expect(r.X.problems).toEqual([{ clipId: 'lost', key: 'lost', ...problem }]);
    for (const seen of [r.main, r.W, r.X]) {
      // The clip named is on the timeline that was drawn, whichever that is.
      expect(seen.known).toBe(true);
      expect(seen.missing).toBe(1);
      expect(seen.left).toBe(0);
      expect(seen.right).toEqual([0, 0, 0]);
      // Missing media is reported, not waited for.
      expect(seen.ms).toBeLessThan(3000);
    }
  });
});

test.describe('compound clips: loops, and the timeline of a compound clip on its own', () => {
  test('a document in which compound clips show themselves and each other plays and exports what can be drawn', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    const r = await page.evaluate(async (settings) => {
      const { kit, lab } = window as any;
      const { engine } = lab;
      await kit.learn([100, 160], [400, 460]);
      // X holds the file, a clip that shows X itself, and a clip that shows Y. Y holds the file
      // again, in the right half, and a clip that shows X: a ring. What can be drawn is X's own
      // clip with Y's over its right half.
      const p = kit.project((v: any[]) => [kit.instance('show', v[0].id, 'X', 0, 60, 0)], {
        X: (t: any[]) => [
          kit.take('c', t[0].id, 0, 200, 100),
          kit.instance('self', t[1].id, 'X', 0, 200, 0),
          kit.instance('toY', t[2].id, 'Y', 0, 200, 0),
        ],
        Y: (t: any[]) => [
          kit.take('d', t[0].id, 0, 200, 400, { cropL: 0.5 }),
          kit.instance('back', t[1].id, 'X', 0, 200, 0),
        ],
      });
      const right = (px: Uint8Array, f: number) =>
        kit.unlike(px, 100 + f, 0, 78) === 0 && kit.unlike(px, 400 + f, 82, 160) === 0;

      const preflight = await engine.checkExportMedia(p, lab.resolver, settings);
      kit.fresh();
      let stepped = 0;
      for (let f = 0; f < 60; f += 7) if (right((await lab.renderFrame(p, f)).pixels, f)) stepped++;
      const keys = Array.from(lab.sources.cursors.keys()).sort();

      kit.fresh();
      await new Promise((res) => setTimeout(res, 200));
      kit.decoders.started = 0;
      let exact = 0;
      const out = await kit.exported(p, settings, (px: Uint8Array, f: number) => {
        if (right(px, f)) exact++;
      });
      const file = { exact, frames: out.frames, warnings: out.warnings, started: kit.decoders.started };

      const { player, close } = kit.player(p);
      player.seek(0);
      const settled = await kit.until(() => right(player.compositor.readPixels(), 0));
      kit.decoders.started = 0;
      const seen: [number, number][] = [];
      player.play();
      const end = performance.now() + 20_000;
      while (performance.now() < end && player.getState().playing && player.getFrame() < 56) {
        await new Promise((res) => requestAnimationFrame(res));
        const px = player.compositor.readPixels();
        seen.push([kit.which(px, 0, 78, 100, 160) - 100, kit.which(px, 82, 160, 400, 460) - 400]);
      }
      player.pause();
      const played = { settled, seen, started: kit.decoders.started, frame: player.getFrame() };
      close();
      return { preflight, stepped, keys, file, played };
    }, EXPORT);
    // The clip on the timeline is named, once for all that is left out below it.
    const told = expect.objectContaining({ clipId: 'show', part: 'compound', reason: 'loop', frame: 0 });
    expect(r.preflight).toEqual([told]);
    expect(r.stepped).toBe(9);
    expect(r.keys).toEqual(['show/c', 'show/toY/d']);
    expect(r.file).toEqual({ exact: 60, frames: 60, warnings: [told], started: 2 });
    expect(r.played.settled).toBe(true);
    const seen: [number, number][] = r.played.seen;
    expect(seen.length).toBeGreaterThan(20);
    expect(seen.filter(([l, rt]) => l >= 0 && rt >= 0).length).toBe(seen.length);
    expect(seen.filter(([l, rt]) => l === rt).length).toBeGreaterThanOrEqual(seen.length * 0.9);
    expect(Math.max(...seen.map(([l]) => l))).toBeGreaterThanOrEqual(45);
    expect(r.played.started).toBe(0);
    expect(errors).toEqual([]);
  });

  test('the timeline of an opened compound clip plays to its own end, with what is inside its compound clips', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      await kit.learn([100, 140], [400, 440], [600, 680]);
      // X is eighty frames: two pieces of the file from different places, one after the other, and
      // above them a clip that shows Y, in the right half. The main timeline shows thirty frames of X.
      const p = kit.project((v: any[]) => [kit.instance('show', v[0].id, 'X', 0, 30, 10)], {
        X: (t: any[]) => [
          kit.take('a', t[0].id, 0, 40, 100),
          kit.take('b', t[0].id, 40, 40, 400),
          kit.instance('inY', t[1].id, 'Y', 0, 80, 0, { cropL: 0.5 }),
        ],
        Y: (t: any[]) => [kit.take('e', t[0].id, 0, 200, 600)],
      });
      const open = core.viewOf(p, 'X');
      const left = (f: number) => (f < 40 ? 100 + f : 360 + f);
      const right = (px: Uint8Array, f: number) =>
        kit.unlike(px, left(f), 0, 78) === 0 && kit.unlike(px, 600 + f, 82, 160) === 0;
      /** The frame of X that both halves of `px` show; -1 when they are not one frame of it. */
      const frameOf = (px: Uint8Array) => {
        const k = kit.which(px, 82, 160, 600, 680) - 600;
        return k >= 0 && kit.unlike(px, left(k), 0, 78) === 0 ? k : -1;
      };

      const { player, close } = kit.player(open);
      // The playhead can stand ten minutes past the end, which is that of the compound clip's own
      // timeline and not the main one's.
      player.seek(100_000);
      const end = player.getFrame();
      player.seek(0);
      const settled = await kit.until(() => right(player.compositor.readPixels(), 0));
      kit.decoders.started = 0;
      const seen: number[] = [];
      const keys = new Set<string>();
      player.play();
      const stop = performance.now() + 25_000;
      while (performance.now() < stop && player.getState().playing) {
        await new Promise((res) => requestAnimationFrame(res));
        seen.push(frameOf(player.compositor.readPixels()));
        for (const key of player.sources.cursors.keys()) keys.add(key);
      }
      const out = {
        seq: player.getProject().seq,
        end,
        settled,
        seen,
        stoppedAt: player.getFrame(),
        playing: player.getState().playing,
        started: kit.decoders.started,
        keys: Array.from(keys).sort(),
      };
      close();
      return out;
    });
    expect(r.seq).toBe('X');
    expect(r.end).toBe(80 + 600 * 30);
    expect(r.settled).toBe(true);
    // It played through to the end of the compound clip's eighty frames and stopped there.
    expect(r.playing).toBe(false);
    expect(r.stoppedAt).toBe(80);
    const seen: number[] = r.seen;
    // Whenever the picture was looked at it was one frame of X, both halves of it, never an earlier one.
    const whole = seen.filter((f) => f >= 0);
    expect(whole.length).toBeGreaterThanOrEqual(seen.length * 0.9);
    for (let i = 1; i < whole.length; i++) expect(whole[i]).toBeGreaterThanOrEqual(whole[i - 1]);
    expect(Math.max(...whole)).toBeGreaterThanOrEqual(70);
    expect(new Set(whole).size).toBeGreaterThan(20);
    // Its own clips have their decoders under their own ids here, and the clip inside the
    // compound clip it holds under that clip's. One start while playing: the second piece, ahead
    // of the cut.
    expect(r.keys).toEqual(['a', 'b', 'inY/e']);
    expect(r.started).toBe(1);
    expect(errors).toEqual([]);
  });
});

test.describe('compound clips: what the player gets ready ahead', () => {
  test('the shaders of the effects and transitions on clips inside compound clips are compiled before they are needed', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      // Nothing is in the picture until frame 300, where a clip that shows X begins. The clip in X
      // has an effect and a transition; the clip in `Library`, which nothing shows, has another
      // effect; the clip on the main timeline a third.
      const p = kit.project(
        (v: any[]) => [
          kit.instance('later', v[0].id, 'X', 300, 60, 0),
          kit.take('plain', v[1].id, 300, 60, 0, { effects: [core.makeEffect('brightnessContrast')] }),
        ],
        {
          X: (t: any[]) => [
            kit.take('c', t[0].id, 0, 200, 0, {
              effects: [core.makeEffect('vibrance')],
              transIn: core.makeTransition('crossDissolve', 10),
            }),
          ],
          Library: (t: any[]) => [
            kit.take('s', t[0].id, 0, 100, 0, { effects: [core.makeEffect('exposure')] }),
          ],
        },
      );
      const programs = (player: any) => {
        const glx = player.compositor.glx;
        return {
          vibrance: glx.settled('fx:vibrance:0'),
          dissolve: glx.settled('tr:crossDissolve'),
          exposure: glx.settled('fx:exposure:0'),
          brightness: glx.settled('fx:brightnessContrast:0'),
          hue: glx.settled('fx:hueSaturation:0'),
        };
      };
      const used = (player: any) => {
        const has = programs(player);
        return has.vibrance && has.dissolve && has.exposure && has.brightness;
      };

      const main = kit.player(p);
      const atFirst = programs(main.player);
      const warmed = await kit.until(() => used(main.player), 8000);
      // Long enough for the player to have found that nothing is left to compile, and stopped looking.
      await new Promise((res) => setTimeout(res, 400));
      const then = programs(main.player);
      // An effect is put on the clip inside X. The timeline the player shows is the one it was.
      const edited = core.applyEdits(p, [
        { op: 'updateClip', id: 'c', patch: { effects: [core.makeEffect('hueSaturation')] } },
      ]);
      const sameTimeline = edited.clips === p.clips && edited.seq === p.seq;
      main.player.setProject(edited);
      const afterEdit = await kit.until(() => programs(main.player).hue, 8000);
      const drawn = main.player.compositor.gl.getError();
      main.close();

      // The player of the opened compound clip does the same for the rest of the document.
      const open = kit.player(core.viewOf(p, 'X'));
      const openWarmed = await kit.until(() => used(open.player), 8000);
      const openThen = programs(open.player);
      open.close();
      return { atFirst, warmed, then, sameTimeline, afterEdit, drawn, openWarmed, openThen };
    });
    const none = { vibrance: false, dissolve: false, exposure: false, brightness: false, hue: false };
    // Nothing that uses a shader is drawn at the playhead, so nothing was compiled by drawing.
    expect(r.atFirst).toEqual(none);
    expect(r.warmed).toBe(true);
    // Those that some clip of the document uses, and no other.
    const used = { vibrance: true, dissolve: true, exposure: true, brightness: true, hue: false };
    expect(r.then).toEqual(used);
    expect(r.sameTimeline).toBe(true);
    expect(r.afterEdit).toBe(true);
    expect(r.drawn).toBe(0);
    expect(r.openWarmed).toBe(true);
    expect(r.openThen).toEqual(used);
    expect(errors).toEqual([]);
  });
});
