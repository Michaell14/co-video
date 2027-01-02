/** Building blocks for property panels: collapsible sections and keyframe-aware rows. */
import { ChevronDown, ChevronLeft, ChevronRight, Diamond } from 'lucide-react';
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  animated,
  baseValue,
  clearKeyframes,
  formatTimecode,
  fpsOf,
  nearestKeyframe,
  parseTimecode,
  setKeyframeEasing,
  toggleKeyframe,
  type Clip,
  type Fps,
  type ParamDef,
  type ParamValue,
} from '@tandem/core';
import { useSession } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { beginGesture, localFrameOf, patchClips, setClipValues } from '../../state/props';
import { ROWS } from '../../state/rows';
import { useUI } from '../../state/ui';
import { GOES_STRAIGHT, NO_KEYFRAME_HERE, NOTHING_ANIMATED, TWO_KEYFRAMES } from '../../state/why';
import {
  ColorField as KitColorField,
  Labelled,
  LabelText,
  NumberField as KitNumberField,
  openContextMenu,
  Select,
  Slider,
  Switch,
  tip,
  useCollapsed,
} from '../../ui/core';
import { spokenValue } from '../../ui/spoken';
import { isOfHidden } from '../timeline/keyframes';
import { CURVES, groupOf, sameCurve, stretchesOf } from './curve';

/** What the fields of a panel stand for, as text that is another text for anything else. */
const Subject = createContext('');

/**
 * Says what the fields under it stand for: the clips of the selection, the clip the Colour panel
 * is on. A field keeps what is typed into it until that is applied. A press of the pointer applies
 * it first, whatever the press goes on to do. But a panel also comes to show other clips with no
 * press at all: a collaborator removes the selected clip, a command selects another, playback
 * carries the Colour panel on to the next shot. The row is then drawn for those clips, and what
 * was typed was not typed for them. A field under another subject is therefore another field, and
 * an entry that was not applied goes with the one it was typed into, as Escape would have left
 * it. Only the fields are made anew: a slider or a switch that has the keyboard keeps it.
 */
export function FieldSubject({ of, children }: { of: string; children: ReactNode }) {
  return <Subject.Provider value={of}>{children}</Subject.Provider>;
}

/** What the controls here stand for, as the `FieldSubject` around them says it. */
export const useFieldSubject = (): string => useContext(Subject);

/** The kit's number field, for a row of a panel: see `FieldSubject`. */
export function NumberField(props: ComponentProps<typeof KitNumberField>) {
  return <KitNumberField key={useContext(Subject)} {...props} />;
}

/** The kit's colour field, for a row of a panel: see `FieldSubject`. */
export function ColorField(props: ComponentProps<typeof KitColorField>) {
  return <KitColorField key={useContext(Subject)} {...props} />;
}

export function Section({
  id,
  title,
  children,
  actions,
  defaultCollapsed,
  open,
  looking,
}: {
  id: string;
  title: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  defaultCollapsed?: boolean;
  /** Something in the section is to be shown: unfold it if it is folded. */
  open?: boolean;
  /**
   * The section also holds what someone who may only look can use. It is left within their reach
   * then, and has to keep them from its other controls itself.
   */
  looking?: boolean;
}) {
  // Someone who may not edit can fold and unfold the sections and read what they hold. The
  // controls themselves are out of reach, for the keyboard as for the pointer.
  const readOnly = !useSession().canEdit;
  const [collapsed, toggle] = useCollapsed(id, defaultCollapsed);
  // A body its head has just opened settles into place. One that comes with a new selection is
  // simply there: the selection changes under a drag in the timeline, where nothing else may move.
  const [opened, setOpened] = useState(false);
  // A row of it was asked for by name.
  const asked = useUI((s) => s.revealRow !== null && ROWS[s.revealRow].section === id);
  const unfold = (open || asked) && collapsed ? toggle : null;
  useLayoutEffect(() => unfold?.(), [unfold]);
  return (
    <div className="section" data-collapsed={collapsed}>
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <h3 className="section__name">
          <button
            className="section__head"
            onClick={() => {
              setOpened(collapsed);
              toggle();
            }}
            aria-expanded={!collapsed}
          >
            <ChevronDown className="section__chev" />
            <span className="section__title">{title}</span>
          </button>
        </h3>
        {actions && (
          <div className="section__actions" inert={readOnly}>
            {actions}
          </div>
        )}
      </div>
      {!collapsed && (
        <div className="section__body" data-opened={opened || undefined} inert={readOnly && !looking}>
          {children}
        </div>
      )}
    </div>
  );
}

