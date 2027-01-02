import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  animated,
  boxInPicture,
  clipsOnTrack,
  DEFAULT_MASK,
  doubtsOf,
  frameOfMedia,
  hideArea,
  poseAt,
  ProjectStore,
  setRamp,
  setSpeed,
  slipClips,
  sourceTimeAt,
  splitClips,
  trimClips,
  type Edit,
  type Project,
} from '@tandem/core';
import { FilmLost, WatchingStopped, type Followed, type FollowJob, type WatchOptions } from '@tandem/engine';
import { canFollow, FOLLOW_INSIDE, followIn, NOT_HERE } from '../src/state/following';
import { clip, LOCKED, stage, track } from './watch-stage';

/** What the engine is asked and answers. How it looks is tried in packages/engine and in the browser. */
const asked: FollowJob[] = [];
let answer: (job: FollowJob, options: WatchOptions) => Followed | Promise<Followed>;
vi.mock('@tandem/engine', async (real) => ({
  ...(await real<typeof import('@tandem/engine')>()),
  watch: async (_at: unknown, job: FollowJob, options: WatchOptions) => {
    asked.push(job);
    return answer(job, options);
  },
}));

/** It moves a tenth of the picture a second to the right, and is seen from `from` to `to`. */
const seen = (job: FollowJob, from = job.from, to = job.to, more: Partial<Followed> = {}): Followed => {
  const steps: Followed['steps'] = [];
  for (let n = Math.ceil(from * 30 - 1e-6); n <= to * 30 + 1e-6; n++)
    steps.push({ t: n / 30, x: 0.3 + (n / 30 - job.at) / 10, y: 0.5, size: 1, turn: 0, sure: true });
  return {
    steps,
    lost: { before: null, after: null },
    told: { size: true, turn: true },
    plain: false,
    ...more,
  };
};
beforeEach(() => {
  asked.length = 0;
  answer = (job) => seen(job);
});

