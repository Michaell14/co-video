/**
 * Puts clips where they belong by their sound.
 *
 * Which second of one file is which second of another is found by listening (`alignFiles` in
 * packages/engine), and comes here as groups of files that lie on one clock each. From that and the
 * timeline comes one step of edits (`planAlign`): one clip of each group stays where it is, the others
 * are moved to where the same is heard at the same time, to the thousandth of a second, each with all
 * that is linked with it. Clips never come to lie over one another: what finds its track taken goes to
 * another, or to a new one.
 */
import { mediaExtent } from './sequences';
import { linkClips, onPicture, retime } from './ops';
import { separateClips } from './overlaps';
import { clipEnd, withLinked } from './query';
import { applyEdits } from './store';
import { fpsOf } from './time';
import type { Clip, Edit, ID, Project } from './types';

/** Seconds of a file over which its clock runs alike: its second `t` is the second `at + rate * t` of the group. */
export interface ClockRun {
  from: number;
  to: number;
  at: number;
  rate: number;
}

/** Where a file lies on the clock of its group. */
export interface Lined {
  /** The file. */
  id: ID;
  /** In the order of the file: more than one where a part is missing in the middle of it. None overlap. */
  runs: ClockRun[];
  /** Seconds by which the file is off somewhere all the same: no clock that runs evenly explains it. */
  uneven: number;
  /** Right to a frame or so, no better. */
  rough: boolean;
}

export interface AlignRequest {
  /** The clips that are to be lined up. What is linked with them goes along. */
  clips: readonly ID[];
  /** The files that belong together, each group on the clock of its first file. */
  groups: readonly (readonly Lined[])[];
  /** Let every clip run as fast as the clock of the one that stays, so that they are together to the end. */
  speeds?: boolean;
  /** Link the clips of a group with one another. Asked for unless it is false. */
  link?: boolean;
}

/** Why a clip is not where it belongs. */
export type AlignStay =
  /** It, or one linked with it, is on a locked track. */
  | 'locked'
  /** It plays at another speed than the one that stays, on a ramp, backwards or not at all. */
  | 'speed'
  /** All of it was before the beginning of the timeline. */
  | 'before';

export interface AlignPlan {
  edits: Edit[];
  /** Of each group the clip that stays where it is, by which the others go. */
  anchors: ID[];
  /** The clips that are moved, one for each that goes with others it is linked with. */
  moved: ID[];
  /** The clips that were where they belong already. */
  there: ID[];
  stay: { id: ID; why: AlignStay }[];
  /**
   * Frames by which the earliest of them belongs before the beginning of the timeline. Plan it again on a
   * timeline with so much room in front, or that much of it is cut off.
   */
  before: number;
  /** Clips whose clock runs otherwise: by how many seconds they are off where they are furthest off. */
  drift: { id: ID; seconds: number }[];
  /**
   * Parts of clips that are off by so many seconds, between two frames of the timeline as it is afterwards:
   * a part of the recording is missing there. Cut at that place, both halves can be lined up.
   */
  broken: { id: ID; from: number; to: number; seconds: number }[];
}

/** Speeds that are the same but for two clocks. */
const NEARLY = 0.003;
/** Seconds within which a clip is where it belongs. */
const THERE = 0.0005;

/**
 * What is moved as one: the picture and the sound of a recording, all of its pieces that lie as they were
 * recorded, and what is linked with them and is on no clock itself.
 */
interface Take {
  /** The longest of them, by which they go. */
  clip: Clip;
  /** With `clip`. */
  all: Clip[];
  file: Lined;
  locked: boolean;
}

/** Where a take belongs: its first frame, which is no whole one, and the speed it is to have. */
interface Placed {
  at: number;
  speed: number;
  /** Seconds it is off at the ends of what it has in common with what it was placed by. */
  drift: number;
}

const away = ({ from, to }: ClockRun, t: number): number => Math.max(from - t, t - to, 0);