/**
 * A label and its controls. `stack` puts the controls under the label, over the panel's width:
 * always, or with `'auto'` only where the panel is too narrow for them beside the label (for a
 * control that is one piece and cannot be made narrower, like a line of segments with words in
 * them). `wrap` lets controls that are wider than their column (a line of chips in a narrow
 * panel) go on to a second line beside the label. Either way nothing runs out of the panel,
 * where it could not be pressed. `long` gives a label of several words the room it needs, before
 * something that is only read. `name` is what the row is asked for by, see `state/rows.ts`.
 */
export function Row({
  label,
  children,
  stack,
  wrap,
  long,
  name,
}: {
  label: ReactNode;
  children: ReactNode;
  stack?: boolean | 'auto';
  wrap?: boolean;
  long?: boolean;
  name?: string;
}) {
  const stacked = stack === 'auto' ? ' row--stack-auto' : stack ? ' row--stack' : '';
  return (
    <Labelled className={`row${stacked}${wrap ? ' row--wrap' : ''}${long ? ' row--long' : ''}`}>
      <div className="row__label" data-row={name}>
        <LabelText>{label}</LabelText>
      </div>
      <div className="row__ctrl">{children}</div>
    </Labelled>
  );
}

/**
 * A row whose controls would only be refused, for as long as there is a reason (`why`): it is
 * greyed and nothing in it can be worked, and it says why, to the pointer resting on it and to the
 * keyboard arriving at it. The keyboard stops at the row, not at the controls in it, and a screen
 * reader hears `name` and the reason. Without a reason the row is as it would be alone.
 */
export function Withheld({ why, name, children }: { why: string | null; name: string; children: ReactNode }) {
  const id = useId();
  const said = why === null ? null : { role: 'group', tabIndex: 0, ...tip(why) };
  return (
    <div
      className="withheld"
      data-off={said ? '' : undefined}
      aria-label={said ? name : undefined}
      aria-disabled={said ? true : undefined}
      aria-describedby={said ? id : undefined}
      {...said}
    >
      <div className="withheld__row" inert={!!said}>
        {children}
      </div>
      {said && (
        <span id={id} hidden>
          {why}
        </span>
      )}
    </div>
  );
}

/** Current (animated) value of a numeric property on a clip at the playhead. */
export function valueOf(clip: Clip, path: string, fallback = 0): number {
  const base = baseValue(clip, path) ?? fallback;
  return animated(clip, path, localFrameOf(clip), base);
}

/**
 * The keyframe diamond of a property row. A click adds a keyframe at the playhead or removes the
 * one there; the context menu chooses how the value travels on from that keyframe, for every
 * given clip that has one there. `paths` are properties the row drives together.
 */
