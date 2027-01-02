/**
 * The commands that take the shaking out of a video, and how several clips stand together. What they do to
 * the project is in `steadying.ts`.
 */
import { create } from 'zustand';
import { clipEnd, missingSteady, type Clip, type ID, type Project } from '@tandem/core';
import { currentSession } from '../session/hooks';
import type { Session } from '../session/session';
import { toast } from '../ui/core';
import { cmd, editing, frame } from './commands';
import { sayDone } from './sayDone';
import {
  isTooLong,
  setSteady,
  STEADY_INSIDE,
  STEADY_TOO_LONG,
  steadyIn,
  steadyState,
  steadyZoom,
} from './steadying';
import { useUI } from './ui';
import { whyNoWork, work } from './working';
import { LOCKED, type Worked } from './works';
import { zoomTarget } from './zooms';

const ui = () => useUI.getState();
/** One notice at a time tells of it. */
const ABOUT = 'steadying';
const info = (said: string): void => toast(said, 'info', undefined, undefined, ABOUT);

const LOOKING = 'Steadying…';
const FAILED = 'How the camera moved could not be found out. Nothing was changed.';
const ALREADY = 'It is steady already.';

/** The clips that are looked through at this moment, for the panel that shows how far it is. */
export const useSteadying = create<{ ids: readonly ID[] }>(() => ({ ids: [] }));

export interface SteadyNow {
  /** The clips it can be done to. */
  ids: ID[];
  /** It is switched on for some of them, for all of them, and not all along for one at least. */
  some: boolean;
  all: boolean;
  part: boolean;
  /** How much of the shaking is taken out, 0 to 1: null where they differ or there is none. */
  strength: number | null;
  /** How much larger the largest is: "8%". */
  zoom: string;
  /** Why it cannot be switched on, or null. */
  why: string | null;
}

/** How `clips` stand, and null where there is nothing among them that could shake. */
export function steadyNow(p: Project, clips: readonly Clip[]): SteadyNow | null {
  const states = clips.map((c) => ({ c, state: steadyState(p, c) }));
  const can = states.filter(({ state }) => state !== 'never' && state !== 'inside');
  if (!can.length && !states.some(({ state }) => state === 'inside')) return null;
  const on = can.filter(({ state }) => state === 'on' || state === 'part').map(({ c }) => c);
  const [first] = on;
  const same = on.every((c) => c.steady!.strength === first.steady!.strength);
  const free = can.filter(({ c }) => !p.tracks[c.trackId]?.locked);
  const largest = on.reduce<Clip | null>(
    (a, b) => (a && parseInt(steadyZoom(a)) >= parseInt(steadyZoom(b)) ? a : b),
    null,
  );
  return {
    ids: can.map(({ c }) => c.id),
    some: on.length > 0,
    all: on.length > 0 && on.length === can.length,
    part: can.some(({ state }) => state === 'part'),
    strength: first && same ? first.steady!.strength : null,
    zoom: largest ? steadyZoom(largest) : '0%',
    why: !can.length
      ? STEADY_INSIDE
      : !free.length
        ? LOCKED
        : free.some(({ c }) => isTooLong(p, c))
          ? STEADY_TOO_LONG
          : null,
  };
}

/** Say what came of it. How it looks is seen only while it plays, so that is offered. */
function tell(s: Session, r: Worked, play = true): void {
  if (!r.done) {
    if (r.said) info(r.said);
    return;
  }
  const clips = r.ids.map((id) => s.store.get().clips[id]).filter(Boolean);
  const { player } = s;
  const way = play &&
    player &&
    clips.length > 0 &&
    !player.getState().playing && {
      label: 'Play',
      run: () => player.playWay(Math.min(...clips.map((c) => c.start)), Math.max(...clips.map(clipEnd)) - 1),
    };
  sayDone(s, r.said, 'success', way || undefined, ABOUT);
}

/** The clips that are meant: the selected ones, or else the video that is seen at the playhead. */
function targets(p: Project): ID[] {
  const chosen = ui().selection.filter((id) => p.clips[id] && p.clips[id].type !== 'audio');
  if (chosen.length) return chosen;
  const { id } = zoomTarget(p, [], frame());
  return id ? [id] : [];
}

/**
 * Take the shaking out of the clips `of`, or of those that are meant. What was looked at before is only
 * switched on, and of a clip that was pulled out only the rest is looked at.
 */
export async function steady(of?: readonly ID[]): Promise<void> {
  let s: Session | undefined;
  editing((now) => (s = now));
  if (!s) return;
  const session = s;
  const p = session.store.get();
  const ids = of ?? targets(p);
  const now = steadyNow(
    p,
    ids.flatMap((id) => p.clips[id] ?? []),
  );
  // Asked for from elsewhere its row is shown, where it is seen how far it is, and how much can be set.
  if (!of && now) {
    if (!ui().selection.length) ui().select([...ids]);
    cmd.showRow('steady');
  }
  if (now?.all && !now.part) return info(ALREADY);
  if (now && !now.why && !now.ids.some((id) => missingSteady(p, p.clips[id]).length))
    return tell(session, setSteady(session, now.ids, { enabled: true }));
  const no = now?.why ?? whyNoWork();
  if (no) return info(no);
  useSteadying.setState({ ids });
  let r: Worked | null = null;
  try {
    r = await work(session, LOOKING, (signal, onProgress) => steadyIn(session, ids, { signal, onProgress }));
  } catch (err) {
    console.error(err);
    if (currentSession() === session) toast(FAILED, 'error', undefined, undefined, ABOUT);
  } finally {
    useSteadying.setState({ ids: [] });
  }
  // Whoever has left the project has given it up, and is not told of it on another page.
  if (r && currentSession() === session) tell(session, r);
}

/** Switch it off. What was found out stays, so that it is there at once when it is switched on again. */
export function steadyOff(ids: readonly ID[]): void {
  editing((s) => tell(s, setSteady(s, ids, { enabled: false }), false));
}

/** Set how much of the shaking is taken out, 0 to 1. */
export function steadyBy(ids: readonly ID[], strength: number): void {
  editing((s, p) => {
    if (!ids.some((id) => p.clips[id]?.steady && p.clips[id].steady.strength !== strength)) return;
    const r = setSteady(s, ids, { strength });
    if (!r.done && r.said) info(r.said);
  });
}
