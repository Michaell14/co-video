/** What a video is looked through for. It is done here, wherever that is: in a worker, in the page, in a test. */
import { FilmLost, type Film } from './film';
import type { Grey } from './motion';
import { steady, type Steadied, type SteadyJob } from './steady';
import { Follower, followWidth, type FollowBox, type FollowStep, type LostWhy } from './tracker';

/** Follow what is in `box` in the frame seen at `at`, back to `from` and on to `to`. Times are seconds of the file. */
export interface FollowJob {
  what: 'follow';
  box: FollowBox;
  at: number;
  from: number;
  to: number;
}

export type Job = FollowJob | SteadyJob;

/** Where and why it was lost: see `LostWhy`. `damaged`: the file cannot be read any further. */
export interface Lost {
  at: number;
  why: LostWhy | 'damaged';
}

export interface Followed {
  /** In the order of time, the frame of the box among them. Empty when there is nothing in the box to go by. */
  steps: FollowStep[];
  /** Where it was lost on the way back, and on the way on. */
  lost: { before: Lost | null; after: Lost | null };
  /** Whether its size and its turn could be told. Where not they stay as they were in the box. */
  told: { size: boolean; turn: boolean };
  /** There is nothing in the box to go by: a wall, the sky, a line that looks the same all along. */
  plain: boolean;
}

export type Outcome<J extends Job = Job> = J extends FollowJob
  ? Followed
  : J extends SteadyJob
    ? Steadied
    : never;
export type Tell = (share: number, step?: FollowStep) => void;

export async function doJob<J extends Job>(job: J, film: Film, tell: Tell): Promise<Outcome<J>> {
  return (await (job.what === 'follow' ? follow(job, film, tell) : steady(job, film, tell))) as Outcome<J>;
}

/** No more than this many frames a second are looked at. What moves between them lies on a line. */
const OFTEN = 40;

/** Whether there is nothing new round the box: a frame that is there twice, or a picture that stands still. */
function same(a: Grey, b: Grey, box: FollowBox, at: FollowStep): boolean {
  const reach = Math.max(box.w * a.w, box.h * a.h) * at.size;
  const [x0, x1] = [at.x * a.w - reach, at.x * a.w + reach].map((v) =>
    Math.round(Math.max(0, Math.min(a.w, v))),
  );
  const [y0, y1] = [at.y * a.h - reach, at.y * a.h + reach].map((v) =>
    Math.round(Math.max(0, Math.min(a.h, v))),
  );
  if (x1 <= x0 || y1 <= y0) return false;
  let sum = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0, i = y * a.w + x0; x < x1; x++, i++) sum += Math.abs(a.px[i] - b.px[i]);
  return sum / ((x1 - x0) * (y1 - y0)) < 0.2;
}

async function follow({ box, at, from, to }: FollowJob, film: Film, tell: Tell): Promise<Followed> {
  const out: Followed = {
    steps: [],
    lost: { before: null, after: null },
    told: { size: true, turn: true },
    plain: false,
  };
  const all = Math.max(1e-6, to - from);
  let gone = 0;
  const width = followWidth(box, film.aspect);
  for (const back of [false, true]) {
    const end = back ? from : to;
    if (back ? at - from < 1e-3 : to - at < 1e-3 && out.steps.length) continue;
    const steps: FollowStep[] = [];
    let follower: Follower | null = null;
    let last: Grey | null = null;
    let lost: Lost | null = null;
    let doubted: number | null = null;
    try {
      for await (const grey of film.greys({ from: at, to: end, width, least: 1 / OFTEN })) {
        if (!follower || !last) {
          follower = new Follower(grey, box);
          if (follower.plain) return { ...out, plain: true };
          out.told = follower.told;
          steps.push({ t: grey.t, x: box.x, y: box.y, size: 1, turn: 0, sure: true });
        } else {
          const was: FollowStep = steps[steps.length - 1];
          if (same(last, grey, box, was)) steps.push({ ...was, t: grey.t });
          else steps.push(follower.next(grey));
          if (follower.doubt !== doubted && (doubted = follower.doubt) !== null)
            for (const s of steps) if (Math.abs(s.t - at) > Math.abs(doubted - at) + 1e-6) s.sure = false;
        }
        last = grey;
        tell(Math.min(1, (gone + Math.abs(grey.t - at)) / all), steps[steps.length - 1]);
        if (follower.lost) {
          lost = { at: grey.t, why: follower.lost };
          break;
        }
      }
    } catch (err) {
      // What there is of it up to there is worth having.
      if (!(err instanceof FilmLost) || err.why === 'unreachable' || steps.length < 2) throw err;
      lost = { at: steps[steps.length - 1].t, why: 'damaged' };
    }
    if (!steps.length) throw new FilmLost('unreadable');
    // What was guessed after it was seen last leads nowhere. It is over where it was seen last, and
    // that is also where it was lost.
    if (lost) {
      while (steps.length > 1 && !steps[steps.length - 1].sure) steps.pop();
      lost.at = steps[steps.length - 1].t;
    }
    gone += Math.abs(end - at);
    if (back) {
      out.lost.before = lost;
      out.steps = [...steps.slice(1).reverse(), ...(out.steps.length ? out.steps : steps.slice(0, 1))];
    } else {
      out.lost.after = lost;
      out.steps = steps;
    }
  }
  tell(1);
  return out;
}
