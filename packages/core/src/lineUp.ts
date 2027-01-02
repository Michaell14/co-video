/**
 * Captions from a text that somebody has spoken: which words of it are shown together, and when.
 *
 * Nobody recognises any words here. What is known is the text and the stretches in which somebody speaks
 * (`talkOn`). The text is laid along those: how long each word takes follows from its syllables, and the
 * ends of sentences go to the pauses. That is right to a few tenths of a second where the text is what was
 * said, and it is off by more for a while where somebody has said something else. So it is called lined up
 * roughly, and `shareOut` puts it right from one line that somebody has moved or tapped.
 *
 * - `captionsFor` makes the lines and says when each is shown and when each of its words is said.
 * - `shareOut` keeps the lines and gives them their times anew between those whose times are certain.
 *
 * Times are frames of the timeline. Whoever knows the words better, as a recogniser would, can fill in
 * the same `CaptionLine` without anything here.
 */
import { type Script, type ScriptWord, readLines, readScript, widthOf, wordPlaces } from './captionText';
import type { Span } from './ops';
import { timedWords, wordsOf } from './spoken';
import { atOnce, partOf, type Steps } from './steps';
import type { TimedWord } from './types';

/** A caption: what it says, the frames `[start, end)` it is shown for, and when its words are said. */
export interface CaptionLine {
  /** With a line break where a second line begins. */
  text: string;
  start: number;
  end: number;
  /** For each of `wordPlaces(text)` the frame it is said at, counted from `start`. */
  words: number[];
  /**
   * How likely it is that it begins within a second of where it should, from 0 to 1: about, and never 1 for
   * one that nobody has placed.
   */
  sure: number;
}

export interface CaptionShape {
  /** Frames in a second of the timeline. */
  fps: number;
  /** The most letters on one line: 42 on a wide film, about half of that on an upright one. */
  letters?: number;
  /** The most lines of one caption. */
  rows?: 1 | 2;
  /** The frame at which the film ends: none stays longer, however slowly it is read. */
  ends?: number;
}

export interface CaptionsMade {
  lines: CaptionLine[];
  /** Names of speakers in front of what they say (`ANNA:`), which are left out: nobody says them. */
  names: string[];
  /**
   * `long` when there is far more text than can have been said there, `short` when there is far more speech
   * than text: then it is no text of this, or of only a part of it, and the lines are off.
   */
  doubt: 'long' | 'short' | null;
}

// ───────────────────────────────────────────────── laying words along speech ──

/** Seconds that a word of the length 1 takes with somebody who speaks neither fast nor slowly. */
const USUAL = 0.19;
/** How far the pace of a whole recording can be from that before the text is not taken for what is said. */
const PACES = [0.5, 2] as const;

/**
 * What is known of a place between two words: how likely a pause is heard there, and how long it lasts in
 * the middle (seconds). `room` is what somebody takes there without a pause that can be heard, as a length.
 */
const STOPS = {
  none: { likely: 0.042, lasts: 0.3, room: 0 },
  comma: { likely: 0.25, lasts: 0.31, room: 0.7 },
  part: { likely: 0.6, lasts: 0.35, room: 0.9 },
  end: { likely: 0.82, lasts: 0.6, room: 0.7 },
  block: { likely: 0.91, lasts: 1.2, room: 1 },
} as const;
/** Behind a word that belongs to the next one somebody hardly ever stops, but to think. */
const HELD = 0.025;
/** How far pauses are spread around the middle, as a logarithm. */
const SPREAD = 0.68;

/** A stretch in which somebody speaks, in seconds. */
type Speech = readonly [from: number, to: number];

/** Words with their times. */
interface Laid {
  /** For each word the second it begins at, and the one it ends at. */
  from: Float64Array;
  to: Float64Array;
  /** The stretch each word is in. */
  on: Int32Array;
  /** Seconds for a length of 1, over the whole. */
  pace: number;
  /** How likely it is that a word begins within a second of where it was put. */
  sure(word: number): number;
}

/** How unlikely it is that a stretch of `seconds` holds words of the length `length` at this `pace`. */
function misfit(seconds: number, length: number, pace: number): number {
  const off = seconds - length * pace;
  // One word can be drawn out by a half, a sentence is not: single words even one another out.
  const spread = 0.006 + (0.15 * length + 0.012 * length * length) * pace * pace;
  // With heavy tails: people say what is not in the text, and leave out what is. This is 3 log(1 + z² / 5)
  // and the logarithm of the spread in one, since it is asked for millions of times for an hour of speech.
  const tail = 1 + (off * off) / (5 * spread);
  return 0.5 * Math.log(tail * tail * tail * tail * tail * tail * spread);
}

