import { describe, expect, it } from 'vitest';
import { packSteady, steadyMark, type Clip, type Steady } from '@tandem/core';
import { describeClip } from '../src/features/timeline/describe';
import { barFaults } from '../src/features/timeline/laneBars';
import { ROWS } from '../src/state/rows';
import { steadyNow } from '../src/state/steadyCommands';
import { isPartSteady, STEADY_INSIDE, STEADY_TOO_LONG } from '../src/state/steadying';
import { clip, LOCKED, stage, track } from './watch-stage';

/** What was found out about the seconds `from` to `to` of the recording. */
const steadied = (from: number, to: number, more: Partial<Steady> = {}): Steady => {
  const frames = Array.from({ length: Math.round((to - from) * 30) + 1 }, (_, n) => ({
    ...{ t: from + n / 30, x: 0.03 * Math.sin(n), y: 0, turn: 0, size: 1, leanX: 0, leanY: 0 },
  }));
  const path = packSteady({ from, to, rows: 0.01, frames });
  return { enabled: true, strength: 1, zoom: 1.08, path, of: mark, ...more };
};
const mark = steadyMark(stage([], []).p.assets.talk);

const film = () =>
  stage(
    [track('v1', 0), track('v2', 1, { locked: true })],
    [
      clip('plain', 'v1', 0, 60),
      clip('calm', 'v1', 100, 160, { sourceIn: 10, steady: steadied(8, 14) }),
      clip('half', 'v1', 200, 260, { sourceIn: 10, steady: steadied(8, 14, { strength: 0.5, zoom: 1.1 }) }),
      clip('longer', 'v1', 300, 500, { sourceIn: 10, steady: steadied(8, 14) }),
      clip('off', 'v1', 600, 660, { sourceIn: 10, steady: steadied(8, 14, { enabled: false }) }),
      clip('inside', 'v1', 700, 760, { assetId: null, seqId: 'seq' }),
      clip('name', 'v1', 800, 860, { type: 'text' }),
      clip('hour', 'v1', 1000, 20_000),
      clip('kept', 'v2', 0, 60),
    ],
  );
const now = (ids: string[]) => {
  const { p } = film();
  return steadyNow(
    p,
    ids.map((id): Clip => p.clips[id]),
  );
};

describe('the row that takes the shaking out', () => {
  it('is there for videos only, and says of a compound clip where it is done', () => {
    expect(now(['name'])).toBeNull();
    expect(now(['inside'])).toMatchObject({ why: STEADY_INSIDE, ids: [] });
    expect(now(['inside', 'plain'])).toMatchObject({ why: null, ids: ['plain'] });
    const { p } = film();
    const has = (id: string) => ROWS.steady.has!(p.clips[id]);
    expect(['plain', 'inside', 'name'].map(has)).toEqual([true, true, false]);
  });

  it('says how several clips stand together', () => {
    expect(now(['plain'])).toMatchObject({ some: false, all: false, part: false, why: null });
    expect(now(['calm'])).toMatchObject({ all: true, part: false, strength: 1, zoom: '8%' });
    expect(now(['off'])).toMatchObject({ some: false, all: false });
    expect(now(['calm', 'plain'])).toMatchObject({ some: true, all: false, strength: 1 });
    // At half the strength it is larger by half as much.
    expect(now(['half'])).toMatchObject({ strength: 0.5, zoom: '5%' });
    expect(now(['half', 'calm', 'name'])).toMatchObject({ all: true, strength: null, zoom: '8%' });
    expect(now(['longer'])).toMatchObject({ all: true, part: true });
  });

  it('is off with the reason on a locked track, and for more than is looked through', () => {
    expect(now(['kept'])!.why).toBe(LOCKED);
    expect(now(['kept', 'plain'])!.why).toBeNull();
    const s = film();
    s.store.commit([{ op: 'updateAsset', id: 'talk', patch: { duration: 900 } }]);
    const { hour, plain } = s.p.clips;
    expect(steadyNow(s.p, [hour])!.why).toBe(STEADY_TOO_LONG);
    expect(steadyNow(s.p, [plain])!.why).toBeNull();
  });
});

describe('a clip that was pulled out beyond what was looked through', () => {
  it('is marked on the timeline until the rest is looked at', () => {
    const s = film();
    const part = () => Object.values(s.p.clips).filter((c) => isPartSteady(s.p, c)).map((c) => c.id); // prettier-ignore
    expect(part()).toEqual(['longer']);
    const { settings } = s.p;
    expect(describeClip(s.p.clips.longer, 'V1', settings, { partSteady: true })).toContain(
      'a part of it is not steadied yet',
    );
    const media = { fault: () => null, soundLost: () => [], pictureLost: () => [] };
    const none = new Set<string>();
    expect([...barFaults(s.p, none, media as never, none, 0.01)]).toContainEqual(['longer', 'warn']);
    expect(barFaults(s.p, none, media as never, none, 0.01).has('calm')).toBe(false);

    s.store.commit([
      { op: 'updateClip', id: 'longer', patch: { steady: steadied(8, 20) } },
      { op: 'updateClip', id: 'calm', patch: { duration: 180 } },
    ]);
    expect(part()).toEqual(['calm']);
    // Another file under the clip was not looked at either, and that is noticed without a change to the clip.
    const before = s.p.clips.half;
    expect(isPartSteady(s.p, before)).toBe(false);
    s.store.commit([{ op: 'updateAsset', id: 'talk', patch: { duration: 500 } }]);
    expect(s.p.clips.half).toBe(before);
    expect(isPartSteady(s.p, before)).toBe(true);
  });
});
