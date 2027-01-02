/**
 * The section "Hidden areas": what covers each of them and where it lies. It is there for a clip that hides
 * something. They are effects of the clip, but not among those: they are drawn before all of them wherever
 * they stand, and whoever hides something has to read what it does not hide. While the section is open the
 * area has handles in the picture (`features/viewer/HiddenHandles.tsx`).
 */
import { ChevronDown, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  fxPath,
  getEffectDef,
  HIDE_AREA,
  removeEffect,
  setEffectParam,
  shownElsewhere,
  type Clip,
  type EffectInstance,
  type ID,
  type ParamValue,
} from '@tandem/core';
import { useProject } from '../../session/hooks';
import { hideHere, hideThere, sameThere } from '../../state/hideCommands';
import { hiddenAreas, otherwiseElsewhere } from '../../state/hiding';
import { useHiddenInView, useMaskInView } from '../../state/maskInView';
import { patchClips } from '../../state/props';
import { some } from '../../state/works';
import { Button, IconButton, Segmented, Switch } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import { isPhone } from '../share/device';
import { NumericRow, Row, Section } from './controls';
import { FollowRow } from './FollowRow';
import { ColorSetting, NumberSetting } from './several';

const COVERS = [
  { value: 'blocks', label: 'Blocks' },
  { value: 'blur', label: 'Blur' },
  { value: 'solid', label: 'Solid colour' },
] as const;
const SHAPES = [
  { value: 'oval', label: 'Oval' },
  { value: 'rect', label: 'Rectangle' },
] as const;
const PLACE = [
  { key: 'x', label: 'Centre X', least: 0 },
  { key: 'y', label: 'Centre Y', least: 0 },
  { key: 'w', label: 'Width', least: 0.01 },
  { key: 'h', label: 'Height', least: 0.01 },
] as const;

/** Blocks and a blur keep a few colours of what they cover, and of a word that can be enough to guess it. */
const FOR_NUMBERS = 'For passwords and numbers take Solid colour.';
const STILL_SEEN =
  'It is hidden here and in the exported film. The small pictures on the timeline and in the library, the source monitor and the file itself still show it, also to those you share the project with.';

const defaultOf = (key: string): ParamValue | undefined =>
  getEffectDef(HIDE_AREA)!.params.find((param) => param.key === key)?.default as ParamValue | undefined;
const numberOf = (fx: EffectInstance, key: string): number => {
  const v = fx.params[key] ?? defaultOf(key);
  return typeof v === 'number' ? v : 0;
};

export function HiddenSection({ clip }: { clip: Clip }) {
  const areas = hiddenAreas(clip);
  return (
    areas.length > 0 && (
      <Section id="hidden" title="Hidden areas" defaultCollapsed>
        <Areas clip={clip} areas={areas} />
      </Section>
    )
  );
}

function Areas({ clip, areas }: { clip: Clip; areas: EffectInstance[] }) {
  const chosen = useHiddenInView((h) => (h.clip === clip.id ? h.area : null));
  // One of them is open. Where the one that was has gone, by a key or by somebody else, the next one is.
  const open = areas.find((fx) => fx.id === chosen)?.id ?? areas[0].id;
  useEffect(() => {
    useHiddenInView.setState({ clip: clip.id, area: open, first: true });
  }, [clip.id, open]);
  useEffect(
    () => () =>
      useHiddenInView.setState((now) =>
        now.clip === clip.id ? { clip: null, area: null, first: false } : now,
      ),
    [clip.id],
  );
  return (
    <>
      {isPhone() ? (
        <p className="form__hint">Centre X and Centre Y move the area.</p>
      ) : (
        <InPicture clip={clip.id} />
      )}
      {areas.map((fx, i) => (
        <Area
          key={fx.id}
          clip={clip}
          fx={fx}
          name={areas.length > 1 ? `Area ${i + 1}` : 'Area'}
          open={fx.id === open}
          alone={areas.length === 1}
        />
      ))}
      <div className="insp__acts">
        <Button size="sm" onClick={() => hideHere(clip.id)}>
          Hide another area
        </Button>
      </div>
      <p className="insp__line hidden__seen">{STILL_SEEN}</p>
    </>
  );
}

/** What the handles in the picture are for now, and how to have them for the area where the mask has them. */
function InPicture({ clip }: { clip: ID }) {
  const first = useHiddenInView((h) => h.first);
  const masked = useMaskInView((m) => m.clip === clip);
  return (
    <p className="form__hint">
      {first || !masked ? (
        'Drag the area in the picture. Close this section to take the clip itself.'
      ) : (
        <>
          The mask has the handles in the picture.
          <button className="insp__linkbtn" onClick={() => useHiddenInView.setState({ first: true })}>
            Take the area instead
          </button>
        </>
      )}
    </p>
  );
}

interface AreaProps {
  clip: Clip;
  fx: EffectInstance;
  name: string;
  open: boolean;
  /** It is the only one of the clip. */
  alone: boolean;
}