/**
 * What it costs that nothing of the text is in a stretch: a cough, an `er`, more stretches than words. A
 * longer one always gets some: made-up speech has shown that passing over those puts more captions wrong.
 */
const unsaid = (seconds: number): number => 5 + 4 * seconds;

/** Ways that are this much less likely than the best one are given up. */
const GIVE_UP = 30;
/** And so are those that have less than this share of all of them. */
const RARE = 1e-6;
/** The costs are guesses: one way is less certain beside another than they say, by this. */
const TRUST = 2;

/**
 * Lays `words` along `speech`: every stretch gets the words that fill it at the pace of the speaker, and
 * the pauses go where somebody is likely to stop. The best of all the ways to do so, stretch by stretch.
 */
function* layAlong(
  words: readonly ScriptWord[],
  speech: readonly Speech[],
  usual: number | null,
): Steps<Laid> {
  const n = words.length;
  const from = new Float64Array(n);
  const to = new Float64Array(n);
  const on = new Int32Array(n);
  /** Lengths and the cost of not stopping, summed up over the words before each. */
  const lengths = new Float64Array(n + 1);
  const goesOn = new Float64Array(n + 1);
  const likely = words.map(({ stop, tear }) => (stop === 'none' && tear > 10 ? HELD : STOPS[stop].likely));
  words.forEach((w, i) => {
    lengths[i + 1] = lengths[i] + w.length + STOPS[w.stop].room;
    goesOn[i + 1] = goesOn[i] - Math.log(1 - likely[i]);
  });
  const all = speech.reduce((sum, [a, b]) => sum + b - a, 0);
  const total = lengths[n];
  if (!speech.length || !total) return { from, to, on, pace: usual ?? USUAL, sure: () => 0 };
  const clamp = (pace: number): number => Math.min(USUAL * PACES[1], Math.max(USUAL * PACES[0], pace));
  let pace = clamp(usual ?? all / total);
  let paces = speech.map(() => pace);
  let ends: number[] = [];
  let odds: Odds[] = [];
  // Once by the pace of the whole, and again by how fast it was around each stretch.
  for (let round = 0; round < 2; round++) {
    const costs = costsOf(words, speech, lengths, goesOn, likely, paces);
    const best = yield* partOf(bestWay(costs), round * 0.2, round * 0.2 + 0.2);
    ends = best.ends;
    if (round) odds = yield* partOf(allWays(costs, best.costs), 0.4, 1);
    const said = speech.map(([a, b], k) => {
      const length = lengths[ends[k]] - lengths[k ? ends[k - 1] : 0];
      return { length, seconds: length > 0 ? b - a : 0 };
    });
    const sums = said.reduce((s, x) => ({ length: s.length + x.length, seconds: s.seconds + x.seconds }));
    const before = usual ? { length: 60, seconds: 60 * usual } : { length: 0, seconds: 0 };
    pace = clamp((sums.seconds + before.seconds) / Math.max(1e-6, sums.length + before.length));
    paces = around(said, pace);
  }
  for (let k = 0; k < speech.length; k++) {
    const [a, b] = speech[k];
    const [first, end] = [k ? ends[k - 1] : 0, ends[k]];
    // The room behind the last word is the pause.
    const last = end > first ? STOPS[words[end - 1].stop].room : 0;
    const by = (b - a) / Math.max(1e-6, lengths[end] - lengths[first] - last);
    for (let i = first; i < end; i++) {
      on[i] = k;
      from[i] = Math.min(b, a + by * (lengths[i] - lengths[first]));
      to[i] = Math.min(b, from[i] + by * words[i].length);
    }
  }
  return { from, to, on, pace, sure: (word) => within(odds, speech, word, from[word]) };
}

/** The share of all the ways on which the word `word` begins within a second of `at`. */
function within(odds: readonly Odds[], speech: readonly Speech[], word: number, at: number): number {
  // It begins after a stretch when no more than the words before it are said by the end of that.
  const later = (k: number): number => {
    if (k < 0) return 1;
    const { lo, share } = odds[k];
    let sum = 0;
    for (let x = 0; x < share.length && lo + x <= word; x++) sum += share[x];
    return sum;
  };
  const first = speech.findLastIndex(([, b]) => b < at - 1);
  const last = speech.findLastIndex(([a]) => a <= at + 1);
  return Math.min(1, Math.max(0, later(first) - (last === speech.length - 1 ? 0 : later(last))));
}

