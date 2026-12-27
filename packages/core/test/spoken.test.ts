/**
 * Titles whose words are shown as they are spoken. What is asked of every edit is that the same word
 * is being said at the same moment as before, so most of these compare what `resolveFrame` hands to
 * the renderer and not the times that are written.
 */
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TEXT,
  ProjectStore,
  applyEdits,
  changeFrameRate,
  clipEnd,
  deleteRange,
  insertedInto,
  joinCaptions,
  makeClip,
  makeCompound,
  parseProjectFile,
  resolveFrame,
  rippleTrim,
  serializeProject,
  spelled,
  splitCaption,
  splitClips,
  spreadWords,
  takeApart,
  timedWords,
  trimClips,
  wordAt,
  wordTimes,
  wordsOf,
} from '../src';
import type { Clip, ClipLayer, Edit, FrameDesc, ID, Project, TextProps, TimedWord } from '../src';
import { connect, fixture } from './helpers';

const LIGHT: TextProps['spoken'] = { style: 'light', color: '#ffd60a' };
const SAID = 'Words that light up as they are said';
const TIMES = [0, 9, 14, 30, 34, 41, 52, 60];
const text = (init: Partial<TextProps> = {}): TextProps => ({
  ...DEFAULT_TEXT,
  content: SAID,
  spoken: LIGHT,
  words: timedWords(init.content ?? SAID, TIMES),
  ...init,
});

/** A caption of 80 frames at frame 30 of V2. */
function one(init: Partial<TextProps> = {}): { p: Project; id: ID } {
  const f = fixture();
  const clip = makeClip('text', f.v2.id, { start: 30, duration: 80, text: text(init) });
  return { p: applyEdits(f.p, [{ op: 'addClip', clip }]), id: clip.id };
}

/** The title on screen at `frame`, however deep it is in compound clips. */
function shown(p: Project, frame: number): ClipLayer | null {
  const find = (d: FrameDesc): ClipLayer | null => {
    for (const l of d.layers) {
      if (l.kind !== 'clip') continue;
      if (l.layer.clip.type === 'text') return l.layer;
      const inside = l.layer.inner && find(l.layer.inner);
      if (inside) return inside;
    }
    return null;
  };
  return find(resolveFrame(p, frame));
}
/** The word that is being said at each of the frames from `from` up to `until`, or undefined where no title is. */
const said = (p: Project, from: number, until: number): (string | undefined)[] =>
  Array.from({ length: until - from }, (_, i) => {
    const L = shown(p, from + i);
    if (!L) return undefined;
    return L.word === null ? 'all' : (spelled(L.clip.text!.content)[L.word] ?? 'none');
  });
const commit = (p: Project, edits: Edit[]): Project => {
  expect(edits.length).toBeGreaterThan(0);
  return applyEdits(p, edits);
};
const titles = (p: Project): Clip[] =>
  Object.values(p.clips)
    .filter((c) => c.type === 'text')
    .sort((a, b) => a.start - b.start);

