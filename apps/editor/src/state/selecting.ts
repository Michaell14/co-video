/**
 * Selecting several clips with a finger, which has no key to hold while it taps. From `Select several` in
 * the menu of a held clip until `Done`, a tap adds a clip to those that are selected or takes it away, by
 * the rules of a click with Shift.
 *
 * It lasts while something is selected and the selection tool is in hand: with the last clip gone, by a
 * tap, by `Delete` or because somebody else took it away, a tap is again what it was.
 */
import { create } from 'zustand';
import { useUI } from './ui';

const useStore = create<{ on: boolean }>(() => ({ on: false }));

export const isSelecting = (): boolean => useStore.getState().on;
export const useIsSelecting = (): boolean => useStore((s) => s.on);

/** From here on a tap adds or takes away. What is selected now is where it begins. */
export function selectSeveral(): void {
  useUI.getState().set({ tool: 'select' });
  useStore.setState({ on: useUI.getState().selection.length > 0 });
}

/** A tap selects one clip again. Those that are selected stay so. */
export const doneSelecting = (): void => useStore.setState({ on: false });

useUI.subscribe(({ selection, tool }) => {
  if (isSelecting() && (!selection.length || tool !== 'select')) doneSelecting();
});