/** The pace around each stretch: of what was said within about fifteen seconds, held to that of the whole. */
function around(said: readonly { length: number; seconds: number }[], pace: number): number[] {
  const near = 80;
  const out: number[] = [];
  const pass = (list: readonly { length: number; seconds: number }[]): [number, number][] => {
    let [length, seconds] = [0, 0];
    return list.map((s) => {
      const was: [number, number] = [length, seconds];
      const fade = Math.exp(-s.length / near);
      length = length * fade + s.length;
      seconds = seconds * fade + s.seconds;
      return was;
    });
  };
  const before = pass(said);
  const after = pass([...said].reverse()).reverse();
  for (let k = 0; k < said.length; k++) {
    const length = before[k][0] + after[k][0];
    out.push((before[k][1] + after[k][1] + near * pace) / (length + near));
  }
  return out;
}

/** All there is to know for laying the words along the speech: what it costs that a stretch has some of them. */
interface Costs {
  /** How many words there are, and how many stretches. */
  n: number;
  stretches: number;
  /** Tells `each` what it costs that `i` words are said before the stretch `k` and `j` after it. */
  steps(k: number, i: number, each: (j: number, cost: number) => void): void;
}

function costsOf(
  words: readonly ScriptWord[],
  speech: readonly Speech[],
  lengths: Float64Array,
  goesOn: Float64Array,
  likely: readonly number[],
  paces: readonly number[],
): Costs {
  const n = words.length;
  const rooms = Float64Array.from(words, (w) => STOPS[w.stop].room);
  const halts = Float64Array.from(likely, (p) => -Math.log(p));
  const middles = Float64Array.from(words, (w) => Math.log(STOPS[w.stop].lasts));
  const gaps = speech.map(([a], k) => (k ? Math.log(Math.max(0.02, a - speech[k - 1][1])) : 0));
  const last = speech.length - 1;
  return {
    n,
    stretches: speech.length,
    steps(k, i, each) {
      const seconds = speech[k][1] - speech[k][0];
      if (k < last || i === n) each(i, unsaid(seconds));
      if (i === n) return;
      const off = i ? (gaps[k] - middles[i - 1]) / SPREAD : 0;
      const begun = (i ? 0.5 * off * off + halts[i - 1] : 0) - goesOn[i];
      // More than twice the pace is not looked at, but the last stretch has to take what is left.
      const most = k < last ? (2.5 * seconds) / paces[k] + 6 : Infinity;
      for (let j = k < last ? i + 1 : n; j <= n; j++) {
        const length = lengths[j] - lengths[i] - rooms[j - 1];
        if (length > most && j > i + 1) break;
        each(j, begun + misfit(seconds, length, paces[k]) + goesOn[j - 1]);
      }
    },
  };
}

/**
 * For each stretch how many words are said by its end, over the cheapest way through all of them, and what
 * the cheapest way so far costs by then.
 */
function* bestWay({ n, stretches, steps }: Costs): Steps<{ ends: number[]; costs: number[] }> {
  const costs: number[] = [];
  /** What it costs that so many words are said by now. Only those from `lo` to `hi` can be. */
  let front = new Float64Array(n + 1).fill(Infinity);
  let next = new Float64Array(n + 1).fill(Infinity);
  front[0] = 0;
  let [lo, hi] = [0, 0];
  /** For each stretch how many words were said before it, for every number that can be said after it. */
  const ways: { lo: number; from: Int32Array }[] = [];
  const from = new Int32Array(n + 1);
  for (let k = 0; k < stretches; k++) {
    const least = costs[k - 1] ?? 0;
    let [low, high] = [n, 0];
    for (let i = lo; i <= hi; i++) {
      const before = front[i];
      if (before > least + GIVE_UP) continue;
      steps(k, i, (j, cost) => {
        if (j < low) low = j;
        if (j > high) high = j;
        if (before + cost >= next[j]) return;
        next[j] = before + cost;
        from[j] = i;
      });
    }
    ways.push({ lo: low, from: from.slice(low, high + 1) });
    front.fill(Infinity, lo, hi + 1);
    [front, next] = [next, front];
    [lo, hi] = [low, high];
    let best = Infinity;
    for (let j = lo; j <= hi; j++) if (front[j] < best) best = front[j];
    costs.push(best);
    yield (k + 1) / stretches;
  }
  const ends = new Array<number>(stretches).fill(n);
  for (let k = stretches - 1, j = n; k >= 0; k--) {
    ends[k] = j;
    j = ways[k].from[j - ways[k].lo] ?? j;
  }
  return { ends, costs };
}

