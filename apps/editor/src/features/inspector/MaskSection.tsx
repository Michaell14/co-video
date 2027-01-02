/**
 * The section "Mask": its shape, and where it lies, how large it is and how far it is turned, each of them
 * as it is at the playhead and with keyframes of its own. While it is open the mask has handles in the
 * picture (`features/viewer/MaskHandles.tsx`).
 */
import { useEffect } from 'react';
import {
  DEFAULT_MASK,
  maskPath,
  withoutMask,
  type Clip,
  type ID,
  type Mask,
  type MaskKey,
} from '@tandem/core';
import { useHiddenInView, useMaskInView } from '../../state/maskInView';
import { patchClips } from '../../state/props';
import { isPhone } from '../share/device';
import { Segmented, Switch } from '../../ui/core';
import { NumericRow, Row, Section } from './controls';
import { FollowRow } from './FollowRow';
import { NumberSetting, shared } from './several';

const SHAPES = [
  { value: 'none', label: 'None' },
  { value: 'rect', label: 'Rectangle' },
  { value: 'ellipse', label: 'Ellipse' },
] as const;

const PLACE: { key: MaskKey; label: string; max: number; most: [number, number] }[] = [
  { key: 'x', label: 'Centre X', max: 1, most: [-1, 2] },
  { key: 'y', label: 'Centre Y', max: 1, most: [-1, 2] },
  { key: 'w', label: 'Width', max: 2, most: [0, 2] },
  { key: 'h', label: 'Height', max: 2, most: [0, 2] },
];

export function MaskSection({ clips }: { clips: Clip[] }) {
  const ids = clips.map((c) => c.id);
  const shape = shared(clips, (c) => c.mask?.type ?? 'none');
  // The rows are about those that have one. Where only some of the clips do, the others stay without.
  const masked = clips.filter((c) => c.mask);
  const set = (patch: Partial<Mask>, merge = true) =>
    patchClips(ids, (c) => (c.mask ? { mask: { ...c.mask, ...patch } } : {}), merge);
  const setting = <T,>(read: (mask: Mask) => T) => shared(masked, (c) => read(c.mask!));
  return (
    <Section id="mask" title="Mask" defaultCollapsed>
      <Row label="Shape" stack="auto" name="mask">
        <Segmented
          block
          value={shape.mixed ? null : shape.value}
          options={[...SHAPES]}
          onChange={(type) =>
            patchClips(ids, (c) =>
              type === 'none' ? withoutMask(c) : { mask: { ...(c.mask ?? DEFAULT_MASK), type } },
            )
          }
        />
      </Row>
      {masked.length > 0 && (
        <>
          {clips.length === 1 && !isPhone() && <InView clip={clips[0].id} />}
          {clips.length === 1 && <FollowRow clip={clips[0]} goal={{ kind: 'mask', id: clips[0].id }} />}
          {PLACE.map(({ key, label, max, most }) => (
            <NumericRow
              key={key}
              clips={masked}
              path={maskPath(key)}
              label={label}
              slider
              min={0}
              max={max}
              step={max / 400}
              scale={100}
              precision={0}
              suffix="%"
              defaultValue={DEFAULT_MASK[key]}
              numberRange={most}
            />
          ))}
          <NumericRow
            clips={masked}
            path={maskPath('rotation')}
            label="Rotation"
            slider
            min={-180}
            max={180}
            step={0.25}
            precision={1}
            suffix="°"
            origin={0}
            defaultValue={0}
            // As for the clip itself: between keyframes it counts whole turns.
            numberRange={
              masked.some((c) => c.keyframes[maskPath('rotation')]?.length) ? [-3600, 3600] : undefined
            }
          />
          <NumberSetting
            label="Feather"
            of={setting((m) => m.feather)}
            onChange={(feather) => set({ feather })}
            min={0}
            max={0.5}
            scale={100}
            suffix="%"
            defaultValue={DEFAULT_MASK.feather}
          />
          {masked.every((c) => c.mask!.type === 'rect') && (
            <NumberSetting
              label="Roundness"
              of={setting((m) => m.radius)}
              onChange={(radius) => set({ radius })}
              min={0}
              max={1}
              scale={100}
              suffix="%"
              defaultValue={DEFAULT_MASK.radius}
            />
          )}
          <Row label="Invert">
            <Switch
              checked={setting((m) => m.invert).value}
              mixed={setting((m) => m.invert).mixed}
              onChange={(invert) => set({ invert }, false)}
              label="Invert mask"
            />
          </Row>
        </>
      )}
    </Section>
  );
}

/** Has the mask of `clip` taken by its handles in the picture for as long as this is on the page, and says so. */
function InView({ clip }: { clip: ID }) {
  useEffect(() => {
    useMaskInView.setState({ clip });
    useHiddenInView.setState({ first: false });
    return () => useMaskInView.setState((now) => (now.clip === clip ? { clip: null } : now));
  }, [clip]);
  const area = useHiddenInView((h) => h.first && h.clip === clip);
  return (
    <p className="form__hint">
      {area ? (
        <>
          A hidden area has the handles in the picture.
          <button className="insp__linkbtn" onClick={() => useHiddenInView.setState({ first: false })}>
            Take the mask instead
          </button>
        </>
      ) : (
        'Drag the mask in the picture. Close this section to take the clip itself.'
      )}
    </p>
  );
}
