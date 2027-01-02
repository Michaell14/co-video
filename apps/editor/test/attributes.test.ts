import { beforeAll, describe, expect, it } from 'vitest';
import {
  applyEdits,
  DEFAULT_GRADE,
  DEFAULT_TEXT,
  emptyProject,
  LOOK_AMOUNT_PATH,
  lookOf,
  lookStrength,
  makeClip,
  makeEffect,
  makeTrack,
  withLook,
  type Clip,
  type Mask,
  type Project,
  type TextProps,
} from '@tandem/core';
import {
  attributePatch,
  copiedAttributes,
  partsFor,
  partsInWords,
  pastedNotice,
} from '../src/state/attributes';
import { ATTRIBUTE_PARTS, type AttributePart } from '../src/state/ui';
import { fakeType } from '../../../packages/engine/test/fake-type';

const v1 = makeTrack('video', 0);
const a1 = makeTrack('audio', 0);
const p: Project = applyEdits(emptyProject(), [
  { op: 'addTrack', track: v1 },
  { op: 'addTrack', track: a1 },
]);
const at60 = applyEdits(p, [{ op: 'settings', patch: { fpsNum: 60, fpsDen: 1 } }]);
const mask: Mask = {
  type: 'ellipse',
  x: 0.5,
  y: 0.5,
  w: 0.4,
  h: 0.4,
  radius: 0,
  feather: 0.1,
  rotation: 0,
  invert: false,
};
const key = (...values: [t: number, v: number][]) => values.map(([t, v]) => ({ t, v, e: 'linear' as const }));

const picture = (init: Partial<Clip> = {}): Clip => makeClip('video', v1.id, { assetId: 'film', ...init });
const sound = (init: Partial<Clip> = {}): Clip => makeClip('audio', a1.id, { assetId: 'film', ...init });

/** A picture that zooms, with one of each thing there is to copy, and the sound with it. */
function copied() {
  const grain = makeEffect('filmGrain');
  const from = picture({
    scaleX: 1.3,
    scaleY: 1.3,
    x: 0.1,
    cropL: 0.2,
    flipH: true,
    fit: 'cover',
    anchorX: 0.25,
    mask,
    effects: [grain],
    grade: { ...DEFAULT_GRADE, exposure: 0.5 },
  });
  const heard = sound({ volume: -6, pan: 0.25, fadeIn: 15, fadeOut: 30 });
  return { from, heard, grain, both: copiedAttributes([heard, from], 30)! };
}

const patchOf = (to: Clip, a = copied().both, parts: readonly AttributePart[] = ATTRIBUTE_PARTS, on = p) =>
  attributePatch(on, to, a, parts)?.patch;