/** For each stretch how likely it is that so many words are said by its end: `share[i - lo]` for `i` words. */
interface Odds {
  lo: number;
  share: Float64Array;
}

/** All the ways through, each counted by how likely it is, and not the best of them alone. */
function* allWays({ n, stretches, steps }: Costs, costs: readonly number[]): Steps<Odds[]> {
  const ahead: Odds[] = [];
  /** What the best way costs in one stretch: beside it the others are numbers that can be told apart. */
  const step = (k: number): number => costs[k] - (k ? costs[k - 1] : 0);
  let odds: Odds = { lo: 0, share: Float64Array.of(1) };
  const sums = new Float64Array(n + 1);
  const cut = ({ lo, share }: Odds): Odds => {
    let [sum, a, b] = [0, 0, share.length];
    for (const s of share) sum += s;
    while (a < b - 1 && share[a] < sum * RARE) a++;
    while (b > a + 1 && share[b - 1] < sum * RARE) b--;
    return { lo: lo + a, share: share.slice(a, b).map((s) => s / sum) };
  };
  for (let k = 0; k < stretches; k++) {
    let [low, high] = [n, 0];
    odds.share.forEach((share, x) => {
      if (share < RARE) return;
      steps(k, odds.lo + x, (j, cost) => {
        if (j < low) low = j;
        if (j > high) high = j;
        sums[j] += share * Math.exp((step(k) - cost) / TRUST);
      });
    });
    odds = cut({ lo: low, share: sums.slice(low, high + 1) });
    sums.fill(0, low, high + 1);
    ahead.push(odds);
    yield (k + 1) / stretches / 2;
  }
  // From the end back: how likely what comes after it is, from every number of words that can be said.
  let after = Float64Array.of(1);
  for (let k = stretches - 1; k > 0; k--) {
    const { lo, share } = ahead[k - 1];
    const next = ahead[k];
    const here = new Float64Array(share.length);
    let sum = 0;
    share.forEach((s, x) => {
      steps(k, lo + x, (j, cost) => {
        const y = j - next.lo;
        if (y >= 0 && y < after.length) here[x] += after[y] * Math.exp((step(k) - cost) / TRUST);
      });
      sum += here[x] * s;
    });
    after = here.map((h) => h / sum);
    ahead[k - 1] = { lo, share: share.map((s, x) => s * after[x]) };
    yield 1 - k / stretches / 2;
  }
  return ahead;
}

// ─────────────────────────────────────────────────────── words into lines ──

/** Letters a second that are read without haste, and seconds a caption is shown for at the least. */
const READ = 17;
const LEAST = 1;
/** Seconds for which a caption can stay after its last word, and a gap that is closed by staying. */
const STAYS = 0.6;
const CLOSES = 0.5;
/** Seconds after which a caption has been there for too long. */
const LONG = 6;
/** Letters that are too few for a part of a sentence. */
const SHRED = 24;

/** The words `[i, j)` as text, without the break of a line. */
function joined(words: readonly ScriptWord[], i: number, j: number): string {
  let text = '';
  for (let k = i; k < j; k++) text += words[k].text + (k + 1 < j ? words[k].glue : '');
  return text;
}

interface Rows {
  /** What it costs that the text is broken there. */
  cost: number;
  /** The word the second line begins with, or -1. */
  at: number;
}

/** Room on the line, summed up over the words. */
function widthsOf(words: readonly ScriptWord[]): Float64Array {
  const sums = new Float64Array(words.length + 1);
  words.forEach((w, i) => (sums[i + 1] = sums[i] + widthOf(w.text) + w.glue.length));
  return sums;
}

/** How the words `[i, j)` stand on up to two lines: broken where it makes sense, and about in the middle. */
function rowsFor(
  words: readonly ScriptWord[],
  widths: Float64Array,
  i: number,
  j: number,
  letters: number,
  rows: number,
): Rows | null {
  const width = (a: number, b: number): number => widths[b] - widths[a] - words[b - 1].glue.length;
  if (width(i, j) <= letters) return { cost: 0, at: -1 };
  // What cannot be broken stands alone, however long it is: an address.
  if (j === i + 1) return { cost: 30, at: -1 };
  if (rows < 2) return null;
  let best: Rows | null = null;
  for (let at = i + 1; at < j; at++) {
    const [above, below] = [width(i, at), width(at, j)];
    if (above > letters || below > letters) continue;
    const uneven = Math.abs(above - below) / letters;
    const cost = 1 + 0.5 * words[at - 1].tear + 3 * uneven * uneven + (above > below ? 0.3 : 0);
    if (!best || cost < best.cost) best = { cost, at };
  }
  return best;
}

