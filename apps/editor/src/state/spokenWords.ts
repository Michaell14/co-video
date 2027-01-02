/**
 * Captions whose words light up, stand in a box or come one by one as they are spoken: what the screens
 * call for them. When each word is said is worked out in `spoken.ts` of packages/core.
 */
import {
  clipsOnTrack,
  isSpoken,
  joinCaptions,
  hexToRgb,
  splitCaption,
  timedWords,
  wordsOf,
  type CaptionResult,
  type CaptionWhy,
  type Clip,
  type Edit,
  type ID,
  type Project,
  type SpokenStyle,
  type TextProps,
} from '@tandem/core';
import { isCaptionTrack } from './edits';
import {
  isLocked,
  LOCKED,
  lockedStay,
  made,
  mayNot,
  not,
  sentences,
  some,
  textsSaid,
  TOOK_NOTHING,
  type Worked,
  type WorkHost,
} from './works';

/** What the four ways are called, in the order they stand in. */
export const SPOKEN_NAMES: Record<SpokenStyle, string> = {
  together: 'Together',
  light: 'Light up',
  box: 'Boxed',
  one: 'One by one',
};

/**
 * The captions a change of the clip `id` is for while the switch "All captions" is on: every one on
 * its track, if that is a track of captions, and else that title alone.
 */
export function captionsWith(p: Project, id: ID): ID[] {
  const clip = p.clips[id] as Clip | undefined;
  if (!clip?.text) return [];
  if (!isCaptionTrack(p.tracks[clip.trackId])) return [id];
  return clipsOnTrack(p, clip.trackId)
    .filter((c) => c.text)
    .map((c) => c.id);
}

/** What the titles among `ids` have in common. A thing they differ in is null. */
export interface SharedWords {
  style: SpokenStyle | null;
  color: string | null;
  /** Whether it is known of every one of them when each word is said. */
  timed: boolean;
}

export function sharedWords(p: Project, ids: readonly ID[]): SharedWords {
  const all = texts(p, ids).map((c) => c.text as TextProps);
  const same = <T>(of: (t: TextProps) => T): T | null => {
    const set = new Set(all.map(of));
    return set.size === 1 ? [...set][0] : null;
  };
  return {
    style: same((t) => t.spoken.style),
    color: same((t) => t.spoken.color),
    timed: all.length > 0 && all.every(isTimed),
  };
}

const texts = (p: Project, ids: readonly ID[]): Clip[] =>
  [...new Set(ids)].map((id) => p.clips[id]).filter((c) => !!c?.text);

const isTimed = (t: TextProps): boolean => !!t.words?.length;

const LETTERS = ['#ffd60a', '#38bdf8'];
const BOXES = ['#6d28d9', '#ffd60a'];

