/** The commands that make something of the film besides the film: its sound, a GIF, its chapters. */
import type { Command } from './shortcuts';
import { useUI } from './ui';

export const MAKE_COMMANDS: Command[] = [
  {
    id: 'export-audio',
    title: 'Export audio only…',
    group: 'File',
    run: () => useUI.getState().set({ dialog: 'export', exportCard: 'audio' }),
  },
  {
    id: 'export-gif',
    title: 'Export as a GIF…',
    group: 'File',
    run: () => useUI.getState().set({ dialog: 'export', exportCard: 'gif' }),
  },
];