interface Piece {
  /** The words it has, `[i, j)`, and where its second line begins. */
  i: number;
  j: number;
  at: number;
}

/** The words of the blocks `[first, last)`, parted into captions with the times they are said at. */
function* parted(
  words: readonly ScriptWord[],
  laid: Laid,
  from: number,
  to: number,
  letters: number,
  rows: number,
  until: number,
): Steps<Piece[]> {
  const widths = widthsOf(words);
  const best = new Float64Array(to - from + 1).fill(Infinity);
  const back: (Piece | null)[] = new Array(to - from + 1).fill(null);
  best[0] = 0;
  for (let j = from + 1; j <= to; j++) {
    if (j % 200 === 0) yield (j - from) / (to - from);
    for (let i = j - 1; i >= from; i--) {
      if (widths[j] - widths[i] > letters * rows + 2 && i < j - 1) break;
      const set = rowsFor(words, widths, i, j, letters, rows);
      if (!set || best[i - from] === Infinity) continue;
      const next = j < words.length ? laid.from[j] : until;
      const shown = Math.min(next, laid.to[j - 1] + STAYS) - laid.from[i];
      const room = Math.max(0.05, Math.min(next, laid.to[j - 1] + 2) - laid.from[i]);
      const whole = words[j - 1].stop === 'end' || words[j - 1].stop === 'block';
      let cost = 5 + set.cost + (j < to ? words[j - 1].tear : 0);
      cost += Math.max(0, (widths[j] - widths[i]) / room - READ) * 0.5;
      // A shred of a sentence says nothing by itself.
      const begins = i === from || words[i - 1].stop === 'end';
      if (!whole || !begins) cost += 4 * Math.max(0, 1 - (widths[j] - widths[i]) / SHRED);
      cost += Math.max(0, LEAST - room) * 12 + Math.max(0, shown - LONG) * 4;
      // Somebody who stops in the middle gives the end away, and the reader waits.
      for (let k = i + 1; k < j; k++) {
        const gap = laid.from[k] - laid.to[k - 1];
        if (laid.on[k] !== laid.on[k - 1] && gap > 0.3) cost += Math.min(12, 8 * (gap - 0.3));
        // The beginning of a sentence does not go with the end of the one before.
        if (words[k - 1].stop === 'end') cost += whole ? 2 : 9;
      }
      if (best[i - from] + cost < best[j - from]) {
        best[j - from] = best[i - from] + cost;
        back[j - from] = { i, j, at: set.at };
      }
    }
  }
  const out: Piece[] = [];
  for (let j = to; j > from; j = back[j - from]!.i) out.unshift(back[j - from]!);
  return out;
}

/** A caption as it is made: seconds, and the seconds its words are said at. */
interface Made {
  text: string;
  from: number;
  to: number;
  words: number[];
  /** A sound that nobody says: it goes into a pause. */
  note: boolean;
  sure: number;
}

/** The words of a text that has been broken into lines again, each with the second it is said at. */
function wordTimes(text: string, words: readonly ScriptWord[], laid: Laid, i: number, j: number): number[] {
  // The words are the same, but for signs that a line adds: they are found by the letters before them.
  const letters = (s: string): number => (s.match(/[\p{L}\p{N}]/gu) ?? []).length;
  const starts: number[] = [];
  let sum = 0;
  for (let k = i; k < j; k++) {
    starts.push(sum);
    sum += letters(words[k].text);
  }
  let k = 0;
  let seen = 0;
  return wordPlaces(text).map(([a, b]) => {
    while (k + 1 < starts.length && starts[k + 1] <= seen) k++;
    seen += letters(text.slice(a, b));
    return laid.from[i + k];
  });
}

