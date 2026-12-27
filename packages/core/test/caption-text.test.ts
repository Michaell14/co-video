import { describe, expect, it } from 'vitest';
import { languageOf, readLines, readScript, spokenLength, widthOf, wordPlaces } from '../src';
import { TALKS, talkText } from './spoken';

const wordsOf = (text: string): string[] => wordPlaces(text).map(([a, b]) => text.slice(a, b));
/** The words after which somebody stops at the end of a sentence. */
const ends = (text: string): string[] =>
  readScript(text)
    .blocks.flatMap((b) => b.words)
    .filter((w) => w.stop === 'end' || w.stop === 'block')
    .map((w) => w.text);

describe('the words of a text', () => {
  it('have the signs that hang on to them', () => {
    expect(wordsOf('He said: “Not again!” and left.')).toEqual([
      'He',
      'said:',
      '“Not',
      'again!”',
      'and',
      'left.',
    ]);
    expect(wordsOf('« Bonjour ! » dit-elle')).toEqual(['« Bonjour ! »', 'dit-elle']);
    expect(wordsOf('¿Qué tal? – Bien —o no…quizá')).toEqual(['¿Qué', 'tal? –', 'Bien', '—o', 'no…', 'quizá']);
    expect(wordsOf('– Yes.\n– No, 3.5 of them')).toEqual(['– Yes.', '– No,', '3.5', 'of', 'them']);
    expect(wordsOf('')).toEqual([]);
    expect(wordsOf(' … ')).toEqual([]);
  });

  it('are told apart in languages without spaces, the endings with what they belong to', () => {
    expect(wordsOf('昨日、友達と一緒に「美術館」に行きました。')).toEqual([
      '昨日、',
      '友達と',
      '一緒に',
      '「美術館」に',
      '行きました。',
    ]);
    expect(wordsOf('你需要一个安静的房间，好吗？')).toEqual([
      '你',
      '需要',
      '一个',
      '安静的',
      '房间，',
      '好吗？',
    ]);
    expect(wordsOf('วันนี้เราจะพูด ครับ')).toEqual(['วัน', 'นี้', 'เรา', 'จะ', 'พูด', 'ครับ']);
    expect(wordsOf('Tandemは無料です')).toEqual(['Tandemは', '無料です']);
    expect(wordsOf('안녕하세요, 여러분.')).toEqual(['안녕하세요,', '여러분.']);
  });

  it('are all of the text, in order and without a gap', () => {
    for (const language of Object.keys(TALKS)) {
      const text = talkText(language, 30, 5);
      const places = wordPlaces(text);
      let last = 0;
      for (const [a, b] of places) {
        expect(text.slice(last, a).trim()).toBe('');
        expect(b).toBeGreaterThan(a);
        last = b;
      }
      expect(last).toBe(text.length);
    }
  });

  it('take room by what they are written in', () => {
    expect(widthOf('Hello, you')).toBe(10);
    expect(widthOf('東京')).toBeCloseTo(5.25);
    // The vowels of Thai stand above and below its letters.
    expect(widthOf('ที่นี่')).toBe(2);
  });
});

