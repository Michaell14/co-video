import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GRADE,
  DEFAULT_TEXT,
  EFFECTS,
  LOOKS,
  LOOK_AMOUNT_PATH,
  LOOK_GROUPS,
  LOOK_ID,
  defaultParams,
  effectsOf,
  fileSchema,
  getEffectDef,
  getLook,
  isLook,
  layoutOfProject,
  lookOf,
  lookStrength,
  parseProjectFile,
  resolveParams,
  serializeProject,
  withLook,
  withLookOf,
} from '../src';
import type { Clip, EffectInstance, Keyframe } from '../src';
import { change, clipOf, ownKeys, withClip } from './settings-helpers';
import { fork, sync } from './store-sequences-helpers';

const path = new URL('./fixtures/looks.json', import.meta.url);
const released = JSON.parse(readFileSync(path, 'utf8')) as typeof LOOKS;

const entry = (look: string, amount = 1, more: Partial<EffectInstance> = {}): EffectInstance => ({
  id: 'look',
  type: 'look',
  enabled: true,
  params: { look, amount },
  ...more,
});
const blur: EffectInstance = { id: 'B', type: 'gaussianBlur', enabled: true, params: { radius: 5 } };
const fade: Keyframe[] = [
  { t: 0, v: 0, e: 'linear' },
  { t: 20, v: 1, e: 'linear' },
];
const clip = (init: Partial<Clip> = {}): Clip => clipOf(withClip(init, 'video'));
const after = (c: Clip, patch: Partial<Clip>): Clip => ({ ...c, ...patch });

describe('the looks', () => {
  it('are what was released: a film that was finished with one has to look the same for good', () => {
    // A look that is to be better gets an id of its own. A new one is added here with its values.
    for (const look of released) expect(getLook(look.id), look.id).toEqual(look);
    expect(LOOKS.map((l) => l.id)).toEqual(released.map((l) => l.id));
  });

  it('have an id, a name and a sentence of their own, and stand together by group', () => {
    expect(LOOKS).toHaveLength(20);
    for (const key of ['id', 'name', 'description'] as const)
      expect(new Set(LOOKS.map((l) => l[key])).size, key).toBe(LOOKS.length);
    for (const l of LOOKS) expect(l.description, l.id).toMatch(/^[A-Z].*[^.]\.$/);
    const groups = LOOKS.map((l) => l.group).filter((g, i, all) => g !== all[i - 1]);
    expect(groups).toEqual(LOOK_GROUPS.map((g) => g.id));
  });

  it('say everything that decides about them, so that no default can change one', () => {
    for (const { id, grade, effects } of LOOKS) {
      expect(grade, id).not.toEqual(DEFAULT_GRADE);
      expect(Object.keys(grade).sort(), id).toEqual(Object.keys(DEFAULT_GRADE).sort());
      // A file is something of a project, and a look is the same in every one.
      expect(grade.lutId, id).toBeNull();
      expect(effects.length, id).toBeLessThanOrEqual(3);
      for (const { type, params } of effects) {
        const def = getEffectDef(type)!;
        expect(def, `${id}: ${type}`).toBeDefined();
        expect(def.clears, `${id}: ${type} leaves holes in the picture`).toBeUndefined();
        expect(Object.keys(params).sort(), `${id}: ${type}`).toEqual(
          Object.keys(defaultParams(def.params)).sort(),
        );
        // Not one of the values lies outside what the effect takes.
        const drawn = resolveParams(def.params, params);
        for (const p of def.params)
          if (p.type === 'float') expect(drawn[p.key], `${id}: ${type}.${p.key}`).toBe(params[p.key]);
      }
    }
  });

  it('are not to be mistaken for an effect: there is none of that type', () => {
    expect(EFFECTS.some((e) => e.id === 'look')).toBe(false);
    expect(getEffectDef('look')).toBeUndefined();
  });
});

