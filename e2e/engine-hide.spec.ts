import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';
import { openKit } from './picture-kit';

/**
 * Hidden areas, as they are drawn. Somebody relies on what is hidden being gone,
 * so it is measured on a picture in which every pixel of what is to be hidden says that it is there.
 */
test.describe('render engine: hidden areas', () => {
  test('nothing of what is hidden is left inside the outline, at any size of the picture, and nothing else changes', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page, 640, 360);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      // A chessboard of single pixels in red and blue on the left of a grey picture, so that any pixel
      // that comes through is one of the two, and what covers it is neither.
      const secret = await kit.still('secret', 640, 360, (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#808080';
        g.fillRect(0, 0, 640, 360);
        for (let y = 0; y < 360; y++)
          for (let x = 0; x < 640; x++) {
            g.fillStyle = (x + y) % 2 ? '#ff0000' : '#0000ff';
            g.fillRect(x, y, 1, 1);
          }
      });
      const out: any[] = [];
      for (const style of ['blocks', 'blur', 'solid'])
        for (const shape of ['oval', 'rect'])
          for (const more of [
            {},
            { scaleX: 1.7, scaleY: 1.7, x: 0.1 },
            { scaleX: 0.45, scaleY: 0.45 },
            { rotation: 33, flipH: true },
          ]) {
            const bare = kit.project([secret], [{ assetId: 'secret', ...more }]);
            const area = { x: 0.45, y: 0.55, w: 0.2, h: 0.4 };
            const made = core.hideArea(bare, 'clip0', 0, { style, shape, area, strength: 0 });
            const p = core.applyEdits(bare, made.edits);
            const before = await kit.shoot(bare);
            const after = await kit.shoot(p);
            const { corners } = core.hiddenAt(p, p.clips.clip0, made.effectId, 0);
            const [a, b, , d] = corners.map(([x, y]: number[]) => [x * 640, y * 360]);
            const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], d[0] - a[0], d[1] - a[1]];
            let through = 0;
            let changed = 0;
            let inside = 0;
            for (let y = 0; y < 360; y++)
              for (let x = 0; x < 640; x++) {
                const [px, py] = [x + 0.5 - a[0], y + 0.5 - a[1]];
                const u = (px * ux + py * uy) / (ux * ux + uy * uy) - 0.5;
                const v = (px * vx + py * vy) / (vx * vx + vy * vy) - 0.5;
                const within =
                  shape === 'oval' ? u * u + v * v <= 0.25 : Math.max(Math.abs(u), Math.abs(v)) <= 0.5;
                const i = (y * 640 + x) * 4;
                if (within) {
                  inside++;
                  const [red, , blue] = after.px.slice(i, i + 3);
                  if (Math.abs(red - blue) > 40) through++;
                } else if (
                  Math.hypot(
                    Math.max(0, Math.abs(u) - 0.5) * Math.hypot(ux, uy),
                    Math.max(0, Math.abs(v) - 0.5) * Math.hypot(vx, vy),
                  ) > 6
                )
                  for (let k = 0; k < 3; k++)
                    changed = Math.max(changed, Math.abs(after.px[i + k] - before.px[i + k]));
              }
            out.push({ what: `${style} ${shape} ${JSON.stringify(more)}`, through, changed, inside });
          }
      return out;
    });
    expect(r).toHaveLength(24);
    for (const { what, through, changed, inside } of r) {
      expect(inside, what).toBeGreaterThan(2000);
      expect(through, what).toBe(0);
      expect(changed, what).toBeLessThanOrEqual(1);
    }
    expect(errors).toEqual([]);
  });

  test('blocks and blur hold no more than a few means, also at the weakest, and a small preview shows the same', async ({
    page,
  }) => {
    await openKit(page, 1280, 720);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      // Two pictures that differ in everything finer than an eighth of the area, and in nothing else:
      // letters in place of a field of the grey they come to.
      const paint = (letters: boolean) => (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#404040';
        g.fillRect(0, 0, 1280, 720);
        for (let y = 0; y < 720; y += 4)
          for (let x = 0; x < 1280; x += 4) {
            g.fillStyle = !letters ? '#808080' : (x / 4 + ((y / 4) % 3)) % 2 ? '#ffffff' : '#010101';
            g.fillRect(x, y, 4, 4);
          }
      };
      const one = await kit.still('letters', 1280, 720, paint(true));
      const other = await kit.still('plain', 1280, 720, paint(false));
      const out: any = { apart: {}, sizes: {}, within: {} };
      for (const style of ['blocks', 'blur']) {
        const shot = async (asset: any, area: object): Promise<any> => {
          const p = kit.project([asset], [{ assetId: asset.id }]);
          return core.applyEdits(
            p,
            core.hideArea(p, 'clip0', 0, { style, shape: 'rect', strength: 0, area }).edits,
          );
        };
        const area = { x: 0.5, y: 0.5, w: 0.5, h: 0.6 };
        const [a, b] = [await kit.shoot(await shot(one, area)), await kit.shoot(await shot(other, area))];
        let most = 0;
        for (let y = 160; y < 560; y++)
          for (let x = 330; x < 950; x++)
            most = Math.max(most, Math.abs(a.px[(y * 1280 + x) * 4] - b.px[(y * 1280 + x) * 4]));
        out.apart[style] = most;
        const scene = await kit.still(`scene${style}`, 1280, 720, kit.scene);
        const q = await shot(scene, area);
        const large = await kit.shoot(q);
        // Eight blocks across, of 80 pixels, and each of them of one colour but for the dither.
        let within = 0;
        const blocks = new Set<string>();
        for (let j = -2; j < 2; j++)
          for (let i = -4; i < 4; i++) {
            const first = ((362 + j * 80) * 1280 + 642 + i * 80) * 4;
            blocks.add(large.px.slice(first, first + 3).join());
            for (let y = 0; y < 76; y++)
              for (let x = 0; x < 76; x++)
                for (let k = 0; k < 3; k++)
                  within = Math.max(
                    within,
                    Math.abs(large.px[first + (y * 1280 + x) * 4 + k] - large.px[first + k]),
                  );
          }
        out.within[style] = [within, blocks.size];
        // The same project in a preview a quarter of the size.
        lab.compositor.setSize(320, 180);
        const small = await kit.shoot(q);
        let off = 0;
        for (let y = 42; y < 138; y++)
          for (let x = 84; x < 236; x++) {
            const [i, j] = [(y * 320 + x) * 4, ((y * 4 + 2) * 1280 + x * 4 + 2) * 4];
            // At the border of two blocks a pixel of the small one is half of each.
            const flat = [-3, 3].every((d) =>
              [0, 1, 2].every(
                (k) =>
                  Math.abs(large.px[j + d * 4 + k] - large.px[j + k]) < 3 &&
                  Math.abs(large.px[j + d * 5120 + k] - large.px[j + k]) < 3,
              ),
            );
            if (flat)
              for (let k = 0; k < 3; k++) off = Math.max(off, Math.abs(small.px[i + k] - large.px[j + k]));
          }
        out.sizes[style] = off;
        lab.compositor.setSize(1280, 720);
      }
      return out;
    });
    expect(r.apart.blocks).toBeLessThanOrEqual(6);
    expect(r.apart.blur).toBeLessThanOrEqual(6);
    expect(r.within.blocks[0]).toBeLessThanOrEqual(2);
    expect(r.within.blocks[1]).toBeGreaterThan(20);
    expect(r.sizes.blocks).toBeLessThanOrEqual(6);
    expect(r.sizes.blur).toBeLessThanOrEqual(6);
  });

  test('it stays on what it hides while the clip is zoomed, and under a title; a layer covers the title too', async ({
    page,
  }) => {
    await openKit(page, 640, 360);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const pic = await kit.still('dot', 640, 360, (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#202020';
        g.fillRect(0, 0, 640, 360);
        g.fillStyle = '#ff0000';
        g.fillRect(180, 100, 40, 40);
      });
      const text = { ...core.DEFAULT_TEXT, content: '████', size: 0.2, color: '#00ff00' };
      const bare = kit.project(
        [pic],
        [{ assetId: 'dot' }, { type: 'text', text, x: 200 / 640 - 0.5, y: 120 / 360 - 0.5 }],
      );
      const area = { x: 200 / 640, y: 120 / 360, w: 0.12, h: 0.2 };
      const hidden = core.applyEdits(bare, core.hideArea(bare, 'clip0', 0, { style: 'solid', area }).edits);
      const zoomed = core.applyEdits(
        hidden,
        core.zoomTo(hidden, 'clip0', 0, { x: 0.4, y: 0.4, size: 0.5 }).edits,
      );
      const red = async (p: any, frame: number): Promise<number> => {
        const { px } = await kit.shoot({ ...p, clips: { clip0: p.clips.clip0 } }, frame);
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] > 80 && px[i + 1] < 60) n++;
        return n;
      };
      const reds = [await red(bare, 0)];
      for (const f of [0, 5, 9, 14, 30]) reds.push(await red(zoomed, f));
      const green = async (p: any): Promise<number> => kit.at((await kit.shoot(p)).px, area.x, area.y)[1];
      const all = (titles: string) =>
        core.applyEdits(bare, core.hideOverAll(bare, 0, 40, { style: 'solid', area, titles }).edits);
      return {
        reds,
        green: [await green(bare), await green(hidden), await green(all('seen')), await green(all('hidden'))],
      };
    });
    expect(r.reds).toEqual([1600, 0, 0, 0, 0, 0]);
    expect(r.green.map((g) => g > 200)).toEqual([true, true, true, false]);
  });
});

