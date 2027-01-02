/**
 * Films for the browser tests of what looks into a film: a face that is followed, a camera that shakes.
 * The engine writes them itself on a page of its own, so where everything is at every frame is known, and
 * the editor takes them in as files.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { inPage, localProject } from './compound-stage';
import { openKit } from './picture-kit';
import { noReloads, trackErrors } from './helpers';

export interface Film {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** Frames of each of the two films, of which 30 are a second. */
export const LONG = 120;
/** In which frames the face is behind the post: [from, to). */
export const HIDDEN = [46, 58] as const;

/** Where the middle of the face is at frame `t`, as shares of the picture: once across it, up and down. */
export const faceAt = (t: number): [number, number] => [
  0.2 + (0.6 * t) / (LONG - 1),
  0.45 + 0.12 * Math.sin((t / (LONG - 1)) * Math.PI * 2),
];
/** How large the face is, as shares of the picture. */
export const FACE_SIZE = { w: 0.12, h: 0.26 };

type Kind = 'face' | 'shaky';
const made = new Map<Kind, Film>();

/** The film `kind`. It is made once for all the tests of a run. */
export async function film(browser: Browser, kind: Kind): Promise<Film> {
  const known = made.get(kind);
  if (known) return known;
  const context = await browser.newContext();
  await noReloads(context);
  const page = await context.newPage();
  await openKit(page, 640, 360);
  const bytes = await page.evaluate(
    async ({ kind, LONG, HIDDEN, way, FACE_SIZE }) => {
      const { lab, kit } = window as any;
      const dice = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const room = await kit.still('room', 800, 450, (g: CanvasRenderingContext2D, w: number, h: number) => {
        const r = dice(5);
        for (let i = 0; i < 260; i++) {
          g.fillStyle = `hsl(${180 + r() * 60} ${10 + r() * 25}% ${25 + r() * 45}%)`;
          const s = 100 * (1 - i / 300);
          g.fillRect(r() * (w + s) - s, r() * (h + s) - s, s * (0.3 + r()), s * (0.3 + r()));
        }
      });
      const face = await kit.still('face', 154, 188, (g: CanvasRenderingContext2D, w: number, h: number) => {
        const r = dice(9);
        g.beginPath();
        g.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, 7);
        g.clip();
        g.fillStyle = '#d9a37c';
        g.fillRect(0, 0, w, h);
        g.fillStyle = '#4a2c1a';
        g.fillRect(0, 0, w, h * 0.24);
        for (let i = 0; i < 60; i++) {
          g.fillStyle = `hsl(${15 + r() * 20} ${30 + r() * 30}% ${40 + r() * 35}%)`;
          g.fillRect(r() * w, h * 0.24 + r() * h * 0.76, 9, 7);
        }
        g.fillStyle = '#20140e';
        for (const x of [0.3, 0.7]) g.fillRect(w * x - 11, h * 0.4, 22, 13);
        g.fillRect(w * 0.32, h * 0.74, w * 0.36, 11);
      });
      const post = await kit.still('post', 120, 360, (g: CanvasRenderingContext2D, w: number, h: number) => {
        g.fillStyle = '#39424e';
        g.fillRect(0, 0, w, h);
        for (let y = 0; y < h; y += 24) {
          g.fillStyle = '#566374';
          g.fillRect(0, y, w, 10);
        }
      });
      const every = (v: (t: number) => number): object[] =>
        Array.from({ length: LONG }, (_, t) => ({ t, v: v(t), e: 'hold' }));
      const hand = (t: number): number =>
        Math.sin(t / 2.1) * 0.5 + Math.sin(t / 1.3 + 1) * 0.3 + Math.sin(t / 5.3 + 2) * 0.2;
      const project =
        kind === 'shaky'
          ? kit.project(
              [room],
              [
                {
                  ...{ assetId: 'room', duration: LONG, scaleX: 1.25, scaleY: 1.25 },
                  keyframes: {
                    x: every((t) => hand(t) * 0.022),
                    y: every((t) => hand(t + 40) * 0.022),
                    rotation: every((t) => hand(t + 90) * 0.9),
                  },
                },
              ],
              { fpsNum: 30, fpsDen: 1 },
            )
          : kit.project(
              [room, face, post],
              [
                { assetId: 'room', duration: LONG },
                {
                  ...{ assetId: 'face', duration: LONG, fit: 'contain' },
                  ...{ scaleX: FACE_SIZE.h, scaleY: FACE_SIZE.h },
                  keyframes: { x: every((t) => way[t][0] - 0.5), y: every((t) => way[t][1] - 0.5) },
                },
                {
                  ...{ assetId: 'post', fit: 'contain', start: HIDDEN[0], duration: HIDDEN[1] - HIDDEN[0] },
                  x: way[Math.round((HIDDEN[0] + HIDDEN[1]) / 2)][0] - 0.5,
                },
              ],
              { fpsNum: 30, fpsDen: 1 },
            );
      const { blob } = await lab.engine.exportProject(project, lab.resolver, {
        ...{ container: 'webm', videoCodec: 'vp9', audioCodec: 'opus', width: 640, height: 360 },
        ...{ fpsNum: 30, fpsDen: 1, videoBitrate: 4_000_000, audioBitrate: 96_000, range: null },
        ...{ includeVideo: true, includeAudio: false, dynamicRange: 'sdr', keyFrameInterval: 1 },
      });
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    },
    { kind, LONG, HIDDEN, way: Array.from({ length: LONG }, (_, t) => faceAt(t)), FACE_SIZE },
  );
  await context.close();
  const one = { name: `${kind}.webm`, mimeType: 'video/webm', buffer: Buffer.from(bytes) };
  made.set(kind, one);
  return one;
}

/** Take `films` into the open project, and say what each of them is called there. */
export async function importFilms(page: Page, films: Film[]): Promise<Record<string, string>> {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.evaluate(() => void (window as any).tandem.cmd.importMedia()),
  ]);
  const before = await inPage(page, (t) => Object.keys(t.session.store.get().assets).length);
  await chooser.setFiles(films);
  await page.waitForFunction((n) => {
    const all = Object.values((window as any).tandem.session.store.get().assets) as any[];
    return all.length >= n && all.every((a) => a.duration > 0 || a.kind === 'image');
  }, before + films.length);
  return inPage(page, (t) =>
    Object.fromEntries((Object.values(t.session.store.get().assets) as any[]).map((a) => [a.name, a.id])),
  );
}

/** A project in this browser only, with the film in it. */
export async function withFilm(page: Page, browser: Browser, kind: Kind): Promise<string> {
  const one = await film(browser, kind);
  await localProject(page);
  return (await importFilms(page, [one]))[one.name];
}

/** A phone held upright, on a page of its own, with a new project that is in that browser only. */
export async function onPhone(
  browser: Browser,
): Promise<{ page: Page; context: BrowserContext; errors: string[] }> {
  const size = { width: 390, height: 664 };
  const context = await browser.newContext({ viewport: size, screen: size, hasTouch: true, isMobile: true });
  await noReloads(context);
  const page = await context.newPage();
  const errors = trackErrors(page);
  await page.route('**/api/health', (route) => route.abort());
  await page.goto('/');
  await page.getByRole('button', { name: 'Look around anyway' }).tap();
  await page.locator('.starter').first().tap();
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
  return { page, context, errors };
}