describe('putting a look on a clip', () => {
  it('adds one entry with the id every look has, at full strength, after the effects that are there', () => {
    const c = clip({ effects: [blur] });
    const patch = withLook(c, 'goldenHour');
    expect(patch).toEqual({ effects: [blur, entry('goldenHour')] });
    const on = after(c, patch);
    expect(lookOf(on)).toEqual(entry('goldenHour'));
    expect(effectsOf(on)).toEqual([blur]);
    expect(on.effects.map(isLook)).toEqual([false, true]);
  });

  it('puts another one in its place, as strong as the one before and with its keyframes, switched on', () => {
    const c = clip({
      effects: [entry('goldenHour', 0.4, { enabled: false }), blur],
      keyframes: { [LOOK_AMOUNT_PATH]: fade },
    });
    expect(withLook(c, 'winter')).toEqual({ effects: [entry('winter', 0.4), blur] });
    expect(LOOK_AMOUNT_PATH).toBe('fx:look:amount');
  });

  it('lets a look be seen that is put where the strength was drawn down to nothing', () => {
    const off = clip({ effects: [entry('goldenHour', 0)] });
    expect(withLook(off, 'winter')).toEqual({ effects: [entry('winter')] });
    expect(withLook(off, 'goldenHour')).toEqual({ effects: [entry('goldenHour')] });
    // Where it is animated it comes and goes by itself, and 0 is one end of that.
    const animated = after(off, { keyframes: { [LOOK_AMOUNT_PATH]: fade } });
    expect(withLook(animated, 'winter')).toEqual({ effects: [entry('winter', 0)] });
  });

  it('writes nothing where the clip is that way already', () => {
    expect(withLook(clip({ effects: [entry('winter', 0.4)] }), 'winter')).toEqual({});
    expect(withLook(clip({ effects: [blur] }), null)).toEqual({});
    // One that is switched off is switched on.
    const off = clip({ effects: [entry('winter', 1, { enabled: false })] });
    expect(withLook(off, 'winter')).toEqual({ effects: [entry('winter')] });
  });

  it('is taken back with null, with the keyframes of the strength and nothing else', () => {
    const keyframes = { [LOOK_AMOUNT_PATH]: fade, opacity: fade, 'fx:B:radius': fade };
    const c = clip({ effects: [blur, entry('winter')], keyframes });
    const off = after(c, withLook(c, null));
    expect(off.effects).toEqual([blur]);
    expect(off.keyframes).toEqual({ opacity: fade, 'fx:B:radius': fade });
  });

  it('is not animated by keyframes a look before it has left behind', () => {
    // One person took the look off while another put keyframes on its strength.
    const c = clip({ keyframes: { [LOOK_AMOUNT_PATH]: fade, opacity: fade } });
    expect(withLook(c, 'winter')).toEqual({ effects: [entry('winter')], keyframes: { opacity: fade } });
  });

  it('never makes a second entry of its id, whatever stands there', () => {
    const odd = { ...blur, id: LOOK_ID };
    expect(withLook(clip({ effects: [odd] }), 'winter').effects).toEqual([entry('winter')]);
    // Of another id it is no look of the clip, but an entry of a type nobody knows, to be removed as such.
    const stray = entry('winter', 1, { id: 'X' });
    expect(lookOf(clip({ effects: [stray] }))).toBeUndefined();
    expect(effectsOf(clip({ effects: [stray] }))).toEqual([stray]);
  });

  it('is never stronger than whole or weaker than nothing, whatever a file says', () => {
    const strength = (amount: unknown): number => lookStrength(entry('winter', amount as number));
    expect([0.4, 0, 1, 7, -2, NaN, Infinity, '1', null, undefined].map(strength)).toEqual([
      0.4, 0, 1, 1, 0, 1, 1, 1, 1, 1,
    ]);
  });
});

describe('giving a clip the look of another', () => {
  const from = clip({
    effects: [blur, entry('winter', 0.4)],
    keyframes: { [LOOK_AMOUNT_PATH]: fade },
  });

  it('gives it as strong as it is there, without the keyframes of either', () => {
    expect(withLookOf(clip(), from)).toEqual({ effects: [entry('winter', 0.4)] });
    const c = clip({
      effects: [entry('goldenHour', 1, { enabled: false }), { ...blur, id: 'C' }],
      keyframes: { [LOOK_AMOUNT_PATH]: fade, opacity: fade },
    });
    expect(withLookOf(c, from)).toEqual({
      effects: [entry('winter', 0.4), { ...blur, id: 'C' }],
      keyframes: { opacity: fade },
    });
  });

  it('writes nothing where the clip has it already, and only the keyframes away where it has these', () => {
    expect(withLookOf(clip({ effects: [entry('winter', 0.4)] }), from)).toEqual({});
    expect(withLookOf(from, from)).toEqual({ keyframes: {} });
  });

  it('takes the look off where the other has none, and is seen where the other is at nothing', () => {
    expect(withLookOf(clip({ effects: [entry('winter')] }), clip()).effects).toEqual([]);
    expect(withLookOf(clip(), clip())).toEqual({});
    const faded = clip({ effects: [entry('winter', 0)], keyframes: { [LOOK_AMOUNT_PATH]: fade } });
    expect(withLookOf(clip(), faded)).toEqual({ effects: [entry('winter')] });
  });
});