describe('copied attributes', () => {
  it('takes the look of the first picture clip and the sound of the first audio clip', () => {
    const c = copied();
    expect(c.both.look).toMatchObject({
      grade: { exposure: 0.5 },
      transform: { scaleX: 1.3, cropL: 0.2, flipH: true, anchorX: 0.25 },
      fit: 'cover',
      mask,
    });
    expect(c.both.sound).toEqual({
      volume: -6,
      pan: 0.25,
      fadeIn: 15,
      fadeOut: 30,
      clearVoice: 0,
      keyframes: {},
    });
    expect(copiedAttributes([c.from], 30)).toMatchObject({ fps: 30, sound: null });
    expect(copiedAttributes([c.heard], 30)).toMatchObject({ look: null });
    expect(copiedAttributes([], 30)).toBeNull();
  });

  it('pastes the grade alone and leaves a punch-in, a crop and the effects as they are', () => {
    const c = copied();
    const target = picture({ scaleX: 0.4, scaleY: 0.4, x: 0.3, cropL: 0.1 });
    expect(patchOf(target, c.both, ['grade'])).toEqual({ grade: { ...DEFAULT_GRADE, exposure: 0.5 } });
    const effects = patchOf(target, c.both, ['effects'])!;
    expect(Object.keys(effects)).toEqual(['effects']);
    expect(effects.effects![0]).toMatchObject({ type: 'filmGrain' });
    expect(effects.effects![0].id).not.toBe(c.grain.id);
    const transform = patchOf(target, c.both, ['transform'])!;
    expect(transform).toMatchObject({ scaleX: 1.3, x: 0.1, cropL: 0.2 });
    for (const other of ['grade', 'effects', 'mask'] as const) expect(transform[other]).toBeUndefined();
    const all = patchOf(target, c.both)!;
    expect(all).toMatchObject({ grade: { exposure: 0.5 }, scaleX: 1.3, cropL: 0.2 });
    expect(all.effects).toHaveLength(1);
    expect(all.volume).toBeUndefined();
  });

  it('leaves hidden what is hidden in a clip, on its way, and does not hide it twice', () => {
    const area = makeEffect('hideArea');
    const way = { [`fx:${area.id}:x`]: key([0, 0.2], [40, 0.7]) };
    const to = picture({ effects: [area, makeEffect('sepia')], keyframes: way });
    const { both, grain } = copied();
    const pasted = { ...to, ...patchOf(to, both, ['effects', 'keyframes']) };
    expect(pasted.effects.map((e) => e.type)).toEqual(['hideArea', grain.type]);
    expect(pasted.effects[0]).toEqual(area);
    expect(pasted.keyframes).toEqual(way);
    // One that is copied comes along, and only once however often it is pasted.
    const from = copiedAttributes([to], 30)!;
    const other = picture({ effects: [{ ...area, id: 'own', params: { ...area.params, x: 0.1 } }] });
    let now = other;
    for (let i = 0; i < 3; i++) now = { ...now, ...patchOf(now, from, ['effects', 'keyframes']) };
    expect(now.effects.map((e) => e.type)).toEqual(['hideArea', 'hideArea', 'sepia']);
    expect(Object.values(now.keyframes)).toEqual(Object.values(way));
  });

  it('pastes a look as the one look of the clip, and takes it off where the copied clip has none', () => {
    const plain = picture({ effects: [makeEffect('filmGrain')] });
    const golden = { ...plain, ...withLook(plain, 'goldenHour') };
    const target = { ...plain, ...withLook(plain, 'winter') };
    const { effects } = patchOf(target, copiedAttributes([golden], 30)!, ['look', 'effects'])!;
    const pasted = { ...target, effects: effects! };
    expect(lookOf(pasted)).toEqual(lookOf(golden));
    expect(effects!.filter((e) => e.type === 'look')).toHaveLength(1);
    // The others are effects of their own on the clip they are pasted on.
    expect(effects![0].id).not.toBe(plain.effects[0].id);
    const none = patchOf(pasted, copiedAttributes([plain], 30)!, ['look', 'effects'])!;
    expect(lookOf({ ...pasted, effects: none.effects! })).toBeUndefined();
  });

  it('pastes a look and the effects each by itself, with the keyframes of its own', () => {
    const plain = picture({ effects: [makeEffect('filmGrain')] });
    const strength = key([0, 0.2], [30, 1]);
    const golden: Clip = {
      ...plain,
      ...withLook(plain, 'goldenHour'),
      keyframes: { [LOOK_AMOUNT_PATH]: strength, [`fx:${plain.effects[0].id}:amount`]: strength },
    };
    const blurred = picture({ effects: [makeEffect('gaussianBlur')] });
    const target = { ...blurred, ...withLook(blurred, 'winter') };
    const from = copiedAttributes([golden], 30)!;
    const types = (c: Partial<Clip>) => c.effects!.map((e) => (e.type === 'look' ? e.params.look : e.type));

    const look = attributePatch(p, target, from, ['look', 'keyframes'])!;
    expect(look.parts).toEqual(['look', 'keyframes']);
    expect(types(look.patch)).toEqual(['gaussianBlur', 'goldenHour']);
    expect(look.patch.effects![0]).toBe(target.effects[0]);
    expect(look.patch.keyframes).toEqual({ [LOOK_AMOUNT_PATH]: strength });
    // Without the keyframes it is as strong as it is at the start.
    const still = attributePatch(p, target, from, ['look'])!;
    expect(lookStrength(lookOf({ ...target, ...still.patch })!)).toBe(0.2);

    const effects = attributePatch(p, target, from, ['effects', 'keyframes'])!;
    expect(effects.parts).toEqual(['effects', 'keyframes']);
    expect(types(effects.patch)).toEqual(['filmGrain', 'winter']);
    expect(Object.keys(effects.patch.keyframes!)).toEqual([`fx:${effects.patch.effects![0].id}:amount`]);
    // What the clip has of its own of the part that is not pasted goes on moving, and only that.
    const moving = { ...target, keyframes: { [LOOK_AMOUNT_PATH]: key([0, 0.6]) } };
    expect(attributePatch(p, moving, from, ['effects'])!.patch.keyframes).toBeUndefined();
    const stopped = attributePatch(p, moving, from, ['look'])!;
    expect(stopped.patch.keyframes).toEqual({});
    expect(stopped.stilled).toBe(true);
    const alike = { ...moving, effects: stopped.patch.effects! };
    expect(attributePatch(p, alike, from, ['look'])!.parts).toEqual(['look']);
    // Nothing is said to be pasted where both have the same look.
    expect(attributePatch(p, { ...target, ...look.patch }, from, ['look', 'keyframes'])!.parts).toEqual([]);
  });

  it('takes flip, fit, anchor and mask along, and a clip that had a mask loses it to one without', () => {
    expect(patchOf(picture())).toMatchObject({
      flipH: true,
      flipV: false,
      fit: 'cover',
      anchorX: 0.25,
      mask,
    });
    expect(patchOf(picture(), copied().both, ['mask'])).toEqual({ mask });
    const plain = copiedAttributes([picture()], 30)!;
    expect(attributePatch(p, picture({ mask }), plain, ['mask'])).toMatchObject({
      patch: { mask: null },
      parts: ['mask'],
    });
  });

  it('leaves the fit of a file alone when a title was copied, and gives a title none', () => {
    const title = makeClip('text', v1.id, { x: 0.2 });
    expect(patchOf(picture({ fit: 'cover' }), copiedAttributes([title], 30)!)).not.toHaveProperty('fit');
    const onto = patchOf(title)!;
    expect(onto).toMatchObject({ x: 0.1 });
    expect(onto).not.toHaveProperty('fit');
  });

  it('pastes Clear voice from one file onto another, and none onto or from a compound clip', () => {
    const clear = copiedAttributes([sound({ clearVoice: 50 })], 30)!;
    expect(patchOf(sound(), clear)).toMatchObject({ clearVoice: 50 });
    expect(attributePatch(p, sound({ clearVoice: 50 }), clear, ['sound'])!.parts).toEqual([]);
    expect(attributePatch(p, sound(), clear, ['sound'])!.parts).toEqual(['sound']);
    const compound = sound({ assetId: null, seqId: 'inside' });
    expect(patchOf(compound, clear)).not.toHaveProperty('clearVoice');
    expect(patchOf(sound({ clearVoice: 50 }), copiedAttributes([compound], 30)!)).not.toHaveProperty(
      'clearVoice',
    );
  });

  it('pastes level, pan and fades onto sound, in the frames of the project pasted into', () => {
    const target = sound({ duration: 40 });
    expect(patchOf(target)).toEqual({ volume: -6, pan: 0.25, fadeIn: 15, fadeOut: 30, clearVoice: 0 });
    // Half a second and a second of fade, in a clip that is only 40 frames long.
    expect(patchOf(target, copied().both, ['sound'], at60)).toMatchObject({ fadeIn: 30, fadeOut: 40 });
  });

  it('has nothing for a clip of the other kind', () => {
    const c = copied();
    expect(patchOf(sound(), c.both, ['grade'])).toBeUndefined();
    expect(patchOf(picture(), c.both, ['sound'])).toBeUndefined();
    expect(patchOf(picture(), copiedAttributes([c.heard], 30)!)).toBeUndefined();
    expect(patchOf(sound(), copiedAttributes([c.from], 30)!)).toBeUndefined();
    // Keyframes are those of the parts that are pasted with them: alone they are nothing.
    expect(patchOf(picture(), c.both, ['keyframes'])).toBeUndefined();
  });

  it('drops a LUT that is not in the project pasted into', () => {
    const c = copied();
    const withLut = { ...c.both, look: { ...c.both.look!, grade: { ...DEFAULT_GRADE, lutId: 'lut-x' } } };
    expect(patchOf(picture(), withLut, ['grade'])!.grade).toMatchObject({ lutId: null });
  });
});

