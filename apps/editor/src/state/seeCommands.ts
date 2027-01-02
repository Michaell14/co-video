/**
 * The commands that move pictures: zooming in on a place and back, slow moves, and several pictures on
 * one screen. What they do to the project is in `zooms.ts`, and what is offered when in `zoomFrame.ts`
 * and `arranging.ts`.
 */
import {
  arrangementOf,
  clipEnd,
  fpsOf,
  type Arrangement,
  type Corner,
  type ID,
  type SlowMove,
} from '@tandem/core';
import { currentSession } from '../session/hooks';
import type { Session } from '../session/session';
import { toast } from '../ui/core';
import { handFocus } from '../ui/layers';
import { isPhone } from '../features/share/device';
import { picturesNow, useArranging, whyNotSo } from './arranging';
import { cmd, editing, frame } from './commands';
import { followSelected, leaveFollow, nextPlace } from './followCommands';
import { hideHere, hidePlace } from './hideCommands';
import { sayDone } from './sayDone';
import type { Command } from './shortcuts';
import { steady } from './steadyCommands';
import { useUI } from './ui';
import type { Worked } from './works';
import { arrives, FIRST_PLACE, useZoomFrame, zoomNow, type ZoomNow } from './zoomFrame';
import { arrangeIn, changePlacesIn, slowMovesIn, stillIn, zoomBackIn, zoomToIn } from './zooms';

const ui = () => useUI.getState();
export const ZOOM_NEEDS_ROOM = 'Zooming in on a place needs a larger screen.';

/** What is said of a zoom, and the way from `from` played once: how it looks is what one wants to know. */
function showZoom(s: Session, from: number, r: Worked, more = ''): void {
  if (!r.done) {
    if (r.said) toast(r.said, 'info');
    return;
  }
  sayDone(s, [r.said, more].filter(Boolean).join(' '));
  const c = s.store.get().clips[r.ids[0]];
  const { player } = s;
  // Whoever zooms while the film plays watches it already.
  if (c && player && !player.getState().playing) player.playWay(from, arrives(c, from));
}

/** What there is to zoom at the playhead: the clip `of` where one is named, else the one that is meant. */
const now = (s: Session, of?: ID): ZoomNow =>
  zoomNow(s.store.get(), of ? [of] : ui().selection, frame(), s.getMeta());

/** Lay the frame over the picture. */
export function startZoom(of?: ID): void {
  editing((s) => {
    if (isPhone()) return void toast(ZOOM_NEEDS_ROOM, 'info');
    const { id, why } = now(s, of);
    if (!id || why) return void toast(why!, 'info');
    if (ui().sourceAsset !== null) cmd.closeSource();
    // Which clip moves is seen on the timeline.
    if (!ui().selection.includes(id)) ui().select([id]);
    if (ui().workspace !== 'edit') ui().set({ workspace: 'edit' });
    leaveFollow();
    useZoomFrame.setState({ open: { id, place: FIRST_PLACE, fresh: true } });
  });
}

/** Take the frame away again, and give the keyboard back to the button it came from. */
export function leaveZoom(): void {
  if (!useZoomFrame.getState().open) return;
  const held = document.activeElement;
  if (held?.closest('.zoomframe, .zoombar'))
    handFocus(held, () => document.querySelector<HTMLElement>('.transport [data-zoom]'));
  useZoomFrame.setState({ open: null });
}

/** Zoom in on the place under the frame, from the playhead on. */
export function zoomHere(): void {
  const { open, seconds, pieces } = useZoomFrame.getState();
  if (!open) return;
  editing((s) => {
    const from = frame();
    const r = zoomToIn(s, open.id, from, open.place, { seconds, pieces });
    // Where nothing came of it the frame stays: the playhead can be put somewhere else.
    if (r.done) leaveZoom();
    s.player?.pause();
    showZoom(s, from, r, 'Press “Zoom back” where it is to go out again.');
  });
}

/** Zoom back out at the playhead. */
export function zoomBack(of?: ID): void {
  editing((s) => {
    const { id, why } = now(s, of);
    if (!id || why) return void toast(why!, 'info');
    const { seconds, pieces } = useZoomFrame.getState();
    leaveZoom();
    showZoom(s, frame(), zoomBackIn(s, id, frame(), { seconds, pieces }));
  });
}

/** What the button over the picture does: the frame comes, or goes again; and where it is zoomed in, back out. */
export function pressZoom(): void {
  const s = currentSession();
  if (useZoomFrame.getState().open) leaveZoom();
  else if (s && now(s).next === 'back') zoomBack();
  else startZoom();
}

/** One notice at a time tells of the pictures that were moved or arranged: a press on the next way takes its place. */
const ABOUT = 'arranging';

/** Say what came of something that was done to several pictures, or why nothing did. */
function tell(s: Session, r: Worked, play = false): void {
  if (!r.done) {
    if (r.said) toast(r.said, 'info', undefined, undefined, ABOUT);
    return;
  }
  useArranging.setState({ used: true });
  const clips = r.ids.map((id) => s.store.get().clips[id]).filter(Boolean);
  const { player } = s;
  // How a slow move looks is seen in the film only. It is offered and not simply played, because it takes
  // as long as the pictures last.
  const way = play &&
    player &&
    clips.length > 0 &&
    !player.getState().playing && {
      label: 'Play',
      run: () => player.playWay(Math.min(...clips.map((c) => c.start)), Math.max(...clips.map(clipEnd)) - 1),
    };
  sayDone(s, r.said, 'success', way || undefined, ABOUT);
}

