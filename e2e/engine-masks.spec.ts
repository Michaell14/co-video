import { expect, test } from '@playwright/test';
import { openKit } from './picture-kit';

/** Masks that move, as they are drawn. That they stay on the picture is held by `mask-moves.test.ts` of the core. */
test.describe('render engine: masks that move', () => {
  test('are drawn where their keyframes say, on a clip, an adjustment layer and under a transition', async ({
    page,
  }) => {
    await openKit(page, 640, 360);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const pic = await kit.still('white', 640, 360, (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, 640, 360);
      });
      const mask = {
        ...core.DEFAULT_MASK,
        type: 'rect',
        x: 0.1,
        y: 0.5,
        w: 0.1,
        h: 0.2,
        radius: 0,
        feather: 0,
      };
      const line = (a: number, b: number) => [
        { t: 0, v: a, e: 'linear' },
        { t: 20, v: b, e: 'linear' },
      ];
      const keyframes = {
        'mask:x': line(0.1, 0.9),
        'mask:y': line(0.5, 0.2),
        'mask:w': line(0.1, 0.2),
        'mask:h': line(0.2, 0.1),
        'mask:rotation': line(0, 90),
      };
      /** The middle of what is light, and how much of it there is. */
      const light = async (p: any, frame: number, dark = false): Promise<number[]> => {
        const { px } = await kit.shoot(p, frame);
        let [n, sx, sy] = [0, 0, 0];
        for (let i = 0; i < px.length; i += 4) {
          const v = Math.max(0, (dark ? 255 - px[i] : px[i]) - 5) * 1.02;
          const o = i / 4;
          n += v / 255;
          sx += ((o % 640) + 0.5) * (v / 255);
          sy += (Math.floor(o / 640) + 0.5) * (v / 255);
        }
        return [sx / n / 640, sy / n / 360, n / 640 / 360].map((v) => Math.round(v * 1000) / 1000);
      };
      const own = kit.project([pic], [{ assetId: 'white', mask, keyframes }]);
      const layer = kit.project(
        [pic],
        [{ assetId: 'white' }, { type: 'adjustment', mask, keyframes, effects: [kit.fx('invert')] }],
      );
      const out: Record<string, number[][]> = { own: [], layer: [], cut: [] };
      const [first] = Object.values(own.clips) as any[];
      const cut = core.applyEdits(own, core.splitClips(own, [first.id], 10).edits);
      for (const f of [0, 10, 20, 35]) {
        out.own.push(await light(own, f));
        out.layer.push(await light(layer, f, true));
        out.cut.push(await light(cut, f));
      }
      return out;
    });
    expect(r.own).toEqual([
      [0.1, 0.5, 0.02],
      [0.5, 0.35, expect.closeTo(0.0225, 2)],
      [0.9, 0.2, 0.02],
      [0.9, 0.2, 0.02],
    ]);
    expect(r.layer).toEqual(r.own);
    expect(r.cut).toEqual(r.own);
  });
});
