/**
 * The picture on the whole screen. A computer gives a page the screen for its picture. An iPhone does
 * not, and on any phone the row of buttons has to stay within reach of a thumb. There the picture has
 * the page to itself (`alone`), over everything else, and the page has the screen where that is to be had.
 */
import { openFile } from '../../state/seen';
import { useUI } from '../../state/ui';
import { isPhone } from '../share/device';

const stage = (): Element | null => document.querySelector(openFile() ? '.source__stage' : '.viewer__stage');

/** Leaving the screen, by the phone's own way back as well, gives the page back its panels. */
const together = (): void => {
  if (document.fullscreenElement) return;
  document.removeEventListener('fullscreenchange', together);
  useUI.getState().set({ alone: false });
};

function alone(): void {
  useUI.getState().set({ alone: true });
  if (!document.fullscreenEnabled) return;
  // Refused, the picture fills the page all the same.
  document.documentElement
    .requestFullscreen({ navigationUI: 'hide' })
    .then(() => {
      // Left again before the browser had answered.
      if (!useUI.getState().alone) void document.exitFullscreen();
      else document.addEventListener('fullscreenchange', together);
    })
    .catch(() => {});
}

/** Whether there was a full screen to leave, which has been left then. */
export function leaveFull(): boolean {
  const was = useUI.getState().alone || !!document.fullscreenElement;
  if (document.fullscreenElement) void document.exitFullscreen();
  if (useUI.getState().alone) useUI.getState().set({ alone: false });
  return was;
}

export function toggleFull(): void {
  if (leaveFull()) return;
  const picture = stage();
  if (isPhone() || !document.fullscreenEnabled || !picture) alone();
  else void picture.requestFullscreen().catch(alone);
}