/** How bright a colour is, 0…1. */
export const brightness = (color: string): number => {
  const [r, g, b] = hexToRgb(color);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** How far two colours are apart. */
const apart = (a: string, b: string): number => {
  const [x, y] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};

/**
 * The colour a title gets for its word while nobody has chosen one: yellow letters, or a dark box under
 * light letters and a bright one under dark letters, because in a box the letters keep their colour.
 */
export function wordColor(style: SpokenStyle, letters: string): string {
  if (style === 'box') return brightness(letters) > 0.35 ? BOXES[0] : BOXES[1];
  return apart(LETTERS[0], letters) > 0.35 ? LETTERS[0] : LETTERS[1];
}

/** The colour the letters of a title begin with. */
export const lettersOf = (t: TextProps): string =>
  (t.gradient.enabled ? t.gradient.from : t.color).slice(0, 7);

/** What a sample of a title stands on: its own box, if that says what it is, or something it can be read on. */
export function groundOf(t: TextProps): string {
  const letters = brightness(lettersOf(t));
  const reads = (ground: string): boolean => Math.abs(brightness(ground) - letters) > 0.3;
  if (t.bg.enabled && t.bg.opacity > 0.4 && reads(t.bg.color)) return t.bg.color;
  return letters > 0.35 ? '#0b0d12' : '#e8eaee';
}

const isProposed = (color: string): boolean => [...LETTERS, ...BOXES].includes(color.toLowerCase());

/** Show the words of the titles among `ids` in the way `style`, in the colour `color`, or both. */
export function showWordsIn(
  s: WorkHost,
  ids: readonly ID[],
  change: { style?: SpokenStyle; color?: string },
): Worked {
  const no = mayNot(s);
  if (no) return not(no);
  const p = s.store.get();
  const all = texts(p, ids);
  if (!all.length) return not('Choose a title or a caption first.');
  const free = all.filter((c) => !isLocked(p, c));
  if (!free.length) return not(LOCKED);
  const edits = free.flatMap((c): Edit[] => {
    const text = c.text as TextProps;
    const style = change.style ?? text.spoken.style;
    const chosen = change.color ?? (isProposed(text.spoken.color) ? null : text.spoken.color);
    const color = chosen ?? wordColor(style, text.color);
    if (style === text.spoken.style && (color === text.spoken.color || change.color === undefined)) return [];
    // A title that is shown whole has no colour of its own to keep: it goes back to how it was.
    return [{ op: 'updateClip', id: c.id, patch: { text: { ...text, spoken: { style, color } } } }];
  });
  if (!edits.length) return not('');
  if (!made(s, edits)) return not(TOOK_NOTHING);
  const guessed = free.filter((c) => !isTimed(c.text as TextProps)).length;
  const { style } = change;
  return {
    done: true,
    ids: edits.map((e) => (e as { id: ID }).id),
    said: sentences(
      style ? shown(style, counted(p, free)) : `The colour of the word is changed in ${counted(p, free)}.`,
      !!style &&
        style !== 'together' &&
        guessed > 0 &&
        (guessed === free.length
          ? 'The words are timed by their length, not by the voice.'
          : `In ${guessed} of them the words are timed by their length, not by the voice.`),
      lockedStay(all.length - free.length),
    ),
  };
}

/** What they are is what their tracks say. */
const counted = (p: Project, clips: readonly Clip[]): string => {
  const captions = clips.filter((c) => isCaptionTrack(p.tracks[c.trackId])).length;
  return textsSaid({ captions, titles: clips.length - captions });
};

function shown(style: SpokenStyle, where: string): string {
  if (style === 'together') return `The words are shown all together in ${where}.`;
  if (style === 'light') return `Each word lights up as it is said, in ${where}.`;
  if (style === 'box') return `Each word gets a box as it is said, in ${where}.`;
  return `The words come one by one as they are said, in ${where}.`;
}

/**
 * Write down when each word of a title is said, in frames from its start: from tapping along or from
 * whatever has listened to the voice. `at` has one frame for every word of `wordsOf`. With null the
 * times go, and the words are timed by their length again.
 */
export function timeWordsIn(s: WorkHost, id: ID, at: readonly number[] | null): Worked {
  const no = mayNot(s);
  if (no) return not(no);
  const p = s.store.get();
  const clip = p.clips[id] as Clip | undefined;
  if (!clip?.text) return not('Choose a title or a caption first.');
  if (isLocked(p, clip)) return not(LOCKED);
  const words = at && timedWords(clip.text.content, at);
  if (at && !words) {
    const n = wordsOf(clip.text.content).length;
    const what = isCaptionTrack(p.tracks[clip.trackId]) ? 'caption' : 'title';
    return not(`These are times for ${some(at.length, 'word', 'words')}, and the ${what} has ${n}.`);
  }
  if (!made(s, [{ op: 'updateClip', id, patch: { text: { ...clip.text, words } } }]))
    return not(TOOK_NOTHING);
  return {
    done: true,
    ids: [id],
    said: words ? 'Every word has its time.' : 'The words are timed by their length again.',
  };
}

/** What came of Enter or Backspace in a list of captions, and where the cursor goes on. */
export interface CaptionTyped extends Worked {
  id: ID;
  at: number;
}

const WHY: Record<CaptionWhy, string> = {
  locked: LOCKED,
  'no text': 'Choose a title or a caption first.',
  'nothing to split': 'Put the cursor between two words to make two captions.',
  'nothing before it': 'There is no caption before this one.',
};

/** Enter at the character `at` of a caption: two of it, split where the word behind the cursor is said. */
export const splitCaptionIn = (s: WorkHost, id: ID, at: number): CaptionTyped =>
  typed(s, id, at, (p) => splitCaption(p, id, at));

/** Backspace at the start of a caption: it goes on in the one before it. */
export const joinCaptionsIn = (s: WorkHost, id: ID): CaptionTyped =>
  typed(s, id, 0, (p) => joinCaptions(p, id));

/** The list shows what was done by itself, so nothing is said of it. */
function typed(s: WorkHost, id: ID, at: number, plan: (p: Project) => CaptionResult): CaptionTyped {
  const no = mayNot(s);
  if (no) return { ...not(no), id, at };
  const r = plan(s.store.get());
  if (r.why) return { ...not(WHY[r.why]), id, at };
  if (!made(s, r.edits)) return { ...not(TOOK_NOTHING), id, at };
  return { done: true, said: '', ids: [r.id], id: r.id, at: r.at };
}

/** Whether the words of a title are shown as they are spoken. */
export const lightsUp = (clip: Clip | undefined): boolean => !!clip?.text && isSpoken(clip.text);
