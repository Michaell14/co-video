/**
 * The stretch of media a clip holds, kept from one change of speed to the next.
 *
 * A clip is a whole number of frames long. At 800 % one of them is eight frames of the media, so what a
 * fast clip plays can be several frames off what it was made to play. Whoever tries speeds and shapes
 * and goes back would come out a little longer or shorter each time: too long is cut off by the next
 * clip, and too short leaves black in front of it. So every change goes by the stretch the clip had
 * before the first of them (`Stretches` in the core), and that is what is remembered here.
 *
 * It holds for a clip only while the clip runs exactly as a change has left it. A trim, a slip, another
 * frame rate or a change by somebody else makes the clip run in another way, and then it is what it
 * plays that counts. Several ways to run are kept for each clip, for whoever goes back to one of them
 * with Undo. None of it is written to the project: another person, and the next visit, start from
 * what the clip plays, as everybody did before.
 */
import {
  deepEqual,
  fpsOf,
  frameOfMedia,
  sourceSpan,
  type Clip,
  type ID,
  type Project,
  type Stretches,
} from '@tandem/core';
import { rampGroups } from './timing';

/** How a clip runs, and the stretch it holds then. */
interface Kept {
  run: Pick<Clip, 'ramp' | 'speed' | 'reverse' | 'sourceIn' | 'duration'>;
  fps: number;
  stretch: Stretches[ID];
}

/** The ways to run that are kept for one clip, and the clips they are kept for. */
const WAYS = 12;
const CLIPS = 4000;

const kept = new Map<ID, Kept[]>();

const runsAs = (c: Clip, fps: number, { run, fps: at }: Kept): boolean =>
  at === fps &&
  c.speed === run.speed &&
  c.reverse === run.reverse &&
  c.sourceIn === run.sourceIn &&
  c.duration === run.duration &&
  deepEqual(c.ramp, run.ramp);

/**
 * The stretches that the clips among `ids`, and all that is linked to them, hold in `p`. Of linked
 * clips either all go by what is kept for them or none does: a picture and a sound that end together
 * would else come out a frame apart.
 */
export function stretchesOf(p: Project, ids: ID[]): Stretches {
  const fps = fpsOf(p.settings);
  const out: Record<ID, Stretches[ID]> = {};
  for (const group of rampGroups(p, ids)) {
    const known = group.map((id) => kept.get(id)?.find((k) => runsAs(p.clips[id], fps, k))?.stretch);
    const all = known.every((stretch) => stretch);
    group.forEach((id, i) => (out[id] = all ? known[i]! : sourceSpan(p.clips[id], p)));
  }
  return out;
}

/**
 * Whether `c` plays the whole of `stretch`, as far as whole frames allow. A clip that the next one has
 * cut short does not. What it was cut from is not to come back by itself: that is what “Make room” is
 * there for.
 */
function playsWhole(c: Clip, { in: from, out: to }: Stretches[ID], p: Project): boolean {
  const HALF = 0.5 + 1e-6;
  const end = Math.max(1, frameOfMedia(c, to, p));
  return Math.abs(frameOfMedia(c, from, p)) <= HALF && Math.abs(end - c.duration) <= HALF;
}

/** Keep `stretches`, which the clips held before a change, for the clips as the change has left them in `p`. */
export function keepStretches(p: Project, stretches: Stretches): void {
  const fps = fpsOf(p.settings);
  for (const [id, stretch] of Object.entries(stretches)) {
    const c = p.clips[id];
    if (!c) continue;
    const others = (kept.get(id) ?? []).filter((k) => !runsAs(c, fps, k));
    kept.delete(id);
    if (playsWhole(c, stretch, p)) {
      const { ramp, speed, reverse, sourceIn, duration } = c;
      others.push({ run: { ramp, speed, reverse, sourceIn, duration }, fps, stretch });
    }
    // Those that were changed last are kept longest.
    if (others.length) kept.set(id, others.slice(-WAYS));
  }
  for (const id of kept.keys()) {
    if (kept.size <= CLIPS) break;
    kept.delete(id);
  }
}