describe('the words of a text', () => {
  it('end at white space, and signs go with the word they belong to', () => {
    expect(spelled('  Hello,  big\nworld! ')).toEqual(['Hello,', 'big', 'world!']);
    expect(spelled('It’s 10\u00a0km – at 3.5 % (or so)…')).toEqual([
      'It’s',
      '10\u00a0km –',
      'at',
      '3.5',
      '%',
      '(or',
      'so)…',
    ]);
    // Before the first word there is none that a dash or a note could go with.
    expect(spelled('– Yes. ♪ la la ♪')).toEqual(['– Yes. ♪', 'la', 'la ♪']);
    expect(spelled('Rock & Roll 🎉 now')).toEqual(['Rock', '&', 'Roll', '🎉', 'now']);
    expect(spelled('')).toEqual([]);
    expect(spelled(' \n ')).toEqual([]);
    expect(spelled('…')).toEqual(['…']);
    expect(spelled('one (')).toEqual(['one (']);
  });

  it('are found in languages without spaces, with the signs on the right side', () => {
    const chinese = spelled('你好世界，「编辑」很简单。');
    expect(chinese.join('')).toBe('你好世界，「编辑」很简单。');
    expect(chinese.length).toBeGreaterThan(3);
    expect(chinese.every((w) => /\p{Script=Han}/u.test(w))).toBe(true);
    expect(chinese.some((w) => w.startsWith('「'))).toBe(true);
    expect(chinese.some((w) => w.endsWith('」'))).toBe(true);
    const thai = spelled('สวัสดีชาวโลก วันนี้');
    expect(thai.slice(0, 3)).toEqual(['สวัสดี', 'ชาว', 'โลก']);
    expect(thai.join('')).toBe('สวัสดีชาวโลกวันนี้');
    expect(spelled('字幕と video を作る').length).toBeGreaterThan(3);
    // Hebrew, Arabic and Korean have spaces.
    expect(spelled('שלום לכולם')).toEqual(['שלום', 'לכולם']);
    expect(spelled('مرحبا بالعالم')).toEqual(['مرحبا', 'بالعالم']);
    expect(spelled('안녕 하세요')).toEqual(['안녕', '하세요']);
  });

  it('stand where they are said to, in order, and leave nothing out but white space', () => {
    for (const t of [SAID, '¿Qué? «Sí», dijo — él.', '你好 world！\n「はい」と言った', 'a  -  b', '- - x']) {
      const words = wordsOf(t);
      let at = 0;
      for (const w of words) {
        expect(t.slice(at, w.from).trim()).toBe('');
        expect(w.to).toBeGreaterThan(w.from);
        at = w.to;
      }
      expect(t.slice(at).trim()).toBe('');
    }
  });
});

