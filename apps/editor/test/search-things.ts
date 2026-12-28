/** What the search of the editor is asked for, as the library and the palette hand it over. */
import { EFFECTS, LOOKS } from '@tandem/core';
import type { Findable } from '../src/features/search/find';
import {
  asCaptions,
  asCommand,
  asEffect,
  asFont,
  asGenerator,
  asLook,
  asShape,
  asTitle,
  asTransition,
  TRANSITION_TILES,
} from '../src/features/search/things';
import { CAPTION_WAYS, GENERATORS, SHAPES, TEXT_PRESETS } from '../src/features/library/titles';
import { FONTS } from '../src/fonts';
import { COMMANDS } from '../src/state/shortcuts';

export const looks: Findable[] = LOOKS.map(asLook);
export const effects: Findable[] = EFFECTS.map(asEffect);
export const transitions: Findable[] = TRANSITION_TILES.map(asTransition);
export const titles: Findable[] = TEXT_PRESETS.map(asTitle);
export const captions: Findable[] = CAPTION_WAYS.map(asCaptions);
export const shapes: Findable[] = SHAPES.map(asShape);
export const generators: Findable[] = GENERATORS.map(asGenerator);
export const commands: Findable[] = COMMANDS.map(asCommand);
export const fonts: Findable[] = FONTS.map(asFont);
