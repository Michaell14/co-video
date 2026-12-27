import { beforeEach, describe, expect, it, vi } from 'vitest';
import { missingSteady, splitClips, steadyAt } from '@tandem/core';
import { WatchingStopped, type Steadied, type SteadyJob, type WatchOptions } from '@tandem/engine';
import {
  STEADY_INSIDE,
  setSteady,
  steadyIn,
  steadyState,
  steadyZoom,
  unsteady,
} from '../src/state/steadying';
import { clip, LOCKED, stage, track } from './watch-stage';

/** What the engine is asked and answers. How it finds that out is tried in packages/engine and in the browser. */
const asked: SteadyJob[] = [];
let answer: (job: SteadyJob, options: WatchOptions) => Steadied;
vi.mock('@tandem/engine', async (real) => ({
  ...(await real<typeof import('@tandem/engine')>()),
  watch: async (_at: unknown, job: SteadyJob, options: WatchOptions) => {
    asked.push(job);
    return answer(job, options);
  },
}));

/** A camera that shakes sideways by `much` of the picture. */
const shaken = (
  { from, to, rows = 0.01 }: SteadyJob,
  much = 0.03,
  more: Partial<Steadied> = {},
): Steadied => {
  const frames = [];
  for (let n = Math.floor(from * 30 + 0.01); n / 30 <= to; n++)
    frames.push({ t: n / 30, x: much * Math.sin(n), y: 0, turn: 0, size: 1, leanX: 0, leanY: 0 });
  return { path: { from, to, rows, frames }, cuts: [], blind: 0, held: 0, damaged: null, ...more };
};
beforeEach(() => {
  asked.length = 0;
  answer = (job) => shaken(job);
});

const film = (role?: 'commenter') => {
  const s = stage(
    [track('v1', 0), track('v2', 1), track('v3', 2, { locked: true })],
    [
      clip('one', 'v1', 0, 150, { sourceIn: 10 }),
      clip('two', 'v1', 200, 350, { sourceIn: 40 }),
      clip('name', 'v2', 0, 300, { type: 'text' }),
      clip('kept', 'v3', 0, 300, { sourceIn: 70 }),
    ],
    role,
  );
  return Object.assign(s, {
    here: true,
    thumbs: {
      library: {
        where: async () => ((s as unknown as { here: boolean }).here ? { blob: new Blob() } : null),
      },
    },
  });
};

