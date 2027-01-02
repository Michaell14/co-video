import { describe, expect, it } from 'vitest';
import {
  captionsFor,
  captionsInSteps,
  readScript,
  saidIn,
  saidWords,
  shareOut,
  shareOutInSteps,
  talkIn,
  tappedAt,
  VoiceMeter,
  widthOf,
  wordPlaces,
  wordsOf,
} from '../src';
import type { CaptionLine, Span, Steps } from '../src';
import { add, noise, numbers, voice } from './signals';
import { TALKS, WAYS, spoken, talkText, type Spoken, type Way } from './spoken';

const FPS = 25;
const secondsOf = (words: readonly { length: number }[]): number =>
  words.reduce((sum, w) => sum + w.length, 0) * 0.19;
const frames = (speech: readonly [number, number][], fps = FPS): Span[] =>
  speech.map(([a, b]) => [Math.round(a * fps), Math.round(b * fps)]);
const plain = (text: string): string => text.replace(/^[–-] /gm, '').replace(/\s+/g, '');
const letters = (text: string): number => (text.match(/[\p{L}\p{N}]/gu) ?? []).length;

/** Every sentence of the text in a stretch as long as it takes to say, with `pause` seconds in between. */
function bySentences(text: string, pause = 0.8, unit: (sentence: number) => number = () => 0.19): Span[] {
  const speech: [number, number][] = [];
  let [t, sum] = [1, 0];
  for (const w of readScript(text).blocks.flatMap((b) => (b.note ? [] : b.words))) {
    sum += (secondsOf([w]) * unit(speech.length)) / 0.19;
    if (w.stop !== 'end' && w.stop !== 'block') continue;
    speech.push([t, t + sum]);
    t += sum + pause;
    sum = 0;
  }
  return frames(speech);
}

/** What has to be true of any captions: in order, one after the other, and every word lit in its time. */
function sound(lines: readonly CaptionLine[]): void {
  let free = 0;
  for (const { text, start, end, words } of lines) {
    expect(start).toBeGreaterThanOrEqual(free);
    expect(end).toBeGreaterThan(start);
    expect(Number.isInteger(start) && Number.isInteger(end)).toBe(true);
    expect(words).toHaveLength(wordPlaces(text).length);
    expect(words[0]).toBe(0);
    words.forEach((w, i) => {
      expect(w).toBeGreaterThanOrEqual(words[i - 1] ?? 0);
      expect(w).toBeLessThan(end - start);
    });
    free = end;
  }
}