describe('a look in the document', () => {
  it('is one look, whole, when two people put one on the same clip at the same moment', () => {
    for (const [one, other] of [
      [20, 30],
      [30, 20],
    ]) {
      const root = withClip({ effects: [blur] }, 'video');
      const a = fork(root, one);
      const b = fork(root, other);
      change(a, withLook(clipOf(a), 'winter'));
      change(b, withLook(clipOf(b), 'goldenHour'));
      sync(a, b);
      expect(clipOf(a)).toEqual(clipOf(b));
      expect(clipOf(a).effects).toEqual([blur, entry(one > other ? 'winter' : 'goldenHour')]);
    }
  });

  it('keeps the strength one person sets beside the look another chooses', () => {
    const root = withClip({ effects: [entry('winter')] }, 'video');
    const a = fork(root, 20);
    const b = fork(root, 30);
    change(a, withLook(clipOf(a), 'goldenHour'));
    change(b, { effects: [entry('winter', 0.4)] });
    sync(a, b);
    expect(clipOf(a).effects).toEqual([entry('goldenHour', 0.4)]);
    expect(clipOf(b)).toEqual(clipOf(a));
    expect(ownKeys(a)).toContain('fx.look.params.look');
  });

  it('is undone and made again in one step, and stands in a file as it stood in the project', () => {
    const s = withClip({ effects: [blur], keyframes: { opacity: fade } }, 'video');
    const before = clipOf(s);
    change(s, withLook(clipOf(s), 'silver'));
    const on = clipOf(s);
    s.undo();
    expect(clipOf(s)).toEqual(before);
    s.redo();
    expect(clipOf(s)).toEqual(on);
    const root = s.root();
    expect([layoutOfProject(root), fileSchema(root)]).toEqual([4, 4]);
    expect(parseProjectFile(serializeProject(root))).toEqual(root);
  });

  it('is kept when this build does not know it, for one that does', () => {
    const s = withClip({ effects: [entry('fromTheFuture', 0.7)] }, 'video');
    expect(clipOf(s).effects).toEqual([entry('fromTheFuture', 0.7)]);
    expect(getLook('fromTheFuture')).toBeUndefined();
    expect(getLook(undefined)).toBeUndefined();
  });
});

describe('what a title keeps about its place', () => {
  const place = [1920, 1080, 0.09, 0, 0.1, 0.05, 0, 0.12];

  it('is in the document, each under a key of its own', () => {
    const s = withClip({ text: DEFAULT_TEXT });
    change(s, { text: { ...clipOf(s).text!, grow: 'up', fitted: place } });
    expect(ownKeys(s)).toEqual(['text.fitted', 'text.grow']);
    expect(fork(s, 9).get()).toEqual(s.get());
    expect(clipOf(s).text).toEqual({ ...DEFAULT_TEXT, grow: 'up', fitted: place });
    expect(parseProjectFile(serializeProject(s.root()))).toEqual(s.root());
  });

  it('is nothing where a file says something else, as in every title from before', () => {
    const read = (text: object): unknown => {
      const s = withClip({ text: DEFAULT_TEXT });
      const file = JSON.parse(serializeProject(s.root()));
      file.project.clips.c.text = { ...file.project.clips.c.text, ...text };
      const { grow, fitted } = parseProjectFile(JSON.stringify(file))!.clips.c.text!;
      return { grow, fitted };
    };
    const plain = { grow: 'middle', fitted: null };
    expect(read({ grow: undefined, fitted: undefined })).toEqual(plain);
    expect(read({ grow: 'down', fitted: place.slice(1) })).toEqual(plain);
    expect(read({ grow: 7, fitted: [...place.slice(1), 'x'] })).toEqual(plain);
    expect(read({ grow: 'up', fitted: place })).toEqual({ grow: 'up', fitted: place });
  });
});
