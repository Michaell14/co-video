/**
 * Reading a text that somebody has spoken, or is going to: its words, how long each takes to say, where a
 * speaker is likely to stop, and where a line of a subtitle can end without tearing apart what belongs
 * together. When the words are said is in `lineUp.ts`.
 *
 * Everything here goes by what is written. A language is told by its small words, and only to know those:
 * a text in one that is not in the list is broken at its signs and spaces.
 */

/** What ends with a word, by how likely somebody stops behind it. */
export type Stop = 'none' | 'comma' | 'part' | 'end' | 'block';

export interface ScriptWord {
  /** As it is written, with the signs that hang on to it. */
  text: string;
  /** What stands between it and the next one: a space, or nothing. */
  glue: string;
  /** How long it takes to say, where a usual syllable is about 1. A sound in brackets takes nothing. */
  length: number;
  stop: Stop;
  /** What it costs to end a line behind it: 0 at the end of a sentence, 16 between "the" and its word. */
  tear: number;
}

/** What stands together: a paragraph, what one speaker says, or a sound in brackets on a line of its own. */
export interface ScriptBlock {
  words: ScriptWord[];
  /** Another speaker begins here. */
  turn: boolean;
  /** Nobody says it: `[applause]`. */
  note: boolean;
}

export interface Script {
  blocks: ScriptBlock[];
  /** The names in front of what somebody says (`ANNA:`), which are not spoken and were left out. */
  names: string[];
}

// ─────────────────────────────────────────────────────────── the signs ──

const LETTER = /[\p{L}\p{N}]/u;
/** Signs that belong to the word after them when they stand alone, and those that end a quotation. */
const OPENERS = /^[\p{Ps}\p{Pi}"'„‚¿¡#$€£«]+$/u;
const CLOSERS = /[\p{Pe}\p{Pf}"'»“”’]+$/u;
/** A dash, or a bullet, that a speaker begins with. */
const TURN = /^\s*[-\u2010-\u2015\u2212•]+\s*(?=\S)/;
const NOTE = /^(\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】|［[^］]*］|\*[^*\s][^*]*\*)$/;
/** What stands for music when nothing else does. */
const MUSIC = /[♪♫]/;
/** Scripts that write their words without a space in between. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const BY_SPACE = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** Signs that take as much room as a syllable and more: 42 letters on a line are 16 of these. */
const BROAD =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\u30fb-\u30ff\uff00-\uff60\uffe0-\uffe6]/u;
const WIDE = 42 / 16;
/** What takes no room of its own: accents, and the vowels that are written over and under a letter. */
const MARKS = /[\p{Mn}\p{Me}\p{Cf}]/u;

/**
 * What a program that parts Chinese and Japanese into words gives as one, and nobody says or reads as one:
 * the ending of a verb, the little word behind a noun.
 */
const CLINGS =
  /^(?!この|その|あの|どの|また|もう|いい|こと|もの|ため)[\p{Script=Hiragana}ー]{1,2}$|^[的地得了着过吗呢吧啊们]$/u;

const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'word' })
    : null;

/** How much room a text takes on a line, in letters of a usual kind. */
export function widthOf(text: string): number {
  let sum = 0;
  for (const c of text)
    sum += BROAD.test(c) || /\p{Emoji_Presentation}/u.test(c) ? WIDE : MARKS.test(c) ? 0 : 1;
  return sum;
}

/**
 * Where the words of a text stand, as `[from, to)` in it, each with the signs that hang on to it. It is
 * these that light up one after the other, and `CaptionLine.words` has a number for each.
 */
