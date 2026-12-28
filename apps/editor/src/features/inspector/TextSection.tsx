/** The words of a title, and what titles look like: for one, for several, or for all captions of a track. */
import { AlignCenter, AlignLeft, AlignRight, CaseUpper, Italic } from 'lucide-react';
import { DEFAULT_TEXT, TEXT_ANIMATIONS, type Clip, type TextProps } from '@tandem/core';
import { regrow, typed } from '@tandem/engine';
import { FONTS, fontByFamily, type FontChoice } from '../../fonts';
import { useSession } from '../../session/hooks';
import { beginGesture, patchClips, withParts, type Parts } from '../../state/props';
import { frameOf } from '../../state/shape';
import { whyTitleWent } from '../../state/titleLost';
import {
  IconButton,
  Segmented,
  Select,
  Switch,
  TextField,
  type OptionSearch,
  type SelectOption,
} from '../../ui/core';
import { find } from '../search/find';
import { asFont, noMatch } from '../search/things';
import { AllCaptionsSwitch, sectionFor, type Along } from './AllCaptions';
import { NumberField, Row, Section } from './controls';
import { useLiveSelect } from './live';
import { WordsRow } from './WordsRow';
import { chosen, ColorSetting, NumberSetting, part, shared, SwitchSetting, type Shared } from './several';

const fontOption = (f: FontChoice): SelectOption<string> => ({
  value: f.family,
  label: f.label,
  group: f.category,
  style: { fontFamily: `"${f.family}"` },
});
const FONT_OPTIONS = FONTS.map(fontOption);
const FONT_SEARCH: OptionSearch<string> = {
  label: 'Search fonts',
  find: (query) => find(FONTS, query, asFont).map(fontOption),
  none: (query) => noMatch('fonts', query),
};
/** A title from another version can name a font that is not here: it is shown in the first one. */
const fontOf = (family: string): FontChoice => fontByFamily(family) ?? FONTS[0];

const WEIGHT_NAMES: Record<number, string> = {
  300: 'Light',
  400: 'Regular',
  500: 'Medium',
  600: 'Semibold',
  700: 'Bold',
  800: 'Extrabold',
  900: 'Black',
};
/** The weight of a font that is nearest to `weight`: that itself, where the font has it. */
const nearest = (font: FontChoice, weight: number): number =>
  font.weights.reduce((a, b) => (Math.abs(b - weight) < Math.abs(a - weight) ? b : a));

const ALIGN: { value: TextProps['align']; icon: React.ReactNode; tip: string }[] = [
  { value: 'left', icon: <AlignLeft />, tip: 'Align left' },
  { value: 'center', icon: <AlignCenter />, tip: 'Align centre' },
  { value: 'right', icon: <AlignRight />, tip: 'Align right' },
];
const ANIMATIONS = TEXT_ANIMATIONS.map((a) => ({ value: a.id, label: a.name }));
const PERCENT = { scale: 100, precision: 0 };

/** What writes a setting of the titles it is for: `parts` alone, or what they are for each of them. */
type SetText = (
  parts: Parts<TextProps> | ((t: TextProps, c: Clip) => Parts<TextProps>),
  merge?: boolean,
) => void;

/**
 * `along` are the titles the settings are for. The words are those of one: with several selected there
 * is no field for them, and `one` is null.
 */
