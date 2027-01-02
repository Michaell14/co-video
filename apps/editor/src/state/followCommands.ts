/**
 * The commands that have something follow a thing in a video, and that lead to where nobody has seen
 * whether it still does. What they do to the project is in `following.ts`, and what is asked before in
 * `followFrame.ts`.
 */
import {
  animated,
  doubtPath,
  withoutDoubt,
  writeProp,
  type Clip,
  type Doubt,
  type FilmBox,
  type FollowGoal,
  type ID,
  type Project,
} from '@tandem/core';
import { isPhone } from '../features/share/device';
import { currentSession } from '../session/hooks';
import type { Session } from '../session/session';
import { toast } from '../ui/core';
import { handFocus } from '../ui/layers';
import { whyTapping } from './captionBar';
import { cmd, editing, frame } from './commands';
import {
  FIRST_BOX,
  goalAt,
  goesAlong,
  isOffered,
  keyOf,
  placesToCheck,
  useFollowFrame,
  videoFor,
  wayOf,
  type Place,
} from './followFrame';
import { followIn, type FollowedIn } from './following';
import { hiddenAreas } from './hiding';
import { useHiddenInView } from './maskInView';
import { localFrameOf, patchClips } from './props';
import { sayDone } from './sayDone';
import { leaveZoom } from './seeCommands';
import { useUI } from './ui';
import { whyNoWork, work } from './working';
import { LOCKED } from './works';

const ui = () => useUI.getState();
/** One notice at a time tells of what follows. */
const ABOUT = 'following';
const info = (said: string): void => toast(said, 'info', undefined, undefined, ABOUT);

export const FOLLOW_NEEDS_ROOM = 'Following something needs a larger screen.';
export const CHOOSE_ONE =
  'Select what is to go along first: a title, a picture, a shape, or a clip with a mask or a hidden area.';
const NOTHING_TO_CHECK = 'There is nothing to check: no way was guessed, and nothing was lost.';
const FAILED = 'It could not be followed. Nothing was changed.';

/** Have `goal` follow what lies in `box`, or under it where it has a box of its own, from the playhead on both ways. */
export async function follow(goal: FollowGoal, box?: FilmBox): Promise<void> {
  let s: Session | undefined;
  editing((now) => (s = now));
  if (!s) return;
  const session = s;
  const at = frame();
  const { id, why } = videoFor(session.store.get(), goal, at, box);
  const no = why ?? whyNoWork();
  if (id === null || no) return info(no!);
  session.player?.pause();
  const { over, cover } = useFollowFrame.getState();
  useFollowFrame.setState({ running: keyOf(goal) });
  let r: FollowedIn | null = null;
  try {
    r = await work(session, 'Following…', (signal, tell) =>
      followIn(session, {
        ...{ id, goal, box, signal, frame: at },
        ...(goal.kind === 'clip' ? over : cover),
        onProgress: (share) => tell(share),
      }),
    );
  } catch (err) {
    console.error(err);
    if (currentSession() === session) toast(FAILED, 'error', undefined, undefined, ABOUT);
  } finally {
    useFollowFrame.setState({ running: null });
  }
  // Whoever has left the project has given it up, and is not told of it on another page.
  if (r && currentSession() === session) tell(session, goal, r);
}

/** Say what came of it, with the way to where it is to be looked at. */
function tell(s: Session, goal: FollowGoal, r: FollowedIn): void {
  if (!r.done) {
    if (r.said) info(r.said);
    return;
  }
  const places = placesToCheck(s.store.get()).filter(
    ({ id, doubt }) => id === goal.id && doubt.path === doubtPath(goal),
  );
  // Where it was lost there is something to do. Where its way was guessed there is something to look at.
  const lost = places.filter(({ doubt }) => doubt.kind === 'lost');
  const first = lost.find(({ from }) => r.goOnAt !== null && from > r.goOnAt) ?? lost[0] ?? places[0];
  const go = first && { label: 'Go there', run: () => lookAt(first) };
  sayDone(s, r.said, 'success', go, ABOUT);
}

// ───────────────────────────────────────────── the box round what is followed ──

/** Why the clip `of` cannot go along with anything now, or null. */
export function whyNoFollow(p: Project, of: ID, at: number): string | null {
  if (isPhone()) return FOLLOW_NEEDS_ROOM;
  const c = p.clips[of];
  if (c && p.tracks[c.trackId]?.locked) return LOCKED;
  return videoFor(p, { kind: 'clip', id: of }, at).why ?? whyTapping() ?? whyNoWork();
}

/** Lay the box over the picture, for the clip `of` to go along with what it is put round. */
export function startFollow(of: ID): void {
  editing((s, p) => {
    const why = whyNoFollow(p, of, frame());
    if (why) return info(why);
    leaveZoom();
    if (ui().sourceAsset !== null) cmd.closeSource();
    if (ui().workspace !== 'edit') ui().set({ workspace: 'edit' });
    if (ui().selection.length !== 1 || ui().selection[0] !== of) ui().select([of]);
    s.player?.pause();
    const { last } = useFollowFrame.getState();
    useFollowFrame.setState({
      open: { id: of, box: last?.id === of ? last.box : FIRST_BOX, fresh: true },
    });
  });
}