describe('a text as captions', () => {
  it('is broken where it makes sense, on two lines at the most', () => {
    const text =
      'When you start making videos, everybody tells you to buy a new camera. I think that is wrong. What people notice first is the sound, because bad sound makes you tired after thirty seconds, and nobody watches a film that makes them tired.';
    const { lines } = captionsFor(text, bySentences(text), { fps: FPS });
    expect(lines.map((l) => l.text)).toEqual([
      'When you start making videos,\neverybody tells you to buy a new camera.',
      'I think that is wrong.',
      'What people notice first is the sound,\nbecause bad sound makes you tired',
      'after thirty seconds, and nobody\nwatches a film that makes them tired.',
    ]);
    sound(lines);
  });

  it('is broken by what a German, a Japanese and a Chinese text have', () => {
    const lined = (text: string, letters?: number) =>
      captionsFor(text, bySentences(text), { fps: FPS, letters }).lines.map((l) => l.text);
    expect(
      lined('Dr. Meier hat mir am 3. Mai geholfen, weil der Zug nicht gefahren ist, und das war sehr nett.'),
    ).toEqual([
      'Dr. Meier hat mir am 3. Mai geholfen,',
      'weil der Zug nicht gefahren ist,\nund das war sehr nett.',
    ]);
    expect(lined('私は昨日、友達と一緒に東京の新しい美術館に行きました。')).toEqual([
      '私は昨日、友達と一緒に\n東京の新しい美術館に行きました。',
    ]);
    expect(lined('首先，你需要一个安静的房间和一盏灯。然后把手机放在三脚架上。', 28)).toEqual([
      '首先，你需要一个\n安静的房间和一盏灯。',
      '然后把手机\n放在三脚架上。',
    ]);
  });

  it('has all of its words, in order, in any shape, language and speech', () => {
    const chance = numbers(3);
    for (let round = 0; round < 60; round++) {
      const language = Object.keys(TALKS)[round % 9];
      const text = talkText(language, 3 + Math.floor(30 * chance()), round);
      const { speech } = spoken(text, WAYS[round % WAYS.length], round);
      const room = 18 + Math.floor(25 * chance());
      const rows = chance() < 0.3 ? 1 : 2;
      const fps = [24, 25, 30000 / 1001, 60][round % 4];
      const { lines } = captionsFor(text, frames(speech, fps), { fps, letters: room, rows });
      expect(lines.map((l) => plain(l.text)).join(''), language).toBe(plain(text));
      sound(lines);
      for (const { text: caption } of lines) {
        const set = caption.split('\n');
        expect(set.length).toBeLessThanOrEqual(rows);
        // A word that is wider than the line has one to itself.
        for (const line of set)
          if (wordPlaces(line).length > 1) expect(widthOf(line), line).toBeLessThanOrEqual(room + 0.001);
      }
    }
  });

  it('is shown for long enough to be read, and never without need for less than a second', () => {
    const { speech } = spoken(talkText('en', 40, 2), WAYS[0], 4);
    const { lines } = captionsFor(talkText('en', 40, 2), frames(speech), { fps: FPS });
    const lasts = lines.map((l) => (l.end - l.start) / FPS);
    expect(lasts.filter((s) => s < 1)).toHaveLength(0);
    expect(lasts.filter((s) => s > 7)).toHaveLength(0);
    // Somebody who reads out at a usual pace says about sixteen letters a second. Nobody can be shown fewer.
    const pace = lines.map((l, i) => widthOf(l.text) / lasts[i]);
    expect(pace.filter((n) => n > 20).length).toBeLessThan(0.15 * lines.length);
    // A gap in which nothing can be read is none.
    const gaps = lines.slice(1).map((l, i) => l.start - lines[i].end);
    expect(gaps.filter((g) => g > 0 && g < FPS / 2 - 1)).toHaveLength(0);
  });

  it('shows who speaks, and two short turns together', () => {
    const text =
      'ANNA: Are you coming?\nBEN: Yes, of course.\nANNA: Then hurry up, because the last train leaves in ten minutes.';
    const { lines, names } = captionsFor(text, bySentences(text, 0.4), { fps: FPS });
    expect(names).toEqual(['ANNA', 'BEN']);
    expect(lines.map((l) => l.text)).toEqual([
      '– Are you coming?\n– Yes, of course.',
      'Then hurry up, because the last\ntrain leaves in ten minutes.',
    ]);
    sound(lines);
    // Where the answer takes its time it is not given away.
    const apart = captionsFor(text, bySentences(text, 1.5), { fps: FPS }).lines;
    expect(apart.slice(0, 2).map((l) => l.text)).toEqual(['Are you coming?', 'Yes, of course.']);
  });

  it('puts a sound in brackets into the pause it belongs to', () => {
    const text = 'And that was it.\n\n[applause]\n\nThank you very much, that is so kind of you.';
    const speech: Span[] = [
      [25, 50],
      [150, 225],
    ];
    const { lines } = captionsFor(text, speech, { fps: FPS });
    expect(lines.map((l) => l.text)).toEqual([
      'And that was it.',
      '[applause]',
      'Thank you very much,\nthat is so kind of you.',
    ]);
    expect(lines[1].start).toBeGreaterThanOrEqual(50);
    expect(lines[1].end).toBeLessThanOrEqual(150);
    expect(lines[2].start).toBe(150);
    sound(lines);
    // Without a pause it stands above the words that follow.
    const close = captionsFor(text.replace('much, that is so kind of you', 'much'), [[25, 100]], {
      fps: FPS,
    });
    expect(close.lines.map((l) => l.text)).toEqual(['And that was it.', '[applause]\nThank you very much.']);
    // At the very start it is over when somebody begins to speak.
    const first = captionsFor('[music]\n\nHello and welcome, everybody.', [[100, 150]], { fps: FPS }).lines;
    expect([first[0].text, first[0].end, first[1].start]).toEqual(['[music]', 100, 100]);
  });

  it('says when it cannot be the text of what is said', () => {
    const text = talkText('en', 16, 1);
    const long = secondsOf(readScript(text).blocks.flatMap((b) => b.words)) * FPS;
    const doubt = (share: number) => captionsFor(text, [[0, Math.round(long * share)]], { fps: FPS }).doubt;
    expect([doubt(0.3), doubt(0.7), doubt(1), doubt(1.6), doubt(3)]).toEqual([
      'long',
      null,
      null,
      null,
      'short',
    ]);
    expect(captionsFor(text, [], { fps: FPS }).lines).toEqual([]);
    expect(captionsFor(' \n ', [[0, 100]], { fps: FPS }).lines).toEqual([]);
    expect(captionsFor('[music]', [[10, 100]], { fps: FPS }).lines).toHaveLength(1);
    // Far more text than there are frames is no reason to stop.
    sound(captionsFor(text, [[0, 3]], { fps: FPS }).lines);
  });
});

