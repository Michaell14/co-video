/** What an export says while it listens to the voices, before its first picture. */
import { clearVoiceFiles, speechFiles, type Project } from '@tandem/core';

export interface Listening {
  /** The word in the row "Stage". */
  stage: string;
  /** What it is for, in full sentences. */
  why: string;
}

/** What is listened for in `p`: where somebody speaks, for the music that goes down then, or the noise under a voice. */
export function listeningFor(p: Project): Listening {
  const noise = clearVoiceFiles(p).length > 0;
  if (!noise)
    return {
      stage: 'Listening for speech',
      why: 'The music in this video goes down while somebody speaks. The voices are listened to once to find out where that is, and then the export begins.',
    };
  return speechFiles(p).length
    ? {
        stage: 'Listening to the voices',
        why: 'The music in this video goes down while somebody speaks, and Clear voice takes out the noise. The voices are listened to once for both, and then the export begins.',
      }
    : {
        stage: 'Listening to the noise',
        why: 'Clear voice is on in this video. The voices are listened to once to find out what their noise is like, and then the export begins.',
      };
}
