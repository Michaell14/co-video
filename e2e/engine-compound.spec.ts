import { expect, test, type Page } from '@playwright/test';
import { openLab, trackErrors } from './helpers';

/**
 * Compound clips in the picture: a clip that shows a sequence is drawn by drawing that sequence's
 * frame and using it as the clip's picture. Everything runs on the engine lab page, on projects put
 * together as plain snapshots, with generators and still images only (video inside a compound clip
 * has a suite of its own).
 *
 * The measure throughout is the frame read back as 8-bit pixels, compared with the frame of a
 * project that says the same thing without a compound clip. Where the two are worked out by the
 * same arithmetic the difference is nothing at all, and the tests say so. Where they are not, the
 * test says what differs in the working and how far apart the frames can then be.
 */

interface Diff {
  /** The largest difference of any channel of any pixel, in 8-bit steps. */
  max: number;
  /** How many pixels differ at all. */
  pixels: number;
}

const NOTHING: Diff = { max: 0, pixels: 0 };

/**
 * Open the lab at `width` × `height` and give the page `window.kit`: what the tests below build
 * their projects and compare their frames with.
 */
async function openKit(page: Page, width = 320, height = 180): Promise<void> {
  await openLab(page);
  await page.evaluate(
    async ([W, H]) => {
      const { lab } = window as any;
      const { core } = lab;
      lab.init(W, H);

      /** A still made on a canvas, as a file of the lab. */
      const still = async (
        id: string,
        w: number,
        h: number,
        paint: (g: CanvasRenderingContext2D) => void,
      ) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        paint(c.getContext('2d')!);
        const blob: Blob = await new Promise((res) => c.toBlob((b) => res(b!), 'image/png'));
        return lab.addFile(id, URL.createObjectURL(blob), `${id}.png`);
      };

      /** Four fields of colour with a hole and a half-transparent band through them. */
      const picture = () =>
        still('pic', 200, 120, (g) => {
          const fields = ['#d03030', '#30b040', '#3050d0', '#d0c030'];
          fields.forEach((fill, i) => {
            g.fillStyle = fill;
            g.fillRect((i % 2) * 100, Math.floor(i / 2) * 60, 100, 60);
          });
          g.clearRect(80, 45, 40, 30);
          g.fillStyle = 'rgba(255, 255, 255, 0.5)';
          g.fillRect(0, 100, 200, 12);
        });

      /** A still as large as the frame, with no two parts of it alike: a gradient under bars. */
      const backdrop = () =>
        still('backdrop', W, H, (g) => {
          const grad = g.createLinearGradient(0, 0, W, H);
          grad.addColorStop(0, '#102040');
          grad.addColorStop(0.5, '#c06020');
          grad.addColorStop(1, '#e0e0a0');
          g.fillStyle = grad;
          g.fillRect(0, 0, W, H);
          g.fillStyle = '#20a0c0';
          for (let x = 8; x < W; x += 40) g.fillRect(x, 20, 12, H - 40);
        });

      const key = (pairs: [number, number][]) => pairs.map(([t, v]) => ({ t, v, e: 'linear' }));
      const edit = {
        sequence: (id: string) => ({ op: 'addSequence', sequence: { id, name: id, createdAt: 0 } }),
        track: (track: unknown) => ({ op: 'addTrack', track }),
        asset: (asset: unknown) => ({ op: 'addAsset', asset }),
        clip: (clip: unknown) => ({ op: 'addClip', clip }),
        patch: (id: string, patch: unknown) => ({ op: 'updateClip', id, patch }),
      };

      const empty = (settings = {}) => core.emptyProject({ width: W, height: H, ...settings });
      const track = (order: number, seq = 'main') => core.makeTrack('video', order, undefined, seq);
      /** A solid that fills the frame for the 40 frames every timeline here has. */
      const solid = (trackId: string, fill: string, init = {}) =>
        core.makeClip('solid', trackId, {
          start: 0,
          duration: 40,
          shape: { ...core.DEFAULT_SHAPE, fill },
          ...init,
        });

      /** The picture of a compound clip: a clip on `trackId` that shows `seq` from its frame `from` on. */
      const instance = (
        p: any,
        trackId: string,
        seq: string,
        start: number,
        duration: number,
        from: number,
        init = {},
      ) =>
        core.makeClip('video', trackId, {
          seqId: seq,
          assetId: null,
          start,
          duration,
          sourceIn: core.framesToSeconds(from, p.settings),
          ...init,
        });

      /**
       * A timeline of 40 frames with one of everything, bottom to top: a solid that fills the frame
       * (unless `floor` is false), a still that is scaled, turned, see-through and sliding, a shape
       * that fades, and a title.
       */
      const scene = async (settings = {}, floor = true) => {
        const asset = await picture();
        const tracks = [0, 1, 2, 3].map((i) => track(i));
        const clips = [
          solid(tracks[0].id, '#203860', { id: 'floor' }),
          core.makeClip('image', tracks[1].id, {
            id: 'pic',
            assetId: 'pic',
            start: 0,
            duration: 40,
            scaleX: 0.7,
            scaleY: 0.7,
            rotation: 12,
            y: -0.1,
            opacity: 0.8,
            keyframes: {
              x: key([
                [0, -0.2],
                [39, 0.2],
              ]),
            },
          }),
          core.makeClip('shape', tracks[2].id, {
            id: 'shape',
            start: 5,
            duration: 30,
            x: 0.2,
            y: 0.15,
            shape: { ...core.DEFAULT_SHAPE, kind: 'ellipse', fill: '#e04030' },
            keyframes: {
              opacity: key([
                [0, 1],
                [29, 0.3],
              ]),
            },
          }),
          core.makeClip('text', tracks[3].id, {
            id: 'title',
            start: 0,
            duration: 40,
            fit: 'none',
            y: 0.3,
            text: { ...core.DEFAULT_TEXT, content: 'Compound', size: 0.16 },
          }),
        ];
        const p = core.applyEdits(empty(settings), [
          ...tracks.map(edit.track),
          edit.asset(asset),
          ...clips.filter((c: any) => floor || c.id !== 'floor').map(edit.clip),
        ]);
        return { p, tracks };
      };

      /**
       * `p` with the clips `ids` made into a compound clip the way the operation writes it: a new
       * sequence `seq` with a track for every track that held one of them, the clips moved onto
       * those tracks and not changed otherwise, and on the lowest of the tracks they left one clip,
       * `seq`-clip, that shows the sequence over the frames they covered.
       */
      const group = (p: any, ids: string[], seq = 'X', init = {}) => {
        const clips = ids.map((id) => p.clips[id]);
        const from = Math.min(...clips.map((c: any) => c.start));
        const to = Math.max(...clips.map((c: any) => c.start + c.duration));
        const edits: unknown[] = [edit.sequence(seq)];
        const inner = new Map<string, any>();
        for (const c of clips) {
          let t = inner.get(c.trackId);
          if (!t) {
            const outer = p.tracks[c.trackId];
            t = { ...core.makeTrack('video', outer.order, outer.name, seq), hidden: outer.hidden };
            inner.set(c.trackId, t);
            edits.push(edit.track(t));
          }
          edits.push(edit.patch(c.id, { trackId: t.id }));
        }
        const lowest = [...inner.keys()].map((id) => p.tracks[id]).sort((a, b) => a.order - b.order)[0];
        edits.push(
          edit.clip(instance(p, lowest.id, seq, from, to - from, from, { id: `${seq}-clip`, ...init })),
        );
        return core.applyEdits(p, edits);
      };

      /**
       * Frame `frame` of `p`, with everything it shows loaded: what is inside its compound clips
       * is got ready in the same go as the clips of the timeline itself.
       */
      const ready = async (p: any, frame: number) => {
        const c = lab.compositor;
        const desc = core.resolveFrame(p, frame);
        await lab.sources.prepare(p, desc, true, c.width, c.height);
        return desc;
      };

      /** Draw frame `frame` of `p` exactly and read it back. */
      const render = async (p: any, frame: number, opts = {}) => {
        const c = lab.compositor;
        const desc = await ready(p, frame);
        const stats = c.render(p, desc, lab.sources, { skipPresent: true, ...opts });
        return { stats, pixels: c.readPixels() as Uint8Array };
      };

      /** How far apart two frames are, over all their pixels or those `only` picks. */
      const diff = (a: Uint8Array, b: Uint8Array, only?: (pixel: number) => boolean) => {
        let max = 0;
        let pixels = 0;
        for (let i = 0; i < a.length; i += 4) {
          if (only && !only(i / 4)) continue;
          const d = Math.max(
            Math.abs(a[i] - b[i]),
            Math.abs(a[i + 1] - b[i + 1]),
            Math.abs(a[i + 2] - b[i + 2]),
            Math.abs(a[i + 3] - b[i + 3]),
          );
          if (d) pixels++;
          if (d > max) max = d;
        }
        return { max, pixels };
      };

      /** How many pixels of a frame are not the colour `rgb`: a frame with a picture in it has many. */
      const unlike = (px: Uint8Array, rgb: number[]) => {
        let n = 0;
        for (let i = 0; i < px.length; i += 4)
          if (px[i] !== rgb[0] || px[i + 1] !== rgb[1] || px[i + 2] !== rgb[2]) n++;
        return n;
      };

      /** The colour of the pixel at `x`, `y`. */
      const at = (px: Uint8Array, x: number, y: number) =>
        Array.from(px.subarray((y * W + x) * 4, (y * W + x) * 4 + 3));

      /**
       * For every pixel, how much of it the sequence `seq` of `p` covers at `frame`: 'all', 'none'
       * or 'part'. Found by drawing the sequence on its own over black and over white: where the
       * two frames agree nothing shows through, where they are black and white everything does.
       */
      const cover = async (p: any, seq: string, frame: number) => {
        const view = core.viewOf(p, seq);
        const over = async (background: string) =>
          (await render({ ...view, settings: { ...view.settings, background } }, frame)).pixels;
        const [black, white] = [await over('#000000'), await over('#ffffff')];
        const out: ('all' | 'none' | 'part')[] = [];
        for (let i = 0; i < black.length; i += 4) {
          const same =
            black[i] === white[i] && black[i + 1] === white[i + 1] && black[i + 2] === white[i + 2];
          const clear =
            black[i] + black[i + 1] + black[i + 2] === 0 && white[i] + white[i + 1] + white[i + 2] === 765;
          out.push(same ? 'all' : clear ? 'none' : 'part');
        }
        return out;
      };

      /**
       * Compound clips one inside the other, `depth` of them, and the same picture without any.
       * A solid fills the frame at the very bottom and a see-through shape lies on every level
       * above it: `nested` has the solid and a shape in the innermost sequence and one more shape
       * in each sequence around it, out to the main timeline; `flat` has them all on the main
       * timeline in that order. `drawn` leaves out what lies deeper than `reach` levels.
       */
      const tower = (depth: number, reach = depth) => {
        const fills = ['#e04030', '#30c050', '#4060e0', '#e0c040', '#c040c0', '#40c0c0'];
        const badge = (trackId: string, level: number) =>
          core.makeClip('shape', trackId, {
            id: `badge${level}`,
            start: 0,
            duration: 40,
            x: -0.3 + level * 0.12,
            y: -0.2 + level * 0.08,
            opacity: 0.75,
            shape: { ...core.DEFAULT_SHAPE, kind: level % 2 ? 'ellipse' : 'rect', fill: fills[level] },
          });
        // Level 0 is the main timeline, level `depth` the innermost sequence.
        const edits: unknown[] = [];
        for (let level = 0; level <= depth; level++) {
          const seq = level === 0 ? 'main' : `X${level}`;
          if (level > 0) edits.push(edit.sequence(seq));
          const [lower, upper] = [track(0, seq), track(1, seq)];
          edits.push(edit.track(lower), edit.track(upper));
          if (level < depth) {
            const shows = instance(empty(), lower.id, `X${level + 1}`, 0, 40, 0, { id: `i${level + 1}` });
            edits.push(edit.clip(shows));
          } else edits.push(edit.clip(solid(lower.id, '#203860', { id: 'floor' })));
          edits.push(edit.clip(badge(upper.id, level)));
        }
        const all = (upTo: number) => {
          const tracks = Array.from({ length: depth + 2 }, (_, i) => track(i));
          const clips = upTo === depth ? [solid(tracks[0].id, '#203860', { id: 'floor' })] : [];
          for (let level = upTo; level >= 0; level--) clips.push(badge(tracks[depth + 1 - level].id, level));
          return core.applyEdits(empty(), [...tracks.map(edit.track), ...clips.map(edit.clip)]);
        };
        return { nested: core.applyEdits(empty(), edits), flat: all(depth), drawn: all(reach) };
      };

      /**
       * What drawing frame `frame` of `p` takes, once it has been drawn before: render targets
       * taken from the pool, clears and draw calls, and the passes and layers the compositor counts.
       */
      const cost = async (p: any, frame: number) => {
        const c = lab.compositor;
        for (let i = 0; i < 3; i++) await render(p, frame);
        const desc = await ready(p, frame);
        const counts = { targets: 0, clears: 0, draws: 0 };
        const { gl, glx } = c;
        const watch = (on: any, name: string, as: keyof typeof counts) => {
          const real = on[name];
          on[name] = function (this: unknown, ...args: unknown[]) {
            counts[as]++;
            return real.apply(this, args);
          };
          return () => delete on[name];
        };
        const undo = [
          watch(glx, 'acquire', 'targets'),
          watch(gl, 'clear', 'clears'),
          watch(gl, 'drawArrays', 'draws'),
        ];
        let stats: any;
        try {
          stats = c.render(p, desc, lab.sources, { skipPresent: true });
        } finally {
          for (const u of undo) u();
        }
        return { ...counts, passes: stats.passes, layers: stats.layers };
      };

      (window as any).kit = {
        W,
        H,
        still,
        picture,
        backdrop,
        key,
        edit,
        empty,
        track,
        solid,
        instance,
        scene,
        group,
        tower,
        ready,
        render,
        diff,
        unlike,
        at,
        cover,
        cost,
      };
    },
    [width, height],
  );
}

