/**
 * Rasterises generator clips (text, shapes, solids) with the Canvas 2D API.
 *
 * Output is always produced at the current render resolution so type stays crisp at 8K and cheap at
 * quarter-res preview. Results are cached by a content key; the compositor uploads them as textures.
 */
import { type Clip, type ShapeProps, type TextProps, wordsOf } from '@tandem/core';
import { runsOf } from './bidi';

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type Ctx2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** Longest canvas side that is safe to upload as a texture everywhere. */
const MAX_DIM = 8192;
const SHADOW_TILE = MAX_DIM / 2;

function makeCanvas(w: number, h: number): AnyCanvas {
  const cw = Math.max(2, Math.ceil(w));
  const ch = Math.max(2, Math.ceil(h));
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(cw, ch);
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  return c;
}

/**
 * Scale at which a `w` × `h` drawing is rasterised: 1, or less when it would not fit a texture.
 * Both axes shrink together, so an oversized block only loses sharpness, never its proportions.
 */
const fitScale = (w: number, h: number): number => Math.min(1, MAX_DIM / w, MAX_DIM / h);

let fontLoads = 0;
const fontListeners = new Set<() => void>();
if (typeof document !== 'undefined' && document.fonts) {
  document.fonts.addEventListener('loadingdone', () => {
    fontLoads++;
    for (const fn of Array.from(fontListeners)) fn();
  });
}

/**
 * Goes up each time fonts finish loading. Text measured or drawn under an earlier value may have
 * used a fallback face (title fonts load on first use), so anything cached from it is stale.
 */
export const fontEpoch = (): number => fontLoads;

/** Call `fn` whenever `fontEpoch` changes. Returns the function that unsubscribes it. */
export function onFontsLoaded(fn: () => void): () => void {
  fontListeners.add(fn);
  return () => fontListeners.delete(fn);
}

/** The families a title's text is set in, as CSS lists them: its own, then what stands in for it. */
export function fontStack(t: TextProps): string {
  return `"${t.font}", "Inter Variable", Inter, system-ui, sans-serif`;
}

export function fontSpec(t: TextProps, px: number): string {
  return `${t.italic ? 'italic ' : ''}${t.weight} ${px}px ${fontStack(t)}`;
}

/**
 * Wait for the typefaces of `texts`, which are fetched on first use: null when all of them are
 * there, which is so nearly always, and else a promise that ends when they are or cannot be had.
 * Whoever measures a title before its typeface is there measures another one.
 */
export function titleFonts(texts: Iterable<TextProps>): Promise<void> | null {
  if (typeof document === 'undefined' || !document.fonts) return null;
  const { fonts } = document;
  const missing = new Map<string, string>();
  for (const t of texts) {
    // The size makes no difference to the file. The words do: a typeface may be in several.
    const spec = fontSpec(t, 16);
    const words = t.uppercase ? t.content.toUpperCase() : t.content;
    if (!fonts.check(spec, words)) missing.set(spec, (missing.get(spec) ?? '') + words);
  }
  if (!missing.size) return null;
  const loads = Array.from(missing, ([spec, words]) => fonts.load(spec, words).catch(() => []));
  return Promise.all(loads).then(() => undefined);
}

/** A colour of the model as red, green, blue and how opaque it is, each from 0 to 1. */
export function rgba(hex: string): [number, number, number, number] {
  const part = (i: number): number => parseInt(hex.slice(i, i + 2), 16) / 255;
  return [part(1) || 0, part(3) || 0, part(5) || 0, hex.length > 7 ? part(7) || 0 : 1];
}

