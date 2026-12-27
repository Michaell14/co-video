/**
 * The words of a title as they are spoken: which of them is being said at a frame, so that it can
 * light up, stand in a box or come in with its time (`TextProps.spoken`).
 *
 * When each word begins is written with the title (`TextProps.words`), word by word with the frame
 * it begins at, or is not known, and the words are then spread over the clip by their length. The
 * words are written with their times because a text is changed by people who know nothing of times:
 * each word that is still there keeps its own, and only what is new is given one between them
 * (`wordTimes`). Nobody who writes a text has to do anything for that.
 *
 * Everything here goes by the document alone, so everybody sees the same word at the same frame. The
 * one thing that is asked of the browser is where the words of a language without spaces end.
 */
import type { Clip, SpokenStyle, TextProps, TimedWord } from './types';

/** The ways the words of a title can be shown, in the order a person is offered them. */
export const SPOKEN_STYLES: readonly SpokenStyle[] = ['together', 'light', 'box', 'one'];

/** A word of a text: where it begins in it and where it ends, with the signs that belong to it. */
export interface TextWord {
  from: number;
  to: number;
}

/** White space a word ends at. No-break spaces are none: what they join is one word, "10 km" for one. */
const APART = /[^ \t\n\v\f\r\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+/g;
/** Scripts that are written without spaces between the words. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** What is said aloud. A dash, a full stop or a music note that stands by itself is not. */
const SAID = /[\p{L}\p{N}\p{Sc}\p{Emoji_Presentation}&@%#+=]/u;
/** What opens a bracket or a quotation belongs to the word after it. */
const OPENS = /^[\p{Ps}\p{Pi}\u00a1\u00bf]+$/u;

let words: Intl.Segmenter | null | undefined;
/** Asked in one language by everybody: the dictionaries go by the script, and not by the browser's language. */
const segmenter = (): Intl.Segmenter | null =>
  (words ??=
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? new Intl.Segmenter('en', { granularity: 'word' })
      : null);

/** The parts of `run`, which has no white space in it and begins at `at`: one word, or several of a script without spaces. */
function partsOf(run: string, at: number): TextWord[] {
  if (!UNSPACED.test(run)) return [{ from: at, to: at + run.length }];
  const found = segmenter();
  const parts = found
    ? Array.from(found.segment(run), (s) => s.segment)
    : // Without the browser's dictionaries every sign is one, which is what they are read as.
      (run.match(/\P{M}\p{M}*/gu) ?? [run]);
  let from = at;
  return parts.map((part) => ({ from, to: (from += part.length) }));
}

/**
 * The words of `text`, in the order they are read in. Every sign of the text but white space is in
 * one of them: one that is not said aloud goes with the word before it, and what opens a bracket or
 * a quotation, or stands before the first word, with the one after it.
 */
export function wordsOf(text: string): TextWord[] {
  const out: TextWord[] = [];
  /** Where something begins that belongs to the word still to come. */
  let ahead = -1;
  for (const run of text.matchAll(APART)) {
    for (const part of partsOf(run[0], run.index)) {
      const is = text.slice(part.from, part.to);
      if (SAID.test(is)) {
        out.push({ from: ahead < 0 ? part.from : ahead, to: part.to });
        ahead = -1;
      } else if (!out.length || ahead >= 0 || (OPENS.test(is) && part.to < run.index + run[0].length)) {
        if (ahead < 0) ahead = part.from;
      } else out[out.length - 1].to = part.to;
    }
  }
  if (ahead >= 0) {
    // Signs and nothing else, or a bracket that is opened and never filled.
    const to = text.trimEnd().length;
    if (out.length) out[out.length - 1].to = to;
    else out.push({ from: ahead, to });
  }
  return out;
}

/** The words of `text` as they are written. */
export const spelled = (text: string): string[] => wordsOf(text).map(({ from, to }) => text.slice(from, to));

const HAN = /\p{Script=Han}/gu;
const SYLLABLES = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const LETTERS = /[\p{L}\p{N}]/gu;
const count = (word: string, what: RegExp): number => word.match(what)?.length ?? 0;

/**
 * How long a word takes to say, in letters: a sign of Chinese is about three of them and a syllable
 * of Japanese or Korean about two, one more goes by between two words, and a comma or the end of a
 * sentence is a pause.
 */
function lengthOf(word: string): number {
  const letters = count(word, LETTERS) + 2 * count(word, HAN) + count(word, SYLLABLES);
  const pause = /[.!?\u2026\u3002\uff01\uff1f]["'\p{Pf}\p{Pe}]*$/u.test(word)
    ? 4
    : /[,;:\u3001\uff0c\uff1b\uff1a]["'\p{Pf}\p{Pe}]*$/u.test(word)
      ? 2
      : 0;
  return Math.max(1, letters) + 1 + pause;
}

/** The frame each of `said` begins at when they are spread by their length from `from` to `until`. */
export function spreadWords(said: readonly string[], from: number, until: number): number[] {
  const lengths = said.map(lengthOf);
  const all = lengths.reduce((a, b) => a + b, 0);
  let before = 0;
  return lengths.map((length) => {
    const at = Math.ceil(from + ((until - from) * before) / all - 1e-9) + 0;
    before += length;
    return at;
  });
}

/** A word as it is compared: how it is written in capitals or with a comma after it makes it no other one. */
const bare = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || word;

/** Most pairs of words that are compared to find out which of them are the same. */
const MOST_PAIRS = 250_000;

/**
 * Which of `was` each of `now` is, or -1 for one that is new: the most that can be the same in the
 * same order. `null` when the two are too long to be compared.
 */
function sameWords(was: readonly string[], now: readonly string[]): number[] | null {
  const out = new Array<number>(now.length).fill(-1);
  let head = 0;
  while (head < was.length && head < now.length && was[head] === now[head]) out[head] = head++;
  let tail = 0;
  while (
    tail < was.length - head &&
    tail < now.length - head &&
    was[was.length - 1 - tail] === now[now.length - 1 - tail]
  ) {
    out[now.length - 1 - tail] = was.length - 1 - tail;
    tail++;
  }
  const rows = was.length - head - tail;
  const columns = now.length - head - tail;
  if (rows * columns > MOST_PAIRS) return null;
  /** For what is left of both from here on, how many can be the same. */
  const most = new Uint32Array((rows + 1) * (columns + 1));
  const at = (i: number, j: number): number => i * (columns + 1) + j;
  for (let i = rows - 1; i >= 0; i--)
    for (let j = columns - 1; j >= 0; j--)
      most[at(i, j)] =
        was[head + i] === now[head + j]
          ? most[at(i + 1, j + 1)] + 1
          : Math.max(most[at(i + 1, j)], most[at(i, j + 1)]);
  for (let i = 0, j = 0; i < rows && j < columns;) {
    if (was[head + i] === now[head + j]) out[head + j++] = head + i++;
    else if (most[at(i + 1, j)] >= most[at(i, j + 1)]) i++;
    else j++;
  }
  return out;
}

/** The frame each of `now` begins at, going by the times `timed` was given in a clip of `frames` frames. */
function timesFor(now: readonly string[], timed: readonly TimedWord[], frames: number): number[] {
  const at = timed.map((w) => w[0]);
  const same = sameWords(
    timed.map((w) => bare(w[1])),
    now.map(bare),
  );
  if (!same || !timed.length) return spreadWords(now, 0, frames);
  /** The word `was` is over by then: when the next one begins, or with the clip. */
  const over = (was: number): number => (was + 1 < at.length ? at[was + 1] : Math.max(frames, at[was] + 1));
  const out = same.map((was) => (was < 0 ? 0 : at[was]));
  const give = (from: number, to: number, begins: number, until: number): void =>
    spreadWords(now.slice(from, to), begins, until).forEach((time, i) => (out[from + i] = time));
  for (let from = 0; from < now.length; from++) {
    if (same[from] >= 0) continue;
    let to = from + 1;
    while (to < now.length && same[to] < 0) to++;
    /** The words that stood here before are those from `first` up to `last`. */
    const first = from > 0 ? same[from - 1] + 1 : 0;
    const last = to < now.length ? same[to] : timed.length;
    if (last - first === to - from) for (let i = from; i < to; i++) out[i] = at[first + i - from];
    else if (last > first) give(from, to, at[first], over(last - 1));
    // Nothing stood here: the word before it gives something of its time, or at the beginning the one after it.
    else if (from > 0) give(from - 1, to, out[from - 1], over(first - 1));
    else give(from, to + 1, at[last], over(last));
    from = to - 1;
  }
  // Nobody says a word before the one in front of it, whatever is written there.
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i], out[i - 1]);
  return out;
}

/** The times of a title, which nothing changes: an edit puts another object in its place. */
const known = new WeakMap<TextProps, { frames: number; times: readonly number[] }>();

/**
 * The frame each word of the title `t` begins at, counted from the start of its clip, which is
 * `frames` long: one for every word of `wordsOf(t.content)`, and none before the one in front of it.
 * A word said before the clip begins, as a cut leaves one, is below zero.
 */
export function wordTimes(t: TextProps, frames: number): readonly number[] {
  const before = known.get(t);
  if (before?.frames === frames) return before.times;
  const now = spelled(t.content);
  const times = t.words ? timesFor(now, t.words, frames) : spreadWords(now, 0, frames);
  known.set(t, { frames, times });
  return times;
}

/** Whether the words of a title are shown as they are spoken. */
export const isSpoken = (t: TextProps | null | undefined): boolean => !!t && t.spoken.style !== 'together';

/**
 * Which word of a title is being said at `localFrame` of its clip, by its number in `wordsOf`, or -1
 * while the first has not begun. A word is until the next one begins. Null for every clip whose
 * words are not shown as they are spoken.
 */
export function wordAt(clip: Pick<Clip, 'text' | 'duration'>, localFrame: number): number | null {
  if (!clip.text || !isSpoken(clip.text)) return null;
  const times = wordTimes(clip.text, clip.duration);
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= localFrame) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * The words of `content` with the frame each begins at, as `TextProps.words` takes them, or null when
 * `at` has not one frame for each. For whoever knows when each word is said: a recogniser, or
 * somebody who taps along.
 */
export function timedWords(content: string, at: readonly number[]): TimedWord[] | null {
  const said = spelled(content);
  if (said.length !== at.length || !at.every(Number.isFinite)) return null;
  return said.map((word, i) => [at[i], word]);
}

/** The title `t` with the frame of every word that has one put through `to`. */
export const moveWords = (t: TextProps, to: (at: number) => number): TextProps =>
  t.words ? { ...t, words: t.words.map(([at, word]): TimedWord => [to(at), word]) } : t;

/**
 * The title of a clip that is about to be cut, with the times its words have now written down. Spread
 * over what a cut leaves of the clip they would all be said again on either side of it.
 */
export function heldWords(clip: Pick<Clip, 'text' | 'duration'>): TextProps | null {
  const t = clip.text;
  if (!t || !isSpoken(t) || t.words) return t;
  const words = timedWords(t.content, wordTimes(t, clip.duration));
  return words?.length ? { ...t, words } : t;
}