export function wordPlaces(text: string): [number, number][] {
  const out: [number, number][] = [];
  /** Signs that wait for the word they belong to. */
  let open = -1;
  const add = (from: number, to: number): void => {
    const piece = text.slice(from, to);
    const last = out[out.length - 1];
    const newLine = last && text.slice(last[1], from).includes('\n');
    if (LETTER.test(piece) || /\p{Emoji_Presentation}/u.test(piece)) {
      out.push([open < 0 ? from : open, to]);
      open = -1;
    } else if (open < 0 && (!last || newLine || (OPENERS.test(piece) && /\s|^$/.test(text[from - 1] ?? ''))))
      open = from;
    else if (open < 0) last[1] = to;
  };
  for (const { 0: chunk, index } of text.matchAll(/\S+/g)) {
    if (!UNSPACED.test(chunk)) {
      // A dash between two words lets go of the second.
      let from = 0;
      for (const { 0: dash, index: at } of chunk.matchAll(
        /(?<=[\p{L}\p{N}\p{P}])[\u2014\u2013…]+(?=[\p{L}\p{Pi}])/gu,
      )) {
        add(index + from, index + at + dash.length);
        from = at + dash.length;
      }
      add(index + from, index + chunk.length);
      continue;
    }
    let from = 0;
    const pieces = segmenter ? Array.from(segmenter.segment(chunk), (s) => s.segment) : Array.from(chunk);
    for (const piece of pieces) {
      const opens = /^[\p{Ps}\p{Pi}]+$/u.test(piece);
      const last = out[out.length - 1];
      const at = index + from;
      if (CLINGS.test(piece) && open < 0 && last?.[1] === at && /[\p{L}\p{N}\p{Pe}]/u.test(text[at - 1]))
        last[1] = at + piece.length;
      else if (opens && open < 0) open = at;
      else if (!opens || open < 0) add(at, at + piece.length);
      from += piece.length;
    }
  }
  const last = out[out.length - 1];
  if (open >= 0 && last) last[1] = text.trimEnd().length;
  else if (open >= 0 && MUSIC.test(text)) out.push([open, text.trimEnd().length]);
  return out;
}

// ─────────────────────────────────────────────────────── the languages ──

/** Words of a language that no line ends with (`the`), and those a line likes to begin with (`because`). */
interface Habits {
  hold: ReadonlySet<string>;
  open: ReadonlySet<string>;
}

const habits = (hold: string, open: string): Habits => ({
  hold: new Set(hold.split(' ')),
  open: new Set(open.split(' ')),
});

const LANGUAGES: Readonly<Record<string, Habits>> = {
  en: habits(
    'a an the of to in on at by for from with into as my your his her its our their this that these those is are was were be not no very mr mrs ms dr and or but if than i we they he she you who which',
    'and but or so because that which who when while where if than to with without for from after before although though until since as into about',
  ),
  de: habits(
    'der die das den dem des ein eine einen einem einer eines im in am an auf aus bei mit nach von vom zu zum zur für über unter um durch mein meine dein seine ihre unser kein keine nicht sehr und oder aber dass ist sind war ich du er sie es wir ihr herr frau dr',
    'und aber oder denn sondern dass weil wenn als ob damit obwohl während bevor nachdem wo wie was mit ohne für von nach um bis',
  ),
  fr: habits(
    "le la les un une des du de d' l' au aux à en dans par pour sur sous avec sans chez mon ma mes ton ta tes son sa ses notre votre leur ce cet cette ces ne pas très et ou mais que qui je tu il elle on nous vous ils elles est sont m mme",
    'et mais ou car donc que qui dont où quand lorsque si parce puisque comme pour avec sans dans sur depuis pendant afin',
  ),
  es: habits(
    'el la los las un una unos unas de del al a en con por para sin sobre mi tu su sus nuestro este esta estos ese esa no muy y e o pero que se lo le es son era yo',
    'y e o pero porque que cuando donde como si aunque mientras para con sin por en desde hasta sino pues',
  ),
  it: habits(
    'il lo la i gli le un uno una di del della dei delle al alla a in nel nella con per su da dal mio mia tuo suo sua questo questa non molto e o ma che si è sono era ho io',
    'e o ma perché che quando dove come se anche mentre per con senza da in su fino però quindi',
  ),
  pt: habits(
    'o a os as um uma uns umas de do da dos das ao à em no na nos nas com por para sem meu minha seu sua este esta esse não muito e ou mas que se é são era eu',
    'e ou mas porque que quando onde como se embora enquanto para com sem por em desde até então',
  ),
  nl: habits(
    'de het een van in op aan bij met naar uit voor door over om te mijn jouw zijn haar ons onze hun deze dit die dat niet geen heel en of maar is was ik je we ze',
    'en maar of want omdat als toen terwijl hoewel voordat nadat zodat met zonder voor om tot waar',
  ),
  pl: habits(
    'w we z ze na do od po przy dla o u i a ale lub nie bardzo mój moja ten ta to te jest są był się',
    'i a ale lub oraz bo że gdy kiedy jeśli ponieważ który która które żeby aby więc z bez dla do od',
  ),
  ru: habits(
    'в во с со на к ко от до по при для о об у и а но или не очень мой моя этот эта это',
    'и а но или потому что когда если который которая которые чтобы хотя пока где как для без после',
  ),
};