test.describe('render engine: what is hidden stays hidden', () => {
  test('wherever the effect stands in the list, on the copy behind the clip, and when it cannot be drawn', async ({
    page,
  }) => {
    await openKit(page, 640, 360);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const pic = await kit.still('dot', 640, 360, (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#202020';
        g.fillRect(0, 0, 640, 360);
        g.fillStyle = '#ff0000';
        g.fillRect(120, 100, 60, 60);
      });
      const red = async (effects: any[], more: object = {}): Promise<number> => {
        const { px } = await kit.shoot(kit.project([pic], [{ assetId: 'dot', effects, ...more }]));
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] > px[i + 1] + 24) n++;
        return n;
      };
      const [x, y] = [150 / 640, 130 / 360];
      const hide = kit.fx('hideArea', { style: 'solid', shape: 'rect', x, y, w: 0.11, h: 0.19 });
      const mirror = kit.fx('mirror');
      const out = {
        bare: [await red([]), await red([mirror]), await red([], { fit: 'blur', scaleX: 0.5, scaleY: 0.5 })],
        hidden: [
          await red([hide]),
          await red([hide, mirror]),
          await red([mirror, hide]),
          await red([hide], { fit: 'blur', scaleX: 0.5, scaleY: 0.5 }),
        ],
        broken: 0,
        light: 0,
      };
      // A driver that does not take the shader.
      const { glx } = lab.compositor;
      const own = glx.tryProgram;
      glx.tryProgram = (key: string, source: () => string) =>
        key.startsWith('fx:hideArea') ? null : own.call(glx, key, source);
      out.broken = await red([hide]);
      const p = kit.project([pic], [{ assetId: 'dot', effects: [hide] }]);
      out.light = Math.max(...kit.at((await kit.shoot(p)).px, 0.7, 0.7));
      return out;
    });
    for (const n of r.bare) expect(n).toBeGreaterThan(500);
    expect(r.hidden).toEqual([0, 0, 0, 0]);
    expect([r.broken, r.light]).toEqual([0, 0]);
  });

  test('in the exported film too, on every frame of what moves, in a compound clip, backwards and at another speed', async ({
    page,
  }) => {
    await openKit(page, 640, 360);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      // The file: something red that goes across a grey picture in 40 frames.
      const board = await kit.still('red', 640, 360, (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#ff0000';
        g.fillRect(0, 0, 640, 360);
      });
      const ground = await kit.still('ground', 640, 360, (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#707070';
        g.fillRect(0, 0, 640, 360);
      });
      const line = (a: number, b: number) => [
        { t: 0, v: a, e: 'linear' },
        { t: 39, v: b, e: 'linear' },
      ];
      const settings = {
        container: 'webm',
        videoCodec: 'vp9',
        audioCodec: 'opus',
        width: 640,
        height: 360,
        fpsNum: 30,
        fpsDen: 1,
        videoBitrate: 4_000_000,
        audioBitrate: 96_000,
        range: null,
        includeVideo: true,
        includeAudio: false,
        dynamicRange: 'sdr',
        keyFrameInterval: 1,
        hardwareAcceleration: 'no-preference',
      };
      const film = async (p: any, id: string): Promise<any> => {
        const out = await lab.exportBase64(p, settings);
        return lab.addFile(id, `data:${out.mimeType};base64,${out.base64}`, `${id}.webm`);
      };
      const moving = kit.project(
        [ground, board],
        [
          { assetId: 'ground' },
          {
            assetId: 'red',
            scaleX: 0.1,
            scaleY: 0.1,
            keyframes: { x: line(-0.35, 0.35), y: line(-0.2, 0.1) },
          },
        ],
      );
      const file = await film(moving, 'file');
      const count = async (p: any, frame: number): Promise<number> => {
        const { px } = await kit.shoot(p, frame);
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] > px[i + 1] + 50) n++;
        return n;
      };
      const bare = kit.project([file], [{ type: 'video', assetId: 'file' }]);
      const made = core.hideArea(bare, 'clip0', 0, {
        style: 'solid',
        shape: 'rect',
        area: { x: 0.15, y: 0.3, w: 0.15, h: 0.17 },
      });
      const keyframes = {
        [`fx:${made.effectId}:x`]: line(0.15, 0.85),
        [`fx:${made.effectId}:y`]: line(0.3, 0.6),
        scaleX: line(1, 1.3),
        scaleY: line(1, 1.3),
      };
      const hidden = core.applyEdits(bare, [
        ...made.edits,
        { op: 'updateClip', id: 'clip0', patch: { keyframes } },
      ]);
      const packed = core.applyEdits(hidden, core.makeCompound(hidden, ['clip0'], { now: 1 }).edits);
      const ways: Record<string, any> = {
        plain: hidden,
        packed,
        backwards: core.applyEdits(hidden, core.setSpeed(hidden, ['clip0'], 1, true)),
        slow: core.applyEdits(hidden, core.setSpeed(hidden, ['clip0'], 0.5)),
        slipped: core.applyEdits(
          core.applyEdits(hidden, core.trimClips(hidden, ['clip0'], 'end', -15)),
          core.slipClips(
            core.applyEdits(hidden, core.trimClips(hidden, ['clip0'], 'end', -15)),
            ['clip0'],
            9,
          ),
        ),
      };
      const out: Record<string, number[]> = { bare: [await count(bare, 0), await count(bare, 39)] };
      for (const [name, p] of Object.entries(ways)) {
        const done = await film(p, name);
        const seen = kit.project([done], [{ type: 'video', assetId: name, duration: 80 }]);
        const frames = Math.round(done.duration * 30);
        out[name] = [frames, 0];
        for (let f = 0; f < frames; f++) {
          if (f % 3 === 0) out[name][1] = Math.max(out[name][1], await count(p, f));
          out[name][1] = Math.max(out[name][1], await count(seen, f));
        }
      }
      return out;
    });
    for (const n of r.bare) expect(n).toBeGreaterThan(1500);
    expect(r).toEqual({
      bare: r.bare,
      plain: [40, 0],
      packed: [40, 0],
      backwards: [40, 0],
      slow: [80, 0],
      slipped: [25, 0],
    });
  });

  test('a hidden area stays on what it hides while the picture asked for is still being decoded', async ({
    page,
  }) => {
    await openKit(page, 640, 360);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const plain = (id: string, colour: string): Promise<any> =>
        kit.still(id, 640, 360, (g: CanvasRenderingContext2D) => {
          g.fillStyle = colour;
          g.fillRect(0, 0, 640, 360);
        });
      const line = (a: number, b: number) => [
        { t: 0, v: a, e: 'linear' },
        { t: 39, v: b, e: 'linear' },
      ];
      const thing = { scaleX: 0.1, scaleY: 0.1, keyframes: { x: line(-0.35, 0.35) } };
      const moving = kit.project(
        [await plain('ground', '#707070'), await plain('red', '#ff0000')],
        [{ assetId: 'ground' }, { assetId: 'red', ...thing }],
      );
      const { base64, mimeType } = await lab.exportBase64(moving, {
        ...{ container: 'webm', videoCodec: 'vp9', audioCodec: 'opus', width: 640, height: 360 },
        ...{ fpsNum: 30, fpsDen: 1, videoBitrate: 4_000_000, audioBitrate: 96_000, range: null },
        ...{ includeVideo: true, includeAudio: false, dynamicRange: 'sdr', keyFrameInterval: 1 },
      });
      const file = await lab.addFile('file', `data:${mimeType};base64,${base64}`, 'file.webm');
      const bare = kit.project([file], [{ type: 'video', assetId: 'file' }]);
      // So close round the thing that one frame of its way is more than there is to spare.
      const area = { x: 0.15, y: 0.5, w: 0.12, h: 0.17 };
      const { edits, effectId } = core.hideArea(bare, 'clip0', 0, { style: 'solid', shape: 'rect', area });
      const hidden = core.applyEdits(bare, [
        ...edits,
        {
          op: 'updateClip',
          id: 'clip0',
          patch: { keyframes: { [`fx:${effectId}:x`]: line(0.15, 0.85) } },
        },
      ]);
      /** What is red in the frame `to`, drawn at once while the frame `from` is up. */
      const rushed = async (p: any, from: number, to: number): Promise<number> => {
        await kit.shoot(p, from);
        lab.compositor.render(p, core.resolveFrame(p, to), lab.sources, {});
        const px = lab.compositor.readPixels();
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] > px[i + 1] + 50) n++;
        return n;
      };
      /** The same where the decoder is late by whatever lies between the two, be it a single frame. */
      const late = async (p: any, from: number, to: number): Promise<number> => {
        await kit.shoot(p, from);
        let up: any = null;
        const asked = { getTexture: (...of: any[]) => (up = lab.sources.getTexture(...of)) };
        lab.compositor.render(p, core.resolveFrame(p, from), asked, {});
        lab.compositor.render(p, core.resolveFrame(p, to), { getTexture: () => up }, {});
        const px = lab.compositor.readPixels();
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] > px[i + 1] + 50) n++;
        return n;
      };
      const steps = [
        [3, 30],
        [35, 2],
        [10, 14],
      ];
      const out: Record<string, number[]> = { bare: [], hidden: [], backwards: [] };
      const backwards = core.applyEdits(hidden, core.setSpeed(hidden, ['clip0'], 1, true));
      for (const [from, to] of steps) {
        out.bare.push(await rushed(bare, from, to));
        out.hidden.push(await rushed(hidden, from, to));
        out.backwards.push(await rushed(backwards, from, to));
      }
      const next = [
        [12, 13],
        [21, 20],
        [30, 32],
      ];
      for (const [from, to] of next) {
        out.bare.push(await late(bare, from, to));
        out.hidden.push(await late(hidden, from, to));
        out.backwards.push(await late(backwards, from, to));
      }
      return out;
    });
    for (const n of r.bare) expect(n).toBeGreaterThan(1500);
    const none = [0, 0, 0, 0, 0, 0];
    expect(r).toEqual({ bare: r.bare, hidden: none, backwards: none });
  });
});
