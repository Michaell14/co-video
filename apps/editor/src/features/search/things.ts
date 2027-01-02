/** Everything of the editor that can be looked for, as `find` takes it: the keys of the word list are made here. */
import {
  EFFECTS,
  HIDE_AREA,
  LOOKS,
  TRANSITIONS,
  type EffectDef,
  type LookDef,
  type TransitionDef,
} from '@tandem/core';
import type { FontChoice } from '../../fonts';
import { CROSSFADE } from '../../state/crossfades';
import {
  CAPTION_WAYS,
  GENERATORS,
  SHAPES,
  TEXT_PRESETS,
  type CaptionWay,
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
  // The command for it has its words.
  under: e.id === HIDE_AREA ? ['fx:*', 'cmd:hide-area'] : ['fx:*'],
});
export type TransitionTile = Pick<TransitionDef, 'id' | 'name' | 'description'> & { category: string };
/**
 * What the library has of transitions: those for pictures, and after them the one for sounds. That is
 * none of `TRANSITIONS`: it has no picture to show itself on and no settings, and goes on other clips.
 */
export const TRANSITION_TILES: readonly TransitionTile[] = [
  ...TRANSITIONS,
  {
    id: CROSSFADE,
    name: 'Crossfade',
    description: 'Fades one sound into the next with no dip.',
    category: CROSSFADE,
  },
];
export const asTransition = (t: Pick<TransitionTile, 'id' | 'name' | 'description'>): Findable => ({
  key: `tr:${t.id}`,
  name: t.name,
  description: t.description,
  // The command for it has its words.
  under: t.id === CROSSFADE ? ['tr:*', 'cmd:crossfade'] : ['tr:*'],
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
export const asCaptions = (c: CaptionWay): Findable => ({
  key: `captions:${c.id}`,
  name: c.name,
  description: c.description,
  // The commands for them have their words.
  under: ['captions:*', `cmd:${c.id}`],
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
        find(CAPTION_WAYS, query, asCaptions).length +
        find(SHAPES, query, asShape).length +
        find(GENERATORS, query, asGenerator).length
      );
    case 'looks':
      return find(LOOKS, query, asLook).length;
    case 'effects':
      return find(EFFECTS, query, asEffect).length;
    case 'transitions':
      return find(TRANSITION_TILES, query, asTransition).length;
  }
}

/** What a list says that has nothing for what was typed. Without words it is a filter that has nothing. */
export const noMatch = (things: string, query: string): string =>
  query.trim() ? `No ${things} match “${query.trim()}”.` : `No ${things} here.`;