test.describe('compound clips: the same picture as the clips inside', () => {
  test('grouping plain clips changes no pixel', async ({ page }) => {
    const errors = trackErrors(page);
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const out: { name: string; frame: number; diff: Diff; picture: number; missing: number }[] = [];
      // On the default black background with a solid under everything, on black with nothing under
      // the see-through clips, and on a coloured background with the solid.
      const scenes = {
        black: await kit.scene(),
        'black, nothing under': await kit.scene({}, false),
        coloured: await kit.scene({ background: '#406080' }),
      };
      for (const [which, s] of Object.entries(scenes) as [string, any][]) {
        const ids = Object.keys(s.p.clips);
        const groups: Record<string, string[]> = { everything: ids };
        // The lower clips only, the others staying above the compound clip.
        if (ids.includes('floor')) groups['the lower two'] = ['floor', 'pic'];
        for (const [name, group] of Object.entries(groups)) {
          const grouped = kit.group(s.p, group);
          for (const frame of [0, 4, 5, 17, 34, 35, 39]) {
            const flat = await kit.render(s.p, frame);
            const one = await kit.render(grouped, frame);
            out.push({
              name: `${which}: ${name}`,
              frame,
              diff: kit.diff(flat.pixels, one.pixels),
              picture: kit.unlike(flat.pixels, kit.at(flat.pixels, 2, 2)),
              missing: flat.stats.missing + one.stats.missing,
            });
          }
        }
      }
      return { out, glError: lab.compositor.gl.getError() };
    });
    expect(r.out).toHaveLength(35);
    for (const row of r.out) {
      expect(row.diff, `${row.name}, frame ${row.frame}`).toEqual(NOTHING);
      expect(row.missing, row.name).toBe(0);
      // The frames compared have a picture in them: thousands of pixels unlike the corner.
      expect(row.picture, row.name).toBeGreaterThan(3000);
    }
    expect(r.glError).toBe(0);
    expect(errors).toEqual([]);
  });

  test('see-through clips grouped over other clips: a step apart at most, and only where they are see-through', async ({
    page,
  }) => {
    // Flat, each see-through clip is blended onto what lies below it, one after the other. Grouped,
    // the clips are first blended onto each other and the result onto what lies below. That is the
    // same picture in exact arithmetic, and a different order of rounding in the 16-bit floats the
    // targets hold: where a pixel is partly covered the two can end up one unit of such a float
    // apart, and for some of those pixels that is the other side of an 8-bit step. Where the
    // compound clip covers a pixel wholly or not at all there is no blending to reorder.
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit } = window as any;
      const out: { name: string; frame: number; all: Diff; unblended: Diff; part: number }[] = [];
      const scenes = {
        'over a solid': await kit.scene({ background: '#406080' }),
        'over a coloured background': await kit.scene({ background: '#406080' }, false),
      };
      for (const [which, s] of Object.entries(scenes) as [string, any][]) {
        for (const group of [
          ['pic', 'shape', 'title'],
          ['pic', 'shape'],
          ['shape', 'title'],
        ]) {
          const grouped = kit.group(s.p, group);
          for (const frame of [5, 17, 34]) {
            const flat = (await kit.render(s.p, frame)).pixels;
            const one = (await kit.render(grouped, frame)).pixels;
            const cover = await kit.cover(grouped, 'X', frame);
            out.push({
              name: `${group.join(' + ')} ${which}`,
              frame,
              all: kit.diff(flat, one),
              unblended: kit.diff(flat, one, (i: number) => cover[i] !== 'part'),
              part: cover.filter((c: string) => c === 'part').length,
            });
          }
        }
      }
      return out;
    });
    expect(r).toHaveLength(18);
    for (const row of r) {
      const what = `${row.name}, frame ${row.frame}`;
      expect(row.all.max, what).toBeLessThanOrEqual(1);
      expect(row.unblended, what).toEqual(NOTHING);
      // Of the pixels that are partly covered, fewer than one in eight.
      expect(row.all.pixels, what).toBeLessThan(row.part / 8);
    }
    // It does happen: this is not a test that would pass on frames that are the same.
    expect(Math.max(...r.map((row) => row.all.pixels))).toBeGreaterThan(100);
  });

  test('an HDR timeline converts each clip once: grouped is flat there too', async ({ page }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const out: { mode: string; output: string; frame: number; diff: Diff; picture: number }[] = [];
      const sums: Record<string, number> = {};
      const graded: Record<string, Diff> = {};
      const backdrop = await kit.backdrop();
      for (const colorMode of ['sdr', 'hdr-pq', 'hdr-hlg']) {
        // A graded compound clip against the still in it, graded: the grade is the one pass that
        // converts a file's picture on its way, and it must not convert this one.
        const [v1, xv] = [kit.track(0), kit.track(0, 'X')];
        const look = { grade: { ...core.DEFAULT_GRADE, exposure: 0.5, saturation: 1.3 } };
        const image = (trackId: string, init = {}) =>
          core.makeClip('image', trackId, { assetId: 'backdrop', start: 0, duration: 40, ...init });
        const base = core.applyEdits(kit.empty({ colorMode, peakNits: 1000 }), [
          kit.edit.track(v1),
          kit.edit.asset(backdrop),
        ]);
        const asStill = core.applyEdits(base, [kit.edit.clip(image(v1.id, look))]);
        const asCompound = core.applyEdits(base, [
          kit.edit.sequence('X'),
          kit.edit.track(xv),
          kit.edit.clip(image(xv.id)),
          kit.edit.clip(kit.instance(base, v1.id, 'X', 0, 40, 0, look)),
        ]);
        graded[colorMode] = kit.diff(
          (await kit.render(asStill, 0)).pixels,
          (await kit.render(asCompound, 0)).pixels,
        );

        const s = await kit.scene({ colorMode, peakNits: 1000 });
        const grouped = kit.group(s.p, Object.keys(s.p.clips));
        // A compound clip in a compound clip: a second conversion would show at either level.
        const twice = kit.group(grouped, ['X-clip'], 'Y');
        for (const output of colorMode === 'sdr' ? ['display'] : ['display', colorMode.slice(4)]) {
          for (const frame of [5, 17]) {
            const flat = (await kit.render(s.p, frame, { output })).pixels;
            for (const p of [grouped, twice]) {
              const one = await kit.render(p, frame, { output });
              out.push({
                mode: colorMode,
                output,
                frame,
                diff: kit.diff(flat, one.pixels),
                picture: kit.unlike(flat, kit.at(flat, 2, 2)),
              });
            }
            if (frame === 17)
              sums[`${colorMode} ${output}`] = flat.reduce((a: number, b: number) => a + b, 0);
          }
        }
      }
      return { out, sums, graded, glError: lab.compositor.gl.getError() };
    });
    // To within the step a picture kept in floats is from one read out of 8 bits. Converted a
    // second time it is a hundred steps off, everywhere.
    for (const mode of ['sdr', 'hdr-pq', 'hdr-hlg']) expect(r.graded[mode].max, mode).toBeLessThanOrEqual(1);
    expect(r.out).toHaveLength(20);
    for (const row of r.out) {
      expect(row.diff, `${row.mode} as ${row.output}, frame ${row.frame}`).toEqual(NOTHING);
      expect(row.picture).toBeGreaterThan(3000);
    }
    // The HDR frames are not the SDR frame drawn again: delivered as HDR they are another picture.
    expect(r.sums['hdr-pq pq']).not.toBe(r.sums['sdr display']);
    expect(r.sums['hdr-hlg hlg']).not.toBe(r.sums['sdr display']);
    expect(r.sums['hdr-hlg hlg']).not.toBe(r.sums['hdr-pq pq']);
    expect(r.glError).toBe(0);
  });

  test('the quick drawing of a scrub shows the same picture, and leaves out the careful shrinking', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const s = await kit.scene();
      const grouped = kit.group(s.p, Object.keys(s.p.clips));
      const same: Diff[] = [];
      for (const frame of [5, 17, 34]) {
        const flat = (await kit.render(s.p, frame, { fast: true })).pixels;
        same.push(kit.diff(flat, (await kit.render(grouped, frame, { fast: true })).pixels));
      }
      // One white column in every four, in a compound clip shown at a quarter of its size. Drawn
      // with care the frame is halved twice, and the columns come out as an even grey a quarter as
      // bright. Drawn quickly it is sampled once per pixel, between two black columns.
      const stripes = await kit.still('stripes', kit.W, kit.H, (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#000';
        g.fillRect(0, 0, kit.W, kit.H);
        g.fillStyle = '#fff';
        for (let x = 0; x < kit.W; x += 4) g.fillRect(x, 0, 1, kit.H);
      });
      const v1 = kit.track(0);
      const xv = kit.track(0, 'X');
      const small = core.applyEdits(kit.empty(), [
        kit.edit.track(v1),
        kit.edit.asset(stripes),
        kit.edit.sequence('X'),
        kit.edit.track(xv),
        kit.edit.clip(core.makeClip('image', xv.id, { assetId: 'stripes', start: 0, duration: 40 })),
        kit.edit.clip(kit.instance(kit.empty(), v1.id, 'X', 0, 40, 0, { scaleX: 0.25, scaleY: 0.25 })),
      ]);
      // The red values across the middle of the 80 pixels the clip is drawn on.
      const row = (pixels: Uint8Array) => {
        const seen = new Set<number>();
        for (let x = kit.W / 2 - 36; x < kit.W / 2 + 36; x++) seen.add(pixels[((kit.H / 2) * kit.W + x) * 4]);
        return [...seen].sort((a, b) => a - b);
      };
      const best = await kit.render(small, 0);
      const fast = await kit.render(small, 0, { fast: true });
      const again = await kit.render(small, 0);
      return {
        same,
        best: { row: row(best.pixels), passes: best.stats.passes },
        fast: { row: row(fast.pixels), passes: fast.stats.passes },
        again: { row: row(again.pixels), passes: again.stats.passes },
        glError: lab.compositor.gl.getError(),
      };
    });
    for (const d of r.same) expect(d).toEqual(NOTHING);
    // To within the one step the output's dither moves a value by.
    expect(Math.max(...r.fast.row)).toBeLessThanOrEqual(1);
    expect(Math.min(...r.best.row)).toBeGreaterThanOrEqual(63);
    expect(Math.max(...r.best.row)).toBeLessThanOrEqual(65);
    // Quickly: the still onto the compound clip's frame, and that frame onto the timeline's. With
    // care: two halvings between the two.
    expect(r.fast.passes).toBe(2);
    expect(r.best.passes).toBe(4);
    expect(r.again).toEqual(r.best);
    expect(r.glError).toBe(0);
  });
});

