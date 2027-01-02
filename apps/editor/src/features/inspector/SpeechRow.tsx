/** The row of a sound clip that has the music go down while somebody speaks. */
import type { Clip } from '@tandem/core';
import { useProject } from '../../session/hooks';
import { useSpeechProgress } from '../../session/useSpeech';
import { cmd } from '../../state/commands';
import { duckEntry, duckNow, duckNowSaid, ducks, soundTracksOf } from '../../state/ducking';
import { Button, Switch } from '../../ui/core';
import { Row } from './controls';

/**
 * The switch is about the tracks of all selected sounds. On the track of the person who speaks it is
 * about the music on the others, and its words say so. On, it says what has come of it.
 */
export function SpeechRow({ clips }: { clips: readonly Clip[] }) {
  const p = useProject((now) => now);
  const speech = useSpeechProgress();
  const tracks = soundTracksOf(
    p,
    clips.map((c) => c.id),
  );
  const entries = tracks.map((id) => duckEntry(p, id, speech));
  if (!entries.length) return null;
  const on = entries.every((entry) => entry.on);
  const [first] = entries;
  const music = first.music.find((id) => ducks(p.tracks[id]));
  // What a press says is said in the notice after it. This line changes by itself, and is only read.
  const said = on && music && !first.spoken ? duckNowSaid(duckNow(p, music, speech)) : first.label;
  return (
    <Row label="Speech">
      <Switch
        checked={on}
        onChange={() => cmd.toggleDucking(tracks)}
        label={first.spoken ? first.label : 'Lower this track while somebody speaks'}
      />
      <span className="insp__read insp__speech">{said}</span>
      {on && music && (
        <Button size="sm" onClick={() => cmd.showDucking(music)}>
          Change…
        </Button>
      )}
    </Row>
  );
}
