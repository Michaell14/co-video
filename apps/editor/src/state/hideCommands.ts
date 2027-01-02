/**
 * The commands that hide a face, a number plate or a password. What they do to the project is in
 * `hiding.ts`. Here it is found out which clip is meant, and what came of it is shown: the area has its
 * handles in the picture and its section in the inspector, and what is still seen elsewhere is said.
 */
import { clamp, clipEnd, closedRange, fpsOf, sequenceEnd, type ID, type Project } from '@tandem/core';
import { isPhone } from '../features/share/device';
import type { Session } from '../session/session';
import { toast } from '../ui/core';
import { cmd, editing, frame } from './commands';
import { canHide, freePlace, hideIn, hideOverAllIn, hideThereTooIn, sameThereIn, type Hid } from './hiding';
import { useHiddenInView } from './maskInView';
import { sayDone } from './sayDone';
import { useUI } from './ui';
import { LOCKED, sentences, type Worked } from './works';
import { zoomTarget } from './zooms';
import { NO_PICTURE_HERE } from './zoomFrame';

const ui = () => useUI.getState();
/** One notice at a time tells of what is hidden. */
const ABOUT = 'hiding';
/** How long a place is hidden over all clips when no range is marked, in seconds. */
const PLACE_SECONDS = 5;

const DRAG_IT = 'Drag the area onto what nobody is to see.';
export const HIDE_ONE = 'Select one clip. Each area is hidden in one of them.';

/**
 * The clip in which something is hidden for whoever has `selection` selected: that one, wherever the
 * playhead stands, or the one that is meant at `at` as for a zoom, among the selected ones where several are.
 */
export function hideTarget(
  p: Project,
  selection: readonly ID[],
  at: number,
): { id: ID; why: null } | { id: null; why: string } {
  const chosen = selection.filter((id) => p.clips[id] && p.clips[id].type !== 'audio');
  if (chosen.length === 1) {
    const clip = p.clips[chosen[0]];
    if (canHide(p, clip)) return { id: clip.id, why: null };
    if (p.tracks[clip.trackId]?.locked) return { id: null, why: LOCKED };
    return { id: null, why: 'Only a video or a picture can have something hidden in it.' };
  }
  const { id, locked } = zoomTarget(p, chosen, at);
  if (id) return { id, why: null };
  return { id: null, why: locked ? LOCKED : chosen.length ? HIDE_ONE : NO_PICTURE_HERE };
}

/** Say what came of it, or why nothing did. */
function tell(s: Session, r: Worked): void {
  if (r.done) sayDone(s, r.said, 'success', undefined, ABOUT);
  else if (r.said) toast(r.said, 'info', undefined, undefined, ABOUT);
}

/** Have the area in the picture and in the inspector, with the keyboard at how it is covered. */
function show(s: Session, { clipId, effectId }: Hid): void {
  const c = clipId && s.store.get().clips[clipId];
  if (!c) return;
  if (ui().sourceAsset !== null) cmd.closeSource();
  s.player?.pause();
  const at = frame();
  if (at < c.start || at >= clipEnd(c)) cmd.seek(clamp(at, c.start, clipEnd(c) - 1));
  ui().select([c.id]);
  useHiddenInView.setState({ clip: c.id, area: effectId, first: true });
  cmd.showRow('hidden');
}

/** Hide an area of the clip `of`, or else of the one that is meant. */
export function hideHere(of?: ID): void {
  editing((s, p) => {
    const { id, why } = hideTarget(p, of ? [of] : ui().selection, frame());
    if (id === null) return void toast(why, 'info', undefined, undefined, ABOUT);
    const c = p.clips[id];
    const at = clamp(frame(), c.start, clipEnd(c) - 1);
    const r = hideIn(s, id, at, { area: freePlace(p, id, at) });
    if (r.done) show(s, r);
    const said = r.done && !isPhone() ? sentences(DRAG_IT, r.said) : r.said;
    // That other clips show it is said here too. The button for them stands under the area, where it stays
    // until the area lies where it belongs: pressed now it would take the wrong place there.
    tell(s, { ...r, said });
  });
}

/** Hide what is hidden in the clip `id` in the other clips of the recording as well. */
export function hideThere(id: ID, area: ID): void {
  editing((s) => tell(s, hideThereTooIn(s, id, area)));
}

/** Have what is hidden in the clip `id` in `ids` as it is there now: it was moved or changed since. */
export function sameThere(id: ID, area: ID, ids: readonly ID[]): void {
  editing((s) => tell(s, sameThereIn(s, id, area, ids)));
}

/** Hide a place of the film, whatever is seen there: over the marked range, or from the playhead on. */
export function hidePlace(): void {
  editing((s, p) => {
    const range = closedRange(p, s.player?.getState().range ?? null);
    const from = range ? range.in : frame();
    const end = Math.round(from + PLACE_SECONDS * fpsOf(p.settings));
    // Behind the end of the film it is there for what comes.
    const film = sequenceEnd(p);
    const to = range ? range.out : from < film ? Math.min(end, film) : end;
    const r = hideOverAllIn(s, from, to);
    if (r.done) show(s, r);
    tell(s, r);
  });
}