export function TextSections({ one, along }: { one: Clip | null; along: Along }) {
  const session = useSession();
  const shape = () => frameOf(session.store.root());
  const clips = along.clips;
  const texts = clips.map((c) => c.text ?? DEFAULT_TEXT);
  const ids = clips.map((c) => c.id);
  const of = <T,>(read: (t: TextProps) => T): Shared<T> => shared(texts, read);
  const set: SetText = (parts, merge = false) =>
    patchClips(
      ids,
      (c) => {
        const text = c.text ?? DEFAULT_TEXT;
        return { text: withParts(text, typeof parts === 'function' ? parts(text, c) : parts) };
      },
      merge,
    );
  const fonts = [...new Set(texts.map((t) => fontOf(t.font)))];
  const weights = [...new Set(fonts.flatMap((f) => f.weights))].sort((a, b) => a - b);
  const italic = of((t) => t.italic);
  const uppercase = of((t) => t.uppercase);
  const up = of((t) => t.grow === 'up');
  return (
    <>
      <Section id="text" title="Text">
        {one && <Words clip={one} shape={shape} />}
        {along.count > 0 && <AllCaptionsSwitch count={along.count} />}
        <Row label="Font" name="font">
          <Select
            value={chosen(of((t) => fontOf(t.font).family))}
            options={FONT_OPTIONS}
            search={FONT_SEARCH}
            onChange={(family) => set((t) => ({ font: family, weight: nearest(fontOf(family), t.weight) }))}
          />
        </Row>
        <Row label="Weight">
          <Select
            value={chosen(of((t) => t.weight))}
            options={weights.map((w) => ({ value: w, label: WEIGHT_NAMES[w] ?? String(w) }))}
            onChange={(weight) => set((t) => ({ weight: nearest(fontOf(t.font), weight) }))}
          />
          <IconButton
            label="Italic"
            active={italic.value}
            mixed={italic.mixed}
            onClick={() => set({ italic: italic.mixed || !italic.value })}
          >
            <Italic />
          </IconButton>
          <IconButton
            label="Uppercase"
            active={uppercase.value}
            mixed={uppercase.mixed}
            onClick={() => set({ uppercase: uppercase.mixed || !uppercase.value })}
          >
            <CaseUpper />
          </IconButton>
        </Row>
        <NumberSetting
          label="Size"
          of={of((t) => t.size)}
          onChange={(size) => set({ size }, true)}
          min={0.01}
          max={0.5}
          scale={1000}
          defaultValue={DEFAULT_TEXT.size}
        />
        <Row label="Align">
          <Segmented
            value={chosen(of((t) => t.align))}
            options={ALIGN}
            onChange={(align) => set({ align })}
          />
        </Row>
        <ColorSetting
          label="Colour"
          of={of((t) => t.color.slice(0, 7))}
          onChange={(color) => set({ color }, true)}
        />
        <WordsRow
          clips={clips}
          onColor={(color) => set((t) => (t.spoken.style === 'together' ? {} : { spoken: { color } }), true)}
        />
        <NumberSetting
          label="Line height"
          of={of((t) => t.lineHeight)}
          onChange={(lineHeight) => set({ lineHeight }, true)}
          min={0.7}
          max={2.5}
          precision={2}
          defaultValue={DEFAULT_TEXT.lineHeight}
        />
        <NumberSetting
          label="Tracking"
          of={of((t) => t.letterSpacing)}
          onChange={(letterSpacing) => set({ letterSpacing }, true)}
          min={-0.1}
          max={0.6}
          {...PERCENT}
          defaultValue={0}
        />
        <WrapWidth texts={texts} set={set} />
        <Row label="Grow upwards">
          <Switch
            checked={up.value}
            mixed={up.mixed}
            onChange={(on) => patchClips(ids, (c) => regrow(c, on ? 'up' : 'middle', shape()))}
            label="Grow upwards"
            hint="More lines push the text up. Its lower edge stays where it is."
          />
        </Row>
      </Section>
      <Section id="text-style" title={sectionFor(along, 'Text style')} defaultCollapsed>
        <TextStyle texts={texts} set={set} />
      </Section>
      <Section id="text-anim" title={sectionFor(along, 'Animation')}>
        <Animated label="In" side="animIn" clips={clips} texts={texts} set={set} />
        <Animated label="Out" side="animOut" clips={clips} texts={texts} set={set} />
      </Section>
    </>
  );
}

