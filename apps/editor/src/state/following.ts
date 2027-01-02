/**
 * Having something follow a thing in a video: what the screens call for it. The thing is looked for by
 * the engine (`media/tracker.ts`), in a worker, and its way becomes keyframes in `followPath.ts` of
 * packages/core.
 *
 * Looking takes a while, in which the project goes on being worked on, by others too. So nothing is
 * planned before it is over, and then on the project as it is by then.
 */
import {
  boxInPicture,
  boxOfGoal,
  canFollowIn,
  clamp,
  clipEnd,
  deepEqual,
  followedUntil,
  followPath,
  followStretch,
  formatClock,
  frameOfMedia,
  framesToSeconds,
  mayFollow,
  sourceTimeAt,
  type Clip,
  type FilmBox,
  type FollowGoal,
  type NoFollow,
  type Project,
} from '@tandem/core';
import {
  FilmLost,
  watch,
  WatchingStopped,
  type Followed,
  type Lost,
  type MediaLibrary,
} from '@tandem/engine';
import { keepOn } from './staysOn';
import { LOCKED, made, mayNot, not, sentences, TOOK_NOTHING, type Worked, type WorkHost } from './works';

/** What is needed of the open project to look into its files. A `Session` is one. */
export interface WatchHost extends WorkHost {
  readonly thumbs: { readonly library: Pick<MediaLibrary, 'where'> };
}

export interface FollowAsk {
  /** The clip in which the thing is seen. */
  id: string;
  /** What is to follow it. */
  goal: FollowGoal;
  /** The frame of the timeline in which the box lies. */
  frame: number;
  /** The box round the thing, in shares of the film. A mask and a hidden area have one of their own. */
  box?: FilmBox;
  size?: boolean;
  turn?: boolean;
  signal?: AbortSignal;
  /**
   * Told how far it is, from 0 to 1, and at which frame of the timeline the thing was just seen, with
   * the box round it: so it can be watched on its way.
   */
  onProgress?: (share: number, at?: { frame: number; sure: boolean }) => void;
}

/** A stretch of the timeline, from a frame to the one after its last. */
export interface Stretch {
  from: number;
  to: number;
}

export interface FollowedIn extends Worked {
  /** Where it follows. Before and after that it stays where it is at the ends of it. */
  follows: Stretch | null;
  /** Stretches in between where the thing was not to be seen and its way is guessed: they are to be marked. */
  guessed: Stretch[];
  /** The frame to stand at for a new box, when it was lost before the end. */
  goOnAt: number | null;
}

const nothing = (said: string): FollowedIn => ({ ...not(said), follows: null, guessed: [], goOnAt: null });

const NO: Record<NoFollow, string> = {
  'no picture': 'Choose a video first. Something can only be followed in the picture of a video.',
  'no goal': 'Choose what is to follow first.',
  locked: LOCKED,
  itself: 'A clip cannot follow something in its own picture. Put a title or a picture over it.',
  apart: 'The two are never seen at the same time. Move one of them so that they overlap.',
  'nothing seen': 'It was not seen while the two are on the timeline together.',
};

/** Whether something can be followed in this clip: what decides whether it is offered. */
export const canFollow = canFollowIn;

/** What to say instead of offering it for a compound clip, whose picture is made of others. */
export const FOLLOW_INSIDE = 'Open the compound clip and follow it in the clip inside.';

const PLAIN =
  'There is nothing in the box that could be followed. Draw it round something with edges, such as a face or a sign.';

/** Why a file cannot be looked at, for a person. */
export function notToBeSeen(err: unknown): string {
  if (err instanceof WatchingStopped) return 'Stopped. Nothing was changed.';
  if (err instanceof FilmLost && err.why === 'unreachable')
    return 'The file could not be reached. Check your connection and try again.';
  return 'The picture of this file could not be read here.';
}

export const NOT_HERE = 'The file of this clip is not here yet. Try again once it has arrived.';

/** The frame of the timeline, as a real number, at which the clip shows the second `at` of its file. */
function frameAt(p: Project, clip: Clip, at: number): number {
  const u = frameOfMedia(clip, at, p);
  return clip.start + (clip.reverse ? clip.duration - 1 - u : u);
}

/**
 * A time of the film as it is said, with its tenths where it has any: of a start that is lost after a few
 * frames nobody is to read that it follows from 0:00 on. `up` is for a beginning, which is not said too early.
 */
function clock(p: Project, frame: number, up = false): string {
  const tenths = framesToSeconds(frame, p.settings) * 10;
  const whole = up ? Math.ceil(tenths - 1e-6) : Math.floor(tenths + 1e-6);
  return formatClock((whole + 0.5) / 10, whole % 10 !== 0);
}

const LOST: Record<Lost['why'], string> = {
  gone: 'There it can no longer be seen.',
  left: 'There it leaves the picture.',
  cut: 'There the video goes over to another scene.',
  damaged: 'From there on the file cannot be read.',
};

/**
 * Have `goal` follow what lies in the box at `frame`, on to the end of the clip and back to its
 * beginning. One step, once it is all looked through. Called again at a later frame it goes on from
 * there, and what it did before that frame stays.
 */
