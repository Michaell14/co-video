import { describe, expect, it } from 'vitest';
import { parseSubtitles, toSrt, toVtt } from '../src';

describe('subtitle parsing', () => {
  const two = [
    { start: 1, end: 2, text: 'Hello' },
    { start: 3, end: 4, text: 'World' },
  ];

  it('reads SubRip cues with multi-line text and markup', () => {
    const srt = [
      '﻿1',
      '00:00:01,000 --> 00:00:02,500',
      '<i>Hello</i>',
      '{\\an8}there',
      '',
      '2',
      '00:01:03,5 --> 00:01:04,000',
      'World',
      '',
    ].join('\r\n');
    expect(parseSubtitles(srt)).toEqual([
      { start: 1, end: 2.5, text: 'Hello\nthere' },
      { start: 63.5, end: 64, text: 'World' },
    ]);
  });

  it('treats a separator line that holds only spaces or tabs as blank', () => {
    for (const sep of [' ', '\t', ' \t  ']) {
      const text = `1\n00:00:01,000 --> 00:00:02,000\nHello\n${sep}\n2\n00:00:03,000 --> 00:00:04,000\nWorld`;
      expect(parseSubtitles(text)).toEqual(two);
    }
  });

  it('starts a new cue at a timing line even when the blank line before it is missing', () => {
    const text = '1\n00:00:01,000 --> 00:00:02,000\nHello\n2\n00:00:03,000 --> 00:00:04,000\nWorld\n';
    expect(parseSubtitles(text)).toEqual(two);
    // A number is only dropped when it sits directly above the next timing line.
    const counted = '1\n00:00:01,000 --> 00:00:02,000\n3\n2\n1\n\n2\n00:00:03,000 --> 00:00:04,000\nGo';
    expect(parseSubtitles(counted)[0].text).toBe('3\n2\n1');
  });

  it('keeps an arrow in the text as text', () => {
    const text = '1\n00:00:01,000 --> 00:00:02,000\nA --> B\nsee 00:10 --> later\n';
    expect(parseSubtitles(text)).toEqual([{ start: 1, end: 2, text: 'A --> B\nsee 00:10 --> later' }]);
  });

  it('reads WebVTT with a header, notes, identifiers and cue settings', () => {
    const vtt = [
      'WEBVTT - made by hand',
      '',
      'NOTE this --> is a comment',
      'and so is this',
      '',
      'intro',
      '00:01.000 --> 00:02.000 align:start position:10%',
      'Hello',
      '',
      '00:00:03.000 --> 00:00:04.000',
      'World',
    ].join('\n');
    expect(parseSubtitles(vtt)).toEqual(two);
  });

  it('skips cues it cannot time and sorts the rest', () => {
    const text = [
      '1\n00:00:05,000 --> 00:00:04,000\nBackwards',
      '2\nsoon --> later\nNo times',
      '3\n00:00:03,000 --> 00:00:04,000\nWorld',
      '4\n00:00:01,000 --> 00:00:02,000\nHello',
      '5\n00:00:07,000 --> 00:00:08,000\n   ',
    ].join('\n\n');
    expect(parseSubtitles(text)).toEqual(two);
    expect(parseSubtitles('')).toEqual([]);
  });

  const cue = (text: string, start = 1, end = 2) => ({ start, end, text });
  const srt = (...lines: string[]) => ['1', '00:00:01,000 --> 00:00:02,000', ...lines, ''].join('\n');

  it('takes markup out and leaves every other sign that looks like it', () => {
    const vtt = (line: string) => `WEBVTT\n\n00:01.000 --> 00:02.000 line:0\n${line}\n`;
    for (const [line, text] of [
      ['I <3 you, a < b and c > d', 'I <3 you, a < b and c > d'],
      ['<- left <b and c> right ->', '<- left <b and c> right ->'],
      ['<i>one</i> <B>two</B> <font color="#ffff00">three</font>', 'one two three'],
      ['{\\an8}{\\pos(192,20)}up {here}', 'up {here}'],
      ['one<br>two<BR />three', 'one\ntwo\nthree'],
    ])
      expect(parseSubtitles(srt(line))).toEqual([cue(text)]);
    for (const [line, text] of [
      ['<v Fred>Hi, <i.foreign>du</i></v> <c.yellow.bg_blue>there</c>', 'Hi, du there'],
      ['one<00:00:01.250><c> two</c>', 'one two'],
      ['<ruby>漢字<rt>かんじ</rt></ruby>です', '漢字です'],
      [
        'Tom &amp; Jerry &lt;3&gt;&nbsp;&quot;q&quot; &#39;s &amp;lt; &unknown;',
        'Tom & Jerry <3>\u00a0"q" \'s &lt; &unknown;',
      ],
    ])
      expect(parseSubtitles(vtt(line))).toEqual([cue(text)]);
  });

  it('reads times of any length, with and without a fraction, and what began before zero', () => {
    const at = (times: string) => parseSubtitles(`1\n${times}\nHello\n`);
    expect(at('100:00:01,000 --> 100:00:02,000')).toEqual([cue('Hello', 360001, 360002)]);
    expect(at('0:00:01 --> 0:00:02')).toEqual([cue('Hello')]);
    expect(at('00:00:01.5000 --> 00:00:01,75')).toEqual([cue('Hello', 1.5, 1.75)]);
    expect(at('00:00:01,000 --> 00:00:02,000  X1:117 X2:619 Y1:042 Y2:428')).toEqual([cue('Hello')]);
    expect(at('-00:00:01,000 --> 00:00:02,000')).toEqual([cue('Hello', 0, 2)]);
    expect(at('-00:00:02,000 --> -00:00:01,000')).toEqual([]);
  });

  it('keeps what comes after a blank line inside a cue of SubRip', () => {
    const text = `${srt('first', '', 'second', '', '7')}\n2\n00:00:03,000 --> 00:00:04,000\nWorld\n`;
    expect(parseSubtitles(text)).toEqual([cue('first\nsecond\n7'), cue('World', 3, 4)]);
    // In WebVTT a blank line ends the cue: a note can follow.
    const vtt = 'WEBVTT\n\n00:01.000 --> 00:02.000\nHello\n\nNOTE not said\n\n00:03.000 --> 00:04.000\nWorld';
    expect(parseSubtitles(vtt)).toEqual(two);
  });

  it('reads line ends that went through a Windows program twice, and those of old Macs', () => {
    const lines = '1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nWorld\n';
    for (const end of ['\r\n', '\r\r\n', '\r'])
      expect(parseSubtitles(lines.replace(/\n/g, end))).toEqual(two);
  });

  it('takes each line of captions that roll once, for as long as it is spoken', () => {
    const rolled = [cue('hello and welcome', 0.16, 2.399), cue('to the show', 2.399, 7)];
    const vtt = [
      'WEBVTT',
      'Kind: captions',
      'Language: en',
      '',
      '00:00:00.160 --> 00:00:02.389 align:start position:0%',
      ' ',
      'hello<00:00:00.480><c> and</c><00:00:00.640><c> welcome</c>',
      '',
      '00:00:02.389 --> 00:00:02.399 align:start position:0%',
      'hello and welcome',
      ' ',
      '',
      '00:00:02.399 --> 00:00:04.550 align:start position:0%',
      'hello and welcome',
      'to<00:00:02.560><c> the</c><00:00:02.720><c> show</c>',
      '',
      '00:00:04.550 --> 00:00:04.560 align:start position:0%',
      'to the show',
      ' ',
      '',
      '00:00:04.560 --> 00:00:07.000 align:start position:0%',
      'to the show',
      ' ',
    ].join('\n');
    expect(parseSubtitles(vtt)).toEqual(rolled);
    // The same as a program writes it that turns it into SubRip.
    const asSrt = vtt
      .split('\n')
      .slice(4)
      .map((line) => line.replace(/<[^>]*>| align.*/g, '').replace(/(\d)\.(\d)/g, '$1,$2'));
    expect(parseSubtitles(asSrt.join('\n'))).toEqual(rolled);
    // Somebody who says the same thing twice has said it twice.
    const twice = [cue('No!', 1, 2), cue('No!\nNever!', 2, 3), cue('Never!', 3, 4)];
    expect(parseSubtitles(toSrt(twice))).toEqual(twice);
  });

  it('writes no blank line into a cue, and no cue without words', () => {
    const cues = [cue('one\n\n  \ntwo'), cue('  \n', 2, 3), cue('World', 3, 4)];
    expect(parseSubtitles(toSrt(cues))).toEqual([cue('one\ntwo'), cue('World', 3, 4)]);
    expect(parseSubtitles(toVtt(cues))).toEqual([cue('one\ntwo'), cue('World', 3, 4)]);
    expect(toSrt(cues)).toContain('\n\n2\n00:00:03,000');
    const signs = [cue('a <b> & c')];
    expect(parseSubtitles(toVtt(signs))).toEqual(signs);
  });

  it('round-trips through both writers', () => {
    expect(parseSubtitles(toSrt(two))).toEqual(two);
    expect(parseSubtitles(toVtt(two))).toEqual(two);
  });
});
