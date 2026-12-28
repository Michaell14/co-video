/**
 * Where the words of a title stand in its drawing, by numbers: every letter is half as wide as it is
 * high (`fake-type.ts`). Whether what is drawn there is right is measured in a browser
 * (`e2e/engine-spoken.spec.ts`).
 */
import { DEFAULT_TEXT, type TextProps, makeClip, spelled } from '@tandem/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { runsOf } from '../src/bidi';
import { areasOf, generatorKey, layoutText, layoutWords, textMargin } from '../src/generators';
import { fakeType } from './fake-type';

beforeAll(fakeType);

/** A title whose letters are 100 pixels high and 50 wide in a frame of 1000 by 1000. */
const title = (content: string, more: Partial<TextProps> = {}): TextProps => ({
  ...DEFAULT_TEXT,
  content,
  size: 0.1,
  align: 'left',
  lineHeight: 1,
  spoken: { style: 'light', color: '#ff0000' },
  ...more,
});
const words = (t: TextProps) => {
  const layout = layoutText(t, 1000, 1000);
  const parts = layoutWords(t, layout);
  return { layout, parts, of: (word: number) => areasOf(t, layout, parts, word) };
};
const seen = (line: string, rtl: boolean): string[] =>
  runsOf(line, rtl).map((r) => `${r.rtl ? '<' : '>'}${line.slice(r.from, r.to)}`);

describe('the directions of a line', () => {
  it('are one where all of it runs one way', () => {
    expect(seen('Words that light up, 3 of 5.', false)).toEqual(['>Words that light up, 3 of 5.']);
    expect(seen('שלום עולם.', true)).toEqual(['<שלום עולם.']);
    expect(seen('', true)).toEqual([]);
  });

  it('are told apart where a name or a number stands in the other one', () => {
    expect(seen('שלום Tandem Editor עולם', true)).toEqual(['< עולם', '>Tandem Editor', '<שלום ']);
    expect(seen('Say שלום עולם now', false)).toEqual(['>Say ', '<שלום עולם', '> now']);
    // The sign behind the name is of the sentence, and stands on its other side.
    expect(seen('אני Tandem, אתה', true)).toEqual(['<, אתה', '>Tandem', '<אני ']);
    expect(seen('שנת 2026.', true)).toEqual(['<.', '>2026', '<שנת ']);
    expect(seen('שנת 3.5% ועוד', true)).toEqual(['< ועוד', '>3.5%', '<שנת ']);
    // A number behind a Hebrew word belongs to it, also in an English sentence.
    expect(seen('at שעה 12 then', false)).toEqual(['>at ', '>12', '<שעה ', '> then']);
    expect(seen('مرحبا ١٢ بكم', true)).toEqual(['< بكم', '>١٢', '<مرحبا ']);
    // Brackets run the same way, as what is in them does when it goes on from before.
    expect(seen('ב Tandem (2026) בא', true)).toEqual(['< בא', '>Tandem (2026)', '<ב ']);
    expect(seen('ב (Tandem) בא', true)).toEqual(['<) בא', '>Tandem', '<ב (']);
    expect(seen('Say (שלום) now', false)).toEqual(['>Say (', '<שלום', '>) now']);
    expect(seen('at שעה (12) then', false)).toEqual(['>at ', '<)', '>12', '<שעה (', '> then']);
    // From when to when is one number in Hebrew, and two in Arabic.
    expect(seen('ב 10-20 בא', true)).toEqual(['< בא', '>10-20', '<ב ']);
    expect(seen('مرحبا 10-20 بكم', true)).toEqual(['< بكم', '>20', '<-', '>10', '<مرحبا ']);
    // Two numbers are read from the right, one after the other.
    expect(seen('ב 12 34', true)).toEqual(['>34', '< ', '>12', '<ב ']);
    expect(seen('abc ', true)).toEqual(['< ', '>abc']);
  });
});