/** The captions of a script whose words are said when `laid` says. */
function* madeOf(
  script: Script,
  words: readonly ScriptWord[],
  laid: Laid,
  shape: Required<CaptionShape>,
): Steps<Made[]> {
  const { letters, rows } = shape;
  const out: Made[] = [];
  let first = 0;
  /** A short turn that can share a caption with the answer to it. */
  let open: { made: Made; i: number; j: number } | null = null;
  for (const block of script.blocks) {
    if (block.note) {
      const text = joined(block.words, 0, block.words.length);
      out.push({ text, from: NaN, to: NaN, words: wordPlaces(text).map(() => 0), note: true, sure: 0 });
      open = null;
      continue;
    }
    const end = first + block.words.length;
    const until = end < words.length ? laid.from[end] : Infinity;
    const pieces = yield* partOf(
      parted(words, laid, first, end, letters, rows, until),
      first / words.length,
      end / words.length,
    );
    const whole = pieces.length === 1 && pieces[0].at < 0 && block.turn && rows > 1;
    if (
      whole &&
      open &&
      laid.from[first] - laid.to[open.j - 1] < 0.8 &&
      laid.to[end - 1] - laid.from[open.i] < 4
    ) {
      const { made, i } = open;
      made.text = `– ${made.text}\n– ${joined(words, first, end)}`;
      made.to = laid.to[end - 1];
      made.words = wordTimes(made.text, words, laid, i, end);
      open = null;
      first = end;
      continue;
    }
    open = null;
    for (const { i, j, at } of pieces) {
      const text = at < 0 ? joined(words, i, j) : `${joined(words, i, at)}\n${joined(words, at, j)}`;
      const made: Made = {
        text,
        from: laid.from[i],
        to: laid.to[j - 1],
        words: wordTimes(text, words, laid, i, j),
        note: false,
        sure: laid.sure(i),
      };
      out.push(made);
      if (whole && widthOf(text) + 2 <= letters) open = { made, i, j };
    }
    first = end;
  }
  return out;
}

/** Seconds a sound in brackets is shown for at the least, and at the most where there is room. */
const NOTED = [0.8, 2.5] as const;

/** Gives the sounds in brackets their time: the pause they stand in, or a part of the caption beside them. */
function placeNotes(made: readonly Made[], shape: Required<CaptionShape>): Made[] {
  const out: Made[] = [];
  for (let i = 0; i < made.length;) {
    if (!made[i].note) {
      out.push(made[i++]);
      continue;
    }
    let j = i;
    while (j < made.length && made[j].note) j++;
    const notes = made.slice(i, j);
    const before = out[out.length - 1];
    const after = made[j] as Made | undefined;
    const to = after?.from ?? (before?.to ?? 0) + NOTED[1] * notes.length;
    const from = before?.to ?? Math.max(0, to - NOTED[1] * notes.length);
    const each = Math.min(NOTED[1], (to - from) / notes.length);
    const sure = Math.min(before?.sure ?? 1, after?.sure ?? 1);
    i = j;
    if (each >= NOTED[0]) {
      for (const [k, note] of notes.entries())
        out.push({ ...note, from: from + k * each, to: from + (k + 1) * each, sure });
      continue;
    }
    // No room: it stands above the words that come next, or below the ones before.
    const text = notes.map((n) => n.text).join(' ');
    const fits = (other?: Made): boolean =>
      !!other && shape.rows > 1 && !other.text.includes('\n') && widthOf(text) <= shape.letters;
    if (fits(after)) {
      const added = notes.flatMap((n) => n.words.map(() => after!.from));
      out.push({ ...after!, text: `${text}\n${after!.text}`, words: [...added, ...after!.words] });
      i++;
    } else if (fits(before)) {
      const added = notes.flatMap((n) => n.words.map(() => before.to));
      out[out.length - 1] = {
        ...before,
        text: `${before.text}\n${text}`,
        words: [...before.words, ...added],
      };
    } else {
      const start = after?.from ?? to;
      const until = start + (after ? Math.min(NOTED[0], (after.to - after.from) / 2) : NOTED[1]);
      out.push({ text, from: start, to: until, words: notes.flatMap((n) => n.words), note: true, sure });
      if (after) out.push({ ...after, from: until, words: after.words.map((w) => Math.max(w, until)) });
      if (after) i++;
    }
  }
  return out;
}

/** The captions in frames: each stays until it has been read, or until the next, and small gaps are closed. */
function framed(made: readonly Made[], fps: number, until: number): CaptionLine[] {
  const frame = (seconds: number): number => Math.round(seconds * fps);
  const out: CaptionLine[] = [];
  let free = 0;
  for (const [i, { text, from, to, words, sure }] of made.entries()) {
    const next = Math.min(until, made[i + 1]?.from ?? Infinity);
    const read = from + Math.max(LEAST, widthOf(text) / READ);
    let end = Math.min(next, Math.max(to + 0.3, Math.min(read, to + 2)));
    if (next - end < CLOSES) end = next;
    // Those that are still to come need a frame of their own as well before `until`.
    const most = frame(until) - (made.length - i);
    const start = Math.max(free, Math.min(most, frame(from)));
    const over = Math.max(start + 1, Math.min(most + 1, frame(end)));
    let last = 0;
    out.push({
      text,
      start,
      end: over,
      words: words.map((w, k) => {
        last = k ? Math.min(over - start - 1, Math.max(last, frame(w) - start)) : 0;
        return last;
      }),
      sure,
    });
    free = over;
  }
  return out;
}

