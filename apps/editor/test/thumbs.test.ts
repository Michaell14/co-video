/** Which thumbnails are let go of when there are very many. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FilmstripCache } from '../src/features/timeline/mediaCache';

vi.mock('@tandem/engine', async (original) => ({
  ...(await original<typeof import('@tandem/engine')>()),
  CanvasSink: class {
    async *canvasesAtTimestamps(times: number[]) {
      for (const t of times) yield { canvas: { t } };
    }
  },
}));

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('createImageBitmap', async (c: { t: number }) => ({ t: c.t, close() {} }));
});
afterEach(() => vi.unstubAllGlobals());

it('keeps those of the view that is shown, however long ago they were asked for', async () => {
  const film = new FilmstripCache({
    get: async () => ({ video: {}, videoDecodable: true, videoStart: 0 }),
  } as never);
  /** Ask for the thumbnails of `n` seconds, and say how many there are: of the second itself, and not of one near it. */
  const ask = (from: number, n: number): number =>
    Array.from({ length: n }, (_, i) => from + i).filter(
      (t) => (film.get('film', t, 1) as unknown as { t: number } | null)?.t === t,
    ).length;
  const idle = () => vi.waitFor(() => expect(film).toMatchObject({ busy: false }), { timeout: 5000 });

  film.viewing(0, 1);
  ask(0, 500);
  await idle();
  // Another view, which shows three hundred for as long as it stands and is not painted again.
  film.viewing(100, 1);
  ask(1000, 300);
  await idle();
  // One clip of it is changed again and again, and every time shows thumbnails nobody has seen yet.
  for (let i = 0; i < 6; i++) {
    ask(2000 + i * 100, 100);
    await idle();
  }
  // Those of the view before have gone. Of this one there are nine hundred, and all of them are there.
  expect(ask(1000, 300)).toBe(300);
  expect(ask(2000, 600)).toBe(600);
  expect(ask(0, 500)).toBeLessThan(500);
  film.dispose();
});
