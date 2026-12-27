/** What can be done with the sound of a picture that is selected without the sound linked to it. */
import { withLinked, type Clip } from '@tandem/core';
import { useProject } from '../../session/hooks';
import { PausesButton } from '../pauses/PausesButton';
import { ClearVoiceRow } from './ClearVoiceRow';
import { Section } from './controls';

/**
 * The section Audio for pictures alone: what goes to the sound by itself. Levels and fades are the
 * sound clip's own, and are there when that is selected.
 */
export function LinkedSoundSection({ clips }: { clips: readonly Clip[] }) {
  const heard = useProject((p) =>
    withLinked(
      p,
      clips.map((c) => c.id),
    ).some((id) => p.clips[id].type === 'audio'),
  );
  if (!heard) return null;
  return (
    <Section id="audio" title="Audio">
      <ClearVoiceRow clips={clips} />
      <PausesButton ids={clips.map((c) => c.id)} />
    </Section>
  );
}
