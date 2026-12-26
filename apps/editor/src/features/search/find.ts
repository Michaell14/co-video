/** Finding things by what someone types: the one search of the editor. The words are in `words.ts`. */
import { WORDS } from './words';

/** Something that can be looked for. `key` is its place in the word list. */
export interface Findable {
  key: string;
  name: string;
  description?: string;
  /** Keys whose words count for it too, such as those of its group. */
  under?: string[];
}

/** Words that say nothing about what is looked for. Left out of a query unless it has no others. */
const EMPTY = new Set(
  (
    'a an the and or of to in on at for with my i do can how make add put get it is ' +
    'its this that so want need would please mode'
  ).split(' '),
);

/**
 * What nearly everything here is about or does: "cut clip" and "vertical video" ask for a cut and for
 * an upright frame, and "change font" for the font. Next to a word that says more, one of these need
 * not be there.
 */
const WEAK = new Set('clip clips video videos selected change edit apply create use'.split(' '));

/** Text as it is compared: small letters, no accents, `&` for and, one spelling where British and American differ. */
export function fold(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f'’]/g, '')
      .replace(/\bb\s*[&/]\s*w\b/g, 'bw')
      .replace(/&/g, ' and ')
      .replace(/colour/g, 'color')
      .replace(/centre/g, 'center')
      .replace(/grey/g, 'gray')
      .replace(/analogue/g, 'analog')
      .replace(/\bcos(y|ier|iest)\b/g, 'coz$1')
      .replace(/is(e|ed|er|ing|ation)\b/g, 'iz$1')
      .replace(/[^\p{L}\p{N}:]+/gu, ' ')
      // In "9:16" a colon says something, after a word it does not.
      .replace(/:(?!\d)/g, ' ')
      .replace(/ +/g, ' ')
      .trim()
  );
}

/**
 * Whether a name has what was typed in it, whatever the accents and in either spelling. For a list
 * that is narrowed and keeps its order, such as the files of a project: `find` puts the likeliest first.
 */
export function holds(name: string, query: string): boolean {
  const typed = query.trim().toLowerCase();
  // As typed too: half a word ("colou") is not yet a spelling to fold.
  if (!typed || name.toLowerCase().includes(typed)) return true;
  const folded = fold(typed);
  return !!folded && fold(name).includes(folded);
}

const words = (text: string): string[] => fold(text).split(' ').filter(Boolean);

/** The words that say something, or all of them when none does. */
const said = (all: string[]): string[] => {
  const some = all.filter((w) => !EMPTY.has(w));
  return some.length ? some : all;
};

const phrase = (text: string): string => said(words(text)).join(' ');

/** A word without the ending of its plural. */
const single = (w: string): string => {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  return w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
};

/** Whether `a` becomes `b` with at most `most` letters left out, added, changed or swapped with the next. */
export function near(a: string, b: string, most: number): boolean {
  if (Math.abs(a.length - b.length) > most) return false;
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        next[j] = Math.min(next[j], before[j - 2] + 1);
    }
    before = row;
    row = next;
  }
  return row[b.length] <= most;
}

/** How well a word typed stands for a word of the thing: 0 not at all, 1 the same. */
function match(q: string, w: string, typos: boolean): number {
  if (q === w || single(q) === single(w)) return 1;
  if (w.startsWith(q)) return 0.8;
  if (q.length >= 3 && w.includes(q)) return 0.4;
  // A year or a size is not a slip of the hand for another one.
  if (!typos || q.length < 4 || /\d/.test(q)) return 0;
  const most = q.length >= 8 ? 2 : 1;
  // The first letter is hardly ever the wrong one, and taking it for right keeps strangers out.
  if (q[0] !== w[0]) return 0;
  // The whole word is the likelier one: "blak" is black and not the beginning of a blade.
  if (near(q, w, most)) return 0.3;
  return near(q, w.slice(0, q.length), most) ? 0.2 : 0;
}

/** Words as one, for what some write in one and others in two: "slowmotion", "water mark". */
const joined = (text: string): string => text.replace(/ /g, '');

interface Entry {
  name: string;
  nameWords: string[];
  phrases: string[];
  /** Its name and all it is called, each written as one word. */
  joined: Set<string>;
  also: string[];
  about: string[];
}
const entries = new Map<string, Entry>();
function entryOf(item: Findable): Entry {
  // The palette asks without descriptions, the library with them.
  const id = [item.key, item.name, item.description ?? '', ...(item.under ?? [])].join('\n');
  let e = entries.get(id);
  if (!e) {
    const lists = [item.key, ...(item.under ?? [])]
      .map((k) => WORDS[k] ?? '')
      .join(',')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    e = {
      name: phrase(item.name),
      nameWords: words(item.name),
      phrases: lists.map(phrase),
      joined: new Set([item.name, ...lists].map((text) => joined(fold(text)))),
      also: [...new Set(lists.flatMap((p) => said(words(p))))],
      about: said(words(item.description ?? '')),
    };
    entries.set(id, e);
  }
  return e;
}

const best = (q: string, list: string[], typos: boolean): number =>
  list.reduce((m, w) => Math.max(m, match(q, w, typos)), 0);

function score(e: Entry, asked: string[], typos: boolean): number {
  // As much as for being called just that.
  const whole = e.joined.has(asked.join('')) ? 130 : 0;
  // The words that must be met. One that is only expected here counts for a little where it is.
  const strong = asked.filter((q) => !WEAK.has(q));
  const must = strong.length ? strong : asked.slice(0, 1);
  let sum = 0;
  for (const q of must) {
    const s = Math.max(
      100 * best(q, e.nameWords, typos),
      80 * best(q, e.also, typos),
      30 * best(q, e.about, false),
    );
    if (s === 0) return whole;
    sum += s;
  }
  sum /= must.length;
  // Misspelt words are together in no name. Of two names with one in them, the one that says less besides.
  if (typos) sum += 5 / e.name.split(' ').length;
  for (const q of asked)
    if (!must.includes(q)) sum += 15 * Math.max(best(q, e.nameWords, false), best(q, e.also, false));
  return Math.max(whole, sum + Math.max(bonus(e, asked.join(' ')), bonus(e, must.join(' '))));
}

/** What a thing gains when the words are together in its name, or are one of the things it is called. */
function bonus(e: Entry, whole: string): number {
  if (e.name === whole) return 100;
  if (e.phrases.includes(whole)) return 50;
  // Wherever in the name: "blur" is a Gaussian Blur as much as it is a Blur Dissolve, and more than
  // it is something that is only looked for by that word. Of two such names, the one that says less
  // besides.
  if (e.name.startsWith(whole) || ` ${e.name} `.includes(` ${whole} `))
    return 40 + 5 / e.name.split(' ').length;
  return 0;
}

/** The items a person may mean by `query`, the likeliest first. Everything, as it came, for an empty one. */
export function find<T>(items: readonly T[], query: string, as: (item: T) => Findable): T[] {
  const asked = said(words(query));
  if (!asked.length) return query.trim() ? [] : [...items];
  // Typing errors are allowed for only where the words as typed lead nowhere.
  for (const typos of [false, true]) {
    const hits = items
      .map((item, i) => ({ item, i, s: score(entryOf(as(item)), asked, typos) }))
      .filter((h) => h.s > 0);
    if (hits.length) return hits.sort((a, b) => b.s - a.s || a.i - b.i).map((h) => h.item);
  }
  return [];
}