test.describe('compound clips: a clip like any other', () => {
  test('grade, effects, crop, mask, transform and blend mode act on it as on a still', async ({ page }) => {
    // A compound clip that holds nothing but a still filling the frame must look like that still
    // with the same settings: graded and blurred as one picture, then cropped, masked, scaled,
    // turned and blended. It does, to within one step, and the test says where that step is from.
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const stills = {
        backdrop: await kit.backdrop(),
        // Black and white only, in blocks of eight pixels: values a 16-bit float holds exactly.
        blocks: await kit.still('blocks', kit.W, kit.H, (g: CanvasRenderingContext2D) => {
          g.fillStyle = '#000';
          g.fillRect(0, 0, kit.W, kit.H);
          g.fillStyle = '#fff';
          for (let y = 0; y < kit.H; y += 8)
            for (let x = (y / 8) % 3 ? 8 : 0; x < kit.W; x += 24) g.fillRect(x, y, 8, 8);
        }),
      };
      const v1 = kit.track(0);
      const v2 = kit.track(1);
      const xv = kit.track(0, 'X');
      const graded = { ...core.DEFAULT_GRADE, exposure: 0.6, saturation: 1.4 };
      const looks: Record<string, Record<string, unknown>> = {
        plain: {},
        graded: { grade: { ...graded, contrast: 0.2 } },
        'graded, three quarters the size': { grade: graded, scaleX: 0.75, scaleY: 0.75, x: 0.1 },
        'graded, half the size': { grade: graded, scaleX: 0.5, scaleY: 0.5, x: -0.2, y: 0.1 },
        'blurred, cropped, masked, flipped, turned, blended': {
          effects: [core.makeEffect('gaussianBlur')],
          cropL: 0.2,
          cropB: 0.1,
          mask: { ...core.DEFAULT_MASK, w: 0.8, h: 0.9 },
          flipH: true,
          rotation: 20,
          scaleX: 0.9,
          scaleY: 0.9,
          opacity: 0.85,
          blend: 'screen',
        },
        'not fitted': { fit: 'none', scaleX: 1.2, scaleY: 1.2 },
        stretched: { fit: 'stretch', scaleX: 0.9, scaleY: 0.8 },
        covering: { fit: 'cover', rotation: -8 },
      };
      const out: { still: string; name: string; diff: Diff; picture: number }[] = [];
      for (const [still, asset] of Object.entries(stills)) {
        for (const [name, look] of Object.entries(looks)) {
          const image = (trackId: string, init = {}) =>
            core.makeClip('image', trackId, { assetId: still, start: 0, duration: 40, ...init });
          const base = core.applyEdits(kit.empty({ background: '#182030' }), [
            kit.edit.track(v1),
            kit.edit.track(v2),
            kit.edit.asset(asset),
            kit.edit.clip(kit.solid(v1.id, '#405060', { scaleX: 0.5 })),
          ]);
          const asStill = core.applyEdits(base, [kit.edit.clip(image(v2.id, look))]);
          const asCompound = core.applyEdits(base, [
            kit.edit.sequence('X'),
            kit.edit.track(xv),
            kit.edit.clip(image(xv.id)),
            kit.edit.clip(kit.instance(base, v2.id, 'X', 0, 40, 0, look)),
          ]);
          const a = (await kit.render(asStill, 3)).pixels;
          const b = (await kit.render(asCompound, 3)).pixels;
          out.push({ still, name, diff: kit.diff(a, b), picture: kit.unlike(a, kit.at(a, 2, 2)) });
        }
      }
      return { out, glError: lab.compositor.gl.getError() };
    });
    expect(r.out).toHaveLength(16);
    for (const row of r.out) {
      const what = `${row.name} (${row.still})`;
      expect(row.picture, what).toBeGreaterThan(10000);
      // Left as it is, the frame of the compound clip is read texel for texel: it is the still.
      if (row.name === 'plain') expect(row.diff, what).toEqual(NOTHING);
      // Otherwise the still is drawn from its 8-bit texture, and the compound clip from a 16-bit
      // float target the still was drawn onto, where every value has been rounded once already.
      // Scaled, turned or graded from there, a value can come out one unit of such a float away
      // from where it does straight from the texture, which for some pixels is an 8-bit step.
      // Halved, the two are also averaged apart: the still by its mipmaps, in 8 bits.
      else expect(row.diff.max, what).toBeLessThanOrEqual(1);
      // Black and white are values a float holds exactly, and with them that cause is gone. What
      // is left is a picture sampled once more than the still: a few pixels on hard edges.
      if (row.still === 'blocks') expect(row.diff.pixels, what).toBeLessThan(30);
    }
    const blocks = r.out.filter((row) => row.still === 'blocks' && row.diff.pixels === 0);
    expect(blocks.map((row) => row.name)).toEqual(['plain', 'graded']);
    // Not so the gradient, where it shows on a few pixels in a hundred.
    const backdrop = r.out.filter((row) => row.still === 'backdrop' && row.name !== 'plain');
    expect(Math.min(...backdrop.map((row) => row.diff.pixels))).toBeGreaterThan(100);
    expect(r.glError).toBe(0);
  });

  test('a cross dissolve takes a compound clip on either side, and holds its edge frame in the handle', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const backdrop = await kit.backdrop();
      const pic = await kit.picture();
      const v1 = kit.track(0);
      const xv = kit.track(0, 'X');
      const dissolve = core.makeTransition('crossDissolve', 10);
      const image = (trackId: string, assetId: string, start: number, init = {}) =>
        core.makeClip('image', trackId, { assetId, start, duration: 20, ...init });
      const base = core.applyEdits(kit.empty(), [
        kit.edit.track(v1),
        kit.edit.asset(backdrop),
        kit.edit.asset(pic),
        kit.edit.sequence('X'),
        kit.edit.track(xv),
        // The sequence: the small still for its first 20 frames, the backdrop for the next 20.
        kit.edit.clip(image(xv.id, 'pic', 0, { id: 'early' })),
        kit.edit.clip(image(xv.id, 'backdrop', 20, { id: 'late' })),
      ]);
      const plain = (start: number, init = {}) =>
        kit.solid(v1.id, '#a03060', { start, duration: 20, ...init });
      const shows = (start: number, from: number, init = {}) =>
        kit.instance(base, v1.id, 'X', start, 20, from, init);
      const timeline = (...clips: unknown[]) => core.applyEdits(base, clips.map(kit.edit.clip));
      const cases: Record<string, [any, any]> = {
        // Coming in: the clip shows the sequence's second half, so in the handle before its start
        // it holds the backdrop. Had it run back into the sequence, the small still would show.
        'coming in': [
          timeline(plain(0), shows(20, 20, { transIn: dissolve })),
          timeline(plain(0), image(v1.id, 'backdrop', 20, { transIn: dissolve })),
        ],
        // Going out: the clip shows the sequence's first half, and past its end holds the small still.
        'going out': [
          timeline(shows(0, 0), plain(20, { transIn: dissolve })),
          timeline(image(v1.id, 'pic', 0), plain(20, { transIn: dissolve })),
        ],
        // From one compound clip to another that shows the same sequence elsewhere.
        'between two': [
          timeline(shows(0, 20), shows(20, 0, { transIn: dissolve })),
          timeline(image(v1.id, 'backdrop', 0), image(v1.id, 'pic', 20, { transIn: dissolve })),
        ],
      };
      const out: { name: string; frame: number; kind: string; diff: Diff; picture: number }[] = [];
      for (const [name, [compound, flat]] of Object.entries(cases)) {
        for (const frame of [14, 15, 17, 19, 20, 22, 24, 25]) {
          const a = (await kit.render(flat, frame)).pixels;
          const b = await kit.render(compound, frame);
          out.push({
            name,
            frame,
            kind: core.resolveFrame(compound, frame).layers[0].kind,
            diff: kit.diff(a, b.pixels),
            picture: kit.unlike(a, [0, 0, 0]),
          });
        }
      }
      return { out, glError: lab.compositor.gl.getError() };
    });
    expect(r.out).toHaveLength(24);
    for (const row of r.out) {
      const what = `${row.name}, frame ${row.frame}`;
      expect(row.kind, what).toBe(row.frame >= 15 && row.frame < 25 ? 'transition' : 'clip');
      expect(row.diff, what).toEqual(NOTHING);
      expect(row.picture, what).toBeGreaterThan(10000);
    }
    expect(r.glError).toBe(0);
  });

  test('two clips show one sequence at different places of it in the same frame', async ({ page }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      // The scene as a sequence, shown by two clips: the lower one from its first frame on, cropped
      // to the left half of the frame; the upper one 15 frames further in, cropped to the right half.
      const s = await kit.scene();
      const [v1, v2] = [kit.track(0), kit.track(1)];
      const xt = [0, 1, 2, 3].map((i) => kit.track(i, 'X'));
      const p = core.applyEdits(kit.empty(), [
        kit.edit.track(v1),
        kit.edit.track(v2),
        ...Object.values(s.p.assets).map(kit.edit.asset),
        kit.edit.sequence('X'),
        ...xt.map(kit.edit.track),
        ...Object.values(s.p.clips).map((c: any) =>
          kit.edit.clip({ ...c, trackId: xt[s.p.tracks[c.trackId].order].id }),
        ),
        kit.edit.clip(kit.instance(s.p, v1.id, 'X', 0, 25, 0, { id: 'left', cropR: 0.5 })),
        kit.edit.clip(kit.instance(s.p, v2.id, 'X', 0, 25, 15, { id: 'right', cropL: 0.5 })),
      ]);
      const leftHalf = (i: number) => i % kit.W < kit.W / 2;
      const rightHalf = (i: number) => !leftHalf(i);
      const out: { frame: number; left: Diff; right: Diff; apart: number; keys: string[] }[] = [];
      for (const frame of [0, 3, 12, 24]) {
        const both = (await kit.render(p, frame)).pixels;
        const first = (await kit.render(s.p, frame)).pixels;
        const second = (await kit.render(s.p, frame + 15)).pixels;
        const keys: string[] = [];
        for (const l of core.resolveFrame(p, frame).layers)
          for (const inner of l.layer.inner.layers) keys.push(inner.layer.key);
        out.push({
          frame,
          left: kit.diff(both, first, leftHalf),
          right: kit.diff(both, second, rightHalf),
          // The two places of the sequence are different pictures, on either half of the frame.
          apart: Math.min(
            kit.diff(first, second, leftHalf).pixels,
            kit.diff(first, second, rightHalf).pixels,
          ),
          keys,
        });
      }
      return { out, glError: lab.compositor.gl.getError() };
    });
    for (const row of r.out) {
      expect(row.left, `frame ${row.frame}`).toEqual(NOTHING);
      expect(row.right, `frame ${row.frame}`).toEqual(NOTHING);
      expect(row.apart).toBeGreaterThan(500);
    }
    // Each clip of the sequence is drawn once for either of the two, under a name of its own.
    expect(r.out[1].keys).toEqual([
      'left/floor',
      'left/pic',
      'left/title',
      'right/floor',
      'right/pic',
      'right/shape',
      'right/title',
    ]);
    expect(r.glError).toBe(0);
  });
});