/** The run of a file that has its second `t` in it, or that lies nearest to it. */
const runAt = ({ runs }: Lined, t: number): ClockRun =>
  runs.reduce((best, run) => (away(run, t) < away(best, t) ? run : best));

/** The second of its file that a take would play at the second `g` of the group, and the run it is in. */
function secondAt({ clip, file }: Take, g: number, fps: number): { t: number; run: ClockRun } {
  const [first, last] = secondsOf(clip, fps);
  const own = file.runs.filter(({ from, to }) => to > first && from < last);
  const runs = own.length ? own : [runAt(file, (first + last) / 2)];
  const all = runs.map((run) => ({ run, t: (g - run.at) / run.rate }));
  return all.reduce((best, one) => (away(one.run, one.t) < away(best.run, best.t) ? one : best));
}

/** Whether a clip plays its file from one end to the other at one speed. */
const plays = (c: Clip): boolean =>
  !!c.assetId && (c.type === 'video' || c.type === 'audio') && !c.freeze && !c.reverse && !c.ramp;

/** The seconds of its file that a clip plays. */
const secondsOf = (c: Clip, fps: number): [from: number, to: number] => [
  c.sourceIn,
  c.sourceIn + (c.duration / fps) * c.speed,
];

/** The same on the clock of its group. */
function onClock({ clip, file }: Take, fps: number): [from: number, to: number] {
  const [from, to] = secondsOf(clip, fps);
  const [first, last] = [runAt(file, from), runAt(file, to)];
  return [first.at + first.rate * from, last.at + last.rate * to];
}

/** Where `take` belongs beside `base`, whose first frame is `start`. */
function beside(
  take: Take,
  base: Take,
  start: number,
  fps: number,
  speeds: boolean,
): Placed & { common: number } {
  const [a, b] = [onClock(take, fps), onClock(base, fps)];
  const [from, to] = [Math.max(a[0], b[0]), Math.min(a[1], b[1])];
  // By the middle of what they have in common, so that two clocks that run apart are off by the least.
  const middle = (from + to) / 2;
  const [mine, other] = [secondAt(take, middle, fps), secondAt(base, middle, fps)];
  const apart = other.run.rate / mine.run.rate;
  const speed = speeds ? base.clip.speed * apart : take.clip.speed;
  const frame = start + ((other.t - base.clip.sourceIn) / base.clip.speed) * fps;
  return {
    at: frame - ((mine.t - take.clip.sourceIn) / speed) * fps,
    speed,
    drift: speeds ? 0 : (Math.abs(apart - 1) * Math.max(0, to - from)) / 2,
    common: to - from,
  };
}

/** Which of a group stays: one at normal speed that has to, else one with a picture, else the longest. */
const staysFirst = (a: Take, b: Take): number => {
  const rank = ({ clip, all, locked }: Take): number =>
    (Math.abs(clip.speed - 1) <= NEARLY ? 4 : 0) +
    (locked ? 2 : 0) +
    (all.some((c) => c.type === 'video') ? 1 : 0);
  return rank(b) - rank(a) || b.clip.duration - a.clip.duration || a.clip.start - b.clip.start;
};

/** Where each of a group belongs when the first of them stays where it is. */
function placesIn(group: readonly Take[], fps: number, speeds: boolean): Map<Take, Placed> {
  const [anchor, ...others] = group;
  const out = new Map<Take, Placed>();
  // Clocks that run apart are off by the least when each is placed by the one that ran the longest: the
  // recorder has something in common with every camera, the cameras may have nothing with one another.
  const longest = group.reduce((a, b) => (b.clip.duration > a.clip.duration ? b : a));
  const main = speeds ? anchor : longest;
  const start = main === anchor ? anchor.clip.start : beside(main, anchor, anchor.clip.start, fps, false).at;
  for (const take of others) {
    const byAnchor = beside(take, anchor, anchor.clip.start, fps, speeds);
    const byMain = take === main ? byAnchor : beside(take, main, start, fps, speeds);
    out.set(take, byMain.common <= 0 && byAnchor.common > byMain.common ? byAnchor : byMain);
  }
  return out;
}