describe('the keyframes of pasted attributes', () => {
  /** A zoom, grain that fades in, and a level that dips. */
  function moving() {
    const grain = makeEffect('filmGrain');
    const from = picture({
      scaleX: 1,
      effects: [grain],
      keyframes: { scaleX: key([0, 1.2], [60, 2]), [`fx:${grain.id}:amount`]: key([10, 0.3], [20, 1]) },
    });
    const heard = sound({ volume: 0, keyframes: { volume: key([0, -3], [30, -20]) } });
    return copiedAttributes([from, heard], 30)!;
  }

  it('come along, those of an effect under the id its copy has here', () => {
    const patch = patchOf(picture(), moving())!;
    const [effect] = patch.effects!;
    expect(patch.keyframes).toEqual({
      scaleX: key([0, 1.2], [60, 2]),
      [`fx:${effect.id}:amount`]: key([10, 0.3], [20, 1]),
    });
    expect(patchOf(sound(), moving())!.keyframes).toEqual({ volume: key([0, -3], [30, -20]) });
    // Each with the part it belongs to.
    expect(Object.keys(patchOf(picture(), moving(), ['transform', 'keyframes'])!.keyframes!)).toEqual([
      'scaleX',
    ]);
  });

  it('come along on the strength of a look, whose name is the same on every clip', () => {
    const amount = key([0, 0], [30, 0.8]);
    const plain = picture();
    const golden = {
      ...plain,
      ...withLook(plain, 'goldenHour'),
      keyframes: { [LOOK_AMOUNT_PATH]: amount },
    };
    const patch = patchOf(picture(), copiedAttributes([golden], 30)!)!;
    expect(patch.effects).toEqual(golden.effects);
    expect(patch.keyframes).toEqual({ [LOOK_AMOUNT_PATH]: amount });
  });

  it('are at the same time from the start of the clip at another frame rate', () => {
    expect(patchOf(picture(), moving(), ATTRIBUTE_PARTS, at60)!.keyframes!.scaleX).toEqual(
      key([0, 1.2], [120, 2]),
    );
  });

  it('left out, a property that moves is pasted as it is at the start', () => {
    const patch = patchOf(picture(), moving(), ['transform', 'effects'])!;
    expect(patch).toMatchObject({ scaleX: 1.2 });
    expect(patch.keyframes).toBeUndefined();
    expect(patch.effects![0].params.amount).toBe(0.3);
  });

  it('replace those the clip has on a pasted property, and no others', () => {
    const one = key([0, 1]);
    const target = picture({
      effects: [{ ...makeEffect('filmGrain'), id: 'old' }],
      keyframes: { scaleX: one, opacity: one, 'fx:old:amount': one, volume: one },
    });
    expect(patchOf(target, copied().both, ['grade'])!.keyframes).toBeUndefined();
    expect(patchOf(target, copied().both, ['transform'])!.keyframes).toEqual({
      'fx:old:amount': one,
      volume: one,
    });
    expect(patchOf(target, copied().both, ['effects'])!.keyframes).toEqual({
      scaleX: one,
      opacity: one,
      volume: one,
    });
    expect(patchOf(target, moving(), ['transform', 'keyframes'])!.keyframes).toEqual({
      'fx:old:amount': one,
      volume: one,
      scaleX: key([0, 1.2], [60, 2]),
    });
    expect(patchOf(sound({ keyframes: { volume: one } }), copied().both, ['sound'])!.keyframes).toEqual({});
  });
});

