import type { Page } from '@playwright/test';
import { openLab } from './helpers';

/**
 * The engine lab with what the tests of pictures need besides: stills painted on the spot, projects
 * of one clip, and what was drawn, to be measured. In the page it is `window.kit`.
 */
export async function openKit(page: Page, width = 320, height = 180): Promise<void> {
  await openLab(page);
  await page.evaluate(
    ([W, H]) => {
      const { lab } = window as any;
      const { core } = lab;
      lab.init(W, H);

      /** A picture painted by `paint`, as an asset: a PNG, or a JPEG, which has no clear places. */
      const still = async (
        id: string,
        w: number,
        h: number,
        paint: (g: CanvasRenderingContext2D, w: number, h: number) => void,
        type = 'image/png',
      ): Promise<any> => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        paint(c.getContext('2d')!, w, h);
        const blob: Blob = await new Promise((res) => c.toBlob((b) => res(b!), type, 1));
        return lab.addFile(id, URL.createObjectURL(blob), `${id}.${type.slice(6)}`);
      };

      /**
       * A scene with what looks are judged by: a sky, leaves, three faces from light to dark, red,
       * green and blue cloth with folds, and a ramp of grey.
       */
      const scene = (g: CanvasRenderingContext2D, w: number, h: number): void => {
        const u = w / 320;
        g.scale(u, h / 180);
        const across = (x: number, y: number, r: number, b: number, from: string, to: string): void => {
          const shade = g.createLinearGradient(x, y, x + r, y + b);
          shade.addColorStop(0, from);
          shade.addColorStop(1, to);
          g.fillStyle = shade;
          g.fillRect(x, y, r, b);
        };
        across(0, 0, 320, 90, '#3d73c9', '#a9c8ec');
        across(0, 90, 320, 60, '#2f4a1c', '#7d9a45');
        for (const [i, [light, dark]] of [
          ['#f0c8a8', '#c08a68'],
          ['#c98f62', '#8a5638'],
          ['#7a4a30', '#3f2417'],
        ].entries())
          across(40 + i * 90, 30, 50, 60, light, dark);
        for (const [i, [light, dark]] of [
          ['#d64a3c', '#5e1c16'],
          ['#4fa050', '#1c451f'],
          ['#4668b8', '#1b2a52'],
        ].entries())
          across(40 + i * 90, 95, 50, 45, light, dark);
        across(0, 150, 320, 30, '#000000', '#ffffff');
      };

      /** A project of the render's own size, or of `settings`, with `clips` on tracks of their own, lowest first. */
      const project = (assets: any[], clips: any[], settings: object = {}): any => {
        const tracks = clips.map((_, i) => core.makeTrack('video', i));
        return core.applyEdits(core.emptyProject({ width: W, height: H, ...settings }), [
          ...tracks.map((track: any) => ({ op: 'addTrack', track })),
          ...assets.map((asset) => ({ op: 'addAsset', asset })),
          ...clips.map(({ type = 'image', ...init }, i) => ({
            op: 'addClip',
            clip: core.makeClip(type, tracks[i].id, { id: `clip${i}`, start: 0, duration: 40, ...init }),
          })),
        ]);
      };

      const shoot = async (p: any, frame = 0, opts: object = {}): Promise<any> => {
        const { stats, pixels } = await lab.renderFrame(p, frame, opts);
        return { passes: stats.passes, missing: stats.missing, px: pixels };
      };

      /** How far apart two pictures are: on average, and where they are the furthest. */
      const apart = (a: Uint8Array, b: Uint8Array): { mean: number; most: number } => {
        let sum = 0;
        let most = 0;
        for (let i = 0; i < a.length; i++) {
          const d = Math.abs(a[i] - b[i]);
          sum += d;
          if (d > most) most = d;
        }
        return { mean: sum / a.length, most };
      };

      /** The colour of a small field around a point, 0…1 across and down. */
      const at = (px: Uint8Array, x: number, y: number, w = lab.compositor.width): number[] =>
        lab.sample(px, w, Math.round(x * w) - 2, Math.round((y * px.length) / 4 / w) - 2).slice(0, 3);

      const look = (id: string, amount = 1, more: object = {}): any => ({
        ...{ id: 'look', type: 'look', enabled: true, params: { look: id, amount } },
        ...more,
      });
      const fx = (type: string, params: object = {}): any => {
        const made = core.makeEffect(type);
        return { ...made, id: type, params: { ...made.params, ...params } };
      };

      (window as any).kit = { still, scene, project, shoot, apart, at, look, fx };
    },
    [width, height],
  );
}