/** The parts of a clip that are off when it begins at `at`: those in another run than what it was placed by. */
function brokenIn({ clip, file }: Take, at: number, speed: number, fps: number): AlignPlan['broken'] {
  const [first, last] = secondsOf(clip, fps);
  const middle = (first + last) / 2;
  // What it was placed by is the longest part of it.
  const inIt = file.runs.filter(({ from, to }) => to > first && from < last);
  const long = ({ from, to }: ClockRun): number => Math.min(to, last) - Math.max(from, first);
  const main = inIt.reduce<ClockRun | null>(
    (best, run) => (!best || long(run) > long(best) ? run : best),
    null,
  );
  if (!main) return [];
  const frame = (t: number): number =>
    Math.round(at + ((Math.max(first, Math.min(last, t)) - clip.sourceIn) / speed) * fps);
  return inIt
    .filter((run) => run !== main)
    .map((run) => {
      const [i, k] = [file.runs.indexOf(run), file.runs.indexOf(main)];
      return {
        id: clip.id,
        from: i < k ? frame(first) : frame(run.from),
        to: i < k ? frame(run.to) : frame(last),
        seconds: run.at - main.at + (run.rate - main.rate) * middle,
      };
    });
}

/**
 * What changes of a clip that begins `by` frames later, and there `later` seconds later in its file; null
 * when nothing of it is left behind the beginning of the timeline.
 */
function shifted(p: Project, c: Clip, by: number, later: number, speed: number): Partial<Clip> | null {
  const fps = fpsOf(p.settings);
  const patch: Partial<Clip> = { start: c.start + by };
  if (plays(c)) {
    patch.sourceIn = c.sourceIn + later * speed;
    if (speed !== c.speed) {
      patch.speed = speed;
      patch.duration = Math.max(1, Math.round((c.duration * c.speed) / speed));
    }
    const extent = mediaExtent(p, c);
    const left = extent ? Math.round(((extent.end - patch.sourceIn) / speed) * fps) : Infinity;
    if (left < (patch.duration ?? c.duration)) patch.duration = Math.max(1, left);
    // A part of a frame is enough for another picture, and what is hidden in it has to go along.
    if ((later !== 0 || speed !== c.speed) && Object.keys(c.keyframes).length)
      patch.keyframes = onPicture(p, c, { ...c, ...patch });
  }
  const moved = { ...c, ...patch };
  if (moved.start >= 0) return patch;
  if (clipEnd(moved) <= 0) return null;
  return { ...patch, ...retime(moved, 0, clipEnd(moved), p) };
}

/** The takes of each group among `clips` and what is linked with them, and the clips of its files that are held or turned. */
function takesOf(
  p: Project,
  clips: readonly ID[],
  groups: AlignRequest['groups'],
): { takes: Take[][]; still: ID[] } {
  const fps = fpsOf(p.settings);
  const takes: Take[][] = groups.map(() => []);
  const all = withLinked(
    p,
    clips.filter((id) => Object.hasOwn(p.clips, id)),
  ).map((id) => p.clips[id]);
  const known = new Map<ID, { file: Lined; group: Take[] }>();
  groups.forEach((group, i) => group.forEach((file) => known.set(file.id, { file, group: takes[i] })));
  /** Where a clip would begin that showed its file from the first second on. */
  const begins = (c: Clip): number => c.start - (c.sourceIn / c.speed) * fps;
  const middle = (c: Clip): number => c.sourceIn + ((c.duration / fps) * c.speed) / 2;
  const rest: Clip[] = [];
  // The longest first, and the picture before the sound that is as long.
  all.sort((a, b) => b.duration - a.duration || Number(b.type === 'video') - Number(a.type === 'video'));
  for (const clip of all) {
    const on = clip.assetId ? known.get(clip.assetId) : undefined;
    if (!on || !plays(clip)) {
      rest.push(clip);
      continue;
    }
    const { file, group } = on;
    const run = runAt(file, middle(clip));
    const take = group.find(
      (one) =>
        one.file === file &&
        one.clip.speed === clip.speed &&
        Math.abs(begins(one.clip) - begins(clip)) < 1 &&
        runAt(file, middle(one.clip)) === run,
    );
    if (take) take.all.push(clip);
    else group.push({ clip, all: [clip], file, locked: false });
  }
  const still: ID[] = [];
  for (const clip of rest) {
    const take = takes.flat().find((one) => clip.linkId && one.all.some((c) => c.linkId === clip.linkId));
    if (take) take.all.push(clip);
    else if (clip.assetId && known.has(clip.assetId)) still.push(clip.id);
  }
  for (const take of takes.flat()) take.locked = take.all.some((c) => p.tracks[c.trackId]?.locked);
  return { takes, still };
}

