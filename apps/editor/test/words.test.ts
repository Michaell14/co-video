import { describe, expect, it } from 'vitest';
import { LOOK_GROUPS } from '@tandem/core';
import { fold, type Findable } from '../src/features/search/find';
import { WORDS } from '../src/features/search/words';
import { commands, effects, fonts, generators, looks, shapes, titles, transitions } from './search-things';

const listed = [...looks, ...effects, ...transitions, ...titles, ...shapes, ...generators, ...fonts];
const things = new Map<string, Findable>([...listed, ...commands].map((t) => [t.key, t]));
const phrases = (key: string): string[] => WORDS[key].split(',').map((p) => p.trim());

/** Commands whose words are here before they are. A command that has come has to leave this list. */
const TO_COME = [
  'import-captions',
  'frame-vertical',
  'frame-square',
  'frame-portrait',
  'frame-wide',
  'fit-cover',
  'fit-blur',
  'fit-contain',
  'fit-all-cover',
  'fit-all-blur',
  'edit-size',
  'edit-rotation',
  'edit-opacity',
  'edit-crop',
  'edit-speed',
  'edit-volume',
  'look-none',
  'open-looks',
  // Of the viewer: playing round a cut, three-point editing, slipping and sliding by keys.
  'play-range',
  'play-around',
  'step-sound',
  'source-over',
  'source-free',
  'source-close',
  'slip-left',
  'slip-right',
  'slip-left-10',
  'slip-right-10',
  'slide-left',
  'slide-right',
  'slide-left-10',
  'slide-right-10',
  // Of the sound: crossfades, music that gives way to a voice, how loud a video is.
  'crossfade',
  'duck',
  'loudness',
].map((id) => `cmd:${id}`);

describe('the words things are found by', () => {
  it('all belong to something there is', () => {
    const groups = [...LOOK_GROUPS.map((g) => `look-group:${g.id}`)];
    for (const kind of ['look', 'fx', 'tr', 'title', 'shape', 'marker']) groups.push(`${kind}:*`);
    const nothing = Object.keys(WORDS).filter((k) => !things.has(k) && !groups.includes(k));
    expect(nothing.sort()).toEqual([...TO_COME].sort());
    for (const group of groups) expect(WORDS[group], group).toBeTruthy();
  });

  it('are there for every look, effect, transition, title, shape and typeface', () => {
    expect(listed.filter((t) => !WORDS[t.key]).map((t) => t.key)).toEqual([]);
  });

  it('say nothing twice, and nothing the name says already', () => {
    const twice: string[] = [];
    for (const key of Object.keys(WORDS)) {
      const said = phrases(key).map(fold);
      const name = ` ${fold(things.get(key)?.name ?? '')} `;
      phrases(key).forEach((phrase, i) => {
        if (!said[i] || said.indexOf(said[i]) !== i || name.includes(` ${said[i]} `))
          twice.push(`${key}: ${phrase}`);
      });
    }
    expect(twice).toEqual([]);
  });
});
