import { describe, expect, it } from 'vitest';
import { LOOK_GROUPS } from '@tandem/core';
import { fold, type Findable } from '../src/features/search/find';
import { WORDS } from '../src/features/search/words';
import {
  captions,
  commands,
  effects,
  fonts,
  generators,
  looks,
  shapes,
  titles,
  transitions,
} from './search-things';

const listed = [
  ...looks,
  ...effects,
  ...transitions,
  ...titles,
  ...captions,
  ...shapes,
  ...generators,
  ...fonts,
];
const things = new Map<string, Findable>([...listed, ...commands].map((t) => [t.key, t]));
const phrases = (key: string): string[] => WORDS[key].split(',').map((p) => p.trim());

describe('the words things are found by', () => {
  it('all belong to something there is', () => {
    const groups = [...LOOK_GROUPS.map((g) => `look-group:${g.id}`)];
    for (const kind of ['look', 'fx', 'tr', 'title', 'captions', 'shape', 'marker']) groups.push(`${kind}:*`);
    const nothing = Object.keys(WORDS).filter((k) => !things.has(k) && !groups.includes(k));
    expect(nothing).toEqual([]);
    for (const group of groups) expect(WORDS[group], group).toBeTruthy();
  });

  it('are there for every look, effect, transition, title, shape and typeface', () => {
    // A tile that does what a command does has the words of that.
    const own = ({ key, under = [] }: Findable) => [key, ...under.filter((k) => k.startsWith('cmd:'))];
    expect(listed.filter((t) => !own(t).some((k) => WORDS[k])).map((t) => t.key)).toEqual([]);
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
