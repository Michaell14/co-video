/** Taking the shaking out of a video, in the section Transform: the switch, how much, and what it costs. */
import { TriangleAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Clip } from '@tandem/core';
import { useProject } from '../../session/hooks';
import { steady, steadyBy, steadyNow, steadyOff, useSteadying } from '../../state/steadyCommands';
import { STEADY_PART } from '../../state/steadying';
import { useWork, useWorkHere, whyNoWork } from '../../state/working';
import { Button, Slider, Switch } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import { Working } from '../../ui/Working';
import { NumberField, Row, Withheld } from './controls';
import './follow.css';

const NAME = 'Steady picture';
/** What it is for, for as long as it is off. */
const FOR = 'Takes out the shaking of a camera held by hand. Pans stay.';

export function SteadyRow({ clips }: { clips: readonly Clip[] }) {
  const p = useProject((now) => now);
  const running = useSteadying(({ ids }) => clips.some((c) => ids.includes(c.id)));
  // While something else is under way the switch says so.
  useWork();
  const now = steadyNow(p, clips);
  // The path of a clip goes to everybody with each change of how much. So it is written when the slider is
  // let go of, and not at every step on the way.
  const [held, setHeld] = useState<number | null>(null);
  const last = useRef<number | null>(null);
  if (!now) return null;
  const { ids, some, all, part, strength, zoom } = now;

  const drag = (to: number): void => {
    last.current = to;
    setHeld(to);
  };
  const letGo = (): void => {
    const to = last.current;
    last.current = null;
    setHeld(null);
    if (to !== null) steadyBy(ids, to / 100);
  };
  /** The button goes with the press. The keyboard goes on at the switch. */
  const look = (e: { currentTarget: HTMLElement }): void => {
    const { parentElement } = e.currentTarget.closest('.follow__check')!;
    handFocus(e.currentTarget, () =>
      parentElement?.querySelector<HTMLElement>('[data-row="steady"] + * button'),
    );
    void steady(ids);
  };
  const how = {
    value: held ?? Math.round((strength ?? 1) * 100),
    min: 0,
    max: 100,
    step: 1,
    defaultValue: 100,
    suffix: '%',
    ariaLabel: 'Steady picture, how much',
    onChange: drag,
    onEnd: letGo,
  };
  const why = some || running ? null : (now.why ?? whyNoWork());
  return (
    <>
      <Withheld why={why} name={NAME}>
        <Row label={NAME} name="steady" long>
          <Switch
            checked={all}
            mixed={some && !all}
            label={NAME}
            onChange={() => (all ? steadyOff(ids) : void steady(ids))}
          />
          {some && !running && (
            <>
              <Slider {...how} />
              <NumberField {...how} mixed={held === null && strength === null} />
            </>
          )}
        </Row>
      </Withheld>
      {running ? (
        <Looking />
      ) : part ? (
        <div className="follow__check" role="group" aria-label={NAME}>
          <p className="insp__trouble">
            <TriangleAlert />
            <span>{STEADY_PART}</span>
          </p>
          <div className="follow__steps">
            <Button size="sm" off={now.why ?? whyNoWork()} onClick={look}>
              Look at the rest
            </Button>
          </div>
        </div>
      ) : (
        !why && (
          <p className="insp__line">
            {some ? `${ids.length > 1 ? 'Up to ' : ''}${zoom} larger, so that its edges stay hidden.` : FOR}
          </p>
        )
      )}
    </>
  );
}

function Looking() {
  const work = useWorkHere();
  return work && <Working work={work} />;
}