describe('where somebody stops', () => {
  it('is the end of a sentence, and not every full stop is one', () => {
    expect(ends('Mr. Smith left at 3. Then he came back.')).toEqual(['back.']);
    expect(ends('Mr. Smith left at 15:30. Then he came back.')).toEqual(['15:30.', 'back.']);
    expect(ends('Am 3. Mai war ich z. B. in Köln. Dr. Meier auch.')).toEqual(['Köln.', 'auch.']);
    expect(ends('J. R. Miller of the U.S. Navy, e.g. he, said so. Really.')).toEqual(['so.', 'Really.']);
    expect(ends('“Really?” she asked. Yes… and no… Well!')).toEqual(['asked.', 'no…', 'Well!']);
    expect(ends('今日は。元気ですか？はい！')).toEqual(['今日は。', '元気ですか？', 'はい！']);
    expect(ends('क्या हाल है? मैं ठीक हूँ। धन्यवाद')).toEqual(['है?', 'हूँ।', 'धन्यवाद']);
    expect(ends('Τι κάνεις; Είμαι καλά.')).toEqual(['κάνεις;', 'καλά.']);
    expect(ends('كيف حالك؟ أنا بخير. شكرا')).toEqual(['حالك؟', 'بخير.', 'شكرا']);
    expect(ends('ខ្ញុំសុខសប្បាយ។ អរគុណ').at(0)).toMatch(/។$/);
  });

  it('is behind a word that is a short form in front of a number only', () => {
    expect(ends('He said no. Then we left.')).toEqual(['no.', 'left.']);
    expect(ends('Dijo que no. Luego se fue. ¿No? No.')).toEqual(['no.', 'fue.', '¿No?', 'No.']);
    expect(ends('It is modern art. The rest is old.')).toEqual(['art.', 'old.']);
    expect(ends('Look at No. 5, vol. 12 and fig. 3 as well.')).toEqual(['well.']);
    expect(ends('Laut Art. 12 und Abs. 3 geht das.')).toEqual(['das.']);
  });

  it('is behind a list that is not written out, when another sentence begins', () => {
    expect(ends('We had bread, cheese, etc. Then we slept.')).toEqual(['etc.', 'slept.']);
    expect(ends('We had bread, cheese, etc. and slept.')).toEqual(['slept.']);
    expect(ends('Brot, Käse usw. Danach war Ruhe.')).toEqual(['usw.', 'Ruhe.']);
  });

  it('is told by the other signs as well, and in Thai by a space', () => {
    const stops = (text: string) => readScript(text).blocks[0].words.map((w) => w.stop);
    expect(stops('One, two: three – four')).toEqual(['comma', 'part', 'part', 'block']);
    expect(stops('สวัสดี ครับ')).toEqual(['comma', 'block']);
  });

  it('never tears a word from the one it belongs to', () => {
    const tears = (text: string) =>
      Object.fromEntries(readScript(text).blocks[0].words.map((w) => [w.text, w.tear]));
    const english = tears('We went to the house because my friend had a key, and it was open.');
    expect(english.house).toBeLessThan(english.friend);
    expect(english['key,']).toBeLessThan(english.house);
    for (const word of ['to', 'the', 'my', 'a']) expect(english[word], word).toBeGreaterThan(english.friend);
    const german = tears('Wir gingen in das Haus, weil mein Freund einen Schlüssel hatte.');
    expect(german.das).toBeGreaterThan(german['Haus,']);
    expect(german.mein).toBeGreaterThan(german.Freund);
    expect(tears('there were 250 people')['250']).toBeGreaterThan(tears('there were many people').many);
    expect(tears('then Anna Berger came along').Anna).toBeGreaterThan(tears('then Anna came along').Anna);
  });
});