describe('when a word is said', () => {
  it('goes by its length where nobody knows: a long one takes longer, and after a full stop there is a pause', () => {
    expect(spreadWords(['ab', 'ab', 'ab', 'ab'], 0, 80)).toEqual([0, 20, 40, 60]);
    const [, second, third] = spreadWords(['A', 'documentary', 'film'], 0, 90);
    expect(second).toBeLessThan(15);
    expect(third).toBeGreaterThan(60);
    const [, after] = spreadWords(['Yes.', 'Good'], 0, 100);
    const [, without] = spreadWords(['Yes', 'Good'], 0, 100);
    expect(after).toBeGreaterThan(without + 10);
    // Two signs of Chinese are as long as a word of six letters.
    expect(spreadWords(['世界', 'planet'], 0, 100)[1]).toBeCloseTo(50, -1);
    const t = text({ words: null });
    expect(wordTimes(t, 80)).toHaveLength(8);
    expect(wordTimes(t, 80)[0]).toBe(0);
    expect(wordTimes(t, 80).at(-1)).toBeLessThan(80);
    expect(wordTimes(t, 160).at(-1)).toBeGreaterThan(80);
  });

  it('is until the next one begins, and nothing for a title that is shown whole', () => {
    const { p } = one();
    const at = (frame: number) => said(p, 30 + frame, 31 + frame)[0];
    expect(TIMES.map(at)).toEqual(SAID.split(' '));
    expect(TIMES.slice(1).map((t) => at(t - 1))).toEqual(SAID.split(' ').slice(0, -1));
    expect(at(79)).toBe('said');
    const later = one({
      words: timedWords(
        SAID,
        TIMES.map((t) => t + 5),
      ),
    });
    expect(said(later.p, 30, 36)).toEqual(['none', 'none', 'none', 'none', 'none', 'Words']);
    expect(shown(one({ spoken: DEFAULT_TEXT.spoken }).p, 40)!.word).toBeNull();
    expect(wordAt(makeClip('solid', 't', { duration: 9 }), 3)).toBeNull();
    expect(wordAt(makeClip('text', 't', { duration: 9, text: text({ content: '', words: null }) }), 3)).toBe(
      -1,
    );
  });

  it('stays with every word that is still there when somebody changes the text', () => {
    const now = (content: string) => wordTimes({ ...text(), content }, 80);
    // A slip of the pen that is put right, capitals and commas: nothing moves.
    expect(now('Words, that light UP as they are said!')).toEqual(TIMES);
    expect(now('Words that lihgt up as they are said')).toEqual(TIMES);
    expect(now('Words that light up as we were said')).toEqual(TIMES);
    // A word less, at any place.
    expect(now('that light up as they are said')).toEqual(TIMES.slice(1));
    expect(now('Words that light up as they are')).toEqual(TIMES.slice(0, -1));
    expect(now('Words that light as they are said')).toEqual(TIMES.filter((_, i) => i !== 3));
    // One more takes of the time of the word before it, the first one of the word after it.
    const more = now('Words that really light up as they are said');
    expect(more.filter((_, i) => i !== 2)).toEqual(TIMES);
    expect(more[2]).toBeGreaterThan(9);
    expect(more[2]).toBeLessThan(14);
    const first = now('The words that light up as they are said');
    expect(first[0]).toBe(0);
    expect(first[1]).toBeGreaterThan(0);
    expect(first.slice(2)).toEqual(TIMES.slice(1));
    expect(now('Words that really LIGHT, up as they are said').slice(3)).toEqual(TIMES.slice(2));
    const last = now('Words that light up as they are said aloud');
    expect(last.slice(0, 8)).toEqual(TIMES);
    expect(last[8]).toBeGreaterThan(60);
    expect(last[8]).toBeLessThan(80);
    // Three words in the place of one share its time.
    const three = now('Words that light up as they are being spoken today');
    expect(three.slice(0, 7)).toEqual(TIMES.slice(0, 7));
    expect(three[7]).toBe(60);
    expect(three[9]).toBeLessThan(80);
    // Another text altogether takes the time there was.
    const other = now('Nothing of it');
    expect(other[0]).toBe(0);
    expect(other).toHaveLength(3);
    expect(now('')).toEqual([]);
  });

  it('is found quickly in a text nobody would write', () => {
    const long = Array.from({ length: 20_000 }, (_, i) => `w${i % 7}`).join(' ');
    const words = spelled(long).map((w, i): TimedWord => [i, `${w}x${i % 3}`]);
    const began = performance.now();
    expect(wordTimes(text({ content: long, words }), 80)).toHaveLength(20_000);
    expect(performance.now() - began).toBeLessThan(1500);
  });

  it('is never before the word in front of it, whatever is written', () => {
    const words: TimedWord[] = [
      [10, 'one'],
      [4, 'two'],
      [30, 'three'],
    ];
    expect(wordTimes(text({ content: 'one two three', words }), 80)).toEqual([10, 10, 30]);
    expect(timedWords('one two', [0])).toBeNull();
    expect(timedWords('one two', [0, NaN])).toBeNull();
    expect(timedWords('one, two', [0, 7])).toEqual([
      [0, 'one,'],
      [7, 'two'],
    ]);
  });
});

