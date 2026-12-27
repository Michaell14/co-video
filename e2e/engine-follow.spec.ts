import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';
import { openKit } from './picture-kit';

/**
 * Following a thing in a file (packages/engine/src/media/watching.ts), with films that the engine wrote
 * itself just before: a picture with patches of colour that moves by keyframes over another. So where it
 * is at every frame is known.
 */
test.beforeEach(async ({ page }) => {
  await openKit(page, 640, 360);
  await page.evaluate(() => {
    const { lab, kit } = window as any;
    const dice = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    /** Patches of colour, from large to small. */
    const patches =
      (seed: number, most: number) =>
      (g: CanvasRenderingContext2D, w: number, h: number): void => {
        const r = dice(seed);
        for (let i = 0; i < 260; i++) {
          g.fillStyle = `hsl(${r() * 360} ${20 + r() * 50}% ${15 + r() * 70}%)`;
          const s = most * (1 - i / 300);
          g.fillRect(r() * (w + s) - s, r() * (h + s) - s, s * (0.3 + r()), s * (0.3 + r()));
        }
      };
    /** A film of `frames` frames, in which the thing is at `x(t)`, `y(t)` of the picture, as an asset. */
    const film = async (id: string, frames: number, keyframes: any, codec = 'vp9'): Promise<any> => {
      const room = await kit.still('room', 640, 360, patches(5, 90));
      const thing = await kit.still('thing', 96, 72, patches(77, 40));
      const project = kit.project(
        [room, thing],
        [
          { assetId: 'room', duration: frames },
          { assetId: 'thing', duration: frames, scaleX: 0.2, scaleY: 0.2, fit: 'contain', keyframes },
        ],
        { fpsNum: 30, fpsDen: 1 },
      );
      const { blob } = await lab.engine.exportProject(project, lab.resolver, {
        ...{ container: 'webm', videoCodec: codec, audioCodec: 'opus', width: 640, height: 360 },
        ...{ fpsNum: 30, fpsDen: 1, videoBitrate: 3_000_000, audioBitrate: 96_000, range: null },
        ...{ includeVideo: true, includeAudio: false, dynamicRange: 'sdr', keyFrameInterval: 1 },
      });
      return { asset: await lab.addFile(id, URL.createObjectURL(blob), `${id}.webm`), project, blob };
    };
    Object.assign(kit, { patches, film });
  });
});

const WAY = {
  x: [
    { t: 0, v: -0.3, e: 'linear' },
    { t: 45, v: 0.1, e: 'linear' },
    { t: 89, v: 0.25, e: 'linear' },
  ],
  y: [
    { t: 0, v: 0.1, e: 'linear' },
    { t: 89, v: -0.15, e: 'linear' },
  ],
};

test('it is followed forwards and backwards in a worker, and a title keeps beside it', async ({ page }) => {
  const errors = trackErrors(page);
  const r = await page.evaluate(async (way) => {
    const { lab, kit } = window as any;
    const { core, engine } = lab;
    const workers: string[] = [];
    const Was = window.Worker;
    window.Worker = class extends Was {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        workers.push(String(url));
      }
    };
    const { asset, project, blob } = await kit.film('film', 90, way);
    const at = (n: number): { x: number; y: number } => core.poseAt(project.clips.clip1, n);
    const box = { x: 0.5 + at(40).x, y: 0.5 + at(40).y, w: 0.14, h: 0.18 };
    const job = { what: 'follow', box, at: 40 / 30, from: 0, to: 89 / 30 };
    const told: number[] = [];
    let frames = 0;
    let turns = true;
    const spin = (): void => void (frames++, turns && requestAnimationFrame(spin));
    spin();
    const found = await engine.watch({ blob }, job, { onProgress: (share: number) => told.push(share) });
    turns = false;
    const off = found.steps.map((s: any) => {
      const p = at(Math.round(s.t * 30));
      return Math.hypot((s.x - 0.5 - p.x) * 640, (s.y - 0.5 - p.y) * 360);
    });
    // On a timeline, with the film small and turned, a title is taken along.
    const p = kit.project(
      [asset],
      [
        { type: 'video', assetId: 'film', duration: 90, scaleX: 0.6, scaleY: 0.6, rotation: 15, flipH: true },
        { type: 'text', assetId: null, duration: 90, x: 0.2, y: 0.1 },
      ],
    );
    const plan = core.followPath(p, 'clip0', found.steps, { kind: 'clip', id: 'clip1' }, 40);
    const q = core.applyEdits(p, plan.edits);
    const seen = (n: number): [number, number] =>
      core.outOfPicture(p, p.clips.clip0, n, [0.5 + at(n).x, 0.5 + at(n).y]);
    let beside = 0;
    for (let n = 0; n < 90; n++) {
      const pose = core.poseAt(q.clips.clip1, n);
      const [x, y] = [seen(n)[0] - seen(40)[0], seen(n)[1] - seen(40)[1]];
      beside = Math.max(beside, Math.hypot((pose.x - 0.2 - x) * 640, (pose.y - 0.1 - y) * 360));
    }
    return {
      ...{ frames, workers: workers.filter((u) => u.includes('watch.worker')).length, told },
      ...{
        steps: found.steps.length,
        lost: found.lost,
        unsure: found.steps.filter((s: any) => !s.sure).length,
      },
      ...{ worst: Math.max(...off), beside, keyframes: plan.keyframes },
    };
  }, WAY);
  expect(r.workers).toBe(1);
  expect(r.steps).toBe(90);
  expect(r.unsure).toBe(0);
  expect(r.lost).toEqual({ before: null, after: null });
  // In pixels of a picture of 640 × 360.
  expect(r.worst).toBeLessThan(1.5);
  expect(r.beside).toBeLessThan(2);
  expect(r.keyframes).toBeLessThan(40);
  expect(r.told.at(-1)).toBe(1);
  expect(r.told).toEqual([...r.told].sort((a, b) => a - b));
  // The page went on drawing.
  expect(r.frames).toBeGreaterThan(5);
  expect(errors).toEqual([]);
});