function Words({ clip, shape }: { clip: Clip; shape: () => ReturnType<typeof frameOf> }) {
  const seq = useLiveSelect((p) => p.seq);
  return (
    <TextField
      value={clip.text?.content ?? ''}
      onChange={(content) =>
        patchClips(
          [clip.id],
          (c) => (c.text ? { text: { ...c.text, ...typed(c, content, shape()) } } : {}),
          true,
        )
      }
      onFocus={beginGesture}
      multiline
      rows={3}
      ariaLabel="Text content"
      placeholder="Type something"
      onLost={() => whyTitleWent(clip.id, seq)}
    />
  );
}

function WrapWidth({ texts, set }: { texts: TextProps[]; set: SetText }) {
  const on = shared(texts, (t) => t.boxWidth !== null);
  const wide = texts.flatMap((t) => (t.boxWidth === null ? [] : [t.boxWidth]));
  return (
    <Row label="Wrap width">
      <Switch
        checked={on.value}
        mixed={on.mixed}
        // One that is wrapped already keeps its width.
        onChange={(wrap) => set((t) => ({ boxWidth: wrap ? (t.boxWidth ?? 0.8) : null }))}
        label="Wrap text"
      />
      {wide.length > 0 && (
        <NumberField
          {...shared(wide, (width) => width)}
          onChange={(boxWidth) => set({ boxWidth }, true)}
          onStart={beginGesture}
          min={0.05}
          max={1}
          step={0.002}
          {...PERCENT}
          suffix="%"
        />
      )}
    </Row>
  );
}

/**
 * What a title can have besides its letters. The rows of a part say what the titles have that show it.
 * What is set in them all titles get, also one that does not show it yet: it is right once it does.
 */