/** How far off the captions are that begin with a word that was said, in seconds. */
function off(lines: readonly CaptionLine[], said: Spoken, fps: number): number[] {
  const at = new Map<number, number>();
  let sum = 0;
  said.words.forEach((w, i) => {
    at.set(sum, said.at[i]);
    sum += letters(w.text);
  });
  let seen = 0;
  return lines.map(({ text, start }) => {
    const truth = at.get(seen);
    seen += letters(text);
    return truth === undefined ? NaN : start / fps - truth;
  });
}
const share = (list: readonly number[], p: number): number =>
  [...list].filter((x) => !Number.isNaN(x)).sort((a, b) => Math.abs(a) - Math.abs(b))[
    Math.floor(p * list.length)
  ];

describe('when the captions come', () => {
  it('is where the sentences begin, when they lie between pauses', () => {
    const text = TALKS.de.join(' ');
    const speech = bySentences(text);
    const { lines } = captionsFor(text, speech, { fps: FPS });
    const starts = new Set(speech.map(([a]) => a));
    const sentences = lines.filter((l, i) => !i || /[.!?]$/.test(lines[i - 1].text));
    expect(sentences.every((l) => starts.has(l.start))).toBe(true);
    // One that is only one word was put together with the sentence behind it, or stands alone.
    expect(sentences.length).toBeGreaterThan(12);
  });

  it('is never after the film, which can end before a slow reader has read the last one', () => {
    const text = TALKS.en.join(' ');
    const speech = bySentences(text);
    const free = captionsFor(text, speech, { fps: FPS }).lines;
    const [, said] = speech[speech.length - 1];
    expect(free[free.length - 1].end).toBeGreaterThan(said);
    const { lines } = captionsFor(text, speech, { fps: FPS, ends: said });
    const last = lines[lines.length - 1];
    expect(lines.slice(0, -1)).toEqual(free.slice(0, -1));
    expect(last.end).toBe(said);
    expect(Math.max(...last.words)).toBeLessThan(last.end - last.start);
    // Shared out anew, it ends there as well. One that is put behind the film is left to lie there.
    const again = shareOut(lines, new Map([[2, lines[2].start + 3]]), speech, { fps: FPS, ends: said });
    expect(again[again.length - 1].end).toBe(said);
    const behind = shareOut(lines, new Map([[lines.length - 1, said + 50]]), speech, {
      fps: FPS,
      ends: said,
    });
    expect(behind[behind.length - 1].start).toBe(said + 50);
  });

  it('passes over a cough, and is soon right again after a sentence that is not in the text', () => {
    const text = TALKS.en.join(' ');
    const speech = bySentences(text);
    const clean = captionsFor(text, speech, { fps: FPS }).lines;
    const cough: Span = [speech[2][1] + 6, speech[2][1] + 11];
    const coughed = captionsFor(text, [...speech.slice(0, 3), cough, ...speech.slice(3)], { fps: FPS }).lines;
    expect(coughed.map((l) => l.text)).toEqual(clean.map((l) => l.text));
    // It can be taken for the first word of the sentence after it, and the others stay.
    const moved = coughed.map((l, i) => Math.abs(l.start - clean[i].start));
    expect(moved.filter((by) => by > 0).length).toBeLessThan(3);
    expect(Math.max(...moved)).toBeLessThan(15);
    // Four seconds of something else after the sixth sentence.
    const later = ([a, b]: Span): Span => [a + 125, b + 125];
    const more: Span = [speech[5][1] + 20, speech[5][1] + 120];
    const lines = captionsFor(text, [...speech.slice(0, 6), more, ...speech.slice(6).map(later)], {
      fps: FPS,
    }).lines;
    const right = lines.filter((l) => {
      const was = clean.find((c) => c.text === l.text);
      return was && l.start === was.start + (was.start > more[0] - 40 ? 125 : 0);
    });
    expect(right.length).toBeGreaterThan(0.75 * lines.length);
  });

  it('goes by how fast somebody speaks just there, and not on the whole', () => {
    for (const [first, then] of [
      [0.13, 0.28],
      [0.28, 0.13],
    ]) {
      const text = TALKS.en.join(' ');
      const speech = bySentences(text, 0.8, (sentence) => (sentence < 8 ? first : then));
      const begins = new Set(speech.map(([a]) => a));
      const { lines } = captionsFor(text, speech, { fps: FPS });
      const sentences = lines.filter((l, i) => !i || /[.!?]$/.test(lines[i - 1].text));
      expect(sentences.length).toBeGreaterThan(12);
      expect(sentences.filter((l) => !begins.has(l.start)).length).toBeLessThan(2);
    }
  });

  it('is right by a real sound too, with a noise not far below the voice', () => {
    // Sentences with pauses that are soon over, so that finding them in the noise is what counts.
    const text = TALKS.en.join(' ');
    const seconds = bySentences(text, 0.45).map(([a, b]) => [a / FPS, b / FPS] as const);
    const length = Math.ceil(seconds[seconds.length - 1][1] + 1);
    const meter = new VoiceMeter(16000, 1);
    meter.push([add(voice(length, seconds, 16000), noise(length * 16000, 5, 0.05))]);
    const speech = frames(saidIn(meter.notes(), talkIn(meter.notes())).map(([a, b]) => [a, b]));
    const clean = captionsFor(text, frames(seconds.map(([a, b]) => [a, b])), { fps: FPS }).lines;
    const { lines } = captionsFor(text, speech, { fps: FPS });
    const starts = new Map(clean.map((l) => [l.text, l.start]));
    const right = lines.filter((l) => Math.abs((starts.get(l.text) ?? Infinity) - l.start) <= 4);
    expect(right.length).toBeGreaterThan(0.85 * lines.length);
  });

  it('has every word of a text that is shorter than what is said', () => {
    const speech = Array.from({ length: 12 }, (_, i): Span => [i * 50 + 10, i * 50 + 40]);
    const count = 'One. Two. Three. Four. Five. Six. Seven. Eight. Nine. Ten. Eleven.';
    for (const text of ['Hello there. How are you today? I am fine.', count]) {
      const { lines, doubt } = captionsFor(text, speech, { fps: FPS });
      expect(lines.map((l) => l.text).join(' ')).toBe(text);
      expect([lines[0].start, doubt]).toEqual([10, 'short']);
      for (const { sure } of lines) expect(sure >= 0 && sure <= 1).toBe(true);
      sound(lines);
    }
  });

  /** The captions of a few talks in all languages, spoken this way: how far off they are, in seconds. */
  const study = (way: Way): { all: number[]; sure: number[]; unsure: number[] } => {
    const out = { all: [] as number[], sure: [] as number[], unsure: [] as number[] };
    for (const [n, language] of Object.keys(TALKS).entries()) {
      for (const seed of [n, n + 20]) {
        const text = talkText(language, 40, seed);
        const said = spoken(text, way, 100 + seed);
        const { lines } = captionsFor(text, frames(said.speech, 100), { fps: 100 });
        off(lines, said, 100).forEach((x, i) => {
          if (Number.isNaN(x)) return;
          out.all.push(x);
          (lines[i].sure < 0.5 ? out.unsure : out.sure).push(x);
        });
      }
    }
    return out;
  };

  // Seconds within which half of the captions are, and nine of ten. See docs/ARCHITECTURE.md.
  const known: Record<string, [half: number, most: number]> = {
    'reads aloud': [0.06, 0.4],
    'slow, with pauses': [0.06, 1.6],
    'fast, hardly a pause': [0.15, 1.6],
    'speaks freely': [0.2, 4],
    'speaks freely and adds sentences': [1.4, 10],
    'a loud room': [0.12, 1.8],
    'music under it': [0.8, 5],
  };
  it('is off by so much for people who speak in many ways', () => {
    const sure: number[] = [];
    const unsure: number[] = [];
    for (const way of WAYS) {
      const found = study(way);
      const [half, most] = known[way.name];
      expect(Math.abs(share(found.all, 0.5)), way.name).toBeLessThan(half);
      expect(Math.abs(share(found.all, 0.9)), way.name).toBeLessThan(most);
      sure.push(...found.sure);
      unsure.push(...found.unsure);
    }
    // What it says of itself is of use: far more of those it is not sure of are off.
    const late = (list: number[]): number => list.filter((x) => Math.abs(x) > 1).length / list.length;
    expect(late(unsure)).toBeGreaterThan(2.5 * late(sure));
  }, 60_000);

  it('is worked out for an hour in about a second', () => {
    const text = talkText('en', 900, 1);
    const said = spoken(text, WAYS[3], 1);
    expect(said.seconds).toBeGreaterThan(3000);
    const from = performance.now();
    captionsFor(text, frames(said.speech), { fps: FPS });
    expect(performance.now() - from).toBeLessThan(8000);
  }, 20_000);

  it('is worked out in steps as well, each of them short, that say how far they are', () => {
    const text = talkText('en', 300, 1);
    const speech = frames(spoken(text, WAYS[3], 1).speech);
    const made = captionsFor(text, speech, { fps: FPS });
    const sure = new Map([
      [2, made.lines[2].start + 20],
      [90, made.lines[90].start + 20],
    ]);
    const moved = shareOut(made.lines, sure, speech, { fps: FPS });
    for (const [steps, answer] of [
      [captionsInSteps(text, speech, { fps: FPS }), made],
      [shareOutInSteps(made.lines, sure, speech, { fps: FPS }), moved],
    ] as [Steps<unknown>, unknown][]) {
      let count = 0;
      let part = 0;
      for (;;) {
        const step = steps.next();
        if (step.done) {
          expect(step.value).toEqual(answer);
          break;
        }
        expect(step.value).toBeGreaterThanOrEqual(part);
        expect(step.value).toBeLessThanOrEqual(1);
        part = step.value;
        count++;
      }
      expect(part).toBeGreaterThan(0.95);
      // One for every stretch of speech, each time the words are laid along them.
      expect(count).toBeGreaterThan(speech.length * 3);
    }
  });
});