export function KeyframeButton({
  clips,
  paths,
  label,
  fallback,
}: {
  clips: Clip[];
  paths: string[];
  label: string;
  /** Value of the property where a clip stores none. */
  fallback: number;
}) {
  const ids = clips.map((c) => c.id);
  const keyAt = (c: Clip) => {
    const t = localFrameOf(c);
    for (const path of paths) {
      const key = c.keyframes[path]?.find((k) => k.t === t);
      if (key) return key;
    }
    return undefined;
  };
  const isAnimated = !!clips[0].keyframes[paths[0]]?.length;
  const onKey = !!keyAt(clips[0]);
  const here = clips.map(keyAt).find(Boolean);
  const hidden = clips.some((c) => paths.some((path) => isOfHidden(c, path))) && GOES_STRAIGHT;
  /** Apply `step` to every path of every clip, as one undo step. */
  const each = (step: (c: Clip, path: string) => Partial<Clip>) =>
    patchClips(ids, (c) => {
      const patch: Partial<Clip> = {};
      for (const path of paths) Object.assign(patch, step({ ...c, ...patch }, path));
      return patch;
    });
  return (
    <button
      className="kf hit"
      data-animated={isAnimated}
      aria-label={`Toggle keyframe for ${label}`}
      aria-pressed={onKey}
      onClick={() => each((c, path) => toggleKeyframe(c, path, localFrameOf(c), valueOf(c, path, fallback)))}
      onContextMenu={(e) =>
        openContextMenu(e, [
          { heading: here ? 'From this keyframe to the next' : 'No keyframe at the playhead' },
          ...CURVES.map(({ value, label: name }) => ({
            label: name,
            checked: !!here && sameCurve(here.e, value),
            radio: true,
            off: hidden || (!here && NO_KEYFRAME_HERE),
            onSelect: () => each((c, path) => setKeyframeEasing(c, path, localFrameOf(c), value)),
          })),
          {
            label: 'Shape the curve…',
            off:
              hidden ||
              (!clips.some((c) => stretchesOf(c).some((s) => paths.includes(s.path))) && TWO_KEYFRAMES),
            onSelect: () => {
              useUI.getState().set({ curveOf: groupOf(paths[0]) });
              cmd.showRow('curve');
            },
          },
          'separator',
          {
            label: 'Clear all keyframes',
            danger: true,
            off: !clips.some((c) => paths.some((path) => c.keyframes[path]?.length)) && NOTHING_ANIMATED,
            onSelect: () => each((c, path) => clearKeyframes(c, path, valueOf(c, path, fallback))),
          },
        ])
      }
      {...tip(
        isAnimated
          ? onKey
            ? 'Remove keyframe · right-click for interpolation'
            : 'Add keyframe here · right-click for more'
          : 'Animate: add a keyframe',
      )}
    >
      <Diamond fill={onKey ? 'currentColor' : 'none'} strokeWidth={2.5} />
    </button>
  );
}

/**
 * Steps the playhead to the keyframe before and after it on an animated property; nothing where
 * the property has no keyframes. It stands before the row's number, whose place it never changes.
 */
export function KeyframeNav({ clip, path, label }: { clip: Clip; path: string; label: string }) {
  const keys = clip.keyframes[path];
  if (!keys?.length) return null;
  const go = (direction: -1 | 1) => {
    const key = nearestKeyframe(keys, localFrameOf(clip), direction);
    if (key) cmd.seek(clip.start + key.t);
  };
  return (
    <span className="kfnav">
      <button aria-label={`Previous keyframe, ${label}`} onClick={() => go(-1)}>
        <ChevronLeft />
      </button>
      <button aria-label={`Next keyframe, ${label}`} onClick={() => go(1)}>
        <ChevronRight />
      </button>
    </span>
  );
}

interface TimecodeFieldProps {
  value: number;
  fps: Fps;
  onCommit: (frame: number) => void;
  ariaLabel: string;
  min?: number;
  /** The selection holds different values: any entry applies to all of it. */
  mixed?: boolean;
}

/**
 * A timecode to type into: `1:00`, a frame count, `2.5s`, or `+12` / `-12` to move by frames. Like
 * the other fields of a panel it stands for the `FieldSubject` around it.
 */
export function TimecodeField(props: TimecodeFieldProps) {
  return <TimecodeEntry key={useContext(Subject)} {...props} />;
}

