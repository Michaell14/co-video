import { describe, expect, it } from 'vitest';
import { accessNotice } from '../src/state/access';
import { IS_WHOLE, LIES_SO, picturesNow, waysFor, whyNotNow, whyNotSo } from '../src/state/arranging';
import { arrangeIn, NO_PICTURE, slowMovesIn, tooManyFor, TWO_FIRST } from '../src/state/zooms';
import { clip, LOCKED, stage, track } from './watch-stage';

const film = () =>
  stage(
    [track('v1', 0), track('v2', 1), track('v3', 2, { locked: true }), track('a1', 0)],
    [
      clip('one', 'v1', 0, 100),
      clip('two', 'v2', 0, 100),
      clip('title', 'v2', 200, 260, { type: 'text' }),
      clip('kept', 'v3', 300, 400),
      clip('sound', 'a1', 0, 100),
    ],
  );

describe('the pictures that are to be moved or arranged', () => {
  const { p } = film();

  it('are the selected ones, whatever else is selected', () => {
    expect(picturesNow(p, ['one', 'sound', 'title'], 0)).toEqual({ ids: ['one'], why: null });
    expect(picturesNow(p, ['one', 'kept'], 0)).toEqual({ ids: ['one', 'kept'], why: null });
    expect(picturesNow(p, ['kept'], 0).why).toBe(LOCKED);
    expect(picturesNow(p, ['title'], 0)).toEqual({ ids: [], why: NO_PICTURE });
    expect(picturesNow(p, ['one'], 0, { role: 'viewer' } as never).why).toBe(accessNotice('viewer'));
  });

  it('are the one under the playhead with nothing selected', () => {
    expect(picturesNow(p, [], 50).ids).toHaveLength(1);
    expect(picturesNow(p, [], 220)).toEqual({ ids: [], why: NO_PICTURE });
    expect(picturesNow(p, [], 320)).toEqual({ ids: [], why: LOCKED });
  });
});

describe('the ways to arrange them', () => {
  it('are two for one picture and five for several, and each says why it cannot be done', () => {
    expect(waysFor(1)).toEqual(['corner', 'whole']);
    expect(waysFor(2)).toHaveLength(5);
    const many = (n: number) => ({ ids: Array.from({ length: n }, (_, i) => `c${i}`), why: null });
    expect(whyNotSo(many(1), 'beside')).toBe(TWO_FIRST);
    expect(whyNotSo(many(1), 'corner')).toBeNull();
    expect(whyNotSo(many(5), 'four')).toBe(tooManyFor('four'));
    expect(whyNotSo(many(5), 'corner')).toBeNull();
    expect(whyNotSo(many(6), 'corner')).toBe(tooManyFor('corner'));
    expect(whyNotSo(many(6), 'whole')).toBeNull();
    expect(whyNotSo({ ids: [], why: LOCKED }, 'whole')).toBe(LOCKED);
  });

  it('are off in a menu where the pictures lie like that already, unless something moves them', () => {
    const s = film();
    const ids = ['one', 'two'];
    const why = (how: Parameters<typeof whyNotNow>[2]) => whyNotNow(s.p, { ids, why: null }, how);
    expect([why('whole'), why('beside')]).toEqual([IS_WHOLE, null]);
    arrangeIn(s, ids, 'beside');
    expect([why('whole'), why('beside')]).toEqual([null, LIES_SO]);
    slowMovesIn(s, ids, 'in');
    expect(why('beside')).toBeNull();
  });
});