const film = (role?: 'commenter') => {
  const s = stage(
    [track('v1', 0), track('v2', 1), track('v3', 2, { locked: true })],
    [
      clip('talk', 'v1', 0, 150, { sourceIn: 10 }),
      clip('back', 'v1', 150, 300, { sourceIn: 10, reverse: true }),
      clip('name', 'v2', 0, 300, { type: 'text' }),
      clip('kept', 'v3', 0, 300, { type: 'text' }),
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
const box = { x: 0.3, y: 0.5, w: 0.1, h: 0.2 };
const name = { kind: 'clip', id: 'name' } as const;

describe('having something follow', () => {
  it('is one step, over the whole clip, with the words for it', async () => {
    const s = film();
    const told: unknown[] = [];
    answer = (job, { onProgress }) => {
      const found = seen(job);
      onProgress!(0.5, found.steps[30]);
      onProgress!(1);
      return found;
    };
    const r = await followIn(s, {
      ...{ id: 'talk', goal: name, frame: 60, box },
      onProgress: (...more) => told.push(more),
    });
    expect(asked).toEqual([
      {
        what: 'follow',
        box: { ...boxInPicture(s.p, 'talk', 60, box)! },
        at: 12,
        from: 10,
        to: 10 + 149 / 30,
      },
    ]);
    expect(r).toMatchObject({
      done: true,
      ids: ['name'],
      follows: { from: 0, to: 150 },
      guessed: [],
      goOnAt: null,
    });
    expect(r.said).toBe('It follows to the end of the clip.');
    expect(told).toEqual([
      [0.5, { frame: 30, sure: true }],
      [1, undefined],
    ]);
    expect(s.steps).toBe(1);
    expect(poseAt(s.p.clips.name, 60).x).toBeCloseTo(0);
    expect(poseAt(s.p.clips.name, 120).x).toBeCloseTo(0.2);
  });

  it('says where it was lost and how to go on, and marks what is guessed', async () => {
    const s = film();
    answer = (job) => {
      const found = seen(job, job.from, 13, { lost: { before: null, after: { at: 13, why: 'gone' } } });
      for (const step of found.steps) if (step.t > 11 && step.t < 12) step.sure = false;
      return found;
    };
    const r = await followIn(s, { id: 'talk', goal: name, frame: 0, box });
    expect(r.said).toBe(
      'It follows until 0:03. There it can no longer be seen. To go on, draw the box again after that. ' +
        'Where it was hidden, its way is guessed.',
    );
    expect(r.guessed).toEqual([{ from: 31, to: 60 }]);
    expect(r.goOnAt).toBe(90);
    // From a new box it goes on, looks no further back than to where it follows already, and is a step of its own.
    answer = (job) => seen(job);
    const before = poseAt(s.p.clips.name, 45);
    const on = await followIn(s, { id: 'talk', goal: name, frame: 120, box });
    expect(on.said).toBe('It follows to the end of the clip.');
    expect(asked[1]).toMatchObject({ at: 14, from: 13 + 1 / 30 });
    expect(poseAt(s.p.clips.name, 45)).toEqual(before);
    expect(s.steps).toBe(2);
  });

  it('says of the beginning too that nothing was followed there, be it ever so short', async () => {
    const s = film();
    const hid = hideArea(s.p, 'talk', 60, { area: { x: 0.3, y: 0.5, w: 0.1, h: 0.2 } });
    s.store.commit(hid.edits);
    const goal = { kind: 'area', id: 'talk', effectId: hid.effectId! } as const;
    answer = (job) => seen(job, 10.3, job.to, { lost: { before: { at: 10.3, why: 'gone' }, after: null } });
    const late = await followIn(s, { id: 'talk', goal, frame: 60 });
    expect(late.follows).toEqual({ from: 9, to: 150 });
    expect(late.said).toBe(
      'It follows from 0:00.3 on. Before 0:00.3 it stays in one place. Look the clip through before you export it.',
    );
    s.store.undo();
    const lost = { before: { at: 12, why: 'cut' }, after: { at: 13.25, why: 'gone' } } as const;
    answer = (job) => seen(job, 12, 13.25, { lost });
    const both = await followIn(s, { id: 'talk', goal, frame: 70 });
    expect(both.said).toBe(
      'It follows from 0:02 until 0:03.2. There it can no longer be seen. ' +
        'To go on, put it onto the thing again after that. Before 0:02 it stays in one place. ' +
        'Look the clip through before you export it.',
    );
  });

  it('says it in the order of the film for a clip that plays backwards', async () => {
    const s = film();
    // Lost on the way back in the file, which is on in the film.
    answer = (job) => seen(job, 12, job.to, { lost: { before: { at: 12, why: 'left' }, after: null } });
    const r = await followIn(s, { id: 'back', goal: name, frame: 160, box });
    expect(r.said).toMatch(/^It follows until 0:0\d\. There it leaves the picture\./);
    answer = (job) => seen(job, job.from, 14, { lost: { before: null, after: { at: 14, why: 'cut' } } });
    const other = await followIn(s, { id: 'back', goal: name, frame: 280, box });
    expect(other.said).toMatch(/^It follows from 0:0\d on\./);
    expect(other.goOnAt).toBeNull();
  });

  it('takes the box of a mask from the mask', async () => {
    const s = film();
    s.store.commit([
      { op: 'updateClip', id: 'talk', patch: { mask: { ...DEFAULT_MASK, x: 0.3, y: 0.4, w: 0.2, h: 0.2 } } },
    ]);
    const r = await followIn(s, { id: 'talk', goal: { kind: 'mask', id: 'talk' }, frame: 0 });
    expect(asked[0].box).toMatchObject({ x: 0.3, y: 0.4 });
    expect(r.done).toBe(true);
    expect(Object.keys(s.p.clips.talk.keyframes)).toContain('mask:x');
  });

  it('says nothing of what is lost beyond the ends of the clip, and hides it there as far as it goes', async () => {
    const s = film();
    const hid = hideArea(s.p, 'talk', 60, { area: { x: 0.3, y: 0.5, w: 0.1, h: 0.2 } });
    s.store.commit(hid.edits);
    const goal = { kind: 'area', id: 'talk', effectId: hid.effectId! } as const;
    const told: number[] = [];
    // The scene ends a quarter of a second after the clip does.
    answer = (job, { onProgress }) => {
      const found = seen(job, job.from, 15.25, { lost: { before: null, after: { at: 15.25, why: 'cut' } } });
      for (const step of found.steps) onProgress!(0.5, step);
      return found;
    };
    const onProgress = (_: number, at?: { frame: number }): number => told.push(at!.frame);
    const r = await followIn(s, { id: 'talk', goal, frame: 60, onProgress });
    expect(asked[0].from).toBeCloseTo(9);
    expect(asked[0].to).toBeCloseTo(16 - 1 / 30);
    expect(r).toMatchObject({ follows: { from: 0, to: 150 }, goOnAt: null });
    expect(r.said).toBe('It follows to the end of the clip. Look the clip through before you export it.');
    expect([Math.min(...told), Math.max(...told)]).toEqual([0, 149]);
    const keys = s.p.clips.talk.keyframes[`fx:${hid.effectId}:x`];
    expect(keys[keys.length - 1].t).toBe(157);
  });

  it('is watched on its way at the right frame in a clip that plays backwards', async () => {
    const s = film();
    const told: unknown[] = [];
    answer = (job, { onProgress }) => {
      onProgress!(0.5, { t: 10 + 10 / 30, x: 0.3, y: 0.5, size: 1, turn: 0, sure: true });
      return seen(job);
    };
    await followIn(s, { id: 'back', goal: name, frame: 160, box, onProgress: (_, at) => told.push(at) });
    expect(told).toEqual([{ frame: 289, sure: true }]);
  });

  it('follows in every piece of a clip that somebody has cut meanwhile', async () => {
    const s = film();
    const hid = hideArea(s.p, 'talk', 20, { area: { x: 0.3, y: 0.5, w: 0.1, h: 0.2 } });
    s.store.commit(hid.edits);
    const { effectId } = hid;
    answer = (job) => {
      s.store.commit(splitClips(s.p, ['talk'], 50).edits);
      return seen(job);
    };
    const goal = { kind: 'area', id: 'talk', effectId: effectId! } as const;
    const { steps } = s;
    const r = await followIn(s, { id: 'talk', goal, frame: 20 });
    // The cut is the other person's step here, and the following one more.
    expect(s.steps).toBe(steps + 2);
    const piece = clipsOnTrack(s.p, 'v1').find((c) => c.start === 50)!;
    expect(r.ids).toEqual(['talk', piece.id]);
    const at = (c: typeof piece, frame: number): number =>
      animated(c, `fx:${effectId}:x`, frame - c.start, 0);
    expect(at(s.p.clips.talk, 20)).toBeCloseTo(0.3);
    expect(at(s.p.clips.talk, 49)).toBeCloseTo(0.3 + 29 / 300);
    expect(at(piece, 110)).toBeCloseTo(0.6);
  });

  it('lies on the thing in a clip that somebody has turned round or put on a ramp meanwhile', async () => {
    const ramp = [
      { m: 10, v: 1, s: 'smooth' },
      { m: 12, v: 0.4, s: 'smooth' },
      { m: 15, v: 1.6, s: 'smooth' },
    ] as const;
    for (const change of ['reverse', 'ramp']) {
      const s = film();
      const hid = hideArea(s.p, 'talk', 20, { area: { x: 0.3, y: 0.5, w: 0.1, h: 0.2 } });
      s.store.commit([{ op: 'removeClip', id: 'back' }, ...hid.edits]);
      const { effectId } = hid;
      answer = (job) => {
        s.store.commit(
          change === 'reverse'
            ? setSpeed(s.p, ['talk'], 1, true)
            : setRamp(s.p, ['talk'], { ramps: { talk: [...ramp] } }),
        );
        return seen(job);
      };
      const goal = { kind: 'area', id: 'talk', effectId: effectId! } as const;
      expect((await followIn(s, { id: 'talk', goal, frame: 20 })).done).toBe(true);
      const { talk } = s.p.clips;
      for (let n = 0; n < talk.duration; n += 7) {
        const picture = Math.floor((sourceTimeAt(talk, n, s.p) + 0.002) * 30) / 30;
        const there = 0.3 + (picture - 10 - 20 / 30) / 10;
        expect(Math.abs(animated(talk, `fx:${effectId}:x`, n, 0) - there), `${change} ${n}`).toBeLessThan(
          0.006,
        );
      }
    }
  });

  it('stays on the thing when somebody has changed the clip at the same moment, knowing nothing of it', async () => {
    const ramp = [
      { m: 10, v: 1, s: 'smooth' },
      { m: 12, v: 0.4, s: 'smooth' },
      { m: 15, v: 1.6, s: 'smooth' },
    ] as const;
    const changes: Record<string, (p: Project) => Edit[]> = {
      'turned round': (p) => setSpeed(p, ['talk'], 1, true),
      slower: (p) => setSpeed(p, ['talk'], 0.5),
      'on a ramp': (p) => setRamp(p, ['talk'], { ramps: { talk: [...ramp] } }),
      slipped: (p) => slipClips(p, ['talk'], 20),
      'begins later': (p) => trimClips(p, ['talk'], 'start', 25),
      'ends earlier': (p) => trimClips(p, ['talk'], 'end', -25),
      moved: (p) => [{ op: 'updateClip', id: 'talk', patch: { start: 400 } }],
      cut: (p) => splitClips(p, ['talk'], 50).edits,
    };
    for (const [how, change] of Object.entries(changes)) {
      const s = film();
      const hid = hideArea(s.p, 'talk', 20, { area: { x: 0.3, y: 0.5, w: 0.1, h: 0.2 } });
      s.store.commit([{ op: 'removeClip', id: 'back' }, ...hid.edits]);
      const other = new ProjectStore(new Y.Doc());
      const meet = (): void => {
        Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(s.store.doc));
        Y.applyUpdate(s.store.doc, Y.encodeStateAsUpdate(other.doc));
        Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(s.store.doc));
      };
      meet();
      other.commit(change(other.get()));
      const goal = { kind: 'area', id: 'talk', effectId: hid.effectId! } as const;
      expect((await followIn(s, { id: 'talk', goal, frame: 20 })).done).toBe(true);
      const { steps } = s;
      meet();
      expect(s.steps, `${how} is no step here`).toBe(steps);
      expect(other.get()).toEqual(s.p);
      const pieces = clipsOnTrack(s.p, 'v1');
      expect(pieces).toHaveLength(how === 'cut' ? 2 : 1);
      for (const c of pieces)
        for (let n = 0; n < c.duration; n += 3) {
          const picture = Math.floor((sourceTimeAt(c, n, s.p) + 0.002) * 30) / 30;
          const x = animated(c, `fx:${hid.effectId}:x`, n, 0);
          const off = Math.abs(x - (0.3 + (picture - 10 - 20 / 30) / 10));
          // What it was not followed in says so.
          if (!doubtsOf(c).some((d) => d.kind === 'lost' && n >= d.from && n < d.to))
            expect(off, `${how}, frame ${n} of ${c.start}`).toBeLessThan(0.006);
        }
    }
  });

  it('is on it for both when the other one takes the change back and makes it again', async () => {
    for (const change of [
      (p: Project) => slipClips(p, ['talk'], 20),
      (p: Project) => setSpeed(p, ['talk'], 1, true),
    ]) {
      const s = film();
      const hid = hideArea(s.p, 'talk', 20, { area: { x: 0.3, y: 0.5, w: 0.1, h: 0.2 } });
      s.store.commit([{ op: 'removeClip', id: 'back' }, ...hid.edits]);
      const other = new ProjectStore(new Y.Doc());
      Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(s.store.doc));
      // Each message arrives by itself, and after whatever its sender was doing.
      const onTheWay: [to: Y.Doc, update: Uint8Array][] = [];
      for (const [from, to] of [
        [s.store.doc, other.doc],
        [other.doc, s.store.doc],
      ])
        from.on('update', (update: Uint8Array, origin: unknown) => {
          if (origin !== 'came') onTheWay.push([to, update]);
        });
      const arrive = (): void => {
        for (let one = onTheWay.shift(); one; one = onTheWay.shift()) Y.applyUpdate(...one, 'came');
      };
      other.commit(change(other.get()));
      arrive();
      const { talk } = s.p.clips;
      const at = Math.round(frameOfMedia(talk, 10 + 20 / 30, s.p));
      const frame = talk.reverse ? talk.duration - 1 - at : 20;
      const there = sourceTimeAt(talk, frame, s.p);
      const x = talk.effects[0].params.x as number;
      const goal = { kind: 'area', id: 'talk', effectId: hid.effectId! } as const;
      expect((await followIn(s, { id: 'talk', goal, frame })).done).toBe(true);
      const on = (when: string): void => {
        arrive();
        expect(other.get(), when).toEqual(s.p);
        const c = s.p.clips.talk;
        const lost = doubtsOf(c).filter((d) => d.kind === 'lost');
        for (let n = 0; n < c.duration; n += 3) {
          if (lost.some((d) => n >= d.from && n < d.to)) continue;
          const picture = Math.floor((sourceTimeAt(c, n, s.p) + 0.002) * 30) / 30;
          const off = animated(c, `fx:${hid.effectId}:x`, n, 0) - (x + (picture - there) / 10);
          expect(Math.abs(off), `${when}, frame ${n}`).toBeLessThan(0.006);
        }
      };
      on('followed');
      for (const round of [1, 2]) {
        other.undo();
        on(`taken back, ${round}`);
        other.redo();
        on(`made again, ${round}`);
      }
    }
  });

  it('leaves it to whoever knew of it to take it along', async () => {
    const s = film();
    const hid = hideArea(s.p, 'talk', 20, { area: { x: 0.3, y: 0.5, w: 0.1, h: 0.2 } });
    s.store.commit(hid.edits);
    const goal = { kind: 'area', id: 'talk', effectId: hid.effectId! } as const;
    await followIn(s, { id: 'talk', goal, frame: 20 });
    const other = new ProjectStore(new Y.Doc());
    Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(s.store.doc));
    other.commit(slipClips(other.get(), ['talk'], 20));
    let writes = 0;
    Y.applyUpdate(s.store.doc, Y.encodeStateAsUpdate(other.doc));
    s.store.doc.on('update', () => writes++);
    expect(s.p).toEqual(other.get());
    // And what the same window does itself.
    s.store.commit(slipClips(s.p, ['talk'], -7));
    expect(writes).toBe(1);
  });

  it('works on with the project as it is by then', async () => {
    const s = film();
    answer = (job) => {
      // Meanwhile somebody moves both a second on.
      s.store.commit([
        { op: 'updateClip', id: 'back', patch: { start: 180 } },
        { op: 'updateClip', id: 'talk', patch: { start: 30 } },
        { op: 'updateClip', id: 'name', patch: { start: 30 } },
      ]);
      return seen(job);
    };
    const r = await followIn(s, { id: 'talk', goal: name, frame: 60, box });
    expect(r.follows).toEqual({ from: 30, to: 180 });
    expect(poseAt(s.p.clips.name, 60).x).toBeCloseTo(0);
    answer = (job) => {
      s.store.commit([{ op: 'removeClip', id: 'name' }]);
      return seen(job);
    };
    const gone = await followIn(s, { id: 'talk', goal: name, frame: 60, box });
    expect(gone).toMatchObject({
      done: false,
      said: 'The clip was changed while it was looked at. Try again.',
    });
  });

  it('changes nothing and says why, when it cannot', async () => {
    const s = film();
    const why = async (ask: Partial<Parameters<typeof followIn>[1]>): Promise<string> => {
      const steps = s.steps;
      const r = await followIn(s, { id: 'talk', goal: name, frame: 0, box, ...ask });
      expect(r.done).toBe(false);
      expect(s.steps).toBe(steps);
      return r.said;
    };
    expect(await why({ goal: { kind: 'clip', id: 'kept' } })).toBe(LOCKED);
    expect(await why({ goal: { kind: 'clip', id: 'talk' } })).toMatch(/^A clip cannot follow/);
    expect(await why({ id: 'name' })).toMatch(/^Choose a video first/);
    expect(await why({ box: undefined })).toMatch(/^Draw a box/);
    expect(await why({ box: { ...box, x: 1.4 } })).toMatch(/^That lies beside the picture/);
    expect(asked).toHaveLength(0);
    answer = (job) => ({ ...seen(job), steps: [], plain: true });
    expect(await why({})).toMatch(/^There is nothing in the box that could be followed/);
    answer = () => {
      throw new WatchingStopped();
    };
    expect(await why({})).toBe('Stopped. Nothing was changed.');
    answer = () => {
      throw new FilmLost('unreachable');
    };
    expect(await why({})).toMatch(/^The file could not be reached/);
    answer = () => {
      throw new Error('Something broke');
    };
    expect(await why({})).toBe('The picture of this file could not be read here.');
    s.here = false;
    expect(await why({})).toBe(NOT_HERE);
    expect((await followIn(film('commenter'), { id: 'talk', goal: name, frame: 0, box })).said).toBeTruthy();
    expect(asked).toHaveLength(4);
  });

  it('is not offered for a compound clip, and says where it can be had', async () => {
    const s = film();
    s.store.commit([{ op: 'updateClip', id: 'talk', patch: { seqId: 'inner', assetId: null } }]);
    expect(canFollow(s.p, s.p.clips.talk)).toBe(false);
    expect((await followIn(s, { id: 'talk', goal: name, frame: 0, box })).said).toBe(FOLLOW_INSIDE);
    // Each half of a cut is a clip of its own to look into.
    const { edits } = splitClips(s.p, ['back'], 200);
    s.store.commit(edits);
    await followIn(s, { id: 'back', goal: name, frame: 160, box });
    expect(asked[0].to - asked[0].from).toBeCloseTo(49 / 30);
  });
});