describe('what is said of pasted attributes', () => {
  const said = (targets: Clip[], a = copied().both, parts: readonly AttributePart[] = ATTRIBUTE_PARTS) =>
    pastedNotice(targets.map((c) => attributePatch(p, c, a, parts)!));

  it('names the parts that have changed something, and how many clips took them', () => {
    expect(said([picture()], copied().both, ['grade'])).toBe('Grade pasted onto 1 clip');
    expect(said([picture(), picture(), sound()])).toBe(
      'Grade, effects, transform, mask and sound pasted onto 3 clips',
    );
    const zoom = copiedAttributes([picture({ keyframes: { scaleX: key([0, 1], [30, 2]) } })], 30)!;
    expect(said([picture()], zoom)).toBe('Keyframes pasted onto 1 clip');
  });

  it('names nothing on a clip that is like the one copied already', () => {
    const c = copied();
    const same = { ...c.from, effects: [{ ...c.grain, id: 'other' }] };
    expect(attributePatch(p, same, c.both, ATTRIBUTE_PARTS)!.parts).toEqual([]);
  });

  it('says when keyframes of a clip have gone, and not when others are in their place', () => {
    const one = key([0, 1]);
    const zooms = picture({ keyframes: { scaleX: one } });
    expect(said([zooms], copied().both, ['transform'])).toBe(
      'Transform pasted onto 1 clip. Keyframes that it had there are gone.',
    );
    // Also when the value under them is the one that is pasted: the clip does not move any more.
    const still = copiedAttributes([picture()], 30)!;
    expect(said([zooms, zooms], still)).toBe(
      'Transform pasted onto 2 clips. Keyframes that they had there are gone.',
    );
    const moves = copiedAttributes([picture({ keyframes: { scaleX: key([0, 1], [30, 2]) } })], 30)!;
    expect(attributePatch(p, zooms, moves, ATTRIBUTE_PARTS)!.stilled).toBe(false);
  });

  it('offers the parts that the copy holds for the kinds of clip that are selected', () => {
    const c = copied();
    const zoom = copiedAttributes([picture({ keyframes: { scaleX: key([0, 1], [30, 2]) } })], 30)!;
    const seen = ['grade', 'look', 'effects', 'transform', 'mask'];
    expect(partsFor(c.both, ['video'])).toEqual(seen);
    expect(partsFor(c.both, ['audio'])).toEqual(['sound']);
    expect(partsFor(c.both, ['audio', 'video'])).toEqual([...seen, 'sound']);
    expect(partsFor(zoom, ['video'])).toEqual([...seen, 'keyframes']);
    expect(partsFor(zoom, ['audio'])).toEqual([]);
    // What a title looks like comes from a title, and goes onto one.
    expect(partsFor(c.both, ['text'])).toEqual(seen);
    const words = copiedAttributes([title('One')], 30)!;
    expect(partsFor(words, ['video'])).toEqual(seen);
    expect(partsFor(words, ['video', 'text'])).toEqual([
      'grade',
      'look',
      'effects',
      'text',
      'transform',
      'mask',
    ]);
    expect(partsInWords(['mask', 'grade'])).toBe('Grade and mask');
    expect(partsInWords(['text', 'transform'])).toBe('Text style and transform');
  });
});