function Area({ clip, fx, name, open, alone }: AreaProps) {
  const ids = [clip.id];
  const id = `hidden-${fx.id}`;
  const set = (key: string, value: ParamValue, merge = false): void =>
    patchClips(ids, (c) => setEffectParam(c, fx.id, key, value), merge);
  return (
    <div className="fxitem" data-off={!fx.enabled}>
      <div className="fxitem__head">
        <Switch
          checked={fx.enabled}
          label={alone ? 'Hide the area' : `Hide ${name.toLowerCase()}`}
          onChange={(enabled) =>
            patchClips(ids, (c) => ({
              effects: c.effects.map((e) => (e.id === fx.id ? { ...e, enabled } : e)),
            }))
          }
        />
        {alone ? (
          <span className="fxitem__name">{name}</span>
        ) : (
          <button
            className="fxitem__name hidden__open"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => useHiddenInView.setState({ clip: clip.id, area: fx.id, first: true })}
          >
            {name}
            {!open && <ChevronDown />}
          </button>
        )}
        <IconButton
          small
          className="fxitem__remove"
          label={alone ? 'Remove the area' : `Remove ${name.toLowerCase()}`}
          onClick={(e) => {
            // The button goes with its area. The keyboard moves on to what is left of the section.
            const section = e.currentTarget.closest('.section');
            handFocus(e.currentTarget, () => section?.querySelector<HTMLElement>('.fxitem__remove'));
            patchClips(ids, (c) => removeEffect(c, fx.id));
          }}
        >
          <Trash2 />
        </IconButton>
      </div>
      {open && fx.enabled && (
        <div className="fxitem__body" id={id}>
          <Settings clip={clip} fx={fx} set={set} />
        </div>
      )}
      <Elsewhere clip={clip.id} fx={fx} />
    </div>
  );
}

function Settings({
  clip,
  fx,
  set,
}: {
  clip: Clip;
  fx: EffectInstance;
  set: (key: string, value: ParamValue, merge?: boolean) => void;
}) {
  const style = COVERS.find(({ value }) => value === fx.params.style)?.value ?? 'blocks';
  const share = (key: 'strength' | 'soft', label: string) => (
    <NumberSetting
      label={label}
      of={{ value: numberOf(fx, key), mixed: false }}
      onChange={(v) => set(key, v, true)}
      min={0}
      max={1}
      scale={100}
      suffix="%"
      defaultValue={defaultOf(key) as number}
    />
  );
  return (
    <>
      <FollowRow clip={clip} goal={{ kind: 'area', id: clip.id, effectId: fx.id }} />
      <Row label="Cover with" stack="auto" name="hidden">
        <Segmented block value={style} options={[...COVERS]} onChange={(v) => set('style', v)} />
      </Row>
      {style !== 'solid' && <p className="insp__line">{FOR_NUMBERS}</p>}
      <Row label="Shape" stack="auto">
        <Segmented
          block
          value={fx.params.shape === 'rect' ? 'rect' : 'oval'}
          options={[...SHAPES]}
          onChange={(v) => set('shape', v)}
        />
      </Row>
      {style === 'solid' ? (
        <ColorSetting
          label="Colour"
          of={{ value: String(fx.params.color ?? defaultOf('color')), mixed: false }}
          onChange={(v) => set('color', v, true)}
        />
      ) : (
        share('strength', 'How strong')
      )}
      {share('soft', 'Soft edge')}
      {PLACE.map(({ key, label, least }) => (
        <NumericRow
          key={key}
          clips={[clip]}
          path={fxPath(fx.id, key)}
          label={label}
          slider
          min={least}
          max={1}
          step={1 / 400}
          scale={100}
          precision={0}
          suffix="%"
          defaultValue={defaultOf(key) as number}
        />
      ))}
      <NumericRow
        clips={[clip]}
        path={fxPath(fx.id, 'turn')}
        label="Rotation"
        slider
        min={-180}
        max={180}
        step={0.25}
        precision={1}
        suffix="°"
        origin={0}
        defaultValue={0}
        // Between keyframes it counts whole turns, as the rotation of the clip itself does.
        numberRange={clip.keyframes[fxPath(fx.id, 'turn')]?.length ? [-3600, 3600] : undefined}
      />
    </>
  );
}

const NONE: ID[] = [];
/** How long nothing has to change before the clips are compared: not at every step of a drag. */
const REST_MS = 250;

/** The clips that hide the area differently by now. */
function useOtherwise(clip: ID, fx: EffectInstance): ID[] {
  const project = useProject((p) => p);
  const [found, setFound] = useState(NONE);
  useEffect(() => {
    const wait = setTimeout(
      () => setFound(fx.enabled ? otherwiseElsewhere(project, clip, fx.id) : NONE),
      REST_MS,
    );
    return () => clearTimeout(wait);
  }, [project, clip, fx]);
  return found.filter((id) => project.clips[id]);
}

/**
 * That other clips of the recording still show what is hidden here, or hide it where it was before, for as
 * long as they do.
 */
function Elsewhere({ clip, fx }: { clip: ID; fx: EffectInstance }) {
  const shown = useProject((p) => (fx.enabled ? shownElsewhere(p, clip, fx.id).length : 0));
  const otherwise = useOtherwise(clip, fx);
  return (
    <>
      {shown > 0 && (
        <div className="hidden__else">
          <p className="insp__trouble">
            <TriangleAlert />
            {some(shown, 'other clip shows', 'other clips show')} it.
          </p>
          <Button size="sm" onClick={() => hideThere(clip, fx.id)}>
            Hide it there too
          </Button>
        </div>
      )}
      {otherwise.length > 0 && (
        <div className="hidden__else">
          <p className="insp__trouble">
            <TriangleAlert />
            {some(otherwise.length, 'other clip hides', 'other clips hide')} it differently.
          </p>
          <Button size="sm" onClick={() => sameThere(clip, fx.id, otherwise)}>
            Make it the same
          </Button>
        </div>
      )}
    </>
  );
}