function TimecodeEntry({ value, fps, onCommit, ariaLabel, min = 0, mixed }: TimecodeFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState<string | null>(null);
  // Readable in the same tick it changes: Enter and Escape blur the field from inside their own
  // handler, and that blur must see what they just decided.
  const typed = useRef<string | null>(null);
  const edit = (next: string | null) => {
    typed.current = next;
    setText(next);
  };
  const apply = (frame: number) => {
    const next = Math.max(min, frame);
    if (next !== value || mixed) onCommit(next);
  };
  // What was typed goes to what the field stands for when it is applied, not to what it stood for
  // when the typing began: the clip may have been moved by someone else in the meantime, and
  // `+12` means twelve frames on from where it is.
  const finish = () => {
    const entered = typed.current;
    if (entered === null) return;
    edit(null);
    const parsed = parseTimecode(entered, fps);
    if (parsed) apply(parsed.relative ? value + parsed.frame : parsed.frame);
  };
  const latest = useRef(finish);
  useLayoutEffect(() => {
    latest.current = finish;
  });
  // Losing the focus is too late for a press elsewhere: the press can select other clips, or take
  // the field away, before the focus moves. The entry is applied the moment such a press begins,
  // while the field still stands for the clips the text was typed for. An entry whose field goes
  // away for any other reason goes with it, because what it was typed for is gone.
  const pending = text !== null;
  useLayoutEffect(() => {
    if (!pending) return;
    const settle = (e: PointerEvent) => {
      // Heard on the window, where the target of a press need not be a node of the page.
      if (!(e.target instanceof Node && input.current?.contains(e.target))) latest.current();
    };
    window.addEventListener('pointerdown', settle, true);
    return () => window.removeEventListener('pointerdown', settle, true);
  }, [pending]);
  return (
    <div className="field">
      <input
        ref={input}
        className="mono"
        aria-label={ariaLabel}
        value={text ?? (mixed ? '—' : formatTimecode(value, fps))}
        spellCheck={false}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => edit(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') {
            edit(null);
            e.currentTarget.blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            edit(null);
            const step = e.shiftKey ? Math.round(fpsOf(fps)) : 1;
            apply(value + (e.key === 'ArrowUp' ? step : -step));
          }
          e.stopPropagation();
        }}
      />
    </div>
  );
}

export interface NumericRowProps {
  clips: Clip[];
  path: string;
  label: string;
  min?: number;
  max?: number;
  /** Change per pixel when scrubbing the number. */
  step?: number;
  /** Multiply for display (e.g. 100 for percent). */
  scale?: number;
  precision?: number;
  suffix?: string;
  defaultValue?: number;
  /** Show a slider next to the number. */
  slider?: boolean;
  /** Slider fill origin for bipolar controls. */
  origin?: number;
  /** The slider's value as it is read out, where the number with its unit would say too little. */
  valueText?: (value: number) => string;
  /** Limits of the number where it may go beyond the slider's `min` and `max`. */
  numberRange?: [number, number];
  animatable?: boolean;
  /** Bumping this forces a re-read while the playhead moves over animated values. */
  frame?: number;
}

/** A numeric clip property with keyframe toggle, scrubbable field and optional slider. */
export function NumericRow({
  clips,
  path,
  label,
  min = -Infinity,
  max = Infinity,
  step = 0.01,
  scale = 1,
  precision = 2,
  suffix,
  defaultValue,
  slider,
  origin,
  valueText,
  numberRange,
  animatable = true,
}: NumericRowProps) {
  const first = clips[0];
  if (!first) return null;
  const ids = clips.map((c) => c.id);
  const v = valueOf(first, path, defaultValue ?? 0);
  const mixed = clips.some((c) => Math.abs(valueOf(c, path, defaultValue ?? 0) - v) > 1e-6);
  const set = (val: number) => setClipValues(ids, { [path]: val });
  return (
    <Labelled className="row">
      <div className="row__label" data-row={path}>
        {animatable && (
          <KeyframeButton clips={clips} paths={[path]} label={label} fallback={defaultValue ?? 0} />
        )}
        <LabelText>{label}</LabelText>
      </div>
      <div className="row__ctrl">
        {slider && Number.isFinite(min) && Number.isFinite(max) && (
          <Slider
            value={Math.min(max, Math.max(min, v))}
            min={min}
            max={max}
            onChange={set}
            onStart={beginGesture}
            defaultValue={defaultValue}
            origin={origin}
            valueText={valueText ?? ((v) => spokenValue(v, { scale, precision, suffix }))}
          />
        )}
        <KeyframeNav clip={first} path={path} label={label} />
        <NumberField
          value={v}
          onChange={set}
          onStart={beginGesture}
          min={numberRange?.[0] ?? min}
          max={numberRange?.[1] ?? max}
          step={step}
          scale={scale}
          precision={precision}
          suffix={suffix}
          defaultValue={defaultValue}
          mixed={mixed}
          ariaLabel={label}
        />
      </div>
    </Labelled>
  );
}

