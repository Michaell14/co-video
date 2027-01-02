import { describe, expect, it } from 'vitest';
import { DEFAULT_TEXT, type TextProps } from '@tandem/core';
import { accessNotice } from '../src/state/access';
import {
  captionsWith,
  joinCaptionsIn,
  lightsUp,
  sharedWords,
  groundOf,
  showWordsIn,
  splitCaptionIn,
  timeWordsIn,
  wordColor,
} from '../src/state/spokenWords';
import { clip, LOCKED, stage, track } from './watch-stage';

const said = (content: string, more: Partial<TextProps> = {}): { type: 'text'; text: TextProps } => ({
  type: 'text',
  text: { ...DEFAULT_TEXT, content, ...more },
});

const film = (role?: 'viewer') =>
  stage(
    [track('v1', 0), track('words', 1, { name: 'Captions' }), track('v3', 2, { locked: true })],
    [
      clip('shot', 'v1', 0, 100),
      clip('title', 'v1', 100, 200, said('The film')),
      clip('end', 'v1', 200, 300, said('The end')),
      clip('one', 'words', 0, 40, said('Good morning to you')),
      clip('two', 'words', 40, 80, said('and to you too', { color: '#101010' })),
      clip('kept', 'v3', 0, 40, said('This one stays')),
    ],
    role,
  );