export async function followIn(s: WatchHost, ask: FollowAsk): Promise<FollowedIn> {
  const no = mayNot(s);
  if (no) return nothing(no);
  const { id, goal, frame, signal } = ask;
  const p = s.store.get();
  if (p.clips[id]?.seqId) return nothing(FOLLOW_INSIDE);
  const why = mayFollow(p, id, goal);
  if (why) return nothing(NO[why]);
  const clip = p.clips[id];
  const drawn = ask.box ?? boxOfGoal(p, goal, frame);
  // What follows already up to a frame before this one goes on from the frame after that.
  const until = followedUntil(p, goal, frame);
  const stretch = followStretch(p, id, goal, frame, until === null ? undefined : until + 1);
  const box = drawn && boxInPicture(p, id, frame, drawn);
  if (!stretch || !box) return nothing('Draw a box round what is to be followed first.');
  if (box.x < 0 || box.x > 1 || box.y < 0 || box.y > 1)
    return nothing('That lies beside the picture. Draw the box round something in the video.');

  let found: Followed;
  try {
    const at = await s.thumbs.library.where(clip.assetId!);
    if (!at) return nothing(NOT_HERE);
    found = await watch(
      at,
      { what: 'follow', box, ...stretch },
      {
        signal,
        onProgress: (share, step) =>
          ask.onProgress?.(
            share,
            // It is looked for a little beyond the ends of the clip too, and nobody can watch that.
            step && {
              frame: clamp(Math.round(frameAt(p, clip, step.t)), clip.start, clipEnd(clip) - 1),
              sure: step.sure,
            },
          ),
      },
    );
  } catch (err) {
    return nothing(notToBeSeen(err));
  }
  if (found.plain) return nothing(PLAIN);

  const now = s.store.get();
  const still = now.clips[id];
  if (!still || still.assetId !== clip.assetId || !now.clips[goal.id])
    return nothing('The clip was changed while it was looked at. Try again.');
  // Where the box lies by now: the clip may have been moved meanwhile, or be played another way.
  const plays = ['start', 'sourceIn', 'duration', 'speed', 'reverse', 'ramp'] as const;
  const same = plays.every((key) => deepEqual(still[key], clip[key]));
  const anchor = same ? frame : Math.round(frameAt(now, still, stretch.at));
  const plan = followPath(now, id, found.steps, goal, anchor, ask);
  if (plan.why) return nothing(NO[plan.why]);
  const { edits } = plan;
  const ids = [goal.id];
  // Somebody has cut the clip meanwhile: what is hidden in it is hidden in every piece, and has to follow there too.
  if (goal.kind === 'area' && goal.id === id)
    for (const piece of Object.values(now.clips)) {
      const { effectId } = goal;
      const cut = !p.clips[piece.id] && piece.assetId === clip.assetId;
      if (!cut || !piece.effects.some((e) => e.id === effectId)) continue;
      const there: FollowGoal = { kind: 'area', id: piece.id, effectId };
      const more = followPath(
        now,
        piece.id,
        found.steps,
        there,
        Math.round(frameAt(now, piece, stretch.at)),
        ask,
      );
      if (more.edits.length) ids.push(piece.id);
      edits.push(...more.edits);
    }
  const stopped = mayNot(s);
  if (stopped) return nothing(stopped);
  if (!made(s, edits)) return nothing(TOOK_NOTHING);
  if (goal.kind !== 'clip') keepOn(s, ids);

  const follows = { from: plan.from, to: plan.to };
  const { guessed } = plan;
  // In a clip that plays backwards what was lost on the way back in the file is lost later in the film.
  const lost = still.reverse ? { before: found.lost.after, after: found.lost.before } : found.lost;
  const on = now.clips[goal.id];
  // What is lost beyond the ends of the clip is not to be seen, and nothing to be told of.
  const ends = {
    before: plan.from > Math.max(still.start, on.start) ? lost.before : null,
    after: plan.to < Math.min(clipEnd(still), clipEnd(on)) ? lost.after : null,
  };
  return {
    done: true,
    ids,
    follows,
    guessed,
    goOnAt: ends.after ? Math.max(plan.from, plan.to - 1) : null,
    said: sentences(
      ends.before
        ? `It follows from ${clock(now, plan.from, true)} ${ends.after ? `until ${clock(now, plan.to)}` : 'on'}.`
        : ends.after
          ? `It follows until ${clock(now, plan.to)}.`
          : 'It follows to the end of the clip.',
      ends.after && LOST[ends.after.why],
      ends.after &&
        ends.after.why !== 'damaged' &&
        (goal.kind === 'clip'
          ? 'To go on, draw the box again after that.'
          : 'To go on, put it onto the thing again after that.'),
      // The beginning is the part nobody was watching when the box was drawn later in the film.
      ends.before && `Before ${clock(now, plan.from, true)} it stays in one place.`,
      guessed.length > 0 && 'Where it was hidden, its way is guessed.',
      goal.kind === 'area' && 'Look the clip through before you export it.',
    ),
  };
}
