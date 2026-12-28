/**
 * The commands that move pictures: zooming in on a place and back. They are part of `cmd`
 * (`commands.ts`), which spreads them in; what they do to the project is in `zooms.ts`.
 */
import type { ID } from '@tandem/core';
import { currentSession } from '../session/hooks';
import type { Session } from '../session/session';
import { toast } from '../ui/core';
import { handFocus } from '../ui/layers';
import { isPhone } from '../features/share/device';
import { cmd, editing, frame } from './commands';
import { sayDone } from './sayDone';
import type { Command } from './shortcuts';
import { useUI } from './ui';
import type { Worked } from './works';
import { arrives, FIRST_PLACE, useZoomFrame, zoomNow, type ZoomNow } from './zoomFrame';
import { zoomBackIn, zoomToIn } from './zooms';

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
    if (!id) return void toast(why!, 'info');
    if (ui().sourceAsset !== null) cmd.closeSource();
    // Which clip moves is seen on the timeline.
    if (!ui().selection.includes(id)) ui().select([id]);
    if (ui().workspace !== 'edit') ui().set({ workspace: 'edit' });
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
    if (!id) return void toast(why!, 'info');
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

export const SEE_COMMANDS: Command[] = [
  { id: 'zoom-place', title: 'Zoom in on a place in the picture', group: 'Picture', run: () => startZoom() },
  { id: 'zoom-back', title: 'Zoom back out of the picture', group: 'Picture', run: () => zoomBack() },
];