describe('putting captions right', () => {
  const text = talkText('en', 40, 6);
  const said = spoken(text, WAYS[4], 8);
  const speech = frames(said.speech, 100);
  const made = captionsFor(text, speech, { fps: 100 }).lines;
  const truth = off(made, said, 100).map((x, i) => Math.round(made[i].start - 100 * x));

  it('by moving one leaves what is before it, and brings those after it nearer', () => {
    let [before, after] = [0, 0];
    for (let seed = 1; seed <= 12; seed++) {
      const text = talkText(Object.keys(TALKS)[seed % 9], 40, seed);
      const said = spoken(text, WAYS[3], seed);
      const speech = frames(said.speech, 100);
      const made = captionsFor(text, speech, { fps: 100 }).lines;
      const truth = off(made, said, 100).map((x, i) => Math.round(made[i].start - 100 * x));
      const wrong = made.findIndex((l, i) => Math.abs(l.start - truth[i]) > 100);
      if (wrong < 1) continue;
      const moved = shareOut(made, new Map([[wrong, truth[wrong]]]), speech, { fps: 100 });
      sound(moved);
      expect(moved.map((l) => l.text)).toEqual(made.map((l) => l.text));
      expect([moved[wrong].start, moved[wrong].sure]).toEqual([truth[wrong], 1]);
      expect(moved.slice(0, wrong - 1)).toEqual(made.slice(0, wrong - 1));
      expect(moved[wrong - 1].start).toBeLessThanOrEqual(made[wrong - 1].start);
      const error = (lines: readonly CaptionLine[]): number =>
        lines
          .slice(wrong + 1, wrong + 6)
          .reduce((sum, l, i) => sum + (Math.abs(l.start - truth[wrong + 1 + i]) || 0), 0);
      before += error(made);
      after += error(moved);
    }
    expect(before).toBeGreaterThan(0);
    expect(after).toBeLessThan(before);
  });

  it('by moving one puts right all that were off by as much', () => {
    const talk = TALKS.en.join(' ');
    const heard = bySentences(talk);
    const right = captionsFor(talk, heard, { fps: FPS }).lines;
    const begins = right.findIndex((l) => l.text.startsWith('The second thing'));
    const late = right.map((l, i) => (i < begins ? l : { ...l, start: l.start + 90, end: l.end + 90 }));
    const after = shareOut(late, new Map([[begins, right[begins].start]]), heard, { fps: FPS });
    sound(after);
    after.forEach((l, i) => expect(Math.abs(l.start - right[i].start), l.text).toBeLessThan(8));
    expect(after.filter((l, i) => l.start === right[i].start).length).toBeGreaterThan(0.6 * right.length);
  });

  it('stops at the next one that is certain, and at the frame where something else begins', () => {
    const [a, b] = [5, 12];
    const both = new Map([
      [a, made[a].start + 40],
      [b, made[b].start],
    ]);
    const after = shareOut(made, both, speech, { fps: 100 });
    expect([after[a].start, after[b].start]).toEqual([made[a].start + 40, made[b].start]);
    expect(after[b - 1].end).toBeLessThanOrEqual(made[b].start);
    const until = made[made.length - 1].start + 50;
    const held = shareOut(made, new Map([[a, made[a].start + 40]]), speech, { fps: 100 }, until);
    expect(held[held.length - 1].end).toBeLessThanOrEqual(until);
    sound(held);
  });

  it('takes along the ones it is moved over', () => {
    const to = made[4].start + 10;
    const after = shareOut(made, new Map([[7, to]]), speech, { fps: 100 });
    expect(after[7].start).toBe(to);
    sound(after);
    expect(after.slice(0, 3)).toEqual(made.slice(0, 3));
    // As far as it goes.
    const front = shareOut(made, new Map([[7, 0]]), speech, { fps: 100 });
    sound(front);
    expect(front).toHaveLength(made.length);
  });

  it('begins where it was put, however little room is left to those before it', () => {
    for (const to of [7, 20, 40, made[0].start - 3]) {
      const after = shareOut(made, new Map([[7, to]]), speech, { fps: 100 });
      sound(after);
      expect(after[7].start).toBe(to);
    }
    const two = shareOut(
      made,
      new Map([
        [2, 60],
        [9, 68],
      ]),
      speech,
      { fps: 100 },
    );
    sound(two);
    expect([two[2].start, two[9].start]).toEqual([60, 68]);
  });

  it('goes on at the usual pace where nobody is heard', () => {
    const after = shareOut(made.slice(0, 6), new Map([[2, 50_000]]), speech, { fps: 100 });
    sound(after);
    expect(after[2].start).toBe(50_000);
    const lasts = (after[5].end - after[2].start) / 100;
    expect(lasts).toBeGreaterThan(3);
    expect(lasts).toBeLessThan(40);
  });

  it('by tapping puts nearly all of them within a tenth of a second', () => {
    const chance = numbers(5);
    // Everybody is late by about two tenths, and by a little more or less every time.
    const taps = new Map(
      truth.flatMap((t, i) =>
        Number.isNaN(t) ? [] : [[i, tappedAt(t + 12 + Math.round(16 * chance()), speech, 100)]],
      ),
    );
    const after = shareOut(made, taps, speech, { fps: 100 });
    sound(after);
    const errors = after.map((l, i) => Math.abs(l.start - truth[i])).filter((x) => !Number.isNaN(x));
    expect(share(errors, 0.5)).toBeLessThan(6);
    expect(share(errors, 0.9)).toBeLessThan(15);
  });

  it('takes a press for the beginning of the words that are near it', () => {
    const talk: Span[] = [
      [100, 200],
      [260, 400],
    ];
    expect(tappedAt(285, talk, 100)).toBe(260);
    expect(tappedAt(275, talk, 100)).toBe(260);
    // In the middle of a sentence it is the press that counts, less the time everybody takes.
    expect(tappedAt(350, talk, 100)).toBe(330);
    // At half the speed that is half as many frames.
    expect(tappedAt(350, talk, 100, 0.5)).toBe(340);
    expect(tappedAt(5, [], 100)).toBe(0);
  });
});