/** Control for one entry of an effect / transition parameter schema. */
export function ParamControl({
  def,
  value,
  onNumber,
  onValue,
  numericRow,
}: {
  def: ParamDef;
  value: ParamValue | undefined;
  /** Continuous numeric change (inside a gesture). */
  onNumber: (v: number) => void;
  /** Discrete change; `merge` marks changes that belong to a gesture already in progress. */
  onValue: (v: ParamValue, merge?: boolean) => void;
  /** When provided, numeric params render through it (to get keyframe support). */
  numericRow?: (def: Extract<ParamDef, { type: 'float' | 'angle' }>) => ReactNode;
}) {
  switch (def.type) {
    case 'float':
    case 'angle': {
      if (numericRow) return <>{numericRow(def)}</>;
      const v = typeof value === 'number' ? value : def.default;
      const min = def.type === 'angle' ? -360 : def.min;
      const max = def.type === 'angle' ? 360 : def.max;
      const step = def.type === 'angle' ? 1 : (def.step ?? 0.01);
      const look = { precision: step >= 1 ? 0 : 2, suffix: def.type === 'angle' ? '°' : def.unit };
      return (
        <Row label={def.label}>
          <Slider
            value={v}
            min={min}
            max={max}
            onChange={onNumber}
            onStart={beginGesture}
            defaultValue={def.default}
            origin={min < 0 ? 0 : undefined}
            valueText={(v) => spokenValue(v, look)}
          />
          <NumberField
            value={v}
            onChange={onNumber}
            onStart={beginGesture}
            min={min}
            max={max}
            step={step}
            {...look}
            defaultValue={def.default}
          />
        </Row>
      );
    }
    case 'bool':
      return (
        <Row label={def.label}>
          <Switch checked={!!value} onChange={(v) => onValue(v)} label={def.label} />
        </Row>
      );
    case 'color':
      return (
        <Row label={def.label}>
          <ColorField
            value={typeof value === 'string' ? value : def.default}
            onChange={(v) => onValue(v, true)}
            onStart={beginGesture}
          />
        </Row>
      );
    case 'select':
      return (
        <Row label={def.label}>
          <Select
            value={typeof value === 'string' ? value : def.default}
            options={def.options}
            onChange={(v) => onValue(v)}
            ariaLabel={def.label}
          />
        </Row>
      );
    case 'point': {
      const p = Array.isArray(value) && value.length >= 2 ? value : def.default;
      return (
        <Row label={def.label}>
          <NumberField
            value={p[0]}
            onChange={(x) => onValue([x, p[1]], true)}
            onStart={beginGesture}
            min={-1}
            max={2}
            step={0.002}
            scale={100}
            precision={1}
            prefix="X"
            suffix="%"
            defaultValue={def.default[0]}
          />
          <NumberField
            value={p[1]}
            onChange={(y) => onValue([p[0], y], true)}
            onStart={beginGesture}
            min={-1}
            max={2}
            step={0.002}
            scale={100}
            precision={1}
            prefix="Y"
            suffix="%"
            defaultValue={def.default[1]}
          />
        </Row>
      );
    }
  }
}
