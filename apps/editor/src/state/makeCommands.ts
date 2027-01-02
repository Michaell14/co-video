/**
 * The commands that make something of the film besides the film, its sound, a GIF, its chapters, and
 * the way to the projects that were deleted.
 */
import { navigate } from '../App';
import { chaptersOf, copyChapters } from '../features/export/chapters';
import { askForDeletedProjects } from '../features/home/deletion';
import { toast } from '../ui/core';
import { currentSession } from '../session/hooks';
import { openRecordDialog, stopRecording } from './recorder';
import { recorderNow } from './recorderNow';
import type { Command } from './shortcuts';
import { rangeOfMain } from './sequences';
import { cmd } from './commands';
import { useUI } from './ui';
import { noMarkers } from './why';

/** The chapters of all of the film: of a part that is marked they are copied where that is exported. */
export function copyAllChapters(): void {
  const session = currentSession();
  if (!session) return;
  const project = session.store.root();
  const chapters = chaptersOf(project);
  const marked = rangeOfMain(useUI.getState().seqPath, session.player?.getState().range ?? null);
  if (chapters) void copyChapters(chapters, marked !== null);
  else
    toast(Object.keys(project.markers).length ? 'The markers lie after the end of the film.' : noMarkers());
}

export const MAKE_COMMANDS: Command[] = [
  {
    id: 'record',
    title: 'Record screen, camera or sound…',
    group: 'File',
    run: () => {
      const s = currentSession();
      if (s) openRecordDialog(s);
    },
  },
  {
    id: 'stop-recording',
    title: 'Stop the recording',
    group: 'File',
    run: () =>
      recorderNow()?.step === 'running' ? void stopRecording() : toast('Nothing is being recorded.', 'info'),
  },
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
  {
    id: 'deleted-projects',
    title: 'Deleted projects',
    group: 'File',
    run: () => {
      askForDeletedProjects();
      navigate(null);
    },
  },
  { id: 'copy-chapters', title: 'Copy as chapters', group: 'Markers', run: copyAllChapters },
  {
    id: 'edit-curve',
    title: 'Shape the curve between two keyframes',
    group: 'Picture',
    run: () => {
      useUI.getState().set({ curveOf: null });
      cmd.showRow('curve');
    },
  },
];
