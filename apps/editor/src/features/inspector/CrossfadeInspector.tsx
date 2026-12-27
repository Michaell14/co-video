/** The panel of a crossfade between two sounds: how long it is, and what is heard of it. */
import type { Clip, ProjectSettings } from '@tandem/core';
import { maxTransitionDuration } from '@tandem/core';
import { Trash2 } from 'lucide-react';
import { currentSession } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { crossfadeOf, crossfadeSaid, transitionLength, transitionPartners } from '../../state/crossfades';
import { beginGesture, commit } from '../../state/props';
import { useUI } from '../../state/ui';
import { Button, NumberField, Slider } from '../../ui/core';
import { spokenValue } from '../../ui/spoken';
import { Row, Section } from './controls';
import { useLiveSelect } from './live';

/** Write the length of the transition on one side of a clip, and of what goes with it (see `transitionPartners`). */
export function setTransitionLength(clip: Clip, side: 'in' | 'out', frames: number): void {
  const p = currentSession()?.store.get();
  if (p) commit(transitionLength(p, clip.id, side, frames, useUI.getState().linkedSelection), true);
}

/**
 * The longest crossfade the slider sets, in seconds. Two songs have room for half a minute of it, and a
 * slider over all of that jumps a quarter of a second a pixel: the number beside it goes the whole way.
 */
const SLIDER_SECONDS = 5;

/** Take a transition off and show the clip it was on. */
export function removeAndShow(clip: Clip, side: 'in' | 'out'): void {
  if (cmd.removeTransition(clip.id, side)) useUI.getState().set({ selection: [clip.id] });
}

export function CrossfadeInspector({ settings, clip }: { settings: ProjectSettings; clip: Clip }) {
  const t = clip.transIn;
  const max = useLiveSelect((p) => (p.clips[clip.id] ? maxTransitionDuration(p, p.clips[clip.id], 'in') : 1));
  // What is heard hangs on the files and on the clip before this one, which the panel does not show.
  const said = useLiveSelect((p) => {
    const heard = crossfadeOf(p, clip.id);
    return heard && crossfadeSaid(heard, p.settings);
  });
  if (!t) return <div className="insp__empty insp__project">This crossfade was removed.</div>;
  const fps = settings.fpsNum / settings.fpsDen;
  const lasts = (frames: number) => {
    setTransitionLength(clip, 'in', frames);
    cmd.rememberCrossfade(clip.id);
  };
  return (
    <div className="rows">
      <Section id="transition" title="Crossfade">
        <Row label="Duration">
          <Slider
            value={t.duration}
            min={1}
            max={Math.min(max, Math.round(SLIDER_SECONDS * fps))}
            step={1}
            onChange={lasts}
            onStart={beginGesture}
            valueText={(frames) => spokenValue(frames / fps, { precision: 2, suffix: 's' })}
          />
          <NumberField
            value={t.duration / fps}
            onChange={(s) => lasts(s * fps)}
            onStart={beginGesture}
            min={1 / fps}
            max={max / fps}
            step={0.02}
            precision={2}
            suffix="s"
          />
        </Row>
        <Button variant="danger" icon={<Trash2 />} onClick={() => removeAndShow(clip, 'in')}>
          Remove crossfade
        </Button>
      </Section>
      <p className="form__hint insp__hint">{said}</p>
      <TogetherHint clip={clip} side="in" />
    </div>
  );
}

/** Says that a change here is made to another clip as well, while it is: nobody would expect it. */
export function TogetherHint({ clip, side }: { clip: Clip; side: 'in' | 'out' }) {
  const linked = useUI((s) => s.linkedSelection);
  const partners = useLiveSelect((p) => transitionPartners(p, clip.id, side).length);
  if (!linked || !partners) return null;
  return (
    <p className="form__hint insp__hint">
      {clip.type === 'audio' ? 'The transition of its picture' : 'The crossfade of its sound'} changes with it
      while linked selection is on.
    </p>
  );
}
