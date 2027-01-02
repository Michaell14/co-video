/**
 * Copying the attributes of clips and pasting them onto others: which there are, what becomes of
 * the keyframes, and what is said about it. Pure functions of the project.
 */
import {
  deepEqual,
  doubtPath,
  evalKeyframes,
  fpsOf,
  HIDE_AREA,
  isCompound,
  isDoubtPath,
  isLook,
  isOfMask,
  LOOK_ID,
  maskKeyOf,
  newId,
  sameRate,
  scaleKeyframes,
  type Clip,
  type EffectInstance,
  type Keyframe,
  type Project,
  type TextProps,
} from '@tandem/core';
import { regrow } from '@tandem/engine';
import { listed } from '../ui/listed';
import { frameOf } from './shape';
import { ATTRIBUTE_PARTS, type AttributeClipboard, type AttributePart, type TextStyle } from './ui';

type Keyframes = Record<string, Keyframe[]>;

/** The numbers of the transform, each of which can have keyframes. */
const TRANSFORM_PATHS = [
  'x',
  'y',
  'scaleX',
  'scaleY',
  'rotation',
  'opacity',
  'cropL',
  'cropT',
  'cropR',
  'cropB',
] as const;
const SOUND_PATHS = ['volume', 'pan'] as const;

/** The look of a clip is among its effects, and pasted by itself: its paths and theirs are apart. */
const isLookPath = (path: string): boolean => path.startsWith(`fx:${LOOK_ID}:`);
const isMaskPath = (path: string): boolean => maskKeyOf(path) !== null;
/** What is known of a way that was followed goes with that way, and is no property of its own. */
const isTransformPath = (path: string): boolean =>
  oneOf(TRANSFORM_PATHS)(path) || path === doubtPath({ kind: 'clip' });
const isFxPath = (path: string): boolean => path.startsWith('fx:') && !isLookPath(path);

/** Whether the clip shows a file of its own that can be fitted into the frame in one way or another. */
const isFitted = (c: Clip): boolean => (c.type === 'video' || c.type === 'image') && !isCompound(c);

function styleOf({ content: _, words: __, fitted: ___, ...style }: TextProps): TextStyle {
  return style;
}

/**
 * The title `clip` with the style of another one, whose times are of a project with `k` times as few
 * frames in a second. A title grows on both sides of its middle or up from its lower edge: where the
 * style brings the other way of the two, the clip is moved, so that it is seen where it was.
 */
function styled(p: Project, clip: Clip, style: TextStyle, k: number): Partial<Clip> {
  const { text } = clip;
  if (!text) return {};
  const { grow, ...rest } = style;
  const coming = <T extends { duration: number }>(anim: T): T => ({
    ...anim,
    duration: Math.max(1, Math.min(clip.duration, Math.round(anim.duration * k))),
  });
  const next = { ...text, ...rest, animIn: coming(rest.animIn), animOut: coming(rest.animOut) };
  return { text: next, ...regrow({ ...clip, text: next }, grow, frameOf(p)) };
}

const pathsOf = (keyframes: Keyframes, wanted: (path: string) => boolean): Keyframes =>
  Object.fromEntries(Object.entries(keyframes).filter(([path, keys]) => keys.length > 0 && wanted(path)));

const oneOf =
  (paths: readonly string[]) =>
  (path: string): boolean =>
    paths.includes(path);

/**
 * What `Copy attributes` takes from the given clips: the look of the first picture clip among
 * them and the sound settings of the first audio clip. A sync clip selected with its sound gives
 * both, and each is pasted onto clips of its own kind.
 */
