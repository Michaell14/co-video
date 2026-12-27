/** SubRip (.srt) and WebVTT subtitle parsing / serialisation. */
import { MAIN } from './defaults';
import { everySequence, reaches } from './sequences';
import type { Project } from './types';

/**
 * What programs on Windows wrote before they wrote Unicode, by the language of the computer: what
 * browsers take a page for that does not say. Anything else is the alphabet of Western Europe.
 */
const LEGACY: Record<string, string> = {
  'windows-1250': 'cs hr hu pl ro sk sl',
  'windows-1251': 'be bg kk ky mk mn ru sr tg tt uk',
  'windows-1253': 'el',
  'windows-1254': 'az ku tr',
  'windows-1255': 'he yi',
  'windows-1256': 'ar fa ur',
  'windows-1257': 'et lt lv',
  'windows-1258': 'vi',
  'windows-874': 'th',
  shift_jis: 'ja',
  'euc-kr': 'ko',
};

function legacyOf(language: string): string {
  const [name, ...rest] = language.toLowerCase().split('-');
  if (name === 'zh') return rest.some((r) => ['tw', 'hk', 'mo', 'hant'].includes(r)) ? 'big5' : 'gb18030';
  return Object.keys(LEGACY).find((e) => LEGACY[e].split(' ').includes(name)) ?? 'windows-1252';
}

/**
 * The text of a subtitle file. It may say how it is written by its first bytes; UTF-16 without them
 * is told by the zeros between its figures. What is not UTF-8 then is from an older program, and
 * `language`, that of whoever opens it, says which letters it has.
 */
export function decodeSubtitles(bytes: Uint8Array, language = ''): string {
  const read = (encoding: string, fatal = false): string =>
    new TextDecoder(encoding, { fatal }).decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return read('utf-16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return read('utf-16be');
  const zeros = [0, 0];
  bytes.subarray(0, 1000).forEach((b, i) => b === 0 && zeros[i % 2]++);
  if (zeros[0] !== zeros[1]) return read(zeros[1] > zeros[0] ? 'utf-16le' : 'utf-16be');
  for (const encoding of ['utf-8', legacyOf(language)])
    try {
      return read(encoding, true);
    } catch {
      // Not written in this one.
    }
  return read('windows-1252');
}

export interface Cue {
  /** Seconds. */
  start: number;
  end: number;
  text: string;
}

/** `1:02:03,4`, with or without the fraction, or `02:03.4`: hours, minutes, seconds and the fraction. */
const TIME = String.raw`(-)?(?:(\d+):(\d{1,2}):(\d{1,2})(?:[,.](\d{1,3})\d*)?|(\d+):(\d{2})[,.](\d{1,3})\d*)`;

/** A timing line and nothing else: `start --> end`, optionally followed by where the cue stands. */
const TIMING = new RegExp(`^\\s*${TIME}\\s*-->\\s*${TIME}(?:\\s.*)?$`);

/** The seconds that eight groups of `TIMING` stand for. A programme that was moved forward can begin before zero. */
function secondsOf([minus, h, m, s, ms, m2, s2, ms2]: (string | undefined)[]): number {
  const whole = h === undefined ? +m2! * 60 + +s2! : +h * 3600 + +m! * 60 + +s!;
  const t = (whole * 1000 + +(ms ?? ms2 ?? '0').padEnd(3, '0')) / 1000;
  return minus ? -t : t;
}

/** What markup there is in subtitles, of HTML and of WebVTT with its times inside a line. Any other `<` is text. */
const TAG =
  /<\/?(?:(?:[bisu]|c|em|strong|ruby|rt)(?:\.[^\s<>]*)?|(?:v|lang|font|span|p|div)(?:[.\s][^<>]*)?|\d[\d:.]*)>/gi;
const ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
  nbsp: '\u00a0',
  lrm: '\u200e',
  rlm: '\u200f',
  amp: '&',
};