test.describe('compound clips: inside one another', () => {
  test('two deep and as deep as they go is the picture of none; one deeper draws nothing', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const out: { depth: number; diff: Diff; picture: number; layers: number }[] = [];
      for (const depth of [1, 2, core.MAX_NEST]) {
        const t = kit.tower(depth);
        const flat = (await kit.render(t.flat, 7)).pixels;
        const nested = await kit.render(t.nested, 7);
        out.push({
          depth,
          diff: kit.diff(flat, nested.pixels),
          picture: kit.unlike(flat, kit.at(flat, 2, 2)),
          layers: nested.stats.layers,
        });
      }
      // One level too many: the innermost sequence, with the solid, is not drawn by anything.
      const over = kit.tower(core.MAX_NEST + 1, core.MAX_NEST);
      const drawn = (await kit.render(over.drawn, 7)).pixels;
      const whole = (await kit.render(over.flat, 7)).pixels;
      const nested = await kit.render(over.nested, 7);
      return {
        out,
        over: {
          diff: kit.diff(drawn, nested.pixels),
          missed: kit.diff(whole, nested.pixels).pixels,
          missing: nested.stats.missing,
          layers: nested.stats.layers,
        },
        max: core.MAX_NEST,
        glError: lab.compositor.gl.getError(),
      };
    });
    expect(r.out.map((row) => row.depth)).toEqual([1, 2, r.max]);
    for (const row of r.out) {
      expect(row.diff, `${row.depth} deep`).toEqual(NOTHING);
      expect(row.picture).toBeGreaterThan(5000);
      // Two layers on every level: a compound clip (or the solid) and a shape.
      expect(row.layers).toBe(2 * (row.depth + 1));
    }
    expect(r.over.diff).toEqual(NOTHING);
    // Nothing of the innermost level: its solid would have filled the frame.
    expect(r.over.missed).toBe(320 * 180);
    // A clip that draws nothing by rule is not a picture that failed to arrive.
    expect(r.over.missing).toBe(0);
    expect(r.over.layers).toBe(2 * (r.max + 1));
    expect(r.glError).toBe(0);
  });

  test('a compound clip without its sequence, and one that would show itself, draw nothing and hold nothing up', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const s = await kit.scene();
      const flat = (await kit.render(s.p, 17)).pixels;
      const told = (shot: any, than: Uint8Array) => ({
        diff: kit.diff(than, shot.pixels),
        missing: shot.stats.missing,
        layers: shot.stats.layers,
      });
      // Over everything, a clip whose sequence does not exist.
      const top = kit.track(9);
      const ghost = core.applyEdits(s.p, [
        kit.edit.track(top),
        kit.edit.clip(kit.instance(s.p, top.id, 'ghost', 0, 40, 0, { id: 'ghost-clip' })),
      ]);
      const missing = told(await kit.render(ghost, 17), flat);

      // The sequence exists, and all it holds is a clip that shows that very sequence.
      const gt = kit.track(0, 'ghost');
      const selfish = core.applyEdits(ghost, [
        kit.edit.sequence('ghost'),
        kit.edit.track(gt),
        kit.edit.clip(kit.instance(s.p, gt.id, 'ghost', 0, 40, 0, { id: 'ghost-in-ghost' })),
      ]);
      const self = told(await kit.render(selfish, 17), flat);

      // Two sequences that show each other. 'A' has the solid and, above it, a clip showing 'B';
      // 'B' has the still and, above it, a clip showing 'A', which closes the ring. The main
      // timeline shows 'A', under the shape and the title.
      const [a1, a2, b1, b2] = [kit.track(0, 'A'), kit.track(1, 'A'), kit.track(0, 'B'), kit.track(1, 'B')];
      const chain = core.applyEdits(s.p, [
        kit.edit.sequence('A'),
        kit.edit.sequence('B'),
        ...[a1, a2, b1, b2].map(kit.edit.track),
        kit.edit.patch('floor', { trackId: a1.id }),
        kit.edit.clip(kit.instance(s.p, a2.id, 'B', 0, 40, 0, { id: 'b-in-a' })),
        kit.edit.patch('pic', { trackId: b1.id }),
        kit.edit.clip(kit.instance(s.p, s.tracks[0].id, 'A', 0, 40, 0, { id: 'a-on-main' })),
      ]);
      const ring = core.applyEdits(chain, [
        kit.edit.clip(kit.instance(s.p, b2.id, 'A', 0, 40, 0, { id: 'a-in-b' })),
      ]);
      // The ring is the chain it was before it closed: the clip that closes it adds nothing.
      const open = await kit.render(chain, 17);
      const loop = told(await kit.render(ring, 17), open.pixels);
      // Opened, either of the two is drawn as far as the ring lets it.
      const inA = await kit.render(core.viewOf(ring, 'A'), 17);
      const inB = await kit.render(core.viewOf(ring, 'B'), 17);
      return {
        missing,
        self,
        loop,
        chain: { layers: open.stats.layers, unlikeFlat: kit.diff(flat, open.pixels).max },
        opened: [inA.stats.layers, inB.stats.layers, inA.stats.missing + inB.stats.missing],
        glError: lab.compositor.gl.getError(),
      };
    });
    // The four clips of the scene and the clip that shows nothing.
    expect(r.missing).toEqual({ diff: NOTHING, missing: 0, layers: 5 });
    // Those five, and in the sequence the clip that would show it again.
    expect(r.self).toEqual({ diff: NOTHING, missing: 0, layers: 6 });
    // On the main timeline the clip showing 'A', the shape, the title; in 'A' the solid and the
    // clip showing 'B'; in 'B' the still, and in the ring the clip that would show 'A' again.
    expect(r.chain.layers).toBe(6);
    // (The chain itself is the scene to within the step that blending in another order costs.)
    expect(r.chain.unlikeFlat).toBeLessThanOrEqual(1);
    expect(r.loop).toEqual({ diff: NOTHING, missing: 0, layers: 7 });
    expect(r.opened).toEqual([4, 4, 0]);
    expect(r.glError).toBe(0);
  });

  test('opened, a compound clip is what a clip showing it draws: blend modes and adjustment layers act on its own layers', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const pic = await kit.picture();
      const tracks = [0, 1, 2, 3].map((i) => kit.track(i));
      // On a background with a colour: the still, a shape that multiplies what is below it and
      // reaches past the still, a title that screens, and an adjustment layer that inverts it all.
      const clips = [
        core.makeClip('image', tracks[0].id, {
          id: 'pic',
          assetId: 'pic',
          start: 0,
          duration: 40,
          scaleX: 0.6,
          scaleY: 0.6,
          x: -0.15,
          keyframes: {
            opacity: kit.key([
              [0, 1],
              [39, 0.4],
            ]),
          },
        }),
        core.makeClip('shape', tracks[1].id, {
          id: 'shape',
          start: 0,
          duration: 40,
          x: 0.15,
          blend: 'multiply',
          shape: { ...core.DEFAULT_SHAPE, w: 0.5, h: 0.5, fill: '#c0c020' },
        }),
        core.makeClip('text', tracks[2].id, {
          id: 'title',
          start: 0,
          duration: 40,
          fit: 'none',
          y: 0.35,
          blend: 'screen',
          text: { ...core.DEFAULT_TEXT, content: 'Inside', size: 0.14, color: '#80c0ff' },
        }),
        core.makeClip('adjustment', tracks[3].id, {
          id: 'look',
          start: 0,
          duration: 40,
          effects: [core.makeEffect('invert')],
          grade: { ...core.DEFAULT_GRADE, exposure: 0.3 },
        }),
      ];
      const all = core.applyEdits(kit.empty({ background: '#406080' }), [
        ...tracks.map(kit.edit.track),
        kit.edit.asset(pic),
        ...clips.map(kit.edit.clip),
      ]);
      const bare = (await kit.render(kit.empty({ background: '#406080' }), 0)).pixels;
      const out: {
        name: string;
        frame: number;
        diff: Diff;
        unlikeFlat: number;
        around: Diff;
        flatAround: Diff;
      }[] = [];
      const variants: Record<string, string[]> = {
        'with blend modes': ['pic', 'shape', 'title'],
        'with an adjustment layer': ['pic', 'shape', 'title', 'look'],
      };
      for (const [name, ids] of Object.entries(variants)) {
        // The timeline with only the clips that go into the compound clip, as it was before.
        const others = Object.keys(all.clips).filter((id) => !ids.includes(id));
        const flat = core.applyEdits(
          all,
          others.map((id) => ({ op: 'removeClip', id })),
        );
        const grouped = kit.group(flat, ids);
        for (const frame of [0, 21, 39]) {
          const shown = (await kit.render(grouped, frame)).pixels;
          const opened = (await kit.render(core.viewOf(grouped, 'X'), frame)).pixels;
          const was = (await kit.render(flat, frame)).pixels;
          // The rows above the still, the shape and the title.
          const around = (i: number) => i < 20 * kit.W;
          out.push({
            name,
            frame,
            diff: kit.diff(shown, opened),
            unlikeFlat: kit.diff(shown, was).pixels,
            around: kit.diff(shown, bare, around),
            flatAround: kit.diff(was, bare, around),
          });
        }
      }
      // A compound clip inside another: opened, the outer one is still what its clip draws.
      const outer = kit.group(kit.group(all, ['pic', 'shape', 'title', 'look']), ['X-clip'], 'Y');
      const shown = (await kit.render(outer, 9)).pixels;
      const opened = (await kit.render(core.viewOf(outer, 'Y'), 9)).pixels;
      return { out, twice: kit.diff(shown, opened), glError: lab.compositor.gl.getError() };
    });
    expect(r.out).toHaveLength(6);
    for (const row of r.out) {
      const what = `${row.name}, frame ${row.frame}`;
      expect(row.diff, what).toEqual(NOTHING);
      // Not what the same clips drew on the timeline itself, where the shape multiplied the
      // background and the adjustment layer inverted it.
      expect(row.unlikeFlat, what).toBeGreaterThan(5000);
      // Around the clips, the background is as the project has it.
      expect(row.around, what).toEqual(NOTHING);
    }
    // On the timeline itself the blend modes left the background around the clips alone as well,
    // and the adjustment layer did not.
    expect(r.out[0].flatAround).toEqual(NOTHING);
    expect(r.out[3].flatAround.pixels).toBe(20 * 320);
    expect(r.twice).toEqual(NOTHING);
    expect(r.glError).toBe(0);
  });
});