/** The language most of the small words are of, or null where hardly any is known. */
export function languageOf(words: readonly string[]): string | null {
  let best: string | null = null;
  let most = Math.max(1, words.length * 0.12);
  for (const [name, { hold }] of Object.entries(LANGUAGES)) {
    const n = words.reduce((sum, w) => sum + (hold.has(w) ? 1 : 0), 0);
    if (n > most) [best, most] = [name, n];
  }
  return best;
}

/** Short forms whose full stop ends no sentence. One that ends a list (`etc.`) can end the sentence with it. */
const SHORT = new Set(
  (
    'mr mrs ms dr prof st vs eg ie approx inc ltd jr sr ' +
    'bzw ca evtl ggf inkl nr str tel vgl sog geb zzgl bspw hr fr ' +
    'm mme mlle env av sra srta ud uds dott sig avv pag núm gen bijv dhr mevr np ul г ул им'
  ).split(' '),
);
/** Short forms that are words as well (`He said no.`), and stand in front of a number when they are none. */
const NUMBERED = new Set(['no', 'art', 'vol', 'fig', 'abs']);

const bare = (word: string): string => word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
/** Begins with a small letter, and not with a sound in brackets. */
const LOWER = /^[^\p{L}\p{N}[(（【［]*\p{Ll}/u;
const CAPITAL = /^\p{Lu}\p{Ll}/u;

/** Whether somebody stops behind `word`, by the sign it ends with and by what comes next. */
function stopOf(word: string, next: string, glue = ' '): Stop {
  const text = word.replace(CLOSERS, '').trimEnd() || word;
  const sign = text[text.length - 1];
  if ('。！？｡؟۔।॥።។៕။།։'.includes(sign)) return 'end';
  // `“Really?” he said.` and `well… yes` go on. What is a semicolon elsewhere is a question in Greek.
  const asks = '!?…'.includes(sign) || /\p{Script=Greek}[;\u037e]$/u.test(text);
  if (asks) return LOWER.test(next) ? 'part' : 'end';
  if (sign === '.') {
    if (/\.\.$/.test(text)) return LOWER.test(next) ? 'part' : 'end';
    if (LOWER.test(next)) return 'none';
    const name = bare(text);
    // An initial, a date (`3. Mai`), `z. B.`, `U.S.`, `Dr.`
    if (/^(\p{L}|\d{1,2})$/u.test(name) || (NUMBERED.has(name) && /^\d/.test(next))) return 'none';
    return /^\p{L}(\.\s?\p{L})+$/u.test(name) || SHORT.has(name) ? 'none' : 'end';
  }
  if (';:；：'.includes(sign) || /\s[-\u2010-\u2015]+$|[\u2013\u2014]$/.test(text)) return 'part';
  // Thai and its neighbours write a space where something ends.
  const spaced = glue === ' ' && BY_SPACE.test(sign) && BY_SPACE.test(next);
  return spaced || ',、，،'.includes(sign) ? 'comma' : 'none';
}

/** What it costs to end a line between two words of a text without spaces, by what the first ends with. */
function tearUnspaced(word: string): number {
  if (/[的の]$/u.test(word)) return 9;
  return /[はがをにでともへ了]$|から$|まで$|ので$|けど$/u.test(word) ? 4 : 7;
}

function tearOf(
  word: string,
  glue: string,
  next: string,
  stop: Stop,
  first: boolean,
  habit?: Habits,
): number {
  if (stop === 'end' || stop === 'block') return 0;
  if (stop === 'part') return 1;
  if (stop === 'comma') return 2;
  if (!glue && UNSPACED.test(next)) return tearUnspaced(word);
  if (UNSPACED.test(word) && UNSPACED.test(next)) return 2;
  const [a, b] = [bare(word), bare(next)];
  if (habit?.hold.has(a) || habit?.open.has(a) || /['’]$/.test(word)) return 16;
  if (/^\p{L}\.$/u.test(word)) return 16;
  // A number and what is counted, and the two names of somebody.
  if (/^\d[\d.,]*$/.test(a) || (!first && CAPITAL.test(word) && CAPITAL.test(next))) return 12;
  return habit?.open.has(b) ? 3.5 : 7;
}

// ───────────────────────────────────────────────── how long it is said ──

const VOWELS = /[aeiouyàáâãäåæèéêëìíîïòóôõöøœùúûüýÿąęıőűůěаеёиоуыэюяіїєαεηιουωάέήίόύώ]+/giu;
const LATIN = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/u;

/**
 * How long a word takes to say, by its syllables and its letters. The unit is about a fifth of a second
 * for most people, but only the lengths of words beside one another count.
 */
export function spokenLength(word: string, language: string | null = null): number {
  const text = word.normalize('NFC');
  const signs = (text.match(/[%€$£&+=@§°]/gu) ?? []).length * 1.8;
  if (!LETTER.test(text)) return signs;
  const small = LANGUAGES[language ?? '']?.hold.has(bare(text));
  let sum = signs;
  for (const [part] of text.matchAll(/\p{N}+|\p{L}[\p{L}\p{M}'’]*/gu)) {
    if (/\p{N}/u.test(part)) {
      // A nought in the middle of a number is mostly not said: 2005, 100, 1000.
      for (const c of part) sum += c === '0' ? 0.5 : 1.7;
      continue;
    }
    if (LATIN.test(part)) {
      const letters = part.replace(/[^\p{L}]/gu, '').length;
      const groups = part.match(VOWELS)?.length ?? 0;
      // Letters that are said one by one: `BMW`, `USB`.
      if (letters > 1 && letters <= 5 && part === part.toUpperCase() && (letters <= 3 || !groups)) {
        sum += letters * 1.2;
        continue;
      }
      const silent = (language === 'en' || language === 'fr') && groups > 1 && /[^aeiouylr]es?$/i.test(part);
      sum += 0.5 * Math.max(1, groups - (silent ? 1 : 0)) + 0.2 * letters;
      continue;
    }
    for (const c of part) {
      if (MARKS.test(c) || /\p{M}/u.test(c)) continue;
      if (/[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ]/u.test(c)) continue;
      if (/[\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(c)) sum += 0.7;
      else if (/[\p{Script=Han}\p{Script=Hangul}]/u.test(c)) sum += 1.1;
      // Arabic and Hebrew leave most vowels out, the scripts of India have one in every letter.
      else if (/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(c)) sum += 0.55;
      else sum += UNSPACED.test(c) ? 0.4 : 0.85;
    }
  }
  return small ? 0.75 * sum : sum;
}

// ──────────────────────────────────────────────────────────── the text ──

/** A line this long, in letters, can have been broken by the program it was written with, and by nobody. */
const WRAPPED = 50;

/** The lines of a paragraph, those a program has broken joined again: the next word had no room there. */
function unwrapped(lines: readonly string[]): string[] {
  const longest = Math.max(...lines.map(widthOf));
  if (longest < WRAPPED || lines.length < 2) return [...lines];
  const names = namesIn(lines);
  const out: string[] = [];
  lines.forEach((line, i) => {
    const before = lines[i - 1];
    const room = before && widthOf(before) + 1 + widthOf(line.split(/\s/, 1)[0]) <= longest;
    const begins = TURN.test(line) || NOTE.test(line) || names.has(NAME.exec(line)?.[1] ?? '');
    if (!before || room || begins) out.push(line);
    else out[out.length - 1] += UNSPACED.test(before.at(-1)!) && UNSPACED.test(line[0]) ? line : ` ${line}`;
  });
  return out;
}

const NAME = /^(\p{L}[\p{L}\p{N}.'’ -]{0,30}?)\s?[:：]\s+(?=\S)/u;

/** The names that stand in front of what somebody says: in capitals, or several that take turns. */
function namesIn(lines: readonly string[]): Set<string> {
  const times = new Map<string, number>();
  for (const line of lines) {
    const name = NAME.exec(line)?.[1];
    if (name && name.split(' ').length <= 3) times.set(name, (times.get(name) ?? 0) + 1);
  }
  const often = [...times].filter(([, n]) => n > 1).map(([name]) => name);
  return new Set(
    [...times.keys()].filter((name) =>
      /\p{Lu}{2}/u.test(name) && name === name.toUpperCase()
        ? true
        : often.length > 1 && often.includes(name),
    ),
  );
}

/** Whether what stands in brackets in the middle of a text is a sound: a few words, and no part of a sentence. */
function isNote(text: string, before: string, after: string): boolean {
  if (/^[[【［]/.test(text)) return true;
  const inside = text.slice(1, -1).trim();
  if (wordPlaces(inside).length > 4 || /[.!?。！？]$/.test(inside)) return false;
  const begins = !before.trim() || ['end', 'part'].includes(stopOf(before.trimEnd(), 'A'));
  return begins && !LOWER.test(after);
}

/**
 * The words of one stretch of text, with where somebody stops and what it costs to end a line there.
 * `after` is the text that goes on behind it, and null when what comes there is something else.
 */
function wordsOf(text: string, language: string | null, after: string | null = null): ScriptWord[] {
  const silent: [number, number][] = [];
  for (const found of text.matchAll(/\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】|［[^］]*］/g)) {
    const end = found.index + found[0].length;
    if (isNote(found[0], text.slice(0, found.index), text.slice(end))) silent.push([found.index, end]);
  }
  const places = wordPlaces(text);
  const habit = LANGUAGES[language ?? ''];
  let first = true;
  return places.map(([from, to], i) => {
    const word = text.slice(from, to);
    const [then, thenTo] = places[i + 1] ?? [text.length, text.length];
    const last = i + 1 === places.length;
    const next = last ? (after ?? '') : text.slice(then, thenTo);
    const glue = !last && then > to ? ' ' : '';
    const note = silent.find(([a, b]) => from >= a - 1 && from < b);
    const inside = !!note && then < note[1];
    const stop: Stop =
      last && after === null ? 'block' : inside ? 'none' : note ? 'comma' : stopOf(word, next, glue);
    const tear = inside ? 16 : tearOf(word, glue, next, stop, first, habit);
    first = stop === 'end' || stop === 'part';
    return { text: word, glue, length: note ? 0 : spokenLength(word, language), stop, tear };
  });
}

/** What a text says, by paragraphs, speakers and sounds. */
export function readScript(text: string): Script {
  const clean = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?|[\v\f\u2028\u2029]/g, '\n')
    .replace(/\u00ad|\u200b/g, '')
    .replace(/[^\S\n]+/g, ' ');
  const lines = clean
    .split(/\n\s*\n/)
    .map((part) =>
      part
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
    )
    .filter((part) => part.length)
    .flatMap(unwrapped);
  const names = namesIn(lines);
  const language = languageOf(clean.toLowerCase().split(/[^\p{L}]+/u));
  const blocks: ScriptBlock[] = [];
  let speaker = '';
  for (let line of lines) {
    let turn = TURN.test(line);
    if (turn) line = line.replace(TURN, '');
    const name = NAME.exec(line)?.[1];
    if (name && names.has(name)) {
      line = line.slice(NAME.exec(line)![0].length);
      turn = name !== speaker;
      speaker = name;
    }
    const words = wordsOf(line, language);
    if (!words.length) continue;
    const inBrackets = NOTE.test(line);
    const note =
      !LETTER.test(line) ||
      (inBrackets && words.every((w) => !w.length)) ||
      (inBrackets && isNote(line, '', ''));
    if (note) for (const w of words) w.length = 0;
    blocks.push({ words, turn: turn && !note, note });
  }
  return { blocks, names: [...names] };
}

/**
 * The words of captions that are there already, one list for each. A second line goes on with the first,
 * and one caption with the one before. Where `note` stands, all of it is a sound that nobody says.
 */
export function readLines(texts: readonly string[]): { words: ScriptWord[]; note: boolean }[] {
  const language = languageOf(
    texts
      .join(' ')
      .toLowerCase()
      .split(/[^\p{L}]+/u),
  );
  // The dashes that tell two speakers apart are no words, and neither is a break between two lines.
  const plain = texts.map((text) =>
    text
      .replace(/(^|\n)\s*[-\u2010-\u2015\u2212]+\s*/g, '$1')
      .replace(/(.)\n+(.)/gu, (_, a: string, b: string) =>
        UNSPACED.test(a) && UNSPACED.test(b) ? a + b : `${a} ${b}`,
      )
      .trim(),
  );
  return plain.map((text, i) => {
    const words = wordsOf(text, language, i + 1 < plain.length ? plain[i + 1] : null);
    return { words, note: words.every((w) => !w.length) };
  });
}