function hexA(hex: string, alpha: number): string {
  let h = hex.replace('#', '');
  if (h.length === 3)
    h = h
      .split('')
      .map((c) => c + c)
      .join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.max(0, Math.min(1, alpha))})`;
}

/** The points between which a gradient at `angle` degrees runs over a rectangle: `x0`, `y0`, `x1`, `y1`. */
export function gradientLine(
  x: number,
  y: number,
  w: number,
  h: number,
  angle: number,
): [number, number, number, number] {
  const a = (angle * Math.PI) / 180;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const r = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h) / 2;
  return [cx - Math.cos(a) * r, cy - Math.sin(a) * r, cx + Math.cos(a) * r, cy + Math.sin(a) * r];
}

function gradientFor(
  ctx: Ctx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  g: { from: string; to: string; angle: number },
) {
  const grad = ctx.createLinearGradient(...gradientLine(x, y, w, h, g.angle));
  grad.addColorStop(0, g.from);
  grad.addColorStop(1, g.to);
  return grad;
}

const segmenter: Intl.Segmenter | null =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/** Split into user-perceived characters so emoji and combining marks survive the typewriter. */
function graphemes(s: string): string[] {
  if (!segmenter) return Array.from(s);
  return Array.from(segmenter.segment(s), (x) => x.segment);
}

/**
 * White space that takes no room where a line ends: a space, a tab, the wide space of East Asian
 * text. A no-break space is not among it, nor are the spaces of a set width (see `breaksBetween`).
 */
const WHITE = /[ \t\u3000]/;

/** `line` without the white space it ends with. */
const withoutTrail = (line: string): string => line.replace(/[ \t\u3000]+$/, '');

const ASCII = /[!-~]/;
/**
 * What a line is broken after when a character beyond ASCII is next to it: hyphens, dashes and
 * the upright bar, and the spaces of a set width, which act like them.
 */
const BREAK_AFTER = /[-|\u2010\u2012\u2013\u1680\u2000-\u2006\u2008-\u200a\u205f]/;
const DASH = /[-\u2010\u2012\u2013]/;
/** Letters, and the signs that are set like letters. */
const WORD = /[\p{L}#&*<=>@^_`~]/u;
/** What ends a phrase or closes a bracket stays with what it follows, and so does a quotation mark. */
const CLINGS = /[!),./:;?\]}"'\u2018\u2019\u201c\u201d\u00ab\u00bb\u2039\u203a\u2026]/;
/** What opens a bracket, a quotation or a Spanish question stays with what follows it. */
const OPENS = /[([{"'\u2018-\u201a\u201c-\u201e\u00ab\u00bb\u2039\u203a\u00a1\u00bf]/;
/** No-break spaces, the no-break hyphen and the invisible characters that join words. */
const GLUE = /[\u00a0\u2007\u202f\u2011\u2060\ufeff]/;
/** Marks that belong to the character before them. */
const MARK = /[\p{M}\u200d]/u;
const EM_DASH = '\u2014';
const ELLIPSIS = '\u2026';

/**
 * Whether a line may be broken between `a` and `b`, two characters side by side that are not
 * white space. `before` is the character in front of `a`, if there is one.
 *
 * These are the rules Chromium wraps text by, as far as a title needs them: the field a title is
 * typed into lies over the title and is wrapped by the browser, and the two have to break alike.
 *
 * - Between two ASCII characters, all of the browser's rules: a line breaks after a hyphen and
 *   after a question mark unless what follows closes a phrase (`well-|known`, `watch?|v=1`, but
 *   `(-)` and `?!` stay whole), not between a minus sign and its number (`-5`, but `route-|66`),
 *   and before an opening bracket that follows punctuation (`a.|(b)`).
 * - With a character beyond ASCII on either side: after a hyphen, a dash, an ellipsis and a space
 *   of a set width; on both sides of an em dash; after `!`, `?`, `/` and `}`. Never before what
 *   clings to the character in front of it, nor after what opens something or glues two words
 *   together. A hyphen that begins a word stays with the word.
 *
 * Everything else counts as a letter: what is written without spaces between the words is looked at
 * before (see `breaksAt`). That leaves out what a browser does for the signs of currencies and units.
 */
function breaksBetween(before: string, a: string, b: string): boolean {
  if (ASCII.test(a) && ASCII.test(b)) {
    if (a === '-') return /[0-9]/.test(b) ? /[0-9A-Za-z]/.test(before) : !'!$),./:;?]}'.includes(b);
    if (a === '?') return !'!"\'),./:;?]}'.includes(b);
    return '(<[{'.includes(b) && '!"#%&)*+,.:;=>\\]|}~'.includes(a);
  }
  if (MARK.test(b) || CLINGS.test(b) || BREAK_AFTER.test(b) || OPENS.test(a) || GLUE.test(a)) return false;
  if (BREAK_AFTER.test(a)) {
    // A hyphen or a dash lets go of whatever follows, a no-break space included, unless it begins
    // a word: then it stays with the letters of that word.
    const begins = DASH.test(a) && (!before || WHITE.test(before));
    return !(begins && WORD.test(b));
  }
  if (GLUE.test(b) || (a === EM_DASH && b === EM_DASH)) return false;
  return a === EM_DASH || b === EM_DASH || a === ELLIPSIS || '!?/}'.includes(a);
}

/** Signs of East Asian text that no line begins with, and those that no line ends with. */
const STAYS_UP =
  /^[\u3001\u3002\u3005\u3009\u300b\u300d\u300f\u3011\u3015\u3017\u3019\u301b-\u301f\u303b\u309b-\u309e\u30a0\u30fb\u30fd\u30fe\uff01\uff09\uff0c\uff0e\uff1a\uff1b\uff1f\uff3d\uff5d\uff5e\uff60-\uff65]/;
const GOES_DOWN = /^[\u3008\u300a\u300c\u300e\u3010\u3014\u3016\u3018\u301a\uff08\uff3b\uff5b\uff5f]/;
/** Characters a line may be broken on either side of: those of Chinese, Japanese and Korean, and emoji. */
const STANDS_ALONE =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30fc\p{Script=Hangul}\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]|\p{Emoji_Presentation}|\ufe0f/u;
const eastern = (c: string): boolean => STANDS_ALONE.test(c) || STAYS_UP.test(c) || GOES_DOWN.test(c);
/** Scripts that have no spaces between the words, whose lines are broken between them all the same. */
const UNSPACED = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Where the words of a paragraph begin in such a script, and its characters where some are of several units. */
interface Seams {
  words: ReadonlySet<number> | null;
  units: ReadonlySet<number> | null;
}

function seamsOf(para: string): Seams {
  const starts = (granularity: 'word' | 'grapheme') =>
    new Set(Array.from(new Intl.Segmenter(undefined, { granularity }).segment(para), (x) => x.index));
  return {
    words: segmenter && UNSPACED.test(para) ? starts('word') : null,
    units: segmenter && /[\ud800-\udfff\ufe0f]/.test(para) ? starts('grapheme') : null,
  };
}

/**
 * Whether a line of `para` that begins at `from` may be broken in front of the character at `at`:
 * after a run of white space, or between two characters that let go of each other. What stands
 * before the line does not count, as it does not for a browser: a hyphen the line begins with
 * begins a word.
 */
function breaksAt(para: string, from: number, at: number, { words, units }: Seams): boolean {
  if (WHITE.test(para[at])) return false;
  if (WHITE.test(para[at - 1])) return true;
  if (units && !units.has(at)) return false;
  let start = at - 1;
  while (units && start > from && !units.has(start)) start--;
  let end = at + 1;
  while (units && end < para.length && !units.has(end)) end++;
  const a = para.slice(start, at);
  const b = para.slice(at, end);
  if (words && UNSPACED.test(a) && UNSPACED.test(b)) return words.has(at);
  if (eastern(a) || eastern(b)) {
    // A quotation in such a text holds on to what is quoted and lets go of what is around it.
    if (/[\u2018\u201c]/.test(b) && eastern(a) && eastern(para.slice(end, end + 2)))
      return !GOES_DOWN.test(a);
    const closed = /[\u2019\u201d]/.test(a) && start > from && eastern(para[start - 1]);
    if (STAYS_UP.test(b) || MARK.test(b[0]) || CLINGS.test(b) || BREAK_AFTER.test(b)) return false;
    if (closed && eastern(b)) return true;
    if (GOES_DOWN.test(a) || OPENS.test(a) || GLUE.test(a) || GLUE.test(b) || /[$\uffe5]/.test(a))
      return false;
    return b !== '%' || !STANDS_ALONE.test(a);
  }
  return breaksBetween(at - 2 >= from ? para[at - 2] : '', para[at - 1], para[at]);
}

/**
 * The lines `text` is set in when a line may be no wider than `maxWidth`: broken where it says so,
 * and where it has to be, at the places a browser breaks preformatted text (see `breaksBetween`).
 *
 * - White space never takes a line of its own. Where a line is broken, the white space there
 *   belongs to neither line. At the end of a paragraph it stays, and may reach over the edge of
 *   the box (see `layoutText` for how wide such a line counts).
 * - A hyphen or a dash a line is broken after stays on that line.
 * - What cannot be broken and is wider than the box is broken between characters, never inside
 *   one.
 * - Whether a word that ends at the edge of the box fits is decided as a browser decides it for a
 *   line set to `align` (see `setLines`).
 */
export function wrapLines(
  text: string,
  maxWidth: number | null,
  measure: (line: string) => number,
  align: TextProps['align'] = 'left',
): string[] {
  return maxWidth ? setLines(text, maxWidth, measure, align).map((l) => l.line) : text.split('\n');
}

/**
 * Whether a paragraph runs from right to left, as Hebrew and Arabic do: its first letter says so, as
 * it does in a field with `dir="auto"`. Figures, signs and spaces in front of it say nothing.
 */
const RIGHT_TO_LEFT =
  /^[^\p{L}\u200e\u200f]*(?=[\p{L}\u200f])[\u200f\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/** A line of a title, and how wide it is where what fits on it is decided. */
interface SetLine {
  line: string;
  /** Where it begins in the text. */
  at: number;
  fit: number;
  /** It is of a paragraph that runs from right to left. */
  rtl: boolean;
}

/**
 * `wrapLines` in a box, with the width each line was found to fit in.
 *
 * A browser decides whether a word fits by the line as it is set together with the white space
 * after it, and a font may kern that space against the last letter (Inter does after a full stop
 * or a comma): the line is then as wide as the two less the white space. Chromium counts that for
 * a space only in a line set from the left. A centred or right-aligned line is measured without
 * the spaces it ends in, and a tab is never kerned. A wide space of East Asian text is kerned
 * however the line is aligned.
 *
 * A line is drawn by its own width all the same, which can be wider than the box by that much
 * (see `layoutText`).
 */
function setLines(
  text: string,
  maxWidth: number,
  measure: (line: string) => number,
  align: TextProps['align'],
): SetLine[] {
  const fitting = (line: string): number => {
    const words = withoutTrail(line);
    const white = line.slice(words.length);
    const kerned = white[0] === '\u3000' || (white[0] === ' ' && align === 'left');
    return kerned ? measure(line) - measure(white) : measure(words);
  };
  const out: SetLine[] = [];
  const fits = (line: string): boolean => fitting(line) <= maxWidth;
  let begins = 0;
  for (const para of text.split('\n')) {
    const rtl = RIGHT_TO_LEFT.test(para);
    const seams = seamsOf(para);
    let from = 0;
    while (!fits(para.slice(from))) {
      // The last place the line can be broken at with all that stands before it inside the box,
      // and the first place it can be broken at.
      let last = 0;
      let first = para.length;
      for (let at = from + 1; at < para.length; at++) {
        if (!breaksAt(para, from, at, seams)) continue;
        if (first === para.length) first = at;
        if (!fits(para.slice(from, at))) break;
        last = at;
      }
      if (last) {
        const line = withoutTrail(para.slice(from, last));
        out.push({ line, at: begins + from, fit: fitting(para.slice(from, last)), rtl });
        from = last;
        continue;
      }
      // Not even the first piece of the line fits: as many of its characters as do, one at least.
      const piece = withoutTrail(para.slice(from, first));
      let line = '';
      for (const unit of graphemes(piece)) {
        if (line && measure(line + unit) > maxWidth) break;
        line += unit;
      }
      // A character wider than the box is all of its piece: the white space after it stays on
      // its line as well.
      const next = line === piece ? first : from + line.length;
      if (next === para.length) break;
      out.push({ line, at: begins + from, fit: measure(line), rtl });
      from = next;
    }
    out.push({ line: para.slice(from), at: begins + from, fit: fitting(para.slice(from)), rtl });
    begins += para.length + 1;
  }
  return out;
}

/**
 * How the text of a title is set: everything about its drawing that is measured rather than
 * painted. The rasteriser draws by it, the layer is laid out by its size, and the editor lays the
 * element a title is typed into over the title by the same numbers.
 */
export interface TextLayout {
  /** The font as a canvas takes it, and its size in pixels. */
  font: string;
  size: number;
  /** Space added after each character, in pixels. */
  spacing: number;
  /** Height of a line, in pixels. */
  lineHeight: number;
  /** The lines as they are drawn (in capitals where the title asks for that), and how wide each is. */
  lines: string[];
  widths: number[];
  /** Where each of them begins in the text as it is drawn. */
  starts: number[];
  /** Which of them run from right to left: those of a paragraph that begins with a letter that does. */
  rtl: boolean[];
  /** Where in the drawing the area lies that the lines are set in, and its size. */
  x: number;
  y: number;
  textWidth: number;
  textHeight: number;
  /** Size of the whole drawing: stroke, shadow and background need room around the lines. */
  width: number;
  height: number;
}

/**
 * Tell a context how to set type: by the font's own measures at every size. Left to itself a
 * canvas may fit the letters to the pixel grid, which gives a line another width at each size and
 * another one than the same line has in the page.
 */
function setType(ctx: Ctx2D, layout: Pick<TextLayout, 'font' | 'spacing'>): void {
  ctx.font = layout.font;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${layout.spacing}px`;
  if ('textRendering' in ctx) ctx.textRendering = 'geometricPrecision';
}

/** How far the box around a word reaches beyond it on either side, and how round it is, in em. */
const BOX_PAD = 0.16;
const BOX_ROUND = 0.2;
/** Half the height of that box, in em. Lines that stand closer than that have boxes that meet. */
const BOX_HALF = 0.6;

/** The room around the lines of a title in its drawing, in pixels. */
export interface TextMargin {
  /** From the edges of the drawing to the area the lines are set in. */
  x: number;
  y: number;
  /**
   * How far a box or an outline is seen beyond that area. The rest of the margin is for what is not
   * there yet or hardly to be seen: letters that hang over, and the shadow.
   */
  edgeX: number;
  edgeY: number;
}

/** The margin of the title `t` in a frame that is `frameH` pixels high. */
export function textMargin(t: TextProps, frameH: number): TextMargin {
  const px = Math.max(1, t.size * frameH);
  const strokePad = t.stroke.enabled ? t.stroke.width * px : 0;
  const shadowPad = t.shadow.enabled
    ? t.shadow.blur * px * 2 + Math.max(Math.abs(t.shadow.x), Math.abs(t.shadow.y)) * px
    : 0;
  const bgPadX = t.bg.enabled ? t.bg.padX * px : 0;
  const bgPadY = t.bg.enabled ? t.bg.padY * px : 0;
  // The box of a word fits into what is there for letters that hang over.
  const boxed = t.spoken.style === 'box';
  const wordX = boxed ? BOX_PAD * px : 0;
  const wordY = boxed ? Math.max(0, BOX_HALF - t.lineHeight / 2) * px : 0;
  const overhang = px * 0.25;
  return {
    x: Math.ceil(Math.max(strokePad + overhang, bgPadX) + shadowPad),
    y: Math.ceil(Math.max(strokePad + overhang, bgPadY) + shadowPad),
    edgeX: Math.max(strokePad, bgPadX, wordX),
    edgeY: Math.max(strokePad, bgPadY, wordY),
  };
}

/** The text of a title as it is drawn: in capitals where the title asks for that. */
const asDrawn = (t: TextProps): string => (t.uppercase ? t.content.toUpperCase() : t.content);

/** Lay out the text of a title for a frame of the given size. Nothing is drawn. */
export function layoutText(t: TextProps, frameW: number, frameH: number): TextLayout {
  const px = Math.max(1, t.size * frameH);
  const font = fontSpec(t, px);
  const spacing = Number((t.letterSpacing * px).toFixed(2));
  const probe = makeCanvas(2, 2).getContext('2d') as Ctx2D;
  setType(probe, { font, spacing });
  const measure = (line: string): number => probe.measureText(line).width;

  const content = asDrawn(t);
  const maxWidth = t.boxWidth ? t.boxWidth * frameW : null;
  const set = maxWidth ? setLines(content, maxWidth, measure, t.align) : null;
  const lines = set ? set.map((l) => l.line) : content.split('\n');
  // In a box, white space that ends a line counts as far as the box goes and no further: typing a
  // space at the edge neither widens the box nor moves a centred line by more than is left of it.
  // Nor does a last letter that was kerned against the space after it when the line was found to
  // fit: the field over the title is as wide as the box, and breaks its lines in it.
  const widths = lines.map((line, i) => {
    const width = measure(line);
    if (!set || !maxWidth || width <= maxWidth) return width;
    return set[i].fit <= maxWidth ? maxWidth : Math.max(maxWidth, measure(withoutTrail(line)));
  });
  let begins = 0;
  const starts = set
    ? set.map((l) => l.at)
    : lines.map((line) => {
        const at = begins;
        begins += line.length + 1;
        return at;
      });
  const textW = Math.max(1, maxWidth ?? 0, ...widths);
  const lineH = px * t.lineHeight;
  const textH = Math.max(lineH, lines.length * lineH);

  const { x: padX, y: padY } = textMargin(t, frameH);

  return {
    font,
    size: px,
    spacing,
    lineHeight: lineH,
    lines,
    widths,
    starts,
    rtl: set ? set.map((l) => l.rtl) : lines.map((line) => RIGHT_TO_LEFT.test(line)),
    x: padX,
    y: padY,
    textWidth: textW,
    textHeight: textH,
    width: Math.ceil(textW + padX * 2),
    height: Math.ceil(textH + padY * 2),
  };
}

/** A part of a word of a title that stands on one line and is drawn in one direction. */
export interface WordPart {
  /** Which word it is of, by its number in `wordsOf`. */
  word: number;
  line: number;
  text: string;
  /** Where it stands in the line, by its characters, and in the drawing, in pixels. */
  from: number;
  to: number;
  x: number;
  width: number;
  rtl: boolean;
}

/**
 * The words of a title as they stand in its drawing, line by line and from left to right as they are
 * seen. Together they are all there is to draw. A word is in several parts when a line had to be
 * broken inside it, or when it has signs that are written in the other direction.
 */
export function layoutWords(t: TextProps, layout: TextLayout): WordPart[] {
  const words = wordsOf(asDrawn(t));
  const probe = makeCanvas(2, 2).getContext('2d') as Ctx2D;
  setType(probe, layout);
  const measure = (s: string, rtl: boolean): number => {
    if (!s) return 0;
    probe.direction = rtl ? 'rtl' : 'ltr';
    return probe.measureText(s).width;
  };
  const out: WordPart[] = [];
  let first = 0;
  layout.lines.forEach((line, i) => {
    const begins = layout.starts[i];
    while (first < words.length && words[first].to <= begins) first++;
    const runs = runsOf(line, layout.rtl[i]);
    // Everything is measured with all of the line that comes before it, and in the direction the line is
    // drawn in: a letter can stand closer to the space in front of it, and does not to one behind it.
    const upTo = (at: number): number => measure(line.slice(0, at), layout.rtl[i]);
    const widths = runs.map((run) => upTo(run.to) - upTo(run.from));
    const left = layout.x + lineLeft(t, layout, i);
    // A line that runs from right to left is drawn from its right end.
    let x = layout.rtl[i] ? left + layout.widths[i] - widths.reduce((a, b) => a + b, 0) : left;
    runs.forEach((run, r) => {
      const parts: WordPart[] = [];
      for (let w = first; w < words.length && words[w].from < begins + run.to; w++) {
        const from = Math.max(run.from, words[w].from - begins);
        const to = Math.min(run.to, words[w].to - begins);
        if (to <= from) continue;
        const text = line.slice(from, to);
        const width = measure(text, run.rtl);
        const before = upTo(to) - upTo(run.from) - width;
        const at = run.rtl ? x + widths[r] - before - width : x + before;
        parts.push({ word: w, line: i, text, from, to, x: at, width, rtl: run.rtl });
      }
      out.push(...(run.rtl ? parts.reverse() : parts));
      x += widths[r];
    });
  });
  return out;
}

/** An upright rectangle in a drawing: its left, upper, right and lower edge, in pixels. */
export type Area = readonly [number, number, number, number];

/** How a word that is being said is found in the drawing of its title. */
export interface WordAreas {
  /**
   * Where its letters are, with whatever hangs over: one area for each part of the word, and which of
   * the four colours its letters have in the drawing that says where they are (`LETTERS`). No other
   * word of that colour comes into the area.
   */
  letters: { area: Area; colour: number }[];
  /** The boxes that are put around it: one on each line it stands on. */
  boxes: Area[];
  /** How round these are at the corners, in pixels. */
  round: number;
}

/** The colour of the letters of the word that stands at place `place` of line `line`: another than that of its neighbours. */
const colourOf = (place: number, line: number): number => (place % 2) + 2 * (line % 2);

/** The parts of one line, and for each the place its word has in the line. */
function placesOn(parts: readonly WordPart[], line: number): { part: WordPart; place: number }[] {
  const places = new Map<number, number>();
  return parts
    .filter((part) => part.line === line)
    .map((part) => {
      if (!places.has(part.word)) places.set(part.word, places.size);
      return { part, place: places.get(part.word) as number };
    });
}

/** Where the word `word` is in the drawing of the title `t` (see `WordAreas`). */
export function areasOf(
  t: TextProps,
  layout: TextLayout,
  parts: readonly WordPart[],
  word: number,
): WordAreas {
  const { size: px, lineHeight, width, height } = layout;
  const out: WordAreas = { letters: [], boxes: [], round: BOX_ROUND * px };
  for (let line = 0; line < layout.lines.length; line++) {
    const all = placesOn(parts, line);
    const mine = all.filter(({ part }) => part.word === word);
    if (!mine.length) continue;
    const middle = layout.y + (line + 0.5) * lineHeight;
    const from = Math.min(...mine.map(({ part }) => part.x));
    const to = Math.max(...mine.map(({ part }) => part.x + part.width));
    /** The nearest words on either side: how far off they are, and their middle. */
    let [near, next] = [Infinity, Infinity];
    let [left, right] = [0, width];
    for (const { part } of all) {
      if (part.word === word) continue;
      const centre = part.x + part.width / 2;
      if (centre < from) [near, left] = [Math.min(near, from - part.x - part.width), Math.max(left, centre)];
      if (centre > to) [next, right] = [Math.min(next, part.x - to), Math.min(right, centre)];
    }
    out.letters.push({
      area: [left, Math.max(0, middle - lineHeight), right, Math.min(height, middle + lineHeight)],
      colour: colourOf(mine[0].place, line),
    });
    // Where words touch, as they do in a language without spaces, the box keeps closer to its own.
    const pad = (gap: number): number => px * Math.min(BOX_PAD, Math.max(0.05, (gap / px) * 0.6));
    out.boxes.push([from - pad(near), middle - BOX_HALF * px, to + pad(next), middle + BOX_HALF * px]);
  }
  return out;
}

/**
 * What of a title whose words are shown as they are spoken goes into a drawing:
 *
 * - `whole`: all of it, as of any title, but each word drawn for itself.
 * - `letters`: nothing but how much of every pixel the letters cover, those of a word in one of four
 *   colours (see `LETTERS`): what it takes to give one word another colour.
 * - `ink`: the letters with their outlines, and not what is under them: what is put on a box.
 * - a number: what is there while the word of that number is being said, and that word in its colour.
 */
export type WordsDrawn = 'whole' | 'letters' | 'ink' | number;

/**
 * The colours of the letters in the drawing `letters`. In a texture with its alpha multiplied in, how
 * much the letters of the first three cover is its red, green and blue, and those of the last, which
 * is black, are what alpha has beyond the sum of the three. Letters that overlap, as they do in
 * italics, are told apart that way in every pixel.
 */
const LETTERS = ['#f00', '#0f0', '#00f', '#000'];

export interface Raster {
  canvas: AnyCanvas;
  /** Size of the drawing in frame pixels. The canvas is smaller when that would not fit a texture. */
  width: number;
  height: number;
}

/**
 * Draw the words of one line of a title, as far as its first `length` characters go, each where it
 * stands in the whole line. All the outlines come first: that of a word is never on top of the word
 * before it.
 */
function drawWords(
  ctx: Ctx2D,
  t: TextProps,
  { size: px, lineHeight, y }: TextLayout,
  line: readonly { part: WordPart; place: number }[],
  length: number,
  fill: string | CanvasGradient,
  words: WordsDrawn | null,
): void {
  const seen = line.filter(
    ({ part }) => part.from < length && (typeof words !== 'number' || part.word <= words),
  );
  const draw = (part: WordPart, how: 'strokeText' | 'fillText'): void => {
    ctx.direction = part.rtl ? 'rtl' : 'ltr';
    ctx.textAlign = part.rtl ? 'right' : 'left';
    const text = part.to > length ? part.text.slice(0, length - part.from) : part.text;
    ctx[how](text, part.x + (part.rtl ? part.width : 0), y + (part.line + 0.5) * lineHeight);
  };
  if (t.stroke.enabled && t.stroke.width > 0) {
    ctx.strokeStyle = t.stroke.color;
    ctx.lineWidth = t.stroke.width * px * 2;
    // An outline takes away from the letters under it, those of the line above.
    if (words === 'letters') ctx.globalCompositeOperation = 'destination-out';
    for (const { part } of seen) draw(part, 'strokeText');
    ctx.globalCompositeOperation = 'source-over';
  }
  for (const { part, place } of seen) {
    ctx.fillStyle =
      words === 'letters' ? LETTERS[colourOf(place, part.line)] : part.word === words ? t.spoken.color : fill;
    draw(part, 'fillText');
  }
}

/** How far in from the left of the text a line of it begins, in pixels. */
function lineLeft(t: TextProps, { textWidth, widths }: TextLayout, line: number): number {
  const room = textWidth - widths[line];
  return t.align === 'center' ? room / 2 : t.align === 'right' ? room : 0;
}

/**
 * Draw a text block. `chars` (0…1) reveals a prefix of the characters for typewriter animations
 * while keeping the layout of the full text, so nothing jumps as letters appear. `words` says what is
 * drawn of a title whose words are shown as they are spoken, and is null for every other.
 */
export function rasterizeText(
  t: TextProps,
  frameW: number,
  frameH: number,
  chars = 1,
  words: WordsDrawn | null = null,
): Raster {
  const layout = layoutText(t, frameW, frameH);
  const { size: px, lines, widths, rtl, lineHeight: lineH, width: w, height: h } = layout;
  const { x: padX, y: padY, textWidth: textW, textHeight: textH } = layout;
  const bgPadX = t.bg.enabled ? t.bg.padX * px : 0;
  const bgPadY = t.bg.enabled ? t.bg.padY * px : 0;
  const k = fitScale(w, h);
  // Text layer without shadow; composited once so stroke + fill cast a single shadow.
  const layer = makeCanvas(w * k, h * k);
  const ctx = layer.getContext('2d') as Ctx2D;
  ctx.scale(layer.width / w, layer.height / h);

  /** Whether only what is on top is drawn, for the compositor to put together with the rest. */
  const above = words === 'letters' || words === 'ink';
  if (t.bg.enabled && !above) {
    ctx.fillStyle = hexA(t.bg.color, t.bg.opacity);
    const bx = padX - bgPadX;
    const by = padY - bgPadY;
    const bw = textW + bgPadX * 2;
    const bh = textH + bgPadY * 2;
    const r = Math.min(t.bg.radius * px, bw / 2, bh / 2);
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, r);
    ctx.fill();
  }

  setType(ctx, layout);
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  const total = lines.reduce((n, l) => n + graphemes(l).length, 0);
  let budget = chars >= 1 ? Infinity : Math.floor(Math.max(0, chars) * total + 1e-6);

  const fill = t.gradient.enabled ? gradientFor(ctx, padX, padY, textW, textH, t.gradient) : t.color;
  const parts = words === null ? null : layoutWords(t, layout);
  lines.forEach((line, i) => {
    if (budget <= 0) return;
    let visible = line;
    if (budget !== Infinity) {
      const g = graphemes(line);
      visible = g.slice(0, budget).join('');
      budget -= g.length;
    }
    const lw = widths[i];
    const left = padX + lineLeft(t, layout, i);
    if (parts) {
      drawWords(ctx, t, layout, placesOn(parts, i), visible.length, fill, words);
      return;
    }
    // The end of a sentence stands where it is read, and what is typed letter by letter begins there.
    ctx.direction = rtl[i] ? 'rtl' : 'ltr';
    ctx.textAlign = rtl[i] ? 'right' : 'left';
    const x = left + (rtl[i] ? lw : 0);
    const y = padY + i * lineH + lineH / 2;
    if (t.stroke.enabled && t.stroke.width > 0) {
      ctx.strokeStyle = t.stroke.color;
      ctx.lineWidth = t.stroke.width * px * 2;
      ctx.strokeText(visible, x, y);
    }
    ctx.fillStyle = fill;
    ctx.fillText(visible, x, y);
  });

  if (!t.shadow.enabled || above) return { canvas: layer, width: w, height: h };

  const out = makeCanvas(layer.width, layer.height);
  const octx = out.getContext('2d') as Ctx2D;
  octx.shadowColor = hexA(t.shadow.color, t.shadow.opacity);
  octx.shadowBlur = t.shadow.blur * px * k;
  octx.shadowOffsetX = t.shadow.x * px * k;
  octx.shadowOffsetY = t.shadow.y * px * k;
  // A shadow is rendered through an off-screen layer the size of the area being painted. For a
  // canvas near the size limit that layer does not fit a texture and nothing is drawn at all, so
  // the copy is made a tile at a time.
  for (let y = 0; y < out.height; y += SHADOW_TILE) {
    for (let x = 0; x < out.width; x += SHADOW_TILE) {
      octx.save();
      octx.beginPath();
      octx.rect(x, y, SHADOW_TILE, SHADOW_TILE);
      octx.clip();
      octx.drawImage(layer, 0, 0);
      octx.restore();
    }
  }
  return { canvas: out, width: w, height: h };
}

function shapePath(ctx: Ctx2D, s: ShapeProps, x: number, y: number, w: number, h: number): void {
  const cx = x + w / 2;
  const cy = y + h / 2;
  ctx.beginPath();
  switch (s.kind) {
    case 'ellipse':
      ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2);
      break;
    case 'triangle':
      ctx.moveTo(cx, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      break;
    case 'polygon':
    case 'star': {
      const n = Math.max(3, Math.round(s.sides));
      const steps = s.kind === 'star' ? n * 2 : n;
      for (let i = 0; i < steps; i++) {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / steps;
        const r = s.kind === 'star' && i % 2 === 1 ? 0.45 : 1;
        const px = cx + (Math.cos(a) * w * r) / 2;
        const py = cy + (Math.sin(a) * h * r) / 2;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case 'line':
      ctx.moveTo(x, cy);
      ctx.lineTo(x + w, cy);
      break;
    case 'arrow': {
      const head = Math.min(w * 0.35, h * 0.9);
      ctx.moveTo(x, cy);
      ctx.lineTo(x + w - head * 0.5, cy);
      ctx.moveTo(x + w - head, y + h * 0.1);
      ctx.lineTo(x + w, cy);
      ctx.lineTo(x + w - head, y + h * 0.9);
      break;
    }
    default: {
      const r = Math.min(s.radius * Math.min(w, h) * 0.5, w / 2, h / 2);
      ctx.roundRect(x, y, w, h, r);
    }
  }
}

export function rasterizeShape(s: ShapeProps, frameW: number, frameH: number): Raster {
  const w = Math.max(2, s.w * frameW);
  const h = Math.max(2, s.h * frameH);
  const open = s.kind === 'line' || s.kind === 'arrow';
  const sw = (open ? Math.max(s.strokeWidth, 0.004) : s.strokeWidth) * frameH;
  const pad = Math.ceil(sw / 2 + 2);
  const fullW = Math.ceil(w + pad * 2);
  const fullH = Math.ceil(h + pad * 2);
  const k = fitScale(fullW, fullH);
  const canvas = makeCanvas(fullW * k, fullH * k);
  const ctx = canvas.getContext('2d') as Ctx2D;
  ctx.scale(canvas.width / fullW, canvas.height / fullH);
  shapePath(ctx, s, pad, pad, w, h);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (!open && s.fillEnabled) {
    ctx.fillStyle = s.gradient.enabled ? gradientFor(ctx, pad, pad, w, h, s.gradient) : s.fill;
    ctx.fill();
  }
  if (sw > 0) {
    ctx.strokeStyle = open && s.strokeWidth <= 0 ? s.fill : s.stroke;
    ctx.lineWidth = sw;
    ctx.stroke();
  }
  return { canvas, width: fullW, height: fullH };
}

export function rasterizeSolid(s: ShapeProps | null): Raster {
  const size = s?.gradient.enabled ? 256 : 4;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d') as Ctx2D;
  ctx.fillStyle = s ? (s.gradient.enabled ? gradientFor(ctx, 0, 0, size, size, s.gradient) : s.fill) : '#000';
  ctx.fillRect(0, 0, size, size);
  return { canvas, width: size, height: size };
}

/**
 * What a title or a shape looks like, written out. A project snapshot never changes an object it
 * holds (an edit puts a new one in its place), so each is written out once and not again on every
 * frame it is drawn in.
 */
const written = new WeakMap<TextProps | ShapeProps, string>();
/** What a title has that its drawing does not show. */
const ELSEWHERE = new Set<string>([
  'animIn',
  'animOut',
  'grow',
  'fitted',
  'spoken',
  'words',
] satisfies (keyof TextProps)[]);

function describe(props: TextProps | ShapeProps): string {
  let json = written.get(props);
  if (json === undefined) {
    // How a title comes and goes, what of it stands at its place and what it was in another frame
    // change where its pixels are put at the most, not the pixels. Which word is being said does, and
    // is part of the key (`generatorKey`).
    json = JSON.stringify(props, (k, v) => (ELSEWHERE.has(k) ? undefined : v));
    written.set(props, json);
  }
  return json;
}

/** Cache key covering everything that affects a generator's pixels. */
export function generatorKey(
  clip: Clip,
  frameW: number,
  frameH: number,
  chars: number,
  fontEpoch: number,
): string {
  if (clip.type === 'text' && clip.text) {
    const c = chars >= 1 ? 1 : Math.round(chars * 1000);
    return `t|${frameW}x${frameH}|${c}|${fontEpoch}|${describe(clip.text)}`;
  }
  if (clip.type === 'shape' && clip.shape) return `s|${frameW}x${frameH}|${describe(clip.shape)}`;
  if (clip.type === 'solid')
    return `c|${clip.shape?.gradient.enabled ? describe(clip.shape) : clip.shape?.fill}`;
  return '';
}

export function rasterizeGenerator(clip: Clip, frameW: number, frameH: number, chars: number): Raster | null {
  if (clip.type === 'text' && clip.text) return rasterizeText(clip.text, frameW, frameH, chars);
  if (clip.type === 'shape' && clip.shape) return rasterizeShape(clip.shape, frameW, frameH);
  if (clip.type === 'solid') return rasterizeSolid(clip.shape);
  return null;
}