test.describe('compound clips: what drawing them takes', () => {
  test('render targets stay level over many frames, and go when the compound clips do', async ({ page }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      // Everything at once: the scene as a compound clip inside another; the outer one graded,
      // blurred and growing from a small size (so it is shrunk in steps, to a size that changes
      // with every frame), and dissolving into a second clip that shows the same sequence.
      const s = await kit.scene();
      const inner = kit.group(s.p, Object.keys(s.p.clips));
      const zoom = kit.key([
        [0, 0.2],
        [39, 0.6],
      ]);
      const outer = kit.group(inner, ['X-clip'], 'Y', {
        grade: { ...core.DEFAULT_GRADE, exposure: 0.3 },
        effects: [core.makeEffect('gaussianBlur')],
        keyframes: { scaleX: zoom, scaleY: zoom },
      });
      const p = core.applyEdits(outer, [
        kit.edit.patch('Y-clip', { duration: 30 }),
        kit.edit.clip(
          kit.instance(outer, outer.clips['Y-clip'].trackId, 'Y', 30, 30, 0, {
            id: 'Y-again',
            transIn: core.makeTransition('crossDissolve', 12),
            blend: 'screen',
          }),
        ),
      ]);
      const play = async (project: any, frames: number[]) => {
        let peak = 0;
        for (const frame of frames) {
          const desc = await kit.ready(project, frame);
          lab.compositor.render(project, desc, lab.sources, { skipPresent: true });
          peak = Math.max(peak, lab.compositor.glx.liveTargets);
        }
        return peak;
      };
      const frames = Array.from({ length: 60 }, (_, i) => i);
      const rounds: number[] = [];
      for (let round = 0; round < 4; round++) rounds.push(await play(p, frames));
      const end = lab.compositor.glx.liveTargets;
      // Then a timeline without compound clips, for longer than idle targets are kept.
      const plain = await kit.scene();
      await play(plain.p, Array(8).fill(17));
      const after = lab.compositor.glx.liveTargets;
      // What that timeline holds when nothing came before it.
      lab.init(kit.W, kit.H);
      const fresh = await kit.scene();
      await play(fresh.p, Array(8).fill(17));
      return { rounds, end, after, alone: lab.compositor.glx.liveTargets };
    });
    // No round needs more than the first: nothing is left behind from frame to frame.
    expect(r.rounds[1]).toBeLessThanOrEqual(r.rounds[0]);
    expect(r.rounds[2]).toBe(r.rounds[1]);
    expect(r.rounds[3]).toBe(r.rounds[1]);
    expect(r.end).toBeLessThanOrEqual(r.rounds[3]);
    // And once the compound clips are out of the picture, so are their targets.
    expect(r.after).toBe(r.alone);
  });

  test('a compound clip takes one target, one clear and one draw more; a timeline without one takes what it did', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const s = await kit.scene();
      const grouped = kit.group(s.p, Object.keys(s.p.clips));
      const twice = kit.group(grouped, ['X-clip'], 'Y');
      // A timeline with every way a layer is drawn: straight onto the frame, through a grade,
      // through a blend mode, in a dissolve, under an adjustment layer.
      const top = kit.track(8);
      const busy = core.applyEdits(s.p, [
        kit.edit.patch('pic', { grade: { ...core.DEFAULT_GRADE, exposure: 0.4 } }),
        kit.edit.patch('shape', { blend: 'overlay', transIn: core.makeTransition('crossDissolve', 8) }),
        kit.edit.track(top),
        kit.edit.clip(
          core.makeClip('adjustment', top.id, {
            start: 0,
            duration: 40,
            effects: [core.makeEffect('invert')],
          }),
        ),
      ]);
      return {
        flat: await kit.cost(s.p, 17),
        grouped: await kit.cost(grouped, 17),
        twice: await kit.cost(twice, 17),
        opened: await kit.cost(core.viewOf(grouped, 'X'), 17),
        dissolving: await kit.cost(busy, 7),
        busy: await kit.cost(busy, 20),
      };
    });
    // Counted with the compositor as it was before it drew compound clips, and the same since.
    expect(r.flat).toEqual({ targets: 1, clears: 1, draws: 4, passes: 4, layers: 4 });
    expect(r.dissolving).toEqual({ targets: 8, clears: 3, draws: 9, passes: 9, layers: 5 });
    expect(r.busy).toEqual({ targets: 6, clears: 2, draws: 8, passes: 8, layers: 5 });
    // A compound clip: the target its frame is drawn onto, cleared, and that frame drawn as the
    // clip's picture. The clip is a layer as well.
    expect(r.grouped).toEqual({ targets: 2, clears: 2, draws: 5, passes: 5, layers: 5 });
    expect(r.twice).toEqual({ targets: 3, clears: 3, draws: 6, passes: 6, layers: 6 });
    // Opened, it is drawn the same way, and is not a layer of anything.
    expect(r.opened).toEqual({ ...r.grouped, layers: 4 });
  });
});

