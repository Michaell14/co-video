/** The level meters of the mixer's strips. */
import { useEffect, useRef } from 'react';
import { usePlayer } from '../../session/hooks';
import { watchLevels, type Levels } from '../timeline/levels';
import { dbToPos } from './Fader';
import { AT_REST, meterStep, type MeterChannel } from './meter';

const levelToPos = (level: number): number => (level > 0.0005 ? dbToPos(20 * Math.log10(level)) : 0);

/** The levels a meter shows, one for each of its channels, out of everything the player reports. */
export type Channels = (levels: Levels) => number[];

/**
 * The bars and peak marks of a meter, moved without rendering. All meters of the mixer and of the
 * track headers are told the same reading by one loop, which runs while the player plays and until
 * the meters have come to rest after it: a strip that read the levels for itself would ask the
 * analyser of every track once more per frame, and go on asking with nothing playing.
 */
function useMeter(pick: Channels, tooLoud?: string) {
  const player = usePlayer();
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const peaks = useRef<(HTMLDivElement | null)[]>([]);
  useEffect(() => {
    if (!player) return;
    const channels: MeterChannel[] = [];
    return watchLevels(player, (levels, elapsed) => {
      pick(levels).forEach((level, i) => {
        const channel = (channels[i] = meterStep(channels[i] ?? AT_REST, level, elapsed));
        const el = refs.current[i];
        if (el) {
          el.style.transform = `scaleY(${levelToPos(channel.shown)})`;
          const over = String(channel.shown >= 1);
          if (el.dataset.clip !== over) {
            el.dataset.clip = over;
            if (tooLoud) el.parentElement!.title = over === 'true' ? tooLoud : '';
          }
        }
        const pk = peaks.current[i];
        if (pk) pk.style.bottom = `${levelToPos(channel.peak) * 100}%`;
      });
    });
  }, [player, pick, tooLoud]);
  return { refs, peaks };
}

/** `tooLoud` is what a bar that has turned red says to the pointer resting on it. */
export function Meter({ channels, pick, tooLoud }: { channels: number; pick: Channels; tooLoud?: string }) {
  const { refs, peaks } = useMeter(pick, tooLoud);
  return (
    <div className="meter">
      {Array.from({ length: channels }, (_, i) => (
        <div key={i} className="meter__ch">
          <div className="meter__bar" ref={(el) => void (refs.current[i] = el)} />
          <div className="meter__peak" ref={(el) => void (peaks.current[i] = el)} />
        </div>
      ))}
    </div>
  );
}