describe('edits of a clip whose words are shown as they are spoken', () => {
  for (const [name, words] of [
    ['that has its times', undefined],
    ['whose words are spread by length', null],
  ] as const) {
    const make = () => one(words === null ? { words } : {});

    it(`a cut goes unseen, ${name}, and so does one through a piece`, () => {
      const { p, id } = one({
        ...(words === null ? { words } : {}),
        animIn: { type: 'slideUp', duration: 10 },
        animOut: { type: 'fade', duration: 10 },
      });
      const before = said(p, 30, 110);
      expect(new Set(before).size).toBe(8);
      let q = commit(p, splitClips(p, [id], 67).edits);
      expect(titles(q)).toHaveLength(2);
      expect(said(q, 30, 110)).toEqual(before);
      q = commit(q, splitClips(q, [titles(q)[1].id], 90).edits);
      expect(said(q, 30, 110)).toEqual(before);
      q = commit(q, splitClips(q, [titles(q)[0].id], 31).edits);
      expect(said(q, 30, 110)).toEqual(before);
    });

    it(`what is left after a stretch is taken out says what it said, ${name}`, () => {
      const { p, id } = make();
      const before = said(p, 30, 110);
      const track = p.clips[id].trackId;
      const lifted = commit(p, deleteRange(p, [track], 50, 70, false));
      expect(said(lifted, 30, 110)).toEqual(before.map((w, i) => (i >= 20 && i < 40 ? undefined : w)));
      const closed = commit(p, deleteRange(p, [track], 50, 70, true));
      expect(said(closed, 30, 90)).toEqual([...before.slice(0, 20), ...before.slice(40)]);
    });

    it(`a compound clip shows it as it was, cut in two and taken apart as well, ${name}`, () => {
      const { p, id } = make();
      const before = said(p, 30, 110);
      let q = commit(p, makeCompound(p, [id], { now: 1_700_000_000_000 }).edits);
      expect(said(q, 30, 110)).toEqual(before);
      const [whole] = Object.values(q.clips);
      q = commit(q, trimClips(q, [whole.id], 'start', 25));
      expect(said(q, 55, 110)).toEqual(before.slice(25));
      const apart = takeApart(q, whole.id);
      const r = commit(q, apart.edits);
      expect(titles(r)).toHaveLength(1);
      expect(said(r, 55, 110)).toEqual(before.slice(25));
    });
  }

  it('trimmed at the start, the words stay at their time, and come back with the start', () => {
    const { p, id } = one();
    const before = said(p, 30, 110);
    let q = commit(p, trimClips(p, [id], 'start', 33));
    expect(said(q, 63, 110)).toEqual(before.slice(33));
    q = commit(q, trimClips(q, [id], 'start', -33));
    expect(said(q, 30, 110)).toEqual(before);
    q = commit(p, rippleTrim(p, [id], 'start', 33).edits);
    expect(said(q, 30, 77)).toEqual(before.slice(33));
    q = commit(p, trimClips(p, [id], 'end', -40));
    expect(said(q, 30, 70)).toEqual(before.slice(0, 40));
  });

  it('trimmed, words nobody has given a time are spread over what the clip is now', () => {
    const { p, id } = one({ words: null });
    const q = commit(p, trimClips(p, [id], 'end', -40));
    expect(q.clips[id].text!.words).toBeNull();
    expect(new Set(said(q, 30, 70)).size).toBe(8);
  });

  it('another frame rate leaves every word at its second', () => {
    const { p, id } = one();
    const q = commit(p, changeFrameRate(p, 60, 1));
    expect(q.clips[id].text!.words!.map((w) => w[0])).toEqual(TIMES.map((t) => t * 2));
    expect(said(q, 60, 220).filter((_, i) => i % 2 === 0)).toEqual(said(p, 30, 110));
    const back = commit(q, changeFrameRate(q, 30, 1));
    expect(back.clips[id].text!.words).toEqual(p.clips[id].text!.words);
  });

  it('a title cut in two is still one that goes on, which nothing is put between by an insert', () => {
    const { p, id } = one();
    const q = commit(p, splitClips(p, [id], 67).edits);
    const track = q.clips[id].trackId;
    expect(insertedInto(q, [track], 67, []).whole).toHaveLength(2);
    expect(insertedInto(q, [track], 67, []).behind).toHaveLength(0);
  });

  it('a cut writes nothing about the words of a title that is shown whole', () => {
    const { p, id } = one({ spoken: DEFAULT_TEXT.spoken, words: null });
    const q = commit(p, splitClips(p, [id], 67).edits);
    for (const c of titles(q)) expect(c.text!.words).toBeNull();
    for (const c of titles(q)) expect(clipEnd(c)).toBeLessThanOrEqual(110);
  });
});

