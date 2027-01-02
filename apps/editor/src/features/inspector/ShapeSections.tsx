/** What a shape and a solid look like, for as many of them as are selected. */
import { DEFAULT_SHAPE, type Clip, type ShapeProps } from '@tandem/core';
import { beginGesture, patchClips, withParts, type Parts } from '../../state/props';
import { Select, Switch, type SelectOption } from '../../ui/core';
import { ColorField, Row, Section } from './controls';
import { chosen, ColorSetting, NumberSetting, part, shared, SwitchSetting } from './several';

const KINDS: SelectOption<ShapeProps['kind']>[] = [
  { value: 'rect', label: 'Rectangle' },
  { value: 'ellipse', label: 'Ellipse' },
  { value: 'triangle', label: 'Triangle' },
  { value: 'star', label: 'Star' },
  { value: 'polygon', label: 'Polygon' },
  { value: 'line', label: 'Line' },
  { value: 'arrow', label: 'Arrow' },
];

const shapeIn = (clip: Clip): ShapeProps => clip.shape ?? DEFAULT_SHAPE;

/** The shapes of the clips, and what writes one setting of all of them. */
function useShapes(clips: Clip[]) {
  const all = clips.map(shapeIn);
  const ids = clips.map((c) => c.id);
  const set = (parts: Parts<ShapeProps>, merge = false) =>
    patchClips(ids, (c) => ({ shape: withParts(shapeIn(c), parts) }), merge);
  return { all, set };
}

export function ShapeSection({ clips }: { clips: Clip[] }) {
  const { all, set } = useShapes(clips);
  // A line and an arrow have no inside, and only some shapes have corners or points: a row is there
  // while it means something for one of them, and says what those have.
  const filled = all.filter((s) => s.kind !== 'line' && s.kind !== 'arrow');
  const boxes = all.filter((s) => s.kind === 'rect');
  const pointed = all.filter((s) => s.kind === 'star' || s.kind === 'polygon');
  const graded = filled.filter((s) => s.gradient.enabled);
  const fill = filled.length ? shared(filled, (s) => s.fillEnabled) : null;
  const plain = filled.filter((s) => s.fillEnabled && !s.gradient.enabled);
  const size = { scale: 100, precision: 0 };
  return (
    <Section id="shape" title="Shape">
      <Row label="Type">
        <Select
          value={chosen(shared(all, (s) => s.kind))}
          options={KINDS}
          onChange={(kind) => set({ kind })}
        />
      </Row>
      <NumberSetting
        label="Width"
        of={shared(all, (s) => s.w)}
        onChange={(w) => set({ w }, true)}
        min={0.01}
        max={1.5}
        {...size}
      />
      <NumberSetting
        label="Height"
        of={shared(all, (s) => s.h)}
        onChange={(h) => set({ h }, true)}
        min={0.01}
        max={1.5}
        {...size}
      />
      {fill && (
        <>
          <Row label="Fill">
            <Switch
              checked={fill.value}
              mixed={fill.mixed}
              onChange={(fillEnabled) => set({ fillEnabled })}
              label="Fill"
            />
            {plain.length > 0 && (
              <ColorField
                {...shared(plain, (s) => s.fill)}
                onChange={(color) => set({ fill: color }, true)}
                onStart={beginGesture}
              />
            )}
          </Row>
          <SwitchSetting
            label="Gradient"
            name="Gradient fill"
            of={shared(filled, (s) => s.gradient.enabled)}
            onChange={(enabled) => set({ gradient: { enabled } })}
          >
            {graded.length > 0 && <Ends all={graded} set={set} />}
          </SwitchSetting>
        </>
      )}
      <ColorSetting
        label="Stroke"
        of={shared(all, (s) => s.stroke)}
        onChange={(stroke) => set({ stroke }, true)}
      />
      <NumberSetting
        label="Stroke width"
        of={shared(all, (s) => s.strokeWidth)}
        onChange={(strokeWidth) => set({ strokeWidth }, true)}
        min={0}
        max={0.08}
        scale={1000}
      />
      {boxes.length > 0 && (
        <NumberSetting
          label="Corners"
          of={shared(boxes, (s) => s.radius)}
          onChange={(radius) => set({ radius }, true)}
          min={0}
          max={1}
          {...size}
        />
      )}
      {pointed.length > 0 && (
        <NumberSetting
          label="Points"
          of={shared(pointed, (s) => s.sides)}
          onChange={(sides) => set({ sides: Math.round(sides) }, true)}
          min={3}
          max={16}
        />
      )}
    </Section>
  );
}

export function SolidSection({ clips }: { clips: Clip[] }) {
  const { all, set } = useShapes(clips);
  const graded = all.filter((s) => s.gradient.enabled);
  return (
    <Section id="solid" title="Solid">
      <ColorSetting label="Colour" of={shared(all, (s) => s.fill)} onChange={(fill) => set({ fill }, true)} />
      <SwitchSetting
        label="Gradient"
        of={shared(all, (s) => s.gradient.enabled)}
        onChange={(enabled) => set({ gradient: { enabled } })}
      >
        {graded.length > 0 && (
          <>
            <Ends all={graded} set={set} />
            <NumberSetting
              label={part('Gradient', 'Angle')}
              of={shared(graded, (s) => s.gradient.angle)}
              onChange={(angle) => set({ gradient: { angle } }, true)}
              min={0}
              max={360}
              suffix="°"
            />
          </>
        )}
      </SwitchSetting>
    </Section>
  );
}

/** The two colours a gradient goes from and to. */
function Ends({ all, set }: { all: ShapeProps[]; set: (parts: Parts<ShapeProps>, merge?: boolean) => void }) {
  return (
    <>
      <ColorSetting
        label={part('Gradient', 'From')}
        of={shared(all, (s) => s.gradient.from)}
        onChange={(from) => set({ gradient: { from } }, true)}
      />
      <ColorSetting
        label={part('Gradient', 'To')}
        of={shared(all, (s) => s.gradient.to)}
        onChange={(to) => set({ gradient: { to } }, true)}
      />
    </>
  );
}
