/**
 * What a list of captions does to the clips behind its lines: Enter in the middle of a line makes two
 * of it, Backspace at the start of one joins it to the line before. Both keep every word at the time
 * it is said (`spoken.ts`), and a title whose words are not shown as they are spoken is not given any
 * times.
 */
import { splitClips } from './ops';
import { clipEnd, clipsOnTrack } from './query';
import { isSpoken, timedWords, wordTimes, wordsOf } from './spoken';
import type { Clip, Edit, ID, Project, TextProps, TimedWord } from './types';

/** Why a line is left as it is. */
export type CaptionWhy = 'locked' | 'no text' | 'nothing to split' | 'nothing before it';

export interface CaptionResult {
  edits: Edit[];
  /** The clip the cursor goes on in, and where in its text. */
  id: ID;
  at: number;
  why: CaptionWhy | null;
}

/** Every word of the title of `c` with its time, counted from `by` frames before the clip. */
function timesOf(c: Clip, by: number): TimedWord[] {
  const text = c.text as TextProps;
  const at = wordTimes(text, c.duration).map((t) => t + by);
  return timedWords(text.content, at) ?? [];
}

/** The words of a title with their times, or null when it is one that has none and needs none. */
const toldOf = (c: Clip): TimedWord[] | null => (isSpoken(c.text) || c.text?.words ? timesOf(c, 0) : null);

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}]/u;

/**
 * Make two captions of one, at the character `at` of its text. The second begins when the first word
 * after the cursor is said, as far as that is known, and else where that word would come by its length.
 */
export function splitCaption(p: Project, id: ID, at: number): CaptionResult {
  const c = p.clips[id] as Clip | undefined;
  const none = (why: CaptionWhy): CaptionResult => ({ edits: [], id, at, why });
  if (!c?.text) return none('no text');
  if (p.tracks[c.trackId]?.locked) return none('locked');
  const [before, after] = [c.text.content.slice(0, at).trimEnd(), c.text.content.slice(at).trimStart()];
  if (!before || !after || c.duration < 2) return none('nothing to split');
  const words = wordsOf(c.text.content);
  const times = wordTimes(c.text, c.duration);
  // A cursor inside a word splits it: its second half is said a little later, but nobody knows when.
  const next = words.findIndex((w) => w.to > at);
  const time = words[next].from < at ? (times[next] + (times[next + 1] ?? c.duration)) / 2 : times[next];
  const frame = c.start + Math.min(c.duration - 1, Math.max(1, Math.round(time)));
  const { edits, created } = splitClips(p, [id], frame);
  const right = created[0];
  const all = toldOf(c);
  /** One half of the text, with those of its words that have a time counted from `begins`. */
  const half = (text: TextProps, content: string, begins: number): TextProps => {
    if (!all) return { ...text, content, words: null };
    const at = wordTimes({ ...text, content, words: all }, c.duration).map((t) => t - begins);
    return { ...text, content, words: timedWords(content, at) };
  };
  return {
    edits: edits.map((e): Edit => {
      if (e.op === 'updateClip' && e.id === id) {
        const text = half(e.patch.text ?? (c.text as TextProps), before, 0);
        return { ...e, patch: { ...e.patch, text } };
      }
      if (e.op === 'addClip' && e.clip.id === right && e.clip.text)
        return { ...e, clip: { ...e.clip, text: half(e.clip.text, after, frame - c.start) } };
      return e;
    }),
    id: right,
    at: 0,
    why: null,
  };
}

/** Join a caption to the one before it on its track, which keeps its look and is there for as long as both. */
export function joinCaptions(p: Project, id: ID): CaptionResult {
  const c = p.clips[id] as Clip | undefined;
  const none = (why: CaptionWhy): CaptionResult => ({ edits: [], id, at: 0, why });
  if (!c?.text) return none('no text');
  if (p.tracks[c.trackId]?.locked) return none('locked');
  const track = clipsOnTrack(p, c.trackId);
  const prev = track[track.indexOf(c) - 1] as Clip | undefined;
  if (!prev?.text) return none('nothing before it');
  const [first, second] = [prev.text.content.trimEnd(), c.text.content.trimStart()];
  const touch = !first || !second || (UNSPACED.test(first.slice(-1)) && UNSPACED.test(second[0]));
  const content = `${first}${touch ? '' : ' '}${second}`;
  const told = [toldOf(prev), toldOf(c)];
  const words = told.some(Boolean) ? [...timesOf(prev, 0), ...timesOf(c, c.start - prev.start)] : null;
  return {
    edits: [
      { op: 'removeClip', id },
      {
        op: 'updateClip',
        id: prev.id,
        patch: {
          duration: clipEnd(c) - prev.start,
          text: { ...prev.text, content, words, animOut: c.text.animOut },
          fadeOut: c.fadeOut,
          transOut: c.transOut,
        },
      },
    ],
    id: prev.id,
    at: first.length,
    why: null,
  };
}