describe('taking the shaking out of clips', () => {
  it('is one step for all of them, with one progress over all, and says how much larger they are', async () => {
    const s = film();
    const told: number[] = [];
    answer = (job, { onProgress }) => {
      onProgress!(0.5);
      onProgress!(1);
      return shaken(job, job.from < 20 ? 0.03 : 0.05);
    };
    const r = await steadyIn(s, ['one', 'two', 'kept', 'name'], { onProgress: (k) => told.push(k) });
    expect(asked).toEqual([
      { what: 'steady', from: 8, to: 17 },
      { what: 'steady', from: 38, to: 47 },
    ]);
    expect(told).toEqual([0.25, 0.5, 0.75, 1]);
    expect(r).toMatchObject({ done: true, ids: ['one', 'two'] });
    expect(r.said).toBe(
      'The shaking is taken out of 2 clips. They are up to 11% larger, so that their edges stay hidden. ' +
        '1 more is on a locked track and stays as it is.',
    );
    expect(s.steps).toBe(1);
    expect(steadyState(s.p, s.p.clips.one)).toBe('on');
    expect(steadyAt(s.p, s.p.clips.one, 12)!.x).toBeCloseTo(0.03 * Math.sin(360), 3);
    // Asked again it has nothing to look at.
    expect(await steadyIn(s, ['one'])).toMatchObject({ done: false, said: 'It is steady already.' });
    expect(asked).toHaveLength(2);
  });

  it('looks only at what is new when a clip was pulled out, by the same rows', async () => {
    const s = film();
    await steadyIn(s, ['one']);
    s.store.commit([{ op: 'updateClip', id: 'one', patch: { sourceIn: 4, duration: 180 } }]);
    expect(steadyState(s.p, s.p.clips.one)).toBe('part');
    const r = await steadyIn(s, ['one']);
    expect(asked[1]).toEqual({ what: 'steady', from: 2, to: 8, rows: 0.01 });
    expect(r.said).toBe('The shaking is taken out. The picture is 7% larger, so that its edges stay hidden.');
    expect(missingSteady(s.p, s.p.clips.one)).toEqual([]);
    // Both halves of a cut are as steady as it was.
    s.store.commit(splitClips(s.p, ['one'], 60).edits);
    for (const c of Object.values(s.p.clips)) if (c.steady) expect(steadyState(s.p, c)).toBe('on');
  });

  it('says what stays in, and why', async () => {
    const s = film();
    answer = (job) => shaken(job, 0.03, { held: 0.4, blind: 0.5, damaged: 12.4 });
    expect((await steadyIn(s, ['one'])).said).toBe(
      'The shaking is taken out. The picture is 7% larger, so that its edges stay hidden. ' +
        'It shakes by more than that hides, so some of it stays. ' +
        'Where it is too dark or too blurred to see how the camera moved, it stays as it is. ' +
        'The file cannot be read from 0:12 on.',
    );
  });

  it('leaves alone what hardly shakes, and is not worth a larger picture', async () => {
    const s = film();
    answer = (job) => shaken(job, 0.0005);
    expect(await steadyIn(s, ['one'])).toMatchObject({
      done: false,
      said: 'This clip hardly shakes. There is nothing to take out.',
    });
    answer = (job) => shaken(job, job.from < 20 ? 0.0005 : 0.03);
    expect((await steadyIn(s, ['one', 'two'])).said).toMatch(/hidden\. 1 other clip hardly shakes\.$/);
    expect(s.p.clips.one.steady).toBeNull();
    expect(s.steps).toBe(1);
  });

  it('does not call a clip steady of which it could see nothing', async () => {
    const s = film();
    answer = (job) => shaken(job, 0, { blind: 0.9 });
    expect(await steadyIn(s, ['one'])).toMatchObject({
      done: false,
      said: 'It is too dark or too blurred to see how the camera moved. Nothing was changed.',
    });
    answer = (job) => (job.from < 20 ? shaken(job, 0, { blind: 0.9 }) : shaken(job));
    expect((await steadyIn(s, ['one', 'two'])).said).toMatch(
      /hidden\. Where it is too dark or too blurred to see how the camera moved, it stays as it is\.$/,
    );
    expect(s.p.clips.one.steady).toBeNull();
  });

  it('is switched off and on, set to less and taken away, each in one step', async () => {
    const s = film();
    expect(setSteady(s, ['one'], { enabled: false }).said).toBe('Take the shaking out of a clip first.');
    await steadyIn(s, ['one', 'two'], { strength: 0.5 });
    expect(steadyZoom(s.p.clips.one)).toBe('3%');
    const { path } = s.p.clips.one.steady!;
    expect(setSteady(s, ['one', 'two'], { enabled: false }).said).toBe(
      'The picture shakes as it was filmed.',
    );
    expect(steadyState(s.p, s.p.clips.one)).toBe('off');
    expect(steadyZoom(s.p.clips.one)).toBe('0%');
    // Pressed again it is there at once.
    expect(await steadyIn(s, ['one'])).toMatchObject({ done: true });
    expect(asked).toHaveLength(2);
    expect(s.p.clips.one.steady).toMatchObject({ enabled: true, strength: 0.5, path });
    expect(setSteady(s, ['one'], { strength: 1 })).toMatchObject({ done: true, said: '' });
    expect(steadyZoom(s.p.clips.one)).toBe('7%');
    expect(unsteady(s, ['one', 'two']).ids).toEqual(['one', 'two']);
    expect(s.p.clips.one.steady).toBeNull();
    expect(s.steps).toBe(5);
  });

  it('works on with the project as it is by then', async () => {
    const s = film();
    answer = (job) => {
      if (job.from < 20) s.store.commit([{ op: 'removeClip', id: 'one' }]);
      else s.store.commit([{ op: 'updateClip', id: 'two', patch: { start: 600, sourceIn: 41 } }]);
      return shaken(job);
    };
    const r = await steadyIn(s, ['one', 'two']);
    expect(r.ids).toEqual(['two']);
    expect(missingSteady(s.p, s.p.clips.two)).toEqual([]);
  });

  it('changes nothing and says why, when it cannot', async () => {
    const s = film();
    const why = async (...ids: string[]): Promise<string> => {
      const r = await steadyIn(s, ids);
      expect(r.done).toBe(false);
      return r.said;
    };
    expect(await why('name')).toMatch(/^Choose a video first/);
    expect(await why('kept')).toBe(LOCKED);
    s.store.commit([{ op: 'updateClip', id: 'two', patch: { seqId: 'inner', assetId: null } }]);
    expect(await why('two')).toBe(STEADY_INSIDE);
    expect(steadyState(s.p, s.p.clips.two)).toBe('inside');
    expect(steadyState(s.p, s.p.clips.name)).toBe('never');
    s.store.commit([
      { op: 'updateAsset', id: 'talk', patch: { duration: 4000 } },
      { op: 'updateClip', id: 'one', patch: { speed: 130 } },
    ]);
    expect(await why('one')).toMatch(/^That is more than ten minutes of video/);
    expect(asked).toHaveLength(0);
    s.store.commit([{ op: 'updateClip', id: 'one', patch: { speed: 1 } }]);
    answer = () => {
      throw new WatchingStopped();
    };
    expect(await why('one')).toBe('Stopped. Nothing was changed.');
    s.here = false;
    expect(await why('one')).toMatch(/^The file of this clip is not here yet/);
    expect((await steadyIn(film('commenter'), ['one'])).said).toBeTruthy();
    expect(s.p.clips.one.steady).toBeNull();
  });
});