/** Where the clips belong, and the edits that take them there. */
export function planAlign(
  p: Project,
  { clips, groups, speeds = false, link = true }: AlignRequest,
): AlignPlan {
  const plan: AlignPlan = {
    edits: [],
    anchors: [],
    moved: [],
    there: [],
    stay: [],
    before: 0,
    drift: [],
    broken: [],
  };
  const fps = fpsOf(p.settings);
  const { takes, still } = takesOf(p, clips, groups);
  for (const id of still) plan.stay.push({ id, why: 'speed' });

  const moves: Edit[] = [];
  const moving = new Set<ID>();
  const links: ID[][] = [];
  for (const all of takes) {
    const [anchor] = all.sort(staysFirst);
    const group = all.filter(({ clip }) => {
      const alike = Math.abs(clip.speed / anchor.clip.speed - 1) <= NEARLY;
      if (!alike) plan.stay.push({ id: clip.id, why: 'speed' });
      return alike;
    });
    if (group.length < 2) continue;
    plan.anchors.push(anchor.clip.id);
    plan.broken.push(...brokenIn(anchor, anchor.clip.start, anchor.clip.speed, fps));
    const linked = anchor.locked ? [] : anchor.all.map((c) => c.id);
    for (const [take, { at, speed, drift }] of placesIn(group, fps, speeds)) {
      const { clip, locked } = take;
      const there = Math.abs(at - clip.start) / fps <= THERE && Math.abs(speed - clip.speed) < 1e-9;
      if (locked && !there) {
        plan.stay.push({ id: clip.id, why: 'locked' });
        continue;
      }
      // It begins with the first whole frame of it, a little later in the file.
      const begins = there ? clip.start : Math.ceil(at - 1e-6);
      const patches = take.all.map((c) =>
        shifted(p, c, begins - clip.start, there ? 0 : (begins - at) / fps, plays(c) ? speed : c.speed),
      );
      plan.before = Math.max(plan.before, -begins);
      if (patches.includes(null)) {
        plan.stay.push({ id: clip.id, why: 'before' });
        continue;
      }
      if (there) plan.there.push(clip.id);
      else {
        plan.moved.push(clip.id);
        take.all.forEach((c, i) => {
          moving.add(c.id);
          moves.push({ op: 'updateClip', id: c.id, patch: patches[i]! });
        });
      }
      if (drift > 0) plan.drift.push({ id: clip.id, seconds: drift });
      plan.broken.push(...brokenIn(take, begins, speed, fps));
      if (!locked) linked.push(...take.all.map((c) => c.id));
    }
    links.push(linked);
  }
  plan.edits.push(...moves, ...separateClips(applyEdits(p, moves), moving));
  for (const ids of link ? links : []) {
    const with_ = new Set(ids.map((id) => p.clips[id].linkId));
    // One link among them all is what there is to be, and a clip that is alone has nobody to be linked with.
    if (with_.size > 1 || (with_.has(null) && ids.length > 1)) plan.edits.push(...linkClips(p, ids));
  }
  return plan;
}