/** The words of a cue without its markup, a line for each line that has any. */
const wordsOf = (lines: readonly string[]): string =>
  lines
    .join('\n')
    .replace(/<br\s*\/?>/gi, '\n')
    // How a sign is read stands above it, and not behind it.
    .replace(/<rt[^<>]*>[^<]*/gi, '')
    .replace(TAG, '')
    .replace(/\{\\[^{}]*\}/g, '')
    .replace(/&([a-z]+|#39);/gi, (all, name: string) => ENTITIES[name.toLowerCase()] ?? all)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');

/** What a machine writes between two lines that roll is shown for no longer than this, in seconds. */
const ROLLS = 0.05;

/**
 * Captions made by a machine roll: YouTube writes each line three times, as it is spoken, for a
 * hundredth of a second by itself, and once more above the line after it. Each line is taken once,
 * for as long as it is spoken. That it stands by itself for a moment is what gives them away.
 */
function unrolled(cues: readonly Cue[]): Cue[] {
  const out: Cue[] = [];
  /** The line that has been shown and may stand above the next one. */
  let above: string | null = null;
  for (const cue of cues) {
    const last = out[out.length - 1];
    const goesOn = last && Math.abs(cue.start - last.end) <= ROLLS;
    const moment = cue.end - cue.start <= ROLLS;
    if (goesOn && moment && `\n${last.text}`.endsWith(`\n${cue.text}`)) above = cue.text;
    else if (!goesOn || above === null || cue.text !== above) {
      const again = goesOn && above !== null && cue.text.startsWith(`${above}\n`);
      out.push(again ? { ...cue, text: cue.text.slice(above!.length + 1) } : { ...cue });
      above = null;
      continue;
    }
    // The line stays where it is.
    last.end = Math.max(last.end, cue.end);
  }
  return out;
}

/** Parses SRT or WebVTT. Unknown lines are skipped rather than failing the whole file. */
export function parseSubtitles(text: string): Cue[] {
  const cues: Cue[] = [];
  let open: { start: number; end: number; lines: string[] } | null = null;
  const close = (): void => {
    if (!open) return;
    const body = wordsOf(open.lines);
    if (body) cues.push({ start: open.start, end: open.end, text: body });
    open = null;
  };
  const lines = text
    .replace(/^\uFEFF/, '')
    // Twice through a program that writes the line ends of Windows, a line ends in `\r\r\n`.
    .replace(/\r+\n|[\r\v\u2028\u2029]/g, '\n')
    .split('\n');
  const vtt = lines[0].startsWith('WEBVTT');
  const isBlank = (i: number): boolean => !lines[i]?.trim();
  const isCount = (i: number): boolean => /^\s*\d+\s*$/.test(lines[i] ?? '');
  // What stands before a timing line (a number, a name, the header) and a block without a usable one
  // is passed over.
  lines.forEach((line, i) => {
    const timing = TIMING.exec(line);
    // Inside a cue only an unmistakable timing line begins the next one, for files that lost their
    // blank lines. An arrow in the text stays text, but where a cue has to begin.
    if (timing || (line.includes('-->') && (isBlank(i - 1) || (isCount(i - 1) && isBlank(i - 2))))) {
      // The number above the timing line counts that cue. It is not the last line of the one before.
      if (isCount(i - 1)) open?.lines.pop();
      close();
      const start = timing && Math.max(0, secondsOf(timing.slice(1, 9)));
      const end = timing && secondsOf(timing.slice(9));
      if (start !== null && end !== null && end > start) open = { start, end, lines: [] };
    } else if (!isBlank(i)) open?.lines.push(line);
    // A blank line ends a cue of WebVTT, where notes and styles may follow. One that holds a space
    // can stand for an empty first line. In SubRip, where nothing else can follow, a cue goes on to the next.
    else if (vtt && (line === '' || open?.lines.length)) close();
  });
  close();
  return unrolled(cues.sort((x, y) => x.start - y.start));
}

function fmt(t: number, sep: string): string {
  const ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const r = ms % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(r, 3)}`;
}

/** The cues as they are written: a blank line would end one for whoever reads the file, and one without words is none. */
const written = (cues: readonly Cue[]): Cue[] =>
  cues
    .map((c) => ({
      ...c,
      text: c.text
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .join('\n'),
    }))
    .filter((c) => c.text);

export function toSrt(cues: Cue[]): string {
  return written(cues)
    .map((c, i) => `${i + 1}\n${fmt(c.start, ',')} --> ${fmt(c.end, ',')}\n${c.text}\n`)
    .join('\n');
}

export function toVtt(cues: Cue[]): string {
  const safe = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return (
    'WEBVTT\n\n' +
    written(cues)
      .map((c) => `${fmt(c.start, '.')} --> ${fmt(c.end, '.')}\n${safe(c.text)}\n`)
      .join('\n')
  );
}

/**
 * How many titles lie inside the compound clips of a project: enabled text clips in the sequences
 * that its main timeline leads to. Subtitles are written from the main timeline alone, at its own
 * times, so these are not among them.
 */
export function titlesInCompounds(p: Project): number {
  let n = 0;
  for (const s of Object.values(everySequence(p))) {
    if (s.id === MAIN || !reaches(p, MAIN, s.id)) continue;
    for (const c of Object.values(s.clips)) if (c.type === 'text' && c.text && c.enabled) n++;
  }
  return n;
}

/** What to tell the person who exports subtitles about the titles inside compound clips, if there are any. */
export function srtNotice(p: Project): string | null {
  const n = titlesInCompounds(p);
  if (n === 0) return null;
  return n === 1
    ? '1 title inside a compound clip is left out of the subtitles.'
    : `${n} titles inside compound clips are left out of the subtitles.`;
}
