/** Where somebody speaks in the files of the open project, for what shows it. */
import { useCallback, useSyncExternalStore } from 'react';
import type { SpeechFinder } from '@tandem/engine';
import { useSession } from './hooks';

/** Draw anew whenever `read` gives something else, which is asked at every step of the listening. */
function useHeard(read: (speech: SpeechFinder) => number): SpeechFinder {
  const { speech } = useSession();
  const subscribe = useCallback((fn: () => void) => speech.subscribe(fn), [speech]);
  useSyncExternalStore(subscribe, () => read(speech));
  return speech;
}

/** For what shows what was found: drawn anew when something else is known. */
export const useSpeech = (): SpeechFinder => useHeard((speech) => speech.version);

/** For what also says how far the listening is, in whole per cent. */
export const useSpeechProgress = (): SpeechFinder =>
  useHeard((speech) => speech.version * 1000 + Math.round(speech.progress() * 100));