const shapeOf = ({ fps, letters = 42, rows = 2, ends = Infinity }: CaptionShape): Required<CaptionShape> => ({
  fps,
  letters,
  rows,
  ends,
});

/** The captions, of which none is still there when the film is over, however slowly it is read. */
const inFilm = (lines: readonly CaptionLine[], ends: number): CaptionLine[] =>
  lines.map((line) => {
    if (line.end <= ends || line.start >= ends) return line;
    const last = ends - line.start - 1;
    return { ...line, end: ends, words: line.words.map((w) => Math.min(w, last)) };
  });

const inSeconds = (speech: readonly Span[], fps: number): Speech[] =>
  speech.map(([a, b]) => [a / fps, b / fps]);

/** What lies of the stretches within `[from, to)`: shreds that hold no word are left out. */
const between = (speech: readonly Speech[], from: number, to: number): Speech[] =>
  speech.map(([a, b]): Speech => [Math.max(from, a), Math.min(to, b)]).filter(([a, b]) => b - a > 0.02);

const lasting = (speech: readonly Speech[]): number => speech.reduce((sum, [a, b]) => sum + b - a, 0);
const lengthOf = (words: readonly ScriptWord[]): number => words.reduce((sum, w) => sum + w.length, 0);

/**
 * The captions of `text`, which is said in the stretches `speech`: frames of the timeline, in order, that
 * do not touch. No lines when there are no words in the text or nobody speaks.
 */
export const captionsFor = (text: string, speech: readonly Span[], options: CaptionShape): CaptionsMade =>
  atOnce(captionsInSteps(text, speech, options));

/** The same in steps: for an hour of speech it takes seconds. */
export function* captionsInSteps(
  text: string,
  speech: readonly Span[],
  options: CaptionShape,
): Steps<CaptionsMade> {
  const shape = shapeOf(options);
  const script = readScript(text);
  const words = script.blocks.flatMap((b) => (b.note ? [] : b.words));
  const said = between(inSeconds(speech, shape.fps), 0, Infinity);
  if (!said.length || !script.blocks.length) return { lines: [], names: script.names, doubt: null };
  const laid = yield* partOf(layAlong(words, said, null), 0, 0.95);
  const made = placeNotes(yield* partOf(madeOf(script, words, laid, shape), 0.95, 1), shape);
  const length = lengthOf(words);
  const pace = lasting(said) / Math.max(1e-6, length);
  const doubt = !length ? null : pace < USUAL * PACES[0] ? 'long' : pace > USUAL * PACES[1] ? 'short' : null;
  return { lines: inFilm(framed(made, shape.fps, Infinity), shape.ends), names: script.names, doubt };
}

/**
 * The same captions, with their times shared out anew from what is certain: `sure` has the frame at which
 * some of them begin, by their place in the list. What lies before the first of these stays as it is, and
 * everything behind it is laid along the speech again, up to the next one that is certain and to the frame
 * `before`. A caption that is moved to before the ones in front of it takes those along.
 */
export const shareOut = (
  lines: readonly CaptionLine[],
  sure: ReadonlyMap<number, number>,
  speech: readonly Span[],
  options: CaptionShape,
  before = Infinity,
): CaptionLine[] => atOnce(shareOutInSteps(lines, sure, speech, options, before));