/** Take the box away again, and give the keyboard back to the button it came from. */
export function leaveFollow(): void {
  const { open } = useFollowFrame.getState();
  if (!open) return;
  const held = document.activeElement;
  if (held?.closest('.followframe, .followbar'))
    handFocus(held, () => document.querySelector<HTMLElement>('[data-follow] button'));
  useFollowFrame.setState({ open: null, last: { id: open.id, box: open.box } });
}

/** Follow what lies in the box. */
export function followHere(): void {
  const { open } = useFollowFrame.getState();
  const s = currentSession();
  if (!open || !s) return;
  const goal: FollowGoal = { kind: 'clip', id: open.id };
  // Where nothing can come of it the box stays: the playhead can be put somewhere else.
  const why = videoFor(s.store.get(), goal, frame(), open.box).why ?? whyNoWork();
  if (why) return info(why);
  leaveFollow();
  void follow(goal, open.box);
}

/**
 * Have what is meant follow something: the hidden area or the mask that has its handles in the picture,
 * else the title or the picture that is selected, which is asked what with.
 */
export function followSelected(): void {
  editing((_, p) => {
    // The sound of a video is selected with it, and is not what is meant.
    const chosen = ui().selection.flatMap((id) =>
      p.clips[id] && p.clips[id].type !== 'audio' ? p.clips[id] : [],
    );
    if (chosen.length !== 1) return info(CHOOSE_ONE);
    const [c] = chosen;
    const { clip, area } = useHiddenInView.getState();
    const areas = hiddenAreas(c).filter((fx) => fx.enabled);
    const fx = (clip === c.id && areas.find((one) => one.id === area)) || areas[0];
    const own: FollowGoal | null = fx
      ? { kind: 'area', id: c.id, effectId: fx.id }
      : c.mask && !goesAlong(c)
        ? { kind: 'mask', id: c.id }
        : null;
    if (own) {
      show(c, own);
      return void follow(own);
    }
    if (isOffered(p, c)) startFollow(c.id);
    else info(CHOOSE_ONE);
  });
}

/** Have `goal` stand still from now on where it is at the playhead. */
export function standStill(goal: FollowGoal): void {
  patchClips([goal.id], (c) => stilled(c, goal, localFrameOf(c)));
}

/**
 * The patch that takes the way of `goal` off `c`, which stays where it is at its frame `t`. The size and the
 * turn stop with it where they were followed as well: then they have their keyframes at the same moments.
 */
export function stilled(c: Clip, goal: FollowGoal, t: number): Partial<Clip> {
  const [x, y, ...others] = wayOf(goal);
  const times = (path: string): string => (c.keyframes[path] ?? []).map((k) => k.t).join(' ');
  const along = others.filter((path) => times(path) === times(x));
  const keyframes = { ...c.keyframes };
  delete keyframes[doubtPath(goal)];
  const patch: Partial<Clip> = { keyframes };
  for (const path of [x, y, ...along]) {
    if (!c.keyframes[path]?.length) continue;
    delete keyframes[path];
    Object.assign(patch, writeProp({ ...c, ...patch }, path, animated(c, path, t, 0), t));
  }
  return patch;
}

// ─────────────────────────────────────────────────── where it is to be looked at ──

/** Put the playhead on a place of a clip whose settings are on show already. */
export function stepTo({ from }: Pick<Place, 'from'>): void {
  currentSession()?.player?.pause();
  cmd.seek(from);
}

/** The same with what it is about selected, and its settings on show. */
export function lookAt(place: Place): void {
  const { id, doubt } = place;
  const c = currentSession()?.store.get().clips[id];
  if (!c) return;
  ui().select([id]);
  show(c, goalAt(c, doubt.path));
  stepTo(place);
}

/** Have the settings of what follows on show, for a clip that is selected. */
function show(c: Clip, goal: FollowGoal): void {
  const { kind } = goal;
  if (kind === 'area') useHiddenInView.setState({ clip: c.id, area: goal.effectId, first: true });
  cmd.showRow(kind === 'area' ? 'hidden' : kind === 'mask' ? 'mask' : goesAlong(c) ? 'follow' : 'x');
}

/** The place after `at`, or the one before: round and round through the film. */
export const placeBeside = (places: readonly Place[], at: number, dir: 1 | -1): Place | undefined =>
  (dir > 0 ? places.find(({ from }) => from > at) : places.findLast(({ from }) => from < at)) ??
  places.at(dir > 0 ? 0 : -1);

/** Go to the next place that is to be looked at, or to the one before. */
export function nextPlace(dir: 1 | -1): void {
  const s = currentSession();
  if (!s) return;
  const place = placeBeside(placesToCheck(s.store.get()), frame(), dir);
  if (place) lookAt(place);
  else info(NOTHING_TO_CHECK);
}

/** Say of a place that it is right there: somebody has looked. */
export const rightHere = (id: ID, doubt: Doubt): void => patchClips([id], (c) => withoutDoubt(c, doubt));
