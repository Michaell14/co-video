import { describe, expect, it } from 'vitest';
import { find, fold, near, type Findable } from '../src/features/search/find';
import { commands, effects, fonts, generators, looks, shapes, titles, transitions } from './search-things';

const names = (items: Findable[], query: string): string[] => find(items, query, (i) => i).map((i) => i.name);
/** As the palette asks: by the name alone, without what a thing is described as. */
const bare = ({ key, name, under }: Findable): Findable => ({ key, name, under });
const palette = [...commands, ...looks, ...effects, ...transitions, ...titles].map(bare);
/** Commands that come later, with the words that are there for them. */
const later: Findable[] = [
  { key: 'cmd:frame-vertical', name: 'Make the project vertical (9:16)' },
  { key: 'cmd:edit-volume', name: 'Change the volume of the selected clips' },
  { key: 'cmd:edit-speed', name: 'Change the speed of the selected clips' },
  { key: 'cmd:edit-crop', name: 'Crop the selected clips' },
  { key: 'cmd:open-looks', name: 'Browse looks' },
];

describe('finding things by what someone types', () => {
  it('gives everything as it came for nothing, and nothing for what is no word', () => {
    expect(names(effects, '')).toEqual(effects.map((e) => e.name));
    expect(names(effects, '   ')).toEqual(effects.map((e) => e.name));
    expect(names(effects, '???')).toEqual([]);
    expect(names(effects, 'qqqq')).toEqual([]);
    expect(find(effects, '', (e) => e)).not.toBe(effects);
  });

  it('finds what people call by another name', () => {
    expect(names(looks, 'filter')).toHaveLength(20);
    const vintage = ['Faded Film', 'Home Video', 'Old Photograph', 'Party Snapshot', 'Seventies'];
    expect(names(looks, 'vintage').sort()).toEqual(vintage);
    expect(names(looks, 'warm').slice(0, 3).sort()).toEqual(['Autumn', 'Candlelight', 'Golden Hour']);
    const mono = ['Bold Black & White', 'Classic Black & White', 'Old Photograph'];
    for (const query of ['black and white', 'b&w', 'b/w', 'bw', 'Black & White'])
      expect(names(looks, query).slice(0, 3).sort(), query).toEqual(mono);
    expect(names(effects, 'black and white')[0]).toBe('Black & White');
    expect(names(effects, 'brighter')).toEqual(['Brightness & Contrast', 'Exposure']);
    expect(names(effects, 'green screen')[0]).toBe('Chroma Key');
    expect(names(transitions, 'fade to black')[0]).toBe('Dip to Black');
    expect(names(titles, 'subtitle')).toEqual(['Subtitle', 'Caption']);
    // More than one of them is what is said in a film.
    expect(names(titles, 'subtitles')).toEqual(['Caption', 'Subtitle']);
    expect(names(shapes, 'circle')).toEqual(['Ellipse']);
    expect(names(generators, 'background')[0]).toBe('Solid colour');
    expect(names(fonts, 'handwriting').sort()).toEqual(['Caveat', 'Pacifico', 'Permanent Marker']);
  });

  it('finds a command by what it is for', () => {
    const all = [...later, ...palette];
    expect(names(all, 'vertical')[0]).toBe('Make the project vertical (9:16)');
    expect(names(all, 'volume')).toContain('Change the volume of the selected clips');
    expect(names(all, 'crop')[0]).toBe('Crop the selected clips');
    expect(names(all, 'slow motion')[0]).toBe('Change the speed of the selected clips');
    expect(names(all, 'filter')[0]).toBe('Browse looks');
    expect(names(all, 'resolution')).toContain('Project settings…');
    expect(names(all, 'add effect glow')[0]).toBe('Glow');
    expect(names(all, 'undo')[0]).toBe('Undo');
  });

  it('puts the name before the other words, and those before the description', () => {
    const items: Findable[] = [
      { key: 'x:1', name: 'Something', description: 'A soft focus' },
      { key: 'fx:gaussianBlur', name: 'Gaussian Blur' },
      { key: 'x:2', name: 'Focus Puller' },
      { key: 'x:3', name: 'Focus' },
    ];
    expect(names(items, 'focus')).toEqual(['Focus', 'Focus Puller', 'Gaussian Blur', 'Something']);
  });

  it('asks for every word that says something, and not for the others', () => {
    expect(names(effects, 'how do I make it sharper')).toEqual(names(effects, 'sharper'));
    expect(names(effects, 'dark corners')[0]).toBe('Vignette');
    expect(names(effects, 'dark qqqq')).toEqual([]);
    // Nothing but such words is still something somebody typed.
    expect(names([{ key: 'x:1', name: 'Go to in' }], 'to')).toEqual(['Go to in']);
  });

  it('takes either spelling and any accent', () => {
    expect(fold('Colour')).toBe('color');
    expect(fold('Déjà Vu')).toBe('deja vu');
    expect(names(effects, 'color overlay')).toEqual(names(effects, 'colour overlay'));
    expect(names(effects, 'posterize')[0]).toBe(names(effects, 'posterise')[0]);
    expect(names([{ key: 'x:1', name: 'Café' }], 'cafe')).toEqual(['Café']);
    expect(names([{ key: 'x:1', name: 'Cafe' }], 'CAFÉ')).toEqual(['Cafe']);
  });

  it('finds what is written in other letters', () => {
    const markers = ['Начало', '開始', 'αρχή'].map((name, i) => ({ key: `marker:${i}`, name }));
    for (const { name } of markers) expect(names(markers, name)).toEqual([name]);
    expect(names(markers, 'нач')).toEqual(['Начало']);
    expect(names(markers, '開')).toEqual(['開始']);
  });

  it('forgives a slip of the hand, but only where nothing was found as typed', () => {
    expect(names(looks, 'vinatge').sort()).toEqual(names(looks, 'vintage').sort());
    expect(names(titles, 'subtitels')).toEqual(names(titles, 'subtitle'));
    expect(names([...later, ...palette], 'vertcal')[0]).toBe('Make the project vertical (9:16)');
    expect(names(palette, 'colour gradng')).toEqual(names(palette, 'colour grading'));
    // "Tile" is there: "title" is not looked for as well.
    const both: Findable[] = [
      { key: 'x:1', name: 'Title' },
      { key: 'x:2', name: 'Tile' },
    ];
    expect(names(both, 'tile')).toEqual(['Tile']);
    expect(names(both, 'tite')).toEqual(['Title', 'Tile']);
    // Short words are too easily another one, and so is a word that begins otherwise.
    expect(names(both, 'til')).toEqual(['Tile']);
    expect(names(both, 'tik')).toEqual([]);
    expect(names(both, 'bitle')).toEqual([]);
  });

  it('counts a slip as one letter left out, added, changed or swapped with the next', () => {
    for (const slip of ['vintge', 'vinntage', 'vintoge', 'vitnage'])
      expect(near(slip, 'vintage', 1), slip).toBe(true);
    expect(near('vitnge', 'vintage', 1)).toBe(false);
    expect(near('vitnge', 'vintage', 2)).toBe(true);
    expect(near('vint', 'vintage', 2)).toBe(false);
  });

  it('does not depend on who asked first', () => {
    // The palette asks without descriptions, and the library with them, for the same effects.
    expect(names(effects.map(bare), 'rounded rectangle')).toEqual([]);
    expect(names(effects, 'rounded rectangle')).toEqual(['Round Corners']);
    expect(names(effects.map(bare), 'rounded rectangle')).toEqual([]);
  });

  it('finds everything by every beginning of its name', () => {
    const all = [...looks, ...effects, ...transitions, ...titles, ...shapes, ...fonts];
    const lost: string[] = [];
    for (const { name } of all)
      for (let n = 2; n <= name.length; n++)
        if (!names(all, name.slice(0, n)).includes(name)) lost.push(`${name.slice(0, n)} (${name})`);
    expect(lost).toEqual([]);
  });
});
