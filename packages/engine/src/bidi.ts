/**
 * Where the parts of a line stand that is written in both directions, as Hebrew with an English name
 * in it is. A canvas draws such a line in the right order and does not say where it put what, and a
 * word that lights up has to be found in it.
 *
 * These are the rules of the Unicode bidirectional algorithm (UAX 9) for a line without the control
 * characters that set a direction by hand.
 */

/** A stretch of a line that is drawn in one direction, by its first character and the one after its last. */
export interface Run {
  from: number;
  to: number;
  rtl: boolean;
}

type Kind = 'L' | 'R' | 'AL' | 'EN' | 'AN' | 'ES' | 'ET' | 'CS' | 'ON';

/** Letters of the scripts that are written from right to left, and those of Arabic among them. */
const RIGHT = /[\u0590-\u08ff\u200f\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const ARABIC = /[\u0600-\u07bf\u0860-\u08ff\ufb50-\ufdff\ufe70-\ufefc\u{1ee00}-\u{1eeff}]/u;

function kindOf(c: string): Kind {
  if (/[0-9\u06f0-\u06f9\u00b2\u00b3\u00b9]/.test(c)) return 'EN';
  if (/[\u0660-\u0669\u066b\u066c]/.test(c)) return 'AN';
  if (/[+-]/.test(c)) return 'ES';
  if (/[#%\u00b0\u066a\u2030\u2031]|\p{Sc}/u.test(c)) return 'ET';
  if (/[,./:\u00a0\u060c\u202f]/.test(c)) return 'CS';
  if (c === '\u200e') return 'L';
  if (c === '\u200f') return 'R';
  if (!/[\p{L}\p{N}]/u.test(c)) return 'ON';
  return !RIGHT.test(c) ? 'L' : ARABIC.test(c) ? 'AL' : 'R';
}

type Side = 'L' | 'R' | 'EN' | 'AN' | 'ON';

const OPENING = '([{\u2329\u3008\u300a\u300c\u300e\u3010\u3014\u3016\u3018\u301a\uff08\uff3b\uff5b';
const CLOSING = ')]}\u232a\u3009\u300b\u300d\u300f\u3011\u3015\u3017\u3019\u301b\uff09\uff3d\uff5d';

/** The pairs of brackets of `line`, in the order they are opened. */
function bracketsOf(line: string): [open: number, close: number][] {
  const open: number[] = [];
  const pairs: [number, number][] = [];
  for (let i = 0; i < line.length; i++) {
    const closes = CLOSING.indexOf(line[i]);
    if (OPENING.includes(line[i])) open.push(i);
    if (closes < 0) continue;
    const at = open.findLastIndex((o) => OPENING.indexOf(line[o]) === closes);
    if (at >= 0) pairs.push([open.splice(at)[0], i]);
  }
  return pairs.sort((a, b) => a[0] - b[0]);
}

/**
 * Have both brackets of a pair run the same way: as the paragraph does when anything between them
 * does, and else as what is between them when that goes on from before the pair.
 */
function pairUp(line: string, kinds: Side[], rtl: boolean): void {
  const own: Side = rtl ? 'R' : 'L';
  const other: Side = rtl ? 'L' : 'R';
  const strong = (kind: Side): Side => (kind === 'EN' || kind === 'AN' ? 'R' : kind);
  for (const [open, close] of bracketsOf(line)) {
    const within = kinds.slice(open + 1, close).map(strong);
    const before =
      kinds
        .slice(0, open)
        .map(strong)
        .findLast((kind) => kind !== 'ON') ?? own;
    if (within.includes(own)) kinds[open] = kinds[close] = own;
    else if (within.includes(other)) kinds[open] = kinds[close] = before === other ? other : own;
  }
}

/** The kind of every character of `line`, with the rules for numbers and what stands beside them applied. */
function resolved(line: string, rtl: boolean): Side[] {
  const begins: Kind = rtl ? 'R' : 'L';
  const kinds: Kind[] = [];
  for (const c of line) {
    // A mark is of the letter it stands on, and what joins two characters of the one before it.
    const kind = /[\p{M}\u200d]/u.test(c) ? (kinds.at(-1) ?? begins) : kindOf(c);
    for (let i = 0; i < c.length; i++) kinds.push(kind);
  }
  let strong: Kind = begins;
  for (let i = 0; i < kinds.length; i++) {
    const kind = kinds[i];
    if (kind === 'L' || kind === 'R' || kind === 'AL') strong = kind;
    else if (kind === 'EN' && strong === 'AL') kinds[i] = 'AN';
  }
  for (let i = 1; i + 1 < kinds.length; i++) {
    const [before, kind, after] = [kinds[i - 1], kinds[i], kinds[i + 1]];
    if (before !== after) continue;
    if (kind === 'CS' && (before === 'EN' || before === 'AN')) kinds[i] = before;
    else if (kind === 'ES' && before === 'EN') kinds[i] = 'EN';
  }
  for (let i = 0; i < kinds.length; i++) {
    if (kinds[i] !== 'ET') continue;
    let end = i;
    while (kinds[end] === 'ET') end++;
    if (kinds[i - 1] === 'EN' || kinds[end] === 'EN') kinds.fill('EN', i, end);
    i = end - 1;
  }
  strong = begins;
  const sides = kinds.map((kind): Side => {
    if (kind === 'AL') kind = 'R';
    if (kind === 'L' || kind === 'R') strong = kind;
    if (kind === 'EN') return strong === 'L' ? 'L' : 'EN';
    return kind === 'L' || kind === 'R' || kind === 'AN' ? kind : 'ON';
  });
  pairUp(line, sides, rtl);
  return sides;
}

/**
 * The stretches of `line` from left to right as they are seen. `rtl` says that the paragraph runs
 * from right to left. A line in which nothing does is one stretch.
 */
export function runsOf(line: string, rtl: boolean): Run[] {
  if (!line) return [];
  if (!rtl && !RIGHT.test(line)) return [{ from: 0, to: line.length, rtl: false }];
  const kinds = resolved(line, rtl);
  const base = rtl ? 1 : 0;
  // Signs and white space go with what is on both sides of them when that is the same, numbers
  // counting as written from the right, and else with the paragraph. So white space at the end does.
  const side = (i: number): boolean => (i < 0 || i >= kinds.length ? rtl : kinds[i] !== 'L');
  const levels: number[] = [];
  for (let i = 0; i < kinds.length;) {
    let end = i + 1;
    if (kinds[i] === 'ON') while (kinds[end] === 'ON') end++;
    const kind = kinds[i];
    let level = base;
    if (kind === 'ON') {
      const right = side(i - 1) === side(end) ? side(end) : rtl;
      level = right === rtl ? base : base + 1;
    } else if (kind === 'R') level = 1;
    else if (kind === 'L') level = base * 2;
    else level = 2;
    while (i < end) levels[i++] = level;
  }
  const runs: (Run & { level: number })[] = [];
  levels.forEach((level, i) => {
    const last = runs.at(-1);
    if (last?.level === level) last.to = i + 1;
    else runs.push({ from: i, to: i + 1, rtl: level % 2 === 1, level });
  });
  for (let level = Math.max(...levels); level > 0; level--) {
    for (let i = 0; i < runs.length; i++) {
      let end = i;
      while (end < runs.length && runs[end].level >= level) end++;
      if (end - i > 1) runs.splice(i, end - i, ...runs.slice(i, end).reverse());
      i = Math.max(i, end - 1);
    }
  }
  return runs.map(({ from, to, rtl: right }) => ({ from, to, rtl: right }));
}