describe('the times of the words as the document keeps them', () => {
  it('are those of the caption, for every way in which it can be written', () => {
    for (const text of [
      'Hello and welcome to my kitchen.',
      'Some butter\nand a little honey go well with it.',
      '– Is it ready?\n– Not yet, wait!',
      '“Well…” she said (and left).',
    ]) {
      const words = wordPlaces(text).map((_, i) => 7 * i);
      expect(saidWords({ text, words }), text).toEqual(
        wordsOf(text).map(({ from, to }, i) => [7 * i, text.slice(from, to)]),
      );
    }
  });

  it('are found where the two do not part a text alike', () => {
    // Without spaces several words can be lit one after another in what is laid as one.
    const texts = ['今日はとても簡単なパンを焼きます。', 'the well-known–and loved–bread', 'über–all'];
    for (const text of texts) {
      const words = wordPlaces(text).map((_, i) => 12 * i);
      const got = saidWords({ text, words })!;
      expect(got.map(([, word]) => word)).toEqual(wordsOf(text).map(({ from, to }) => text.slice(from, to)));
      const at = got.map(([frame]) => frame);
      expect(at[0]).toBe(0);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(at.at(-1)!).toBeLessThanOrEqual(words.at(-1)!);
    }
  });

  it('are not known where there are not as many as words', () => {
    expect(saidWords({ text: 'Nothing else belongs in it.', words: [] })).toBeNull();
    expect(saidWords({ text: 'Nothing else', words: [0] })).toBeNull();
    expect(saidWords({ text: '…', words: [] })).toBeNull();
  });
});