describe('a text', () => {
  it('has paragraphs, and lines a program has broken are one', () => {
    const wrapped =
      'This is a paragraph that somebody has written in a mail program, which\n' +
      'breaks every line at about seventy letters, whether that makes any sense\n' +
      'or not.\n\nA second one.';
    const { blocks } = readScript(wrapped);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].words.map((w) => w.text).join(' ')).toContain('which breaks every line');
    // Short lines are meant: a song, or captions somebody has made already.
    expect(readScript('Twinkle, twinkle, little star\nHow I wonder what you are').blocks).toHaveLength(2);
    expect(readScript('One line.\r\n\r\n\uFEFFTwo\u00ad lines.\r\n').blocks).toHaveLength(2);
    expect(readScript(' \n\n ').blocks).toEqual([]);
  });

  it('has speakers, whose names nobody says', () => {
    const { blocks, names } = readScript(
      'ANNA: Did you see that?\nBEN: Yes.\nBEN: I did.\nANNA: Note: it is late.',
    );
    expect(names).toEqual(['ANNA', 'BEN']);
    expect(blocks.map((b) => b.turn)).toEqual([true, true, false, true]);
    expect(blocks[3].words.map((w) => w.text)).toEqual(['Note:', 'it', 'is', 'late.']);
    expect(readScript('Anna: Hi.\nBen: Hi.\nAnna: So?\nBen: So.').names).toEqual(['Anna', 'Ben']);
    // However long the line before is.
    const long = `ANNA: ${'So this is what I have been meaning to say. '.repeat(3)}\nBEN: Say it.`;
    expect(readScript(long).names).toEqual(['ANNA', 'BEN']);
    // One word and a colon is how a list begins.
    expect(readScript('Zutaten: Mehl und Salz.\nZutaten: Eier.').names).toEqual([]);
    expect(readScript('- Kommst du?\n- Ja.').blocks.map((b) => [b.turn, b.words[0].text])).toEqual([
      [true, 'Kommst'],
      [true, 'Ja.'],
    ]);
  });

  it('has sounds in brackets, which take no time to say', () => {
    const { blocks } = readScript('[applause]\n\n(laughs) Thank you (all of you) so much. [music]');
    expect(blocks.map((b) => b.note)).toEqual([true, false]);
    const said = blocks[1].words.filter((w) => w.length > 0).map((w) => w.text);
    expect(said).toEqual(['Thank', 'you', '(all', 'of', 'you)', 'so', 'much.']);
    expect(readScript('（笑）\n\n♪\n\n♪ La la ♪').blocks.map((b) => b.note)).toEqual([true, true, false]);
  });

  it('is in a language that its small words give away', () => {
    const of = (text: string) => languageOf(text.toLowerCase().split(/[^\p{L}]+/u));
    for (const language of ['de', 'en', 'fr', 'es', 'ru'])
      expect(of(talkText(language, 16, 1))).toBe(language);
    expect(of(talkText('ja', 9, 1))).toBeNull();
    expect(of('Lorem ipsum dolor sit amet')).toBeNull();
  });
});

describe('how long a word takes to say', () => {
  it('goes by its syllables and letters, in every script', () => {
    const pairs: [string, string][] = [
      ['a', 'table'],
      ['table', 'comfortable'],
      ['on', 'strengths'],
      ['cat', 'USB'],
      ['ten', '1987'],
      ['5', '5%'],
      ['水', '電話番号'],
      ['か', '漢'],
      ['산', '도서관'],
      ['من', 'المكتبة'],
      ['дом', 'деревня'],
    ];
    for (const [short, long] of pairs)
      expect(spokenLength(long), `${short} ${long}`).toBeGreaterThan(spokenLength(short));
    expect(spokenLength('time', 'en')).toBeLessThan(spokenLength('time', 'it'));
    expect(spokenLength('…')).toBe(0);
    expect(spokenLength('🎉')).toBe(0);
  });

  it('is about the same for the same talk in different scripts', () => {
    // A minute of talk is a minute of talk: nobody speaks three times as fast in another language.
    const seconds = Object.keys(TALKS).map((language) => {
      const words = readScript(TALKS[language].join(/^(ja|zh)$/.test(language) ? '' : ' ')).blocks[0].words;
      return words.reduce((sum, w) => sum + w.length, 0) / TALKS[language].length;
    });
    expect(Math.max(...seconds) / Math.min(...seconds)).toBeLessThan(2.2);
  });
});

describe('captions that are there', () => {
  it('are read as one text that goes on from one to the next', () => {
    const lines = readLines(['We went to\nthe house', 'because it rained.', '[thunder]', '– Yes?\n– No.']);
    expect(lines.map((l) => l.words.map((w) => w.text))).toEqual([
      ['We', 'went', 'to', 'the', 'house'],
      ['because', 'it', 'rained.'],
      ['[thunder]'],
      ['Yes?', 'No.'],
    ]);
    expect(lines.map((l) => l.note)).toEqual([false, false, true, false]);
    expect(lines[0].words.at(-1)!.stop).toBe('none');
    expect(lines[1].words.at(-1)!.stop).toBe('end');
    expect(lines[3].words[0].stop).toBe('end');
  });
});
