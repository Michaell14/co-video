import { describe, expect, it } from 'vitest';
import { FilmLost, type Film } from '../src/media/film';
import type { Grey } from '../src/media/motion';
import { serve } from '../src/media/watch.worker';
import { doJob, type FollowJob, type Followed } from '../src/media/watchJobs';
import type { FromWatcher } from '../src/media/watching';
import { pattern, seenAt, shoot, type Film as Scene } from './scenes';

const [W, H, FPS] = [240, 136, 30];
const scene: Scene = {
  W,
  H,
  world: pattern(1),
  things: [{ looks: pattern(50, { edges: 120 }), a: 22, b: 16, at: (t) => ({ x: -40 + t * 2, y: 5 }) }],
  noise: 2,
};
const shots = new Map<number, Uint8Array>();
const shot = (n: number): Grey => {
  if (!shots.has(n)) shots.set(n, shoot(scene, n));
  return { t: n / FPS, w: W, h: H, px: shots.get(n)!.slice() };
};
/** The film, of which nothing can be read from the frame `broken` on. */
const film = (broken = Infinity, why: FilmLost['why'] = 'unreadable'): Film => ({
  aspect: W / H,
  async *greys({ from, to }) {
    const [a, b] = [Math.round(from * FPS), Math.round(to * FPS)];
    for (let n = a; a <= b ? n <= b : n >= b; n += a <= b ? 1 : -1) {
      if (n >= broken) throw new FilmLost(why);
      yield shot(n);
    }
  },
});
const at = seenAt(scene, 10, scene.things![0].at(10));
const job: FollowJob = {
  what: 'follow',
  box: { x: at.x / W, y: at.y / H, w: 44 / W, h: 32 / H },
  at: 10 / FPS,
  from: 0,
  to: 24 / FPS,
};

describe('a job done with a film', () => {
  it('tells how far it is and where the thing was just seen, and comes to the end once', async () => {
    const told: [number, number | undefined][] = [];
    const r = await doJob(job, film(), (share, step) => told.push([share, step && Math.round(step.t * FPS)]));
    expect(r.steps).toHaveLength(25);
    expect(told.map(([share]) => share)).toEqual([...told.map(([share]) => share)].sort((a, b) => a - b));
    expect(told.slice(0, 3).map(([, n]) => n)).toEqual([10, 11, 12]);
    expect(told.at(-2)![1]).toBe(0);
    expect(told.at(-1)).toEqual([1, undefined]);
  });

  it('keeps what it has when the file is damaged further on, and not when the server went away', async () => {
    const r = await doJob(job, film(18), () => {});
    expect(r.lost).toEqual({ before: null, after: { at: 17 / FPS, why: 'damaged' } });
    expect(r.steps.map((s) => Math.round(s.t * FPS))).toEqual(Array.from({ length: 18 }, (_, n) => n));
    await expect(doJob(job, film(18, 'unreachable'), () => {})).rejects.toMatchObject({ why: 'unreachable' });
    await expect(doJob(job, film(10), () => {})).rejects.toMatchObject({ why: 'unreadable' });
  });

  it('is done with frames that the page reads, of which some still come after they are not wanted any more', async () => {
    let answer: (m: Parameters<ReturnType<typeof serve>>[0]) => void = () => {};
    let left = 0;
    let most = 0;
    const done = new Promise<Followed>((resolve, reject) => {
      const take = serve({
        postMessage(message: FromWatcher) {
          if ('failed' in message) reject(new Error(message.failed.message));
          else if ('done' in message) resolve(message.done as Followed);
          else if ('taken' in message) left--;
          else if ('want' in message) {
            const { want, of, ahead } = message;
            most = ahead;
            void (async () => {
              // One of the asking before is still on its way.
              answer({ grey: shot(24), of: of - 1 });
              for await (const grey of film().greys(want)) {
                while (left >= ahead) await new Promise((next) => setTimeout(next, 0));
                left++;
                answer({ grey, of });
              }
              answer({ grey: null, of });
            })();
          }
        },
      });
      answer = take;
      take({ do: job, at: null, aspect: W / H });
    });
    expect(await done).toEqual(await doJob(job, film(), () => {}));
    expect(most).toBeGreaterThan(1);
  });
});
