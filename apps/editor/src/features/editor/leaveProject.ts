/** Asking before a project is left for another screen, when that takes something with it. */
import { atStake, overSoon } from '../../session/leaving';
import { confirm, type ConfirmOptions } from '../../ui/confirm';

/**
 * The question to ask, or null when nothing is lost. Going to another screen is not leaving the page:
 * files go on being copied to the device, and a recording is ended and kept.
 */
export function whyStay(): ConfirmOptions | null {
  const stakes = atStake();
  // A project file, the way out for whoever edits, does not hold any comments.
  if (stakes.includes('comments'))
    return {
      title: 'Leave without your last comments?',
      message:
        'Your last comments could not be saved on this device, and are lost if you leave the project now. To keep them, stay until they are saved or sent.',
      confirmLabel: 'Leave without them',
      cancelLabel: 'Stay',
      danger: true,
    };
  if (stakes.includes('unsaved'))
    return {
      title: 'Leave without your last changes?',
      message:
        'Your last changes could not be saved on this device, and are lost if you leave the project now. To keep them, stay and choose Save project file. Comments are not in it.',
      confirmLabel: 'Leave without them',
      cancelLabel: 'Stay',
      danger: true,
    };
  if (stakes.includes('export'))
    return {
      title: 'Stop the export?',
      message: 'The export is still running, and ends without a file if you leave the project now.',
      confirmLabel: 'Stop and leave',
      cancelLabel: 'Keep exporting',
      danger: true,
    };
  return null;
}

/**
 * Whether the project may be left. Asks the person when something would be lost, though not about a
 * change that has only just been made and is with the server a moment later.
 */
export function mayLeave(signal: AbortSignal): Promise<boolean> | true {
  return !whyStay() || askToLeave(signal);
}

async function askToLeave(signal: AbortSignal): Promise<boolean> {
  await overSoon();
  if (signal.aborted) return false;
  const question = whyStay();
  return !question || confirm({ ...question, signal });
}