describe('a line of the list of captions', () => {
  /** A caption with times, and behind it another one without a look of its own. */
  const two = (init: Partial<TextProps> = {}): { p: Project; id: ID; next: ID } => {
    const { p, id } = one(init);
    const next = makeClip('text', p.clips[id].trackId, {
      start: 120,
      duration: 40,
      text: text({ content: 'and stay lit.', words: null, ...init }),
    });
    return { p: applyEdits(p, [{ op: 'addClip', clip: next }]), id, next: next.id };
  };

  it('is made into two at the cursor, and every word is said when it was', () => {
    const { p, id } = two();
    const before = said(p, 30, 110);
    // Behind "light", in front of the space and behind it.
    for (const at of [16, 17]) {
      const r = splitCaption(p, id, at);
      expect(r.why).toBeNull();
      const q = commit(p, r.edits);
      const [first, second] = titles(q);
      expect([first.text!.content, second.text!.content]).toEqual([
        'Words that light',
        'up as they are said',
      ]);
      expect([first.start, first.duration, second.start, second.duration]).toEqual([30, 30, 60, 50]);
      expect([r.id, r.at]).toEqual([second.id, 0]);
      expect(said(q, 30, 110)).toEqual(before);
      expect(first.text!.words).toHaveLength(3);
      expect(second.text!.words).toHaveLength(5);
    }
  });

  it('is split where the word would come when nobody knows, and is given no times then', () => {
    const plain = { spoken: DEFAULT_TEXT.spoken, words: null };
    const { p, id } = two(plain);
    const r = splitCaption(p, id, 16);
    const [first, second] = titles(commit(p, r.edits));
    expect(first.text!.words).toBeNull();
    expect(second.text!.words).toBeNull();
    expect(second.start).toBeGreaterThan(50);
    expect(second.start).toBeLessThan(70);
    expect(first.duration + second.duration).toBe(80);
  });

  it('is split inside a word too, and nowhere else', () => {
    const { p, id } = two();
    const r = splitCaption(p, id, 13);
    const q = commit(p, r.edits);
    expect(
      titles(q)
        .slice(0, 2)
        .map((c) => c.text!.content),
    ).toEqual(['Words that li', 'ght up as they are said']);
    expect(titles(q)[1].start).toBe(30 + 22);
    expect(said(q, 60, 110)).toEqual(said(p, 60, 110));
    for (const at of [0, 99, SAID.length]) expect(splitCaption(p, id, at).why).toBe('nothing to split');
    expect(splitCaption(p, 'gone', 3).why).toBe('no text');
    const locked = applyEdits(p, [{ op: 'updateTrack', id: p.clips[id].trackId, patch: { locked: true } }]);
    expect(splitCaption(locked, id, 16)).toMatchObject({ why: 'locked', edits: [] });
    expect(joinCaptions(locked, id)).toMatchObject({ why: 'locked', edits: [] });
  });

  it('is joined to the one before it, and what was split is whole again', () => {
    const { p, id, next } = two();
    const before = said(p, 30, 160);
    const r = joinCaptions(p, next);
    const q = commit(p, r.edits);
    expect(titles(q)).toHaveLength(1);
    expect(q.clips[id]).toMatchObject({ start: 30, duration: 130 });
    expect(q.clips[id].text!.content).toBe(`${SAID} and stay lit.`);
    expect([r.id, r.at]).toEqual([id, SAID.length]);
    // The pause between the two is of the last word of the first.
    expect(said(q, 30, 160)).toEqual(before.map((w) => w ?? 'said'));
    expect(joinCaptions(p, id).why).toBe('nothing before it');
    const halves = commit(p, splitCaption(p, id, 16).edits);
    const whole = commit(halves, joinCaptions(halves, titles(halves)[1].id).edits);
    expect(whole.clips[id].text).toEqual(p.clips[id].text);
    expect(whole.clips[id].duration).toBe(80);
  });

  it('comes in as the first of the two did and goes out as the second', () => {
    const { p, id, next } = two();
    const anim = (type: 'fade' | 'slideUp') => ({ type, duration: 8 });
    const q = applyEdits(p, [
      {
        op: 'updateClip',
        id,
        patch: { text: { ...p.clips[id].text!, animIn: anim('fade'), animOut: anim('fade') } },
      },
      {
        op: 'updateClip',
        id: next,
        patch: { text: { ...p.clips[next].text!, animIn: anim('slideUp'), animOut: anim('slideUp') } },
      },
    ]);
    const whole = commit(q, joinCaptions(q, next).edits).clips[id];
    expect(whole.text).toMatchObject({ animIn: anim('fade'), animOut: anim('slideUp') });
  });

  it('is joined without a space where the language has none, and without times where neither has any', () => {
    const plain = { spoken: DEFAULT_TEXT.spoken, words: null };
    const { p, id, next } = two({ ...plain, content: '你好世界' });
    const q = commit(p, joinCaptions(p, next).edits);
    expect(q.clips[id].text!.content).toBe('你好世界你好世界');
    expect(q.clips[id].text!.words).toBeNull();
  });
});