describe('words that are shown as they are spoken', () => {
  it('are of every caption of the track, and of a title alone', () => {
    const { p } = film();
    expect(captionsWith(p, 'two')).toEqual(['one', 'two']);
    expect(captionsWith(p, 'title')).toEqual(['title']);
    expect(captionsWith(p, 'shot')).toEqual([]);
    expect(captionsWith(p, 'gone')).toEqual([]);
  });

  it('are set for all of them in one step, and it is said that nobody has listened', () => {
    const s = film();
    const r = showWordsIn(s, ['one', 'two', 'kept', 'shot'], { style: 'light' });
    expect(r).toEqual({
      done: true,
      ids: ['one', 'two'],
      said:
        'Each word lights up as it is said, in 2 captions. ' +
        'The words are timed by their length, not by the voice. ' +
        '1 more is on a locked track and stays as it is.',
    });
    expect(s.steps).toBe(1);
    expect(lightsUp(s.p.clips.one)).toBe(true);
    expect(lightsUp(s.p.clips.kept)).toBe(false);
    expect(sharedWords(s.p, ['one', 'two'])).toEqual({ style: 'light', color: '#ffd60a', timed: false });
    expect(sharedWords(s.p, ['one', 'two', 'title'])).toMatchObject({ style: null });
    // Asked for once more there is nothing to do, and nothing to say.
    expect(showWordsIn(s, ['one', 'two'], { style: 'light' })).toEqual({ done: false, ids: [], said: '' });
    expect(showWordsIn(s, ['one'], { style: 'together' }).said).toBe(
      'The words are shown all together in 1 caption.',
    );
  });

  it('get a colour that can be read until somebody chooses one, and keep that', () => {
    const s = film();
    showWordsIn(s, ['one', 'two'], { style: 'box' });
    // White letters keep their colour in a box, so it is dark, and under dark ones it is bright.
    expect(s.p.clips.one.text!.spoken).toEqual({ style: 'box', color: '#6d28d9' });
    expect(s.p.clips.two.text!.spoken).toEqual({ style: 'box', color: '#ffd60a' });
    expect(sharedWords(s.p, ['one', 'two']).color).toBeNull();
    showWordsIn(s, ['one', 'two'], { style: 'one' });
    expect(s.p.clips.one.text!.spoken.color).toBe('#ffd60a');
    const r = showWordsIn(s, ['one'], { color: '#00ff88' });
    expect(r.said).toBe('The colour of the word is changed in 1 caption.');
    showWordsIn(s, ['one'], { style: 'box' });
    expect(s.p.clips.one.text!.spoken).toEqual({ style: 'box', color: '#00ff88' });
    expect(wordColor('light', '#ffdd00')).not.toBe('#ffd60a');
  });

  it('are shown in a sample on what the letters can be read on', () => {
    const box = (color: string, opacity = 0.8) => ({ ...DEFAULT_TEXT.bg, enabled: true, color, opacity });
    const on = (more: Partial<TextProps>): string => groundOf({ ...DEFAULT_TEXT, ...more });
    const [dark, light] = [on({ color: '#ffffff' }), on({ color: '#111111' })];
    expect(dark).not.toBe(light);
    // The box of the title says more, unless the letters go under in it or it is hardly there.
    expect(on({ color: '#ffffff', bg: box('#aa0000') })).toBe('#aa0000');
    expect(on({ color: '#ffffff', bg: box('#aa0000', 0.2) })).toBe(dark);
    expect(on({ color: '#111111', bg: box('#000000') })).toBe(light);
    // Letters that run from one colour into another are read as they begin.
    const gradient = { enabled: true, from: '#000000', to: '#ffffff', angle: 0 };
    expect(on({ color: '#ffffff', gradient })).toBe(light);
  });

  it('are timed by whoever knows better, for as many words as there are', () => {
    const s = film();
    expect(timeWordsIn(s, 'one', [2, 10, 20]).said).toBe(
      'These are times for 3 words, and the caption has 4.',
    );
    expect(timeWordsIn(s, 'one', [2, 10, 20, 24]).said).toBe('Every word has its time.');
    expect(s.p.clips.one.text!.words).toEqual([
      [2, 'Good'],
      [10, 'morning'],
      [20, 'to'],
      [24, 'you'],
    ]);
    expect(showWordsIn(s, ['one', 'two'], { style: 'one' }).said).toBe(
      'The words come one by one as they are said, in 2 captions. ' +
        'In 1 of them the words are timed by their length, not by the voice.',
    );
    expect(showWordsIn(s, ['one'], { style: 'box' }).said).toBe(
      'Each word gets a box as it is said, in 1 caption.',
    );
    expect(sharedWords(s.p, ['one']).timed).toBe(true);
    expect(timeWordsIn(s, 'one', null).said).toBe('The words are timed by their length again.');
    expect(s.p.clips.one.text!.words).toBeNull();
  });

  it('say why nothing was done', () => {
    const s = film();
    expect(showWordsIn(s, ['kept'], { style: 'light' }).said).toBe(LOCKED);
    expect(showWordsIn(s, ['shot'], { style: 'light' }).said).toBe('Choose a title or a caption first.');
    expect(timeWordsIn(s, 'kept', [1, 2, 3]).said).toBe(LOCKED);
    expect(timeWordsIn(s, 'shot', []).said).toBe('Choose a title or a caption first.');
    const seen = film('viewer');
    expect(showWordsIn(seen, ['one'], { style: 'light' }).said).toBe(accessNotice('viewer'));
    expect(timeWordsIn(seen, 'one', null).said).toBe(accessNotice('viewer'));
    expect(splitCaptionIn(seen, 'one', 5)).toMatchObject({ done: false, said: accessNotice('viewer') });
  });
});

describe('Enter and Backspace in a list of captions', () => {
  it('make two of one and one of two, each in one step, and say where the cursor goes on', () => {
    const s = film();
    const r = splitCaptionIn(s, 'one', 12);
    expect(r).toMatchObject({ done: true, said: '', at: 0 });
    expect(s.p.clips[r.id].text!.content).toBe('to you');
    expect(s.p.clips.one.text!.content).toBe('Good morning');
    expect(s.steps).toBe(1);
    expect(joinCaptionsIn(s, r.id)).toMatchObject({ done: true, id: 'one', at: 12 });
    expect(s.p.clips.one.text!.content).toBe('Good morning to you');
    expect(s.p.clips.one.duration).toBe(40);
    expect(s.steps).toBe(2);
  });

  it('say why they do nothing', () => {
    const s = film();
    expect(joinCaptionsIn(s, 'one')).toMatchObject({
      done: false,
      id: 'one',
      said: 'There is no caption before this one.',
    });
    expect(splitCaptionIn(s, 'one', 0).said).toBe('Put the cursor between two words to make two captions.');
    expect(splitCaptionIn(s, 'kept', 5).said).toBe(LOCKED);
  });
});
