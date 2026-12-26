/** The look of the selected clips: which one, how strong, on or off, and the way to give it to all of them. */
import { Aperture, CopyCheck } from 'lucide-react';
import { useCallback } from 'react';
import {
  getLook,
  LOOK_AMOUNT_PATH,
  LOOK_GROUPS,
  LOOK_ID,
  lookOf,
  LOOKS,
  type Clip,
  type ID,
} from '@tandem/core';
import { cmd } from '../../state/commands';
import { hasOthersForLook, lookName, lookSwitched, sharedLook } from '../../state/looks';
import { patchClips } from '../../state/props';
import { useUI } from '../../state/ui';
import { Button, IconButton, Select, Switch, type SelectOption } from '../../ui/core';
import { NumericRow, Row, Section } from './controls';
import { useLiveSelect } from './live';

/** The value of "None" in the list: a look is never called this. */
const NONE = '';
const OPTIONS: SelectOption<string>[] = [
  { value: NONE, label: 'None' },
  ...LOOK_GROUPS.flatMap(({ id, label }) =>
    LOOKS.filter((l) => l.group === id).map((l) => ({ value: l.id, label: l.name, group: label })),
  ),
];

/** Switches the look of clips on and off. It stands in the inspector and in the colour panel, where it is in the way of grading. */
export function LookSwitch({ clips }: { clips: readonly Clip[] }) {
  const insts = clips.map(lookOf).filter((inst) => !!inst);
  if (!insts.length) return null;
  return (
    <Switch
      checked={insts.every((inst) => inst.enabled)}
      onChange={(on) =>
        patchClips(
          clips.map((c) => c.id),
          (c) => lookSwitched(c, on),
        )
      }
      label="Look on or off"
    />
  );
}

/** The clip whose look the others could be given: with one clip selected, and somewhere to go. */
function useGivesLook(ids: readonly ID[]): ID | null {
  return useLiveSelect((p) => (ids.length === 1 && hasOthersForLook(p, ids[0]) ? ids[0] : null));
}

export function LookSection({ clips }: { clips: Clip[] }) {
  const ids = clips.map((c) => c.id);
  const shared = useLiveSelect((p) => JSON.stringify(sharedLook(p, ids)));
  const now = JSON.parse(shared) as ReturnType<typeof sharedLook>;
  const gives = useGivesLook(ids);
  const dressed = clips.every((c) => lookOf(c));
  // A look that has just been put on is brought into view, as an added effect is: its strength is
  // the next thing somebody wants.
  const asked = useUI((s) => s.revealEffects.includes(LOOK_ID));
  const reveal = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    el.closest('.section')?.scrollIntoView({ block: 'nearest' });
    useUI.getState().set({ revealEffects: [] });
  }, []);
  const newer = now?.look != null && !getLook(now.look);
  return (
    <Section
      id="look"
      title="Look"
      open={asked && dressed}
      actions={
        <>
          <LookSwitch clips={clips} />
          <IconButton small label="Browse looks" onClick={() => cmd.openLibrary('looks')}>
            <Aperture />
          </IconButton>
        </>
      }
    >
      <div className="insp__whole" ref={asked && dressed ? reveal : undefined}>
        <Row label="Look">
          <Select
            value={now ? (now.look ?? NONE) : null}
            placeholder="Mixed"
            options={
              newer && now?.look
                ? [OPTIONS[0], { value: now.look, label: lookName(now.look) }, ...OPTIONS.slice(1)]
                : OPTIONS
            }
            onChange={(look) => cmd.applyLook(look === NONE ? null : look, ids)}
          />
        </Row>
        {newer && (
          <p className="form__hint">
            This look came with a newer version of the editor. It is kept, and shows there.
          </p>
        )}
        {dressed && (
          <NumericRow
            clips={clips}
            path={LOOK_AMOUNT_PATH}
            label="Strength"
            min={0}
            max={1}
            scale={100}
            precision={0}
            suffix="%"
            defaultValue={1}
            slider
          />
        )}
        {gives && (
          <Button block icon={<CopyCheck />} onClick={() => cmd.lookForAll(gives)}>
            Use for all clips
          </Button>
        )}
      </div>
    </Section>
  );
}