/** The same in steps. */
export function* shareOutInSteps(
  lines: readonly CaptionLine[],
  sure: ReadonlyMap<number, number>,
  speech: readonly Span[],
  options: CaptionShape,
  before = Infinity,
): Steps<CaptionLine[]> {
  const shape = shapeOf(options);
  const { fps } = shape;
  const points = [...sure].filter(([i]) => i >= 0 && i < lines.length).sort(([a], [b]) => a - b);
  if (!points.length) return [...lines];
  const read = readLines(lines.map((l) => l.text));
  const all = inSeconds(speech, fps);
  const length = read.reduce((sum, { words }) => sum + lengthOf(words), 0);
  const said = lasting(between(all, lines[0].start / fps, lines[lines.length - 1].end / fps));
  const usual = Math.min(USUAL * PACES[1], Math.max(USUAL * PACES[0], said / Math.max(1, length)));

  // The captions in front of the first certain one that it has been moved over begin anew as well.
  let first = points[0][0];
  while (first > 0 && lines[first - 1].start + fps * 0.3 * (points[0][0] - first + 1) > points[0][1]) first--;
  const ahead = points[0][0] - first;
  if (ahead) points.unshift([first, Math.max(0, Math.min(lines[first].start, points[0][1] - ahead))]);

  const out: CaptionLine[] = lines.slice(0, points[0][0]).map((l) => ({ ...l }));
  let at = points[0][1];
  for (const [k, [i, frame]] of points.entries()) {
    const [until, to] = points[k + 1] ?? [lines.length, before];
    // Every caption needs a frame of its own, whatever has been tapped.
    at = Math.max(at, frame);
    const end = Math.max(to, at + (until - i));
    const words = read.slice(i, until).flatMap((r) => (r.note ? [] : r.words));
    const from = at / fps;
    let here = between(all, from, end / fps);
    // Nobody is heard any more: the words go on at the usual pace.
    if (!here.length)
      here = [[from, Math.min(end / fps, from + Math.max(0.5, 1.2 * lengthOf(words) * usual))]];
    const share = (n: number): number => (n - points[0][0]) / (lines.length - points[0][0]);
    const laid = yield* partOf(layAlong(words, here, usual), share(i), share(until));
    let w = 0;
    const made = lines.slice(i, until).map(({ text }, n): Made => {
      const { words: own, note } = read[i + n];
      if (note) return { text, from: NaN, to: NaN, words: wordPlaces(text).map(() => 0), note, sure: 0 };
      const first = w;
      w += own.length;
      return {
        text,
        from: laid.from[first],
        to: laid.to[w - 1],
        words: wordTimes(text, words, laid, first, w),
        note,
        sure: laid.sure(first),
      };
    });
    // The one that is certain begins where it was put, also when its first word comes a little later.
    if (!made[0].note) made[0].from = from;
    const placed = framed(kept(made, from), fps, end / fps);
    if (sure.has(i)) placed[0].sure = 1;
    out.push(...placed);
    at = Math.max(at, placed[placed.length - 1].end);
  }
  const last = out[points[0][0] - 1] as CaptionLine | undefined;
  if (last && last.end > points[0][1]) {
    last.end = Math.max(last.start + 1, points[0][1]);
    last.words = last.words.map((w) => Math.min(w, last.end - last.start - 1));
  }
  return inFilm(out, shape.ends);
}

/**
 * When the words of a caption are said, as the document keeps it (`TextProps.words`); null where that is not
 * known. What is one word there and what is one here differs a little: a dash parts two words here, and in
 * Japanese a word ending goes with its word. One that begins within a word here begins as far into it.
 */
export function saidWords({ text, words }: Pick<CaptionLine, 'text' | 'words'>): TimedWord[] | null {
  const places = wordPlaces(text);
  if (!places.length || places.length !== words.length) return null;
  let k = 0;
  /** The place that the word before began in: the first one in a place is said when that is, whatever signs stand before it. */
  let last = -1;
  const at = wordsOf(text).map(({ from, to }): number => {
    while (k + 1 < places.length && places[k][1] <= from) k++;
    const [begins, ends] = places[k];
    const next = words[k + 1];
    const first = k !== last;
    last = k;
    if (first || next === undefined || to > ends) return words[k];
    return Math.round(words[k] + ((from - begins) / (ends - begins)) * (next - words[k]));
  });
  return timedWords(text, at);
}

/** Seconds from the word to the press of somebody who taps along, and how far off that is at the most. */
const LATE = 0.2;
const ABOUT = 0.35;

/**
 * The frame a caption begins at when somebody has pressed a key at `frame` for it: a little before, since
 * everybody is late by about the same, and where somebody begins to speak if that is near. `rate` is how
 * fast the film was played meanwhile.
 */
export function tappedAt(frame: number, speech: readonly Span[], fps: number, rate = 1): number {
  const aim = frame - LATE * rate * fps;
  let best = Math.max(0, Math.round(aim));
  let off = ABOUT * Math.max(0.5, rate) * fps;
  for (const [from] of speech) {
    if (Math.abs(from - aim) >= off) continue;
    off = Math.abs(from - aim);
    best = from;
  }
  return best;
}

/** Sounds in brackets that are captions of their own keep being that: each gets what lies beside it. */
function kept(made: Made[], begin: number): Made[] {
  made.forEach((m, i) => {
    if (!m.note) return;
    const from = i ? made[i - 1].to : begin;
    const next = made.slice(i + 1).find((other) => !other.note);
    const count = made.slice(i).findIndex((other) => !other.note);
    const each = next ? Math.max(0, next.from - from) / Math.max(1, count) : NOTED[1];
    m.from = from;
    m.to = from + Math.min(NOTED[1], each);
  });
  return made;
}