function TextStyle({ texts, set }: { texts: TextProps[]; set: SetText }) {
  const graded = texts.filter((t) => t.gradient.enabled).map((t) => t.gradient);
  const outlined = texts.filter((t) => t.stroke.enabled).map((t) => t.stroke);
  const shaded = texts.filter((t) => t.shadow.enabled).map((t) => t.shadow);
  const boxed = texts.filter((t) => t.bg.enabled).map((t) => t.bg);
  return (
    <>
      <SwitchSetting
        label="Gradient"
        name="Gradient fill"
        of={shared(texts, (t) => t.gradient.enabled)}
        onChange={(enabled) => set({ gradient: { enabled } })}
      >
        {graded.length > 0 && (
          <>
            <ColorSetting
              label={part('Gradient', 'From')}
              of={shared(graded, (g) => g.from)}
              onChange={(from) => set({ gradient: { from } }, true)}
            />
            <ColorSetting
              label={part('Gradient', 'To')}
              of={shared(graded, (g) => g.to)}
              onChange={(to) => set({ gradient: { to } }, true)}
            />
            <NumberSetting
              label={part('Gradient', 'Angle')}
              of={shared(graded, (g) => g.angle)}
              onChange={(angle) => set({ gradient: { angle } }, true)}
              min={0}
              max={360}
              suffix="°"
            />
          </>
        )}
      </SwitchSetting>
      <SwitchSetting
        label="Outline"
        of={shared(texts, (t) => t.stroke.enabled)}
        onChange={(enabled) => set({ stroke: { enabled } })}
      >
        {outlined.length > 0 && (
          <>
            <ColorSetting
              label={part('Outline', 'Colour')}
              of={shared(outlined, (s) => s.color)}
              onChange={(color) => set({ stroke: { color } }, true)}
            />
            <NumberSetting
              label={part('Outline', 'Width')}
              of={shared(outlined, (s) => s.width)}
              onChange={(width) => set({ stroke: { width } }, true)}
              min={0}
              max={0.3}
              scale={100}
              precision={1}
            />
          </>
        )}
      </SwitchSetting>
      <SwitchSetting
        label="Shadow"
        of={shared(texts, (t) => t.shadow.enabled)}
        onChange={(enabled) => set({ shadow: { enabled } })}
      >
        {shaded.length > 0 && (
          <>
            <ColorSetting
              label={part('Shadow', 'Colour')}
              of={shared(shaded, (s) => s.color)}
              onChange={(color) => set({ shadow: { color } }, true)}
            />
            <NumberSetting
              label={part('Shadow', 'Opacity')}
              of={shared(shaded, (s) => s.opacity)}
              onChange={(opacity) => set({ shadow: { opacity } }, true)}
              min={0}
              max={1}
              {...PERCENT}
              suffix="%"
            />
            <NumberSetting
              label={part('Shadow', 'Blur')}
              of={shared(shaded, (s) => s.blur)}
              onChange={(blur) => set({ shadow: { blur } }, true)}
              min={0}
              max={1}
              {...PERCENT}
            />
            <NumberSetting
              label={part('Shadow', 'Offset X')}
              of={shared(shaded, (s) => s.x)}
              onChange={(x) => set({ shadow: { x } }, true)}
              min={-0.5}
              max={0.5}
              {...PERCENT}
            />
            <NumberSetting
              label={part('Shadow', 'Offset Y')}
              of={shared(shaded, (s) => s.y)}
              onChange={(y) => set({ shadow: { y } }, true)}
              min={-0.5}
              max={0.5}
              {...PERCENT}
            />
          </>
        )}
      </SwitchSetting>
      <SwitchSetting
        label="Background"
        name="Background box"
        of={shared(texts, (t) => t.bg.enabled)}
        onChange={(enabled) => set({ bg: { enabled } })}
      >
        {boxed.length > 0 && (
          <>
            <ColorSetting
              label={part('Background', 'Colour')}
              of={shared(boxed, (b) => b.color)}
              onChange={(color) => set({ bg: { color } }, true)}
            />
            <NumberSetting
              label={part('Background', 'Opacity')}
              of={shared(boxed, (b) => b.opacity)}
              onChange={(opacity) => set({ bg: { opacity } }, true)}
              min={0}
              max={1}
              {...PERCENT}
              suffix="%"
            />
            <NumberSetting
              label={part('Background', 'Padding X')}
              of={shared(boxed, (b) => b.padX)}
              onChange={(padX) => set({ bg: { padX } }, true)}
              min={0}
              max={2}
              {...PERCENT}
            />
            <NumberSetting
              label={part('Background', 'Padding Y')}
              of={shared(boxed, (b) => b.padY)}
              onChange={(padY) => set({ bg: { padY } }, true)}
              min={0}
              max={2}
              {...PERCENT}
            />
            <NumberSetting
              label={part('Background', 'Corners')}
              of={shared(boxed, (b) => b.radius)}
              onChange={(radius) => set({ bg: { radius } }, true)}
              min={0}
              max={1.5}
              {...PERCENT}
            />
          </>
        )}
      </SwitchSetting>
    </>
  );
}

/** How the titles come or go. None takes longer over it than it is there. */
function Animated({
  label,
  side,
  clips,
  texts,
  set,
}: {
  label: string;
  side: 'animIn' | 'animOut';
  clips: Clip[];
  texts: TextProps[];
  set: SetText;
}) {
  return (
    <Row label={label}>
      <Select
        value={chosen(shared(texts, (t) => t[side].type))}
        options={ANIMATIONS}
        onChange={(type) => set({ [side]: { type } })}
      />
      <NumberField
        {...shared(texts, (t) => t[side].duration)}
        onChange={(length) =>
          set((_, c) => ({ [side]: { duration: Math.min(c.duration, Math.round(length)) } }), true)
        }
        ariaLabel={`${label}, length`}
        onStart={beginGesture}
        min={1}
        max={Math.max(...clips.map((c) => c.duration))}
        step={0.25}
        precision={0}
        suffix="f"
      />
    </Row>
  );
}