export function copiedAttributes(clips: Clip[], fps: number): AttributeClipboard | null {
  const picture = clips.find((c) => c.type !== 'audio');
  const audio = clips.find((c) => c.type === 'audio');
  if (!picture && !audio) return null;
  return {
    fps,
    look: picture
      ? {
          effects: picture.effects,
          grade: picture.grade,
          transform: {
            x: picture.x,
            y: picture.y,
            scaleX: picture.scaleX,
            scaleY: picture.scaleY,
            rotation: picture.rotation,
            opacity: picture.opacity,
            blend: picture.blend,
            cropL: picture.cropL,
            cropT: picture.cropT,
            cropR: picture.cropR,
            cropB: picture.cropB,
            flipH: picture.flipH,
            flipV: picture.flipV,
            anchorX: picture.anchorX,
            anchorY: picture.anchorY,
          },
          fit: isFitted(picture) ? picture.fit : null,
          mask: picture.mask,
          text: picture.text ? styleOf(picture.text) : null,
          keyframes: pathsOf(
            picture.keyframes,
            // Whether a way is right in this clip says nothing of another one, which shows something else.
            (path) =>
              !isDoubtPath(path) &&
              (isFxPath(path) || isLookPath(path) || isMaskPath(path) || oneOf(TRANSFORM_PATHS)(path)),
          ),
        }
      : null,
    sound: audio
      ? {
          volume: audio.volume,
          pan: audio.pan,
          fadeIn: audio.fadeIn,
          fadeOut: audio.fadeOut,
          clearVoice: isCompound(audio) ? null : audio.clearVoice,
          keyframes: pathsOf(audio.keyframes, oneOf(SOUND_PATHS)),
        }
      : null,
  };
}

/** The parts of attributes that a copy holds something for, in the order they are listed. */
function partsIn(a: AttributeClipboard): AttributePart[] {
  const moves = { ...a.look?.keyframes, ...a.sound?.keyframes };
  return ATTRIBUTE_PARTS.filter((part) => {
    if (part === 'keyframes') return Object.keys(moves).length > 0;
    if (part === 'sound') return !!a.sound;
    return part === 'text' ? !!a.look?.text : !!a.look;
  });
}

/** Those of them that go onto clips of the kinds given. */
export function partsFor(a: AttributeClipboard, kinds: readonly Clip['type'][]): AttributePart[] {
  const text = kinds.includes('text') ? a.look?.text : null;
  const seen = kinds.some((kind) => kind !== 'audio');
  return partsIn({
    ...a,
    look: seen && a.look ? { ...a.look, text: text ?? null } : null,
    sound: kinds.includes('audio') ? a.sound : null,
  });
}

export interface PastedAttributes {
  patch: Partial<Clip>;
  /** The parts by which the clip is another one now, in the order they are listed. */
  parts: AttributePart[];
  /** Keyframes of the clip have gone, with none of what was copied in their place. */
  stilled: boolean;
}

/**
 * What pasting `parts` of the copied attributes `a` changes of `clip`, or null when they hold
 * nothing for a clip of its kind.
 *
 * Keyframes come along with the property they are on, at the same time from the start of the clip,
 * also into a project of another frame rate, where fades keep their length as well. Those the clip
 * has on a pasted property are removed in any case, since they would otherwise go on deciding what
 * is seen and the paste would appear to do nothing. Pasted without its keyframes, a property that
 * moves is pasted as it is at the start. A grade that points at a LUT which is not in this project
 * loses only the LUT.
 */