describe('the words of a title in the document', () => {
  const store = (t: TextProps): { s: ProjectStore; id: ID } => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const track = Object.values(s.get().tracks).find((x) => x.kind === 'video')!;
    const clip = makeClip('text', track.id, { duration: 80, text: t });
    s.commit([{ op: 'addClip', clip }]);
    return { s, id: clip.id };
  };
  const written = (s: ProjectStore, id: ID) =>
    (s.doc.getMap('clips').get(id) as Y.Map<unknown>).toJSON() as Record<string, unknown>;

  it('are not written for a title that is shown whole, to the document or to a file', () => {
    const { s, id } = store({ ...DEFAULT_TEXT });
    expect(written(s, id).text).not.toHaveProperty('spoken');
    expect(written(s, id).text).not.toHaveProperty('words');
    expect(s.get().clips[id].text).toEqual(DEFAULT_TEXT);
    expect(serializeProject(s.get())).not.toMatch(/spoken|"words"/);
    s.commit([{ op: 'updateClip', id, patch: { text: { ...DEFAULT_TEXT, content: 'Else' } } }]);
    expect(Object.keys(written(s, id)).filter((k) => k.startsWith('text.'))).toEqual(['text.content']);
    for (const t of [null, { ...DEFAULT_TEXT }]) s.commit([{ op: 'updateClip', id, patch: { text: t } }]);
    expect(written(s, id).text).toMatchObject({ content: DEFAULT_TEXT.content });
    expect(written(s, id).text).not.toHaveProperty('spoken');
    expect(s.doc.getMap('meta').get('schema')).toBeLessThan(5);
  });

  it('are read as they were written, from a file as well, and what is broken is left out', () => {
    const { s, id } = store(text());
    expect(s.get().clips[id].text).toEqual(text());
    expect(parseProjectFile(serializeProject(s.get()))!.clips[id].text).toEqual(text());
    const m = s.doc.getMap('clips').get(id) as Y.Map<unknown>;
    const read = (words: unknown, spoken?: unknown) => {
      m.set('text', { ...DEFAULT_TEXT, words, spoken });
      const t = s.get().clips[id].text!;
      return [t.words, t.spoken];
    };
    expect(read([[0, 'a'], [1], 'b', [NaN, 'c'], [3, 4], [5, 'd', 6], [7, 'e']], { style: 'glow' })).toEqual([
      [
        [0, 'a'],
        [7, 'e'],
      ],
      DEFAULT_TEXT.spoken,
    ]);
    expect(read('no', 7)).toEqual([null, DEFAULT_TEXT.spoken]);
    expect(read(null, { style: 'one', color: '#0F0' })[1]).toMatchObject({ style: 'one' });
  });

  it('two people can change the text, the times and the look at the same moment', () => {
    const { s: a, id } = store(text());
    const b = new ProjectStore(new Y.Doc());
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    const t = a.get().clips[id].text!;
    a.commit([
      { op: 'updateClip', id, patch: { text: { ...t, content: 'Words that light up as they get said' } } },
    ]);
    const words = timedWords(
      SAID,
      TIMES.map((x) => x + 3),
    );
    b.commit([
      { op: 'updateClip', id, patch: { text: { ...t, words, spoken: { ...LIGHT, style: 'box' } } } },
    ]);
    connect(a.doc, b.doc);
    for (const s of [a, b]) {
      const now = s.get().clips[id].text!;
      expect(now.spoken.style).toBe('box');
      expect(now.content).toContain('get');
      expect(wordTimes(now, 80)).toEqual(TIMES.map((x) => x + 3));
    }
  });
});