test('it is given up at once, a file nobody can read is said to be one, and a server that is away as well', async ({
  page,
}) => {
  const r = await page.evaluate(async (way) => {
    const { lab, kit } = window as any;
    const { engine } = lab;
    const { blob } = await kit.film('film', 60, way);
    const job = { what: 'follow', box: { x: 0.2, y: 0.6, w: 0.14, h: 0.18 }, at: 0, from: 0, to: 2 };
    const why = async (loc: object, options = {}): Promise<unknown> =>
      engine.watch(loc, job, options).then(
        () => 'done',
        (e: any) => [e.name, e.why ?? null],
      );
    const stop = new AbortController();
    let after = 0;
    const stopped = await why(
      { blob },
      { signal: stop.signal, onProgress: () => (stop.signal.aborted ? after++ : stop.abort()) },
    );
    await new Promise((next) => setTimeout(next, 300));
    const early = new AbortController();
    early.abort();
    return {
      ...{ stopped, after, early: await why({ blob }, { signal: early.signal }) },
      noFilm: await why({ blob: new Blob(['nothing of the kind']) }),
      away: await why({ url: 'http://localhost:9/film.webm' }),
    };
  }, WAY);
  expect(r).toEqual({
    stopped: ['WatchingStopped', null],
    after: 0,
    early: ['WatchingStopped', null],
    noFilm: ['FilmLost', 'unreadable'],
    away: ['FilmLost', 'unreachable'],
  });
});

test('a file with a way of its own to be fetched, and a page without workers, come to the same', async ({
  page,
}) => {
  const r = await page.evaluate(async (way) => {
    const { lab, kit } = window as any;
    const { engine } = lab;
    const { blob } = await kit.film('film', 40, way);
    const job = { what: 'follow', box: { x: 0.2, y: 0.6, w: 0.14, h: 0.18 }, at: 0, from: 0, to: 39 / 30 };
    const plain = await engine.watch({ blob }, job);
    let asked = 0;
    const fetched = await engine.watch(
      {
        url: 'https://nowhere.invalid/film.webm',
        fetch: async (_url: unknown, init: RequestInit) => {
          asked++;
          const range = /bytes=(\d+)-(\d*)/.exec(new Headers(init?.headers).get('range') ?? '');
          const from = range ? Number(range[1]) : 0;
          const to = range?.[2] ? Number(range[2]) + 1 : blob.size;
          return new Response(blob.slice(from, to), {
            status: range ? 206 : 200,
            headers: range ? { 'content-range': `bytes ${from}-${to - 1}/${blob.size}` } : {},
          });
        },
      },
      job,
    );
    const Was = window.Worker;
    (window as any).Worker = undefined;
    const alone = await engine.watch({ blob }, job);
    window.Worker = Was;
    // The proxy is looked at where there is one: here the file itself cannot be read at all.
    const proxied = await engine.watch({ blob: new Blob(['nothing of the kind']), proxy: blob }, job);
    return { plain, fetched, alone, asked, proxied };
  }, WAY);
  expect(r.plain.steps).toHaveLength(40);
  expect(r.fetched).toEqual(r.plain);
  expect(r.alone).toEqual(r.plain);
  expect(r.asked).toBeGreaterThan(0);
  expect(r.proxied).toEqual(r.plain);
});

test('in a file of 60 frames a second it is known where the thing is in every one of them, to the last', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { lab, kit } = window as any;
    const { engine } = lab;
    const room = await kit.still('room', 640, 360, kit.patches(5, 90));
    const thing = await kit.still('thing', 96, 72, kit.patches(77, 40));
    const x = [
      { t: 0, v: -0.3, e: 'linear' },
      { t: 60, v: 0.3, e: 'linear' },
    ];
    const project = kit.project(
      [room, thing],
      [
        { assetId: 'room', duration: 60 },
        { assetId: 'thing', duration: 60, scaleX: 0.2, scaleY: 0.2, fit: 'contain', keyframes: { x } },
      ],
      { fpsNum: 60, fpsDen: 1 },
    );
    const { blob } = await engine.exportProject(project, lab.resolver, {
      ...{ container: 'webm', videoCodec: 'vp9', audioCodec: 'opus', width: 640, height: 360 },
      ...{ fpsNum: 60, fpsDen: 1, videoBitrate: 5_000_000, audioBitrate: 96_000, range: null },
      ...{ includeVideo: true, includeAudio: false, dynamicRange: 'sdr', keyFrameInterval: 1 },
    });
    const out: [number, number][][] = [];
    for (const [at, from, to] of [
      [30, 0, 59],
      [0, 0, 40],
    ]) {
      const box = { x: 0.2 + at / 100, y: 0.5, w: 0.14, h: 0.18 };
      const job = { what: 'follow', box, at: at / 60, from: from / 60, to: to / 60 };
      const { steps } = await engine.watch({ blob }, job);
      out.push(steps.map((s: any) => [Math.round(s.t * 60), (s.x - 0.2) * 100]));
    }
    return out;
  });
  const upTo = (last: number): number[] => Array.from({ length: last + 1 }, (_, n) => n);
  expect(r[0].map(([n]) => n)).toEqual(upTo(59));
  expect(r[1].map(([n]) => n)).toEqual(upTo(40));
  // It goes a hundredth of the picture from one frame to the next, so these are frames.
  for (const [n, seen] of r.flat()) expect(Math.abs(seen - n), `frame ${n}`).toBeLessThan(0.3);
});