export function attributePatch(
  p: Project,
  clip: Clip,
  a: AttributeClipboard,
  parts: readonly AttributePart[],
): PastedAttributes | null {
  const wants = (part: AttributePart): boolean => parts.includes(part);
  const rate = fpsOf(p.settings) / a.fps;
  const k = sameRate(rate) ? 1 : rate;
  const from = clip.type === 'audio' ? a.sound : a.look;
  if (!from) return null;

  const patch: Partial<Clip> = {};
  const moves: Keyframes = {};
  let had = clip.keyframes;
  /** Take over what moves of the source, under the names that `paths` gives it here, or hold it still. */
  const carry = (moving: Keyframes, still: (path: string, value: number) => void): void => {
    for (const [path, keys] of Object.entries(scaleKeyframes(moving, k))) {
      if (wants('keyframes')) moves[path] = keys;
      else still(path, evalKeyframes(keys, 0));
    }
  };
  const replaced: ((path: string) => boolean)[] = [];

  if (clip.type === 'audio') {
    if (!a.sound || !wants('sound')) return null;
    const frames = (n: number): number => Math.min(clip.duration, Math.round(n * k));
    const { volume, pan, fadeIn, fadeOut, clearVoice, keyframes } = a.sound;
    Object.assign(patch, { volume, pan, fadeIn: frames(fadeIn), fadeOut: frames(fadeOut) });
    if (clearVoice !== null && !isCompound(clip)) patch.clearVoice = clearVoice;
    carry(keyframes, (path, value) => Object.assign(patch, { [path]: value }));
    replaced.push(oneOf(SOUND_PATHS));
  } else if (a.look) {
    const { look } = a;
    if (wants('grade')) {
      const lut = look.grade?.lutId;
      patch.grade = look.grade && lut && !p.assets[lut] ? { ...look.grade, lutId: null } : look.grade;
    }
    if (wants('look')) {
      // It goes by the same id on every clip, so that there is never a second one.
      patch.effects = [...clip.effects.filter((e) => !isLook(e)), ...look.effects.filter(isLook)];
      carry(pathsOf(look.keyframes, isLookPath), (path, value) => {
        patch.effects = patch.effects?.map((e) =>
          isLook(e) ? { ...e, params: { ...e.params, [path.split(':')[2]]: value } } : e,
        );
      });
      replaced.push(isLookPath);
    }
    if (wants('effects')) {
      // What is hidden in the picture of this clip stays hidden: whoever pastes a blur does not mean to show it.
      const hidden = clip.effects.filter((e) => e.type === HIDE_AREA);
      const ofOne = (id: string, moving: Keyframes): Keyframes =>
        Object.fromEntries(
          Object.entries(moving).flatMap(([path, keys]) =>
            path.startsWith(`fx:${id}:`) && !isDoubtPath(path) ? [[path.split(':')[2], keys]] : [],
          ),
        );
      // Nor does it need the same area twice, which every other paste would add.
      const there = (e: EffectInstance): boolean =>
        hidden.some(
          (h) =>
            deepEqual({ ...h, id: e.id }, e) &&
            deepEqual(ofOne(h.id, clip.keyframes), ofOne(e.id, scaleKeyframes(look.keyframes, k))),
        );
      // An effect is one of its clip: the copy gets an id of its own, and its keyframes go by that.
      const copied = look.effects.filter((e) => !isLook(e) && !there(e));
      const ids = new Map(copied.map((e) => [e.id, newId(8)]));
      patch.effects = [
        ...hidden,
        ...copied.map((e) => ({ ...e, id: ids.get(e.id)! })),
        ...(patch.effects ?? clip.effects).filter(isLook),
      ];
      const moving: Keyframes = {};
      for (const [path, keys] of Object.entries(pathsOf(look.keyframes, isFxPath))) {
        const [, id, param] = path.split(':');
        if (ids.has(id)) moving[`fx:${ids.get(id)}:${param}`] = keys;
      }
      carry(moving, (path, value) => {
        const [, id, param] = path.split(':');
        patch.effects = patch.effects?.map((e) =>
          e.id === id ? { ...e, params: { ...e.params, [param]: value } } : e,
        );
      });
      replaced.push((path) => isFxPath(path) && !hidden.some((e) => path.startsWith(`fx:${e.id}:`)));
    }
    if (wants('text') && look.text && clip.text) {
      const { keyframes, ...rest } = styled(p, clip, look.text, k);
      Object.assign(patch, rest);
      // Where it stands may have its keyframes, which were moved with it.
      if (keyframes) patch.keyframes = had = keyframes;
    }
    if (wants('transform')) {
      Object.assign(patch, look.transform);
      if (look.fit && isFitted(clip)) patch.fit = look.fit;
      carry(pathsOf(look.keyframes, oneOf(TRANSFORM_PATHS)), (path, value) =>
        Object.assign(patch, { [path]: value }),
      );
      replaced.push(isTransformPath);
    }
    if (wants('mask')) {
      patch.mask = look.mask;
      carry(look.mask ? pathsOf(look.keyframes, isMaskPath) : {}, (path, value) => {
        patch.mask = patch.mask && { ...patch.mask, [maskKeyOf(path)!]: value };
      });
      replaced.push(isOfMask);
    }
  }
  if (!Object.keys(patch).length) return null;

  const gone = Object.keys(pathsOf(had, (path) => replaced.some((is) => is(path))));
  if (gone.length || Object.keys(moves).length) {
    patch.keyframes = { ...pathsOf(had, (path) => !gone.includes(path)), ...moves };
  }
  return {
    patch,
    // What moves only so that a title stays where it is seen is no pasted transform.
    parts: ATTRIBUTE_PARTS.filter((part) => wants(part) && changes(clip, patch, moves, gone, part)),
    stilled: gone
      .filter((path) => !isDoubtPath(path))
      .some((path) => (isFxPath(path) ? !Object.keys(moves).some(isFxPath) : !moves[path])),
  };
}

