/** Everything of the editor that can be looked for, as `find` takes it: the keys of the word list are made here. */
import { EFFECTS, LOOKS, TRANSITIONS, type EffectDef, type LookDef, type TransitionDef } from '@tandem/core';
import type { FontChoice } from '../../fonts';
import {
  GENERATORS,
  SHAPES,
  TEXT_PRESETS,
  type Generator,
  type ShapeTile,
  type TextPreset,
} from '../library/titles';
import { find, type Findable } from './find';

export const asLook = (l: LookDef): Findable => ({
  key: `look:${l.id}`,
  name: l.name,
  description: l.description,
  under: ['look:*', `look-group:${l.group}`],
});
export const asEffect = (e: EffectDef): Findable => ({
  key: `fx:${e.id}`,
  name: e.name,
  description: e.description,
  under: ['fx:*'],
});
export const asTransition = (t: TransitionDef): Findable => ({
  key: `tr:${t.id}`,
  name: t.name,
  description: t.description,
  under: ['tr:*'],
});
export const asTitle = (t: TextPreset): Findable => ({
  key: `title:${t.name}`,
  name: t.name,
  under: ['title:*'],
});
export const asShape = (s: ShapeTile): Findable => ({
  key: `shape:${s.kind}`,
  name: s.label,
  under: ['shape:*'],
});
export const asGenerator = (g: Generator): Findable => ({
  key: `gen:${g.type}`,
  name: g.name,
  description: g.description,
});
export const asCommand = (c: { id: string; title: string }): Findable => ({
  key: `cmd:${c.id}`,
  name: c.title,
});
export const asFont = (f: Pick<FontChoice, 'family' | 'label'>): Findable => ({
  key: `font:${f.family}`,
  name: f.label,
});

/** The tabs of the library that share one search, in the order they stand in. */
export const SEARCHED = ['text', 'looks', 'effects', 'transitions'] as const;
export type SearchedTab = (typeof SEARCHED)[number];

/** How many things a tab of the library has for a query. */
export function countIn(tab: SearchedTab, query: string): number {
  switch (tab) {
    case 'text':
      return (
        find(TEXT_PRESETS, query, asTitle).length +
        find(SHAPES, query, asShape).length +
        find(GENERATORS, query, asGenerator).length
      );
    case 'looks':
      return find(LOOKS, query, asLook).length;
    case 'effects':
      return find(EFFECTS, query, asEffect).length;
    case 'transitions':
      return find(TRANSITIONS, query, asTransition).length;
  }
}

/** What a list says that has nothing for what was typed. Without words it is a filter that has nothing. */
export const noMatch = (things: string, query: string): string =>
  query.trim() ? `No ${things} match “${query.trim()}”.` : `No ${things} here.`;