/** A title with words of its own and the letters given. */
const title = (content: string, text: Partial<TextProps> = {}, init: Partial<Clip> = {}): Clip =>
  makeClip('text', v1.id, { duration: 90, ...init, text: { ...DEFAULT_TEXT, content, ...text } });

describe('the style of a title', () => {
  beforeAll(fakeType);
  const yellow = title('Copied', {
    font: 'Anton',
    size: 0.2,
    color: '#ffee00',
    bg: { ...DEFAULT_TEXT.bg, enabled: true },
    spoken: { style: 'box', color: '#6d28d9' },
    words: [[4, 'Copied']],
    fitted: [1, 0.2, 0],
  });

  it('goes onto another one without its words, their times and what another frame made of it', () => {
    const fitted = [2, 0.1, 0.3];
    const to = title('Mine', { words: [[9, 'Mine']], fitted }, { x: 0.3, y: 0.4, opacity: 0.5 });
    const patch = patchOf(to, copiedAttributes([yellow], 30)!, ['text'])!;
    expect(patch).toEqual({
      text: { ...yellow.text, content: 'Mine', words: [[9, 'Mine']], fitted },
    });
  });

  it('is nothing for a picture, and a picture has none for a title', () => {
    const from = copiedAttributes([yellow], 30)!;
    expect(attributePatch(p, picture(), from, ['text'])).toBeNull();
    expect(attributePatch(p, title('Mine'), copied().both, ['text'])).toBeNull();
  });

  it('leaves a title where it is seen when it grows the other way from then on', () => {
    const up = copiedAttributes([title('Copied', { grow: 'up', size: 0.2, lineHeight: 2 })], 30)!;
    const to = title(
      'Mine',
      {},
      { y: 0.1, keyframes: { y: key([0, 0.1], [30, 0.3]), x: key([0, 0], [30, 1]) } },
    );
    const { patch, parts } = attributePatch(p, to, up, ['text', 'keyframes'])!;
    const by = patch.y! - 0.1;
    expect(Math.abs(by)).toBeGreaterThan(0.01);
    expect(patch.keyframes!.y.map((k) => k.v)).toEqual([0.1 + by, 0.3 + by].map((v) => expect.closeTo(v, 6)));
    expect(patch.keyframes!.x).toEqual(to.keyframes.x);
    // It is no transform that was pasted, though its place has another number.
    expect(parts).toEqual(['text']);
    // With the place of the copy it goes where the copy is.
    const both = patchOf(to, up, ['text', 'transform'])!;
    expect(both.y).toBe(0);
    expect(both.text!.grow).toBe('up');
  });

  it('moves the keyframes of its place with it, also where others are pasted beside them', () => {
    const blur = makeEffect('gaussianBlur');
    const from = title(
      'Copied',
      { grow: 'up', size: 0.2, lineHeight: 2 },
      { effects: [blur], keyframes: { [`fx:${blur.id}:amount`]: key([0, 0], [30, 1]) } },
    );
    const to = title('Mine', {}, { y: 0.1, keyframes: { y: key([0, 0.1], [30, 0.3]) } });
    const patch = patchOf(to, copiedAttributes([from], 30)!, ['text', 'effects', 'keyframes'])!;
    expect(Object.keys(patch.keyframes!)).toHaveLength(2);
    expect(patch.keyframes!.y[0].v).toBeCloseTo(patch.y!, 6);
    expect(patch.y).not.toBe(0.1);
  });

  it('takes its animation along in seconds, and no longer than the title is', () => {
    const comes = title('Copied', {
      animIn: { ...DEFAULT_TEXT.animIn, duration: 30 },
      animOut: { ...DEFAULT_TEXT.animOut, duration: 90 },
    });
    const { animIn, animOut } = patchOf(
      title('Mine', {}, { duration: 100 }),
      copiedAttributes([comes], 30)!,
      ['text'],
      at60,
    )!.text!;
    expect([animIn.duration, animOut.duration]).toEqual([60, 100]);
  });
});
