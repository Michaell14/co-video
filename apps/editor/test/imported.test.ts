import { describe, expect, it } from 'vitest';
import { ASSET_DEFAULTS, type Asset } from '@tandem/core';
import { importedAt, madeAt } from '../src/session/imported';
import { sorted } from '../src/features/library/pool';

const at = (name: string, createdAt: number): Asset => ({
  ...ASSET_DEFAULTS,
  id: name,
  name,
  kind: 'video',
  createdAt,
});
/** What `session.importFiles` gives the files of one import, chosen in the order of `names`. */
function imported(there: Asset[], names: string[], now: number): Asset[] {
  const first = importedAt(there, names.length, now);
  return [...there, ...names.map((name, i) => at(name, first - i))];
}
const shown = (assets: Asset[]) => sorted(assets).map((a) => a.name);

describe('files of one import', () => {
  it('are listed as they were chosen, below nothing but a newer import', () => {
    const one = imported([], ['b', 'a', 'c'], 1000);
    expect(shown(one)).toEqual(['b', 'a', 'c']);
    expect(shown(imported(one, ['z', 'y'], 5000))).toEqual(['z', 'y', 'b', 'a', 'c']);
  });

  it('come out on top also where the import before was only just made, or by a clock that is ahead', () => {
    const one = imported([], ['b', 'a', 'c'], 1000);
    expect(shown(imported(one, ['z', 'y'], 1001))).toEqual(['z', 'y', 'b', 'a', 'c']);
    expect(shown(imported(one, ['z', 'y'], 20))).toEqual(['z', 'y', 'b', 'a', 'c']);
  });
});

describe('the date of a file', () => {
  it('is what the system says, and nothing where it says nothing', () => {
    expect(madeAt(new File([], 'a.mp4', { lastModified: 1234 }))).toEqual({ recordedAt: 1234 });
    expect(madeAt(new File([], 'a.mp4', { lastModified: 0 }))).toEqual({});
  });
});
