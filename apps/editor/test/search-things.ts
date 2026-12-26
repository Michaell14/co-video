/** What the search of the editor is asked for, as the library and the palette hand it over. */
import { EFFECTS, LOOKS, TRANSITIONS } from '@tandem/core';
import type { Findable } from '../src/features/search/find';
import { SHAPES, TEXT_PRESETS } from '../src/features/library/titles';
import { FONTS } from '../src/fonts';
import { COMMANDS } from '../src/state/shortcuts';

export const looks: Findable[] = LOOKS.map((l) => ({
  key: `look:${l.id}`,
  name: l.name,
  description: l.description,
  under: ['look:*', `look-group:${l.group}`],
}));
export const effects: Findable[] = EFFECTS.map((e) => ({
  key: `fx:${e.id}`,
  name: e.name,
  description: e.description,
  under: ['fx:*'],
}));
export const transitions: Findable[] = TRANSITIONS.map((t) => ({
  key: `tr:${t.id}`,
  name: t.name,
  description: t.description,
  under: ['tr:*'],
}));
export const titles: Findable[] = TEXT_PRESETS.map((t) => ({
  key: `title:${t.name}`,
  name: t.name,
  under: ['title:*'],
}));
export const shapes: Findable[] = SHAPES.map((s) => ({
  key: `shape:${s.kind}`,
  name: s.label,
  under: ['shape:*'],
}));
export const generators: Findable[] = [
  { key: 'gen:solid', name: 'Solid colour', description: 'A flat or gradient background' },
  {
    key: 'gen:adjustment',
    name: 'Adjustment layer',
    description: 'Grade or add effects to everything below',
  },
];
export const commands: Findable[] = COMMANDS.map((c) => ({ key: `cmd:${c.id}`, name: c.title }));
export const fonts: Findable[] = FONTS.map((f) => ({ key: `font:${f.family}`, name: f.label }));