describe('the words of a title in its drawing', () => {
  it('stand where the whole line has them, line by line', () => {
    const { layout, parts } = words(title('one two\nthree'));
    const { x } = layout;
    expect(parts.map((p) => [p.word, p.line, p.text, p.x - x, p.width])).toEqual([
      [0, 0, 'one', 0, 150],
      [1, 0, 'two', 200, 150],
      [2, 1, 'three', 0, 250],
    ]);
    const right = words(title('one two\nthree', { align: 'right' }));
    expect(right.parts.map((p) => p.x - right.layout.x)).toEqual([0, 200, 100]);
    const middle = words(title('one two\nthree', { align: 'center' }));
    expect(middle.parts.map((p) => p.x - middle.layout.x)).toEqual([0, 200, 50]);
  });

  it('are found again on the lines a box breaks them into, a word wider than the box in several parts', () => {
    const { parts } = words(title('a very  extraordinary day', { boxWidth: 0.35 }));
    expect(parts.map((p) => [p.word, p.line, p.text])).toEqual([
      [0, 0, 'a'],
      [1, 0, 'very'],
      [2, 1, 'extraor'],
      [2, 2, 'dinary'],
      [3, 3, 'day'],
    ]);
    const again = words(title('one\n\ntwo\n three', { boxWidth: 0.5 }));
    expect(again.parts.map((p) => [p.word, p.line, p.text])).toEqual([
      [0, 0, 'one'],
      [1, 2, 'two'],
      [2, 3, 'three'],
    ]);
  });

  it('are in the order they are seen in, from left to right', () => {
    const { layout, parts } = words(title('שלום Tandem, עולם', {}));
    expect(parts.map((p) => [p.word, p.text, p.rtl, p.x - layout.x])).toEqual([
      [2, 'עולם', true, 0],
      [1, ',', true, 250],
      [1, 'Tandem', false, 300],
      [0, 'שלום', true, 650],
    ]);
  });

  it('leave nothing out, in every language and in capitals', () => {
    for (const content of [
      'Straße & more – here…',
      '你好世界，「编辑」很简单。',
      'สวัสดีชาวโลก วันนี้',
      'مرحبا بكم في Tandem، (وداعا)... 12',
      'Say שלום, please...',
      '🎉 one 👨‍👩‍👧 two',
    ])
      for (const more of [{}, { boxWidth: 0.4 }, { uppercase: true }]) {
        const t = title(content, more);
        const { layout, parts } = words(t);
        const drawn = more.uppercase ? content.toUpperCase() : content;
        const all = [...parts].sort((a, b) => a.line - b.line || a.from - b.from);
        expect(
          all
            .map((p) => p.text)
            .join('')
            .replace(/\s/g, ''),
        ).toBe(drawn.replace(/\s/g, ''));
        expect(new Set(parts.map((p) => p.word)).size).toBe(spelled(content).length);
        for (const p of parts) {
          expect(p.x).toBeGreaterThanOrEqual(layout.x - 1e-6);
          expect(p.x + p.width).toBeLessThanOrEqual(layout.x + layout.textWidth + 1e-6);
          expect(layout.lines[p.line].slice(p.from, p.to)).toBe(p.text);
        }
      }
  });
});

describe('the area of a word', () => {
  it('has no other word of its colour in it, whatever stands beside, above and below', () => {
    const content = 'a bb ccc dd e\nff g hh iii j\nk ll mmm n oo';
    const { parts, of } = words(title(content));
    const all = Array.from({ length: 15 }, (_, word) => ({ word, at: of(word).letters[0] }));
    for (const { word, at } of all) {
      const [x0, y0, x1, y1] = at.area;
      const own = parts.find((p) => p.word === word)!;
      expect(own.x).toBeGreaterThanOrEqual(x0);
      expect(own.x + own.width).toBeLessThanOrEqual(x1);
      for (const other of parts) {
        if (other.word === word || all[other.word].at.colour !== at.colour) continue;
        const middle = words(title(content)).layout.y + (other.line + 0.5) * 100;
        const apart = other.x + other.width <= x0 || other.x >= x1 || middle + 50 <= y0 || middle - 50 >= y1;
        expect(apart, `${word} and ${other.word}`).toBe(true);
      }
    }
  });

  it('has a box around it on every line it stands on, closer where words touch', () => {
    const spaced = words(title('one two', { spoken: { style: 'box', color: '#00f' } }));
    const [box] = spaced.of(0).boxes;
    const { x, y } = spaced.layout;
    expect(box.map((v, i) => Math.round(v - (i % 2 ? y : x)))).toEqual([-16, -10, 166, 110]);
    expect(spaced.of(1).boxes[0][0]).toBeGreaterThan(box[2]);
    expect(spaced.of(0).round).toBeGreaterThan(5);
    const chinese = words(title('世界你好'));
    const [first] = chinese.of(0).boxes;
    expect(first[2] - (chinese.parts[0].x + chinese.parts[0].width)).toBeCloseTo(5);
    expect(words(title('extraordinary', { boxWidth: 0.35 })).of(0).boxes).toHaveLength(2);
    expect(words(title('one')).of(7)).toMatchObject({ letters: [], boxes: [] });
  });

  it('counts as a part of the title that is seen when it is a box', () => {
    const none = textMargin(title('one'), 1000);
    const boxed = textMargin(title('one', { spoken: { style: 'box', color: '#00f' } }), 1000);
    expect([none.edgeX, none.edgeY]).toEqual([0, 0]);
    expect(boxed.edgeX).toBeCloseTo(16);
    expect(boxed.edgeY).toBeCloseTo(10);
    // The drawing is as large as it was: everybody has it at one place.
    expect([boxed.x, boxed.y]).toEqual([none.x, none.y]);
  });
});

it('one drawing does for a title, whichever word of it is being said and since when', () => {
  const key = (t: TextProps) => generatorKey(makeClip('text', 't', { text: t }), 1000, 1000, 1, 0);
  const t = title('one two');
  expect(key({ ...t, words: [[4, 'one']], spoken: { style: 'box', color: '#123456' } })).toBe(
    key({ ...t, spoken: DEFAULT_TEXT.spoken }),
  );
  expect(key({ ...t, content: 'one, two' })).not.toBe(key(t));
});