/** Whether a patch makes the clip another one in what `part` stands for: `gone` are the keyframes it takes away. */
function changes(
  clip: Clip,
  patch: Partial<Clip>,
  moves: Keyframes,
  gone: readonly string[],
  part: AttributePart,
): boolean {
  const others = (keys: readonly (keyof Clip)[]): boolean =>
    keys.some((key) => key in patch && !deepEqual(patch[key], clip[key]));
  const stopped = (is: (path: string) => boolean): boolean =>
    gone.some((path) => is(path) && !isDoubtPath(path) && !moves[path]);
  switch (part) {
    case 'grade':
      return others(['grade']);
    case 'look':
      return (
        stopped(isLookPath) ||
        (!!patch.effects && !deepEqual(patch.effects.filter(isLook), clip.effects.filter(isLook)))
      );
    case 'effects': {
      // Every paste gives the effects new ids. They are others when something else of them is.
      const bare = (list: Clip['effects']) =>
        list.filter((e) => !isLook(e)).map(({ type, enabled, params }) => ({ type, enabled, params }));
      return (
        !!patch.effects &&
        (!deepEqual(bare(patch.effects), bare(clip.effects)) ||
          (stopped(isFxPath) && !Object.keys(moves).some(isFxPath)))
      );
    }
    case 'text':
      return others(['text']);
    case 'transform':
      return (
        stopped(oneOf(TRANSFORM_PATHS)) ||
        others([...TRANSFORM_PATHS, 'blend', 'flipH', 'flipV', 'fit', 'anchorX', 'anchorY'])
      );
    case 'mask':
      return stopped(isMaskPath) || others(['mask']);
    case 'sound':
      return stopped(oneOf(SOUND_PATHS)) || others([...SOUND_PATHS, 'fadeIn', 'fadeOut', 'clearVoice']);
    case 'keyframes':
      return Object.entries(moves).some(([path, keys]) => !deepEqual(keys, clip.keyframes[path]));
  }
}

/** Some parts in words, such as "Grade, transform and keyframes". */
export function partsInWords(parts: readonly AttributePart[]): string {
  const named = (part: AttributePart): string => (part === 'text' ? 'text style' : part);
  const list = listed(ATTRIBUTE_PARTS.filter((part) => parts.includes(part)).map(named));
  return list.charAt(0).toUpperCase() + list.slice(1);
}

/** The sentence that says what was pasted onto how many clips, and what of theirs went by that. */
export function pastedNotice(pasted: readonly PastedAttributes[]): string {
  const clips = `${pasted.length} clip${pasted.length === 1 ? '' : 's'}`;
  const still = pasted.filter(({ stilled }) => stilled).length;
  const said = `${partsInWords(pasted.flatMap(({ parts }) => parts))} pasted onto ${clips}`;
  return still ? `${said}. Keyframes that ${pasted.length === 1 ? 'it' : 'they'} had there are gone.` : said;
}