test.describe('compound clips: where the frame drawn is not the project’s size', () => {
  // A viewer draws smaller than the project, an export can be larger or of another shape. The
  // frame of a compound clip is as large as the frame being drawn, whatever the project says.
  const SIZES: [number, number, number, number][] = [
    // Drawn at, for a project of.
    [320, 180, 1280, 720],
    [427, 240, 1280, 720],
    [640, 360, 320, 180],
    [320, 320, 320, 180],
  ];
  for (const [W, H, pw, ph] of SIZES) {
    test(`a ${pw} × ${ph} project drawn at ${W} × ${H}: grouped is flat, and a compound clip left as it is shows its still texel for texel`, async ({
      page,
    }) => {
      await openKit(page, W, H);
      const r = await page.evaluate(
        async ([pw, ph]) => {
          const { kit, lab } = window as any;
          const { core } = lab;
          const s = await kit.scene({ width: pw, height: ph });
          const grouped = kit.group(s.p, Object.keys(s.p.clips));
          const twice = kit.group(grouped, ['X-clip'], 'Y');
          const scene: { frame: number; one: Diff; two: Diff; opened: Diff; quick: Diff; picture: number }[] =
            [];
          for (const frame of [0, 5, 17, 34]) {
            const flat = (await kit.render(s.p, frame)).pixels;
            const one = (await kit.render(grouped, frame)).pixels;
            scene.push({
              frame,
              one: kit.diff(flat, one),
              two: kit.diff(flat, (await kit.render(twice, frame)).pixels),
              opened: kit.diff(one, (await kit.render(core.viewOf(grouped, 'X'), frame)).pixels),
              quick: kit.diff(
                (await kit.render(s.p, frame, { fast: true })).pixels,
                (await kit.render(grouped, frame, { fast: true })).pixels,
              ),
              picture: kit.unlike(flat, kit.at(flat, 2, 2)),
            });
          }
          // Black and white in blocks of three pixels, as large as the frame drawn: every pixel has
          // a neighbour as unlike it as can be, and a tap that strays towards one shows.
          const blocks = await kit.still('blocks', kit.W, kit.H, (g: CanvasRenderingContext2D) => {
            g.fillStyle = '#000';
            g.fillRect(0, 0, kit.W, kit.H);
            g.fillStyle = '#fff';
            for (let y = 0; y < kit.H; y += 3)
              for (let x = (y / 3) % 2 ? 3 : 0; x < kit.W; x += 6) g.fillRect(x, y, 3, 3);
          });
          const [v1, xv] = [kit.track(0), kit.track(0, 'X')];
          const base = core.applyEdits(kit.empty({ width: pw, height: ph }), [
            kit.edit.track(v1),
            kit.edit.asset(blocks),
          ]);
          const image = (trackId: string) =>
            core.makeClip('image', trackId, { assetId: 'blocks', start: 0, duration: 40 });
          const asStill = core.applyEdits(base, [kit.edit.clip(image(v1.id))]);
          const asCompound = core.applyEdits(base, [
            kit.edit.sequence('X'),
            kit.edit.track(xv),
            kit.edit.clip(image(xv.id)),
            kit.edit.clip(kit.instance(base, v1.id, 'X', 0, 40, 0)),
          ]);
          const still = (await kit.render(asStill, 3)).pixels;
          const compound = (await kit.render(asCompound, 3)).pixels;
          const opened = (await kit.render(core.viewOf(asCompound, 'X'), 3)).pixels;
          return {
            scene,
            blocks: {
              compound: kit.diff(still, compound),
              opened: kit.diff(still, opened),
              white: kit.unlike(still, [0, 0, 0]),
            },
            glError: lab.compositor.gl.getError(),
          };
        },
        [pw, ph],
      );
      for (const row of r.scene) {
        const what = `frame ${row.frame}`;
        expect(row.one, what).toEqual(NOTHING);
        expect(row.two, what).toEqual(NOTHING);
        expect(row.opened, what).toEqual(NOTHING);
        expect(row.quick, what).toEqual(NOTHING);
        expect(row.picture, what).toBeGreaterThan((W * H) / 20);
      }
      expect(r.blocks.compound).toEqual(NOTHING);
      expect(r.blocks.opened).toEqual(NOTHING);
      // The still is in the frame: about half of what it covers is white.
      expect(r.blocks.white).toBeGreaterThan((W * H) / 5);
      expect(r.glError).toBe(0);
    });
  }
});

test.describe('compound clips: everything a timeline can hold, inside one', () => {
  /**
   * The scene with every way a layer is drawn: a graded, blurred still with grain that gives way
   * to a masked, flipped one through a dissolve of noise; a shape that overlays what is below it
   * and comes and goes through transitions; a title that glows; an adjustment layer at part
   * strength for the middle of it; a veil that screens at the end. The solid under it all fills
   * the frame, so nothing in it has the background to work on.
   */
  const busy = async (settings = {}) => {
    const { kit, lab } = window as any;
    const { core } = lab;
    const fx = (type: string, id: string) => ({ ...core.makeEffect(type), id });
    const transition = (type: string, duration: number, id: string) => ({
      ...core.makeTransition(type, duration),
      id,
    });
    const s = await kit.scene(settings);
    const [look, veil] = [kit.track(8), kit.track(9)];
    return core.applyEdits(s.p, [
      kit.edit.patch('pic', {
        duration: 20,
        grade: { ...core.DEFAULT_GRADE, exposure: 0.4 },
        effects: [fx('gaussianBlur', 'fx-blur'), fx('filmGrain', 'fx-grain')],
      }),
      kit.edit.clip(
        core.makeClip('image', s.p.clips.pic.trackId, {
          id: 'pic2',
          assetId: 'pic',
          start: 20,
          duration: 20,
          fit: 'cover',
          scaleX: 0.3,
          scaleY: 0.3,
          transIn: transition('noiseDissolve', 8, 'tr-noise'),
          mask: { ...core.DEFAULT_MASK, w: 0.8, h: 0.9 },
          flipH: true,
        }),
      ),
      kit.edit.patch('shape', {
        blend: 'overlay',
        transIn: transition('crossDissolve', 6, 'tr-in'),
        transOut: transition('glitchCut', 6, 'tr-out'),
      }),
      kit.edit.patch('title', { effects: [fx('glow', 'fx-glow'), fx('noise', 'fx-noise')] }),
      kit.edit.track(look),
      kit.edit.track(veil),
      kit.edit.clip(
        core.makeClip('adjustment', look.id, {
          id: 'look',
          start: 10,
          duration: 20,
          opacity: 0.7,
          effects: [fx('invert', 'fx-invert')],
        }),
      ),
      kit.edit.clip(
        kit.solid(veil.id, '#8040c0', { id: 'veil', start: 30, duration: 10, opacity: 0.4, blend: 'screen' }),
      ),
    ]);
  };

  test('effects, transitions, blend modes and an adjustment layer over the compound clip’s own solid: no pixel changes, on any frame', async ({
    page,
  }) => {
    await openKit(page);
    await page.evaluate(`window.busy = ${busy}`);
    const r = await page.evaluate(async () => {
      const { kit, lab, busy } = window as any;
      const { core } = lab;
      const out: { mode: string; frame: number; one: Diff; two: Diff; opened: Diff; kinds: string }[] = [];
      const sums = new Set<number>();
      for (const [mode, frames] of [
        ['sdr', Array.from({ length: 40 }, (_, f) => f)],
        ['hdr-pq', [0, 4, 7, 12, 19, 22, 26, 31, 33, 39]],
      ] as [string, number[]][]) {
        const p = await busy({ colorMode: mode, peakNits: 1000 });
        const grouped = kit.group(p, Object.keys(p.clips));
        const twice = kit.group(grouped, ['X-clip'], 'Y');
        for (const frame of frames) {
          const flat = (await kit.render(p, frame)).pixels;
          const one = (await kit.render(grouped, frame)).pixels;
          out.push({
            mode,
            frame,
            one: kit.diff(flat, one),
            two: kit.diff(flat, (await kit.render(twice, frame)).pixels),
            opened: kit.diff(one, (await kit.render(core.viewOf(grouped, 'X'), frame)).pixels),
            kinds: core
              .resolveFrame(p, frame)
              .layers.map((l: any) => (l.kind === 'clip' ? l.layer.clip.type : 'transition'))
              .join(' '),
          });
          if (mode === 'sdr') sums.add(flat.reduce((a: number, b: number) => a + b, 0));
        }
      }
      return { out, distinct: sums.size, glError: lab.compositor.gl.getError() };
    });
    expect(r.out).toHaveLength(50);
    for (const row of r.out) {
      const what = `${row.mode}, frame ${row.frame}`;
      expect(row.one, what).toEqual(NOTHING);
      expect(row.two, what).toEqual(NOTHING);
      expect(row.opened, what).toEqual(NOTHING);
    }
    // The frames compared are the ones meant: transitions on two tracks, the adjustment layer in
    // the middle, and with grain and noise no two frames alike.
    const kinds = (frame: number) => r.out.find((row) => row.mode === 'sdr' && row.frame === frame)!.kinds;
    expect(kinds(7)).toBe('solid image transition text');
    expect(kinds(19)).toBe('solid transition shape text adjustment');
    expect(kinds(33)).toBe('solid image transition text solid');
    expect(r.distinct).toBe(40);
    expect(r.glError).toBe(0);
  });

  test('a compound clip that plays backwards, faster, slower or held shows the frames of its sequence that fall on its own', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit } = window as any;
      const s = await kit.scene();
      const all = Object.keys(s.p.clips);
      // The clip as changed, and for a frame of it the frame of the scene that it shows there.
      const clocks: Record<string, [Record<string, unknown>, (f: number) => number]> = {
        backwards: [{ reverse: true }, (f) => 39 - f],
        'twice as fast': [{ speed: 2, duration: 20 }, (f) => 2 * f],
        'half as fast': [{ speed: 0.5 }, (f) => Math.floor(f / 2)],
        held: [{ freeze: true, sourceIn: 17 / 30 }, () => 17],
      };
      const out: { name: string; frame: number; diff: Diff; other: number }[] = [];
      for (const [name, [init, shows]] of Object.entries(clocks)) {
        const grouped = kit.group(s.p, all, 'X', init);
        for (const frame of [0, 1, 6, 9, 17, 19, 30, 39]) {
          if (frame >= grouped.clips['X-clip'].duration) continue;
          const there = (await kit.render(grouped, frame)).pixels;
          out.push({
            name,
            frame,
            diff: kit.diff((await kit.render(s.p, shows(frame))).pixels, there),
            // The scene moves: a frame of it two further on is another picture.
            other: kit.diff((await kit.render(s.p, Math.min(39, shows(frame) + 2))).pixels, there).pixels,
          });
        }
      }
      return out;
    });
    expect(r).toHaveLength(8 + 6 + 8 + 8);
    for (const row of r) {
      const what = `${row.name}, frame ${row.frame}`;
      expect(row.diff, what).toEqual(NOTHING);
      if (row.name === 'backwards' ? row.frame > 0 : row.name !== 'held' && row.frame < 30)
        expect(row.other, what).toBeGreaterThan(100);
    }
  });

  test('a compound clip that plays at another speed draws on every frame what it drew, wherever it is cut and trimmed', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const s = await kit.scene();
      const all = Object.keys(s.p.clips);
      const ways: Record<string, Record<string, unknown>> = {
        'half as fast': { speed: 0.5 },
        'half as fast, backwards': { speed: 0.5, reverse: true },
        'a little slower, backwards': { speed: 0.8, reverse: true },
        'half as fast again': { speed: 1.5, duration: 26 },
      };
      const out: { name: string; frame: number; diff: Diff; drawn: number }[] = [];
      const pieces: Record<string, number[][]> = {};
      for (const [name, init] of Object.entries(ways)) {
        const whole = kit.group(s.p, all, 'X', init);
        // Cut four times with the operation, two of the cuts next to one another, and the first
        // piece trimmed at its head.
        let cut = whole;
        for (const at of [7, 21, 13, 14]) {
          const under = Object.values(cut.clips as Record<string, any>).find(
            (c) => c.start < at && at < c.start + c.duration,
          );
          cut = core.applyEdits(cut, core.splitClips(cut, [under.id], at).edits);
        }
        cut = core.applyEdits(cut, core.trimClips(cut, ['X-clip'], 'start', 3));
        pieces[name] = Object.values(cut.clips as Record<string, any>)
          .map((c) => [c.start, c.start + c.duration])
          .sort((a, b) => a[0] - b[0]);
        for (let frame = 3; frame < whole.clips['X-clip'].duration; frame++) {
          const now = (await kit.render(cut, frame)).pixels;
          const diff = kit.diff((await kit.render(whole, frame)).pixels, now);
          out.push({ name, frame, diff, drawn: kit.unlike(now, [0, 0, 0]) });
        }
      }
      return { out, pieces };
    });
    for (const [name, pieces] of Object.entries(r.pieces)) {
      const end = name === 'half as fast again' ? 26 : 40;
      expect(pieces, name).toEqual([
        [3, 7],
        [7, 13],
        [13, 14],
        [14, 21],
        [21, end],
      ]);
    }
    expect(r.out).toHaveLength(3 * 37 + 23);
    for (const row of r.out) expect(row.diff, `${row.name}, frame ${row.frame}`).toEqual(NOTHING);
    // None of them is empty.
    expect(Math.min(...r.out.map((row) => row.drawn))).toBeGreaterThan(3000);
  });

  test('a title is held at rest only on the timeline being drawn, not inside a compound clip on it', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const s = await kit.scene();
      // The title slides up into place over its first 20 frames.
      const p = core.applyEdits(s.p, [
        kit.edit.patch('title', {
          text: { ...s.p.clips.title.text, animIn: { type: 'slideUp', duration: 20 } },
        }),
      ]);
      const grouped = kit.group(p, Object.keys(p.clips));
      const opened = core.viewOf(grouped, 'X');
      const shot = async (project: any, atRest: string | null) => {
        lab.compositor.atRest = atRest;
        try {
          return (await kit.render(project, 4)).pixels;
        } finally {
          lab.compositor.atRest = null;
        }
      };
      const moving = await shot(p, null);
      const resting = await shot(p, 'title');
      return {
        apart: kit.diff(moving, resting).pixels,
        // On the main timeline the title is inside the compound clip: it goes on moving.
        inside: kit.diff(moving, await shot(grouped, 'title')),
        insideFree: kit.diff(moving, await shot(grouped, null)),
        // Opened, it is a clip of the timeline drawn, and rests.
        opened: kit.diff(resting, await shot(opened, 'title')),
        openedFree: kit.diff(moving, await shot(opened, null)),
      };
    });
    expect(r.apart).toBeGreaterThan(200);
    expect(r.inside).toEqual(NOTHING);
    expect(r.insideFree).toEqual(NOTHING);
    expect(r.opened).toEqual(NOTHING);
    expect(r.openedFree).toEqual(NOTHING);
  });

  test('on render targets of 8 bits, where there are no float targets, grouped is flat as well', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit, lab } = window as any;
      const { core, engine } = lab;
      // The lab again, on a compositor that was told to do without float targets.
      lab.sources.dispose();
      lab.library.dispose();
      lab.compositor.dispose();
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      lab.compositor = new engine.Compositor(canvas, { float: false });
      lab.compositor.setSize(kit.W, kit.H);
      lab.library = new engine.MediaLibrary(lab.resolver);
      lab.sources = new engine.SourceManager(lab.compositor.glx, lab.library);
      const out: { name: string; frame: number; one: Diff; opened: Diff; picture: number }[] = [];
      const scenes = {
        black: await kit.scene(),
        'black, nothing under': await kit.scene({}, false),
        coloured: await kit.scene({ background: '#406080' }),
      };
      for (const [name, s] of Object.entries(scenes) as [string, any][]) {
        const grouped = kit.group(s.p, Object.keys(s.p.clips));
        for (const frame of [0, 5, 17, 34, 39]) {
          const flat = (await kit.render(s.p, frame)).pixels;
          const one = (await kit.render(grouped, frame)).pixels;
          out.push({
            name,
            frame,
            one: kit.diff(flat, one),
            opened: kit.diff(one, (await kit.render(core.viewOf(grouped, 'X'), frame)).pixels),
            picture: kit.unlike(flat, kit.at(flat, 2, 2)),
          });
        }
      }
      return { out, float: lab.compositor.glx.useFloat, glError: lab.compositor.gl.getError() };
    });
    expect(r.float).toBe(false);
    expect(r.out).toHaveLength(15);
    for (const row of r.out) {
      const what = `${row.name}, frame ${row.frame}`;
      expect(row.one, what).toEqual(NOTHING);
      expect(row.opened, what).toEqual(NOTHING);
      expect(row.picture, what).toBeGreaterThan(3000);
    }
    expect(r.glError).toBe(0);
  });
});