/** Arrange the selected pictures, or put them into `corner`. */
export function arrangeSelected(how: Arrangement, corner?: Corner): void {
  editing((s) => {
    const p = s.store.get();
    const now = picturesNow(p, ui().selection, frame(), s.getMeta());
    const why = whyNotSo(now, how);
    if (why) return void toast(why, 'info', undefined, undefined, ABOUT);
    if (corner) useArranging.setState({ corner });
    const is = arrangementOf(p, now.ids);
    // What is so already takes no step of the history.
    if (is?.how === how && !is.moving && (how !== 'corner' || !corner || is.corner === corner)) return;
    leaveZoom();
    const done = arrangeIn(s, now.ids, how, { corner: useArranging.getState().corner });
    if (how !== 'whole') lookAt(s, done);
    tell(s, done);
  });
}

/**
 * Have the playhead where all of the arranged pictures are seen. Clips that lay one after the other begin
 * together now, so it may stand where none of them is, and then nothing seems to have happened.
 */
function lookAt(s: Session, { done, ids }: Worked): void {
  const p = s.store.get();
  const clips = ids.map((id) => p.clips[id]).filter(Boolean);
  if (!done || !clips.length || s.player?.getState().playing) return;
  const from = Math.max(...clips.map((c) => c.start));
  const to = Math.min(...clips.map(clipEnd));
  // A second further on, for a film often fades in.
  if (from < to && (frame() < from || frame() >= to))
    cmd.seek(from + Math.floor(Math.min(fpsOf(p.settings), (to - from) / 2)));
}

/** Let the pictures that share the screen change places. */
export function changePlaces(): void {
  editing((s) => {
    const done = changePlacesIn(s, picturesNow(s.store.get(), ui().selection, frame(), s.getMeta()).ids);
    lookAt(s, done);
    tell(s, done);
  });
}

/** Let the selected pictures move slowly, or with null stand still. */
export function moveSlowly(kind: SlowMove | null): void {
  editing((s) => {
    const { ids, why } = picturesNow(s.store.get(), ui().selection, frame(), s.getMeta());
    if (why) return void toast(why, 'info', undefined, undefined, ABOUT);
    leaveZoom();
    if (kind) tell(s, slowMovesIn(s, ids, kind, { turns: useArranging.getState().turns }), true);
    else tell(s, stillIn(s, ids));
  });
}

export const SEE_COMMANDS: Command[] = [
  { id: 'hide-area', title: 'Hide an area of the picture', group: 'Picture', run: () => hideHere() },
  {
    id: 'hide-place',
    title: 'Hide a place over all clips, titles too',
    group: 'Picture',
    run: () => hidePlace(),
  },
  {
    id: 'follow',
    title: 'Follow something in the video',
    group: 'Picture',
    run: () => followSelected(),
  },
  {
    id: 'follow-check',
    title: 'Check the places where following was guessed',
    group: 'Picture',
    run: () => nextPlace(1),
  },
  {
    id: 'steady',
    title: 'Take the shaking out of the selected videos',
    group: 'Picture',
    run: () => void steady(),
  },
  { id: 'zoom-place', title: 'Zoom in on a place', group: 'Picture', run: () => startZoom() },
  { id: 'zoom-back', title: 'Zoom back out', group: 'Picture', run: () => zoomBack() },
  {
    id: 'slow-move',
    title: 'Let the selected pictures move slowly',
    group: 'Picture',
    run: () => cmd.showRow('slow'),
  },
  {
    id: 'slow-in',
    title: 'Slow zoom into the selected pictures',
    group: 'Picture',
    run: () => moveSlowly('in'),
  },
  {
    id: 'slow-out',
    title: 'Slow zoom out of the selected pictures',
    group: 'Picture',
    run: () => moveSlowly('out'),
  },
  {
    id: 'arrange-corner',
    title: 'Put the selected picture small in a corner',
    group: 'Picture',
    run: () => arrangeSelected('corner'),
  },
  {
    id: 'arrange-beside',
    title: 'Show the selected pictures side by side',
    group: 'Picture',
    run: () => arrangeSelected('beside'),
  },
  {
    id: 'arrange-above',
    title: 'Show the selected pictures one above the other',
    group: 'Picture',
    run: () => arrangeSelected('above'),
  },
  {
    id: 'arrange-four',
    title: 'Show four pictures at once',
    group: 'Picture',
    run: () => arrangeSelected('four'),
  },
  {
    id: 'arrange-whole',
    title: 'Show the selected pictures whole again',
    group: 'Picture',
    run: () => arrangeSelected('whole'),
  },
  {
    id: 'arrange-change',
    title: 'Let the arranged pictures change places',
    group: 'Picture',
    run: () => changePlaces(),
  },
];