test.describe('compound clips made, cut and taken apart by the operations: the same picture', () => {
  /**
   * Give the page `window.ops`: the editing operations themselves, applied to the snapshots the kit
   * makes. Nothing here writes a compound clip by hand.
   */
  async function openOps(page: Page): Promise<void> {
    await openKit(page);
    await page.evaluate(() => {
      const { kit, lab } = window as any;
      const { core } = lab;
      const apply = (p: any, edits: unknown[]) => core.applyEdits(p, edits);

      /** `p` with the clips `ids` made into a compound clip: the project, the sequence, its picture. */
      const make = (p: any, ids: string[]) => {
        const r = core.makeCompound(p, ids, { now: 0 });
        if (core.isRefused(r)) throw new Error(r.refused);
        if (r.created.length !== 1) throw new Error('a picture and nothing else was expected');
        return { q: apply(p, r.edits), seq: r.seq as string, clip: r.created[0] as string, notes: r.notes };
      };

      /** `q` with the compound clip `clip` taken apart. */
      const apart = (q: any, clip: string) => {
        const r = core.takeApart(q, clip);
        if (core.isRefused(r)) throw new Error(r.refused);
        return { p: apply(q, r.edits), dropped: r.dropped, notes: r.notes };
      };

      /** `p` with only the clips `ids` left on it. */
      const only = (p: any, ids: string[]) =>
        apply(
          p,
          core.deleteClips(
            p,
            Object.keys(p.clips).filter((id) => !ids.includes(id)),
          ),
        );

      /** The clips `ids` of `p` cut down to the frames `from` to `to`, each with the trim operation. */
      const window_ = (p: any, ids: string[], from: number, to: number) => {
        let out = p;
        for (const id of ids) {
          const head = Math.max(0, from - out.clips[id].start);
          if (head) out = apply(out, core.trimClips(out, [id], 'start', head));
          const end = out.clips[id].start + out.clips[id].duration;
          if (end > to) out = apply(out, core.trimClips(out, [id], 'end', to - end));
        }
        return out;
      };

      /** The clips `ids` of `p`, each `by` frames later on its own track. */
      const later = (p: any, ids: string[], by: number) =>
        apply(
          p,
          core.placeClips(
            p,
            ids.map((id) => ({ id, start: p.clips[id].start + by, trackId: p.clips[id].trackId })),
          ),
        );

      /** The clips of the main timeline of `p` that show a sequence, as [start, end, first frame inside]. */
      const showing = (p: any) =>
        Object.values(p.clips as Record<string, any>)
          .filter((c) => c.seqId != null)
          .map((c) => [c.start, c.start + c.duration, core.secondsToFrame(c.sourceIn, p.settings)])
          .sort((a, b) => a[0] - b[0]);

      /**
       * Frame `frame` of the flat project against the same frame of the one with the compound clip.
       * `inner` is the frame of the sequence the compound clip shows there, or null where it shows
       * none: with it, the pixels the sequence covers only partly are told from the rest.
       */
      const compare = async (flat: any, grouped: any, seq: string, frame: number, inner: number | null) => {
        const a = (await kit.render(flat, frame)).pixels;
        const b = (await kit.render(grouped, frame)).pixels;
        const cover = inner === null ? null : await kit.cover(grouped, seq, inner);
        return {
          frame,
          all: kit.diff(a, b),
          unblended: kit.diff(a, b, (i: number) => !cover || cover[i] !== 'part'),
          part: cover ? cover.filter((c: string) => c === 'part').length : 0,
          picture: kit.unlike(a, kit.at(a, 2, 2)),
        };
      };

      (window as any).ops = { apply, make, apart, only, window: window_, later, showing, compare };
    });
  }

  interface Row {
    name: string;
    frame: number;
    all: Diff;
    unblended: Diff;
    part: number;
    picture: number;
  }

  test('clips made into a compound clip with all that lies under them: no pixel changes, made, opened or taken apart', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openOps(page);
    const r = await page.evaluate(async () => {
      const { kit, ops, lab } = window as any;
      const out: {
        name: string;
        frame: number;
        made: Diff;
        opened: Diff;
        apart: Diff;
        picture: number;
      }[] = [];
      const shapes: {
        name: string;
        before: number;
        after: number;
        left: number;
        notes: string[];
        dropped: string[];
      }[] = [];
      const scenes = {
        black: await kit.scene(),
        'black, nothing under': await kit.scene({}, false),
        coloured: await kit.scene({ background: '#406080' }),
      };
      for (const [which, s] of Object.entries(scenes) as [string, any][]) {
        const ids = Object.keys(s.p.clips);
        const groups: Record<string, string[]> = { everything: ids };
        if (ids.includes('floor')) groups['the lower two'] = ['floor', 'pic'];
        for (const [group, chosen] of Object.entries(groups)) {
          const name = `${which}: ${group}`;
          const made = ops.make(s.p, chosen);
          const inside = lab.core.viewOf(made.q, made.seq);
          const alone = ops.only(s.p, chosen);
          const back = ops.apart(made.q, made.clip);
          shapes.push({
            name,
            before: ids.length,
            after: Object.keys(back.p.clips).length,
            left: ops.showing(back.p).length,
            notes: [...made.notes, ...back.notes],
            dropped: back.dropped,
          });
          for (const frame of [0, 5, 17, 34, 39]) {
            const flat = (await kit.render(s.p, frame)).pixels;
            out.push({
              name,
              frame,
              made: kit.diff(flat, (await kit.render(made.q, frame)).pixels),
              opened: kit.diff(
                (await kit.render(alone, frame)).pixels,
                (await kit.render(inside, frame)).pixels,
              ),
              apart: kit.diff(flat, (await kit.render(back.p, frame)).pixels),
              picture: kit.unlike(flat, kit.at(flat, 2, 2)),
            });
          }
        }
      }
      return { out, shapes, glError: lab.compositor.gl.getError() };
    });
    expect(r.out).toHaveLength(25);
    for (const row of r.out) {
      const what = `${row.name}, frame ${row.frame}`;
      // The compound clip on the timeline against the clips it was made of.
      expect(row.made, what).toEqual(NOTHING);
      // What is seen with the compound clip open against those clips on a timeline of their own.
      expect(row.opened, what).toEqual(NOTHING);
      // And the clips that come out of it against the clips that went in.
      expect(row.apart, what).toEqual(NOTHING);
      expect(row.picture, what).toBeGreaterThan(3000);
    }
    for (const s of r.shapes) {
      expect([s.name, s.after, s.left]).toEqual([s.name, s.before, 0]);
      expect([s.notes, s.dropped]).toEqual([[], []]);
    }
    expect(r.glError).toBe(0);
    expect(errors).toEqual([]);
  });

  test('see-through clips made into a compound clip over other clips: a step apart at most where they are see-through, and none once taken apart', async ({
    page,
  }) => {
    // The same reordering of the rounding as when the compound clip is written by hand (see the
    // test of that above): it is there while the compound clip is, and gone with it. Opened, the
    // compound clip is drawn the way a clip that shows it draws it, so what is seen there is the
    // picture of that clip to the pixel, and the clips inside on a timeline of their own to within
    // the same step.
    await openOps(page);
    const r = await page.evaluate(async () => {
      const { kit, ops, lab } = window as any;
      const made: Row[] = [];
      const opened: Row[] = [];
      const exact: { name: string; frame: number; opened: Diff; apart: Diff }[] = [];
      const scenes = {
        'over a solid': await kit.scene({ background: '#406080' }),
        'over a coloured background': await kit.scene({ background: '#406080' }, false),
      };
      for (const [which, s] of Object.entries(scenes) as [string, any][]) {
        for (const chosen of [
          ['pic', 'shape', 'title'],
          ['pic', 'shape'],
          ['shape', 'title'],
        ]) {
          const name = `${chosen.join(' + ')} ${which}`;
          const m = ops.make(s.p, chosen);
          const inside = lab.core.viewOf(m.q, m.seq);
          const back = ops.apart(m.q, m.clip);
          for (const frame of [5, 17, 34]) {
            made.push({ name, ...(await ops.compare(s.p, m.q, m.seq, frame, frame)) });
            opened.push({ name, ...(await ops.compare(ops.only(s.p, chosen), inside, m.seq, frame, frame)) });
            const flat = (await kit.render(s.p, frame)).pixels;
            exact.push({
              name,
              frame,
              opened: kit.diff(
                (await kit.render(ops.only(m.q, [m.clip]), frame)).pixels,
                (await kit.render(inside, frame)).pixels,
              ),
              apart: kit.diff(flat, (await kit.render(back.p, frame)).pixels),
            });
          }
        }
      }
      return { made, opened, exact };
    });
    expect(r.made).toHaveLength(18);
    expect(r.opened).toHaveLength(18);
    for (const row of [...r.made, ...r.opened]) {
      const what = `${row.name}, frame ${row.frame}`;
      expect(row.all.max, what).toBeLessThanOrEqual(1);
      expect(row.unblended, what).toEqual(NOTHING);
      expect(row.all.pixels, what).toBeLessThan(row.part / 8);
    }
    expect(Math.max(...r.made.map((row) => row.all.pixels))).toBeGreaterThan(100);
    for (const row of r.exact) {
      const what = `${row.name}, frame ${row.frame}`;
      // Open, against the compound clip alone on the timeline.
      expect(row.opened, what).toEqual(NOTHING);
      // Taken apart, the clips are clips of the timeline again, on tracks in the order they were in.
      expect(row.apart, what).toEqual(NOTHING);
    }
  });

  test('a compound clip that is split, trimmed or moved shows what the clips inside show when they are cut or moved the same way', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openOps(page);
    const r = await page.evaluate(async () => {
      const { kit, ops, lab } = window as any;
      const { core } = lab;
      const rows: (Row & { exact: boolean })[] = [];
      const shown: Record<string, number[][]> = {};
      const s = await kit.scene({ background: '#406080' });
      const cases: [string, string[], boolean][] = [
        // With all that lies under them: the same arithmetic, so the same pixels.
        ['everything', Object.keys(s.p.clips), true],
        ['the lower two', ['floor', 'pic'], true],
        // See-through clips over a solid: the reordered rounding, where they are see-through.
        ['pic + shape over the solid', ['pic', 'shape'], false],
      ];
      for (const [group, chosen, exact] of cases) {
        const m = ops.make(s.p, chosen);
        const add = async (name: string, flat: any, grouped: any, frames: [number, number | null][]) => {
          shown[`${group}: ${name}`] = ops.showing(grouped);
          for (const [frame, inner] of frames) {
            rows.push({
              name: `${group}: ${name}`,
              exact,
              ...(await ops.compare(flat, grouped, m.seq, frame, inner)),
            });
          }
        };

        // Split at frame 17: both pieces show what the two pieces of each clip show.
        await add(
          'split',
          ops.apply(s.p, core.splitClips(s.p, chosen, 17).edits),
          ops.apply(m.q, core.splitClips(m.q, [m.clip], 17).edits),
          [0, 16, 17, 18, 34, 39].map((f) => [f, f]),
        );

        // Trimmed by six frames at the head and seven at the tail: frames 6 to 33.
        let trimmed = ops.apply(m.q, core.trimClips(m.q, [m.clip], 'start', 6));
        trimmed = ops.apply(trimmed, core.trimClips(trimmed, [m.clip], 'end', -7));
        await add('trim', ops.window(s.p, chosen, 6, 33), trimmed, [
          [3, null],
          [6, 6],
          [17, 17],
          [32, 32],
          [33, null],
          [36, null],
        ]);

        // Moved nine frames later: frame 9 of the timeline shows the first frame inside.
        const at = m.q.clips[m.clip];
        await add(
          'move',
          ops.later(s.p, chosen, 9),
          ops.apply(m.q, core.placeClips(m.q, [{ id: m.clip, start: at.start + 9, trackId: at.trackId }])),
          [
            [3, null],
            [9, 0],
            [14, 5],
            [26, 17],
            [43, 34],
            [48, 39],
          ],
        );

        // Split, and the second piece moved thirty frames later, away from the first.
        const first = ops.apply(m.q, core.splitClips(m.q, [m.clip], 17).edits);
        const second = Object.values(first.clips as Record<string, any>).find(
          (c) => c.seqId === m.seq && c.start === 17,
        );
        const flatSplit = ops.apply(s.p, core.splitClips(s.p, chosen, 17).edits);
        const rights = Object.values(flatSplit.clips as Record<string, any>)
          .filter((c) => c.start >= 17 && !Object.hasOwn(s.p.clips, c.id))
          .map((c) => c.id);
        await add(
          'split, and the second piece moved',
          ops.later(flatSplit, rights, 30),
          ops.apply(first, core.placeClips(first, [{ id: second.id, start: 47, trackId: second.trackId }])),
          [
            [16, 16],
            [17, null],
            [47, 17],
            [60, 30],
            [69, 39],
          ],
        );
      }
      return { rows, shown, glError: lab.compositor.gl.getError() };
    });

    // The operations did to the compound clip what the test says they did.
    for (const group of ['everything', 'the lower two', 'pic + shape over the solid']) {
      expect(r.shown[`${group}: split`]).toEqual([
        [0, 17, 0],
        [17, 40, 17],
      ]);
      expect(r.shown[`${group}: trim`]).toEqual([[6, 33, 6]]);
      expect(r.shown[`${group}: move`]).toEqual([[9, 49, 0]]);
      expect(r.shown[`${group}: split, and the second piece moved`]).toEqual([
        [0, 17, 0],
        [47, 70, 17],
      ]);
    }
    expect(r.rows).toHaveLength(3 * 23);
    for (const row of r.rows) {
      const what = `${row.name}, frame ${row.frame}`;
      if (row.exact) expect(row.all, what).toEqual(NOTHING);
      else {
        expect(row.all.max, what).toBeLessThanOrEqual(1);
        expect(row.unblended, what).toEqual(NOTHING);
        // And only a few of the pixels the sequence covers partly: none where it shows nothing.
        expect(row.all.pixels, what).toBeLessThanOrEqual(row.part / 8);
      }
    }
    // The frames compared have pictures in them, and the see-through case does differ somewhere.
    expect(Math.min(...r.rows.map((row) => row.picture))).toBeGreaterThan(3000);
    expect(Math.max(...r.rows.filter((row) => !row.exact).map((row) => row.all.pixels))).toBeGreaterThan(0);
    expect(r.glError).toBe(0);
    expect(errors).toEqual([]);
  });
});
