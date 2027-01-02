import { describe, expect, it } from 'vitest';
import { doubtPath, FACE, fxPath, hiddenAt, makeCompound } from '@tandem/core';
import { HIDE_ONE, hideTarget } from '../src/state/hideCommands';
import {
  barePlaces,
  freePlace,
  hiddenAreas,
  hiddenInFile,
  hiddenPlaces,
  hideIn,
  hidesSomething,
  hideThereTooIn,
  otherEffects,
  otherwiseElsewhere,
  sameThereIn,
  unsurePlaces,
} from '../src/state/hiding';
import { describeClip } from '../src/features/timeline/describe';
import { NO_PICTURE_HERE } from '../src/state/zoomFrame';
import { clip, LOCKED, stage, track } from './watch-stage';

const film = () =>
  stage(
    [track('v1', 0), track('v2', 1), track('v3', 2, { locked: true }), track('a1', 0)],
    [
      clip('one', 'v1', 0, 100),
      clip('two', 'v1', 100, 200, { sourceIn: 1 }),
      clip('small', 'v2', 40, 80, { scaleX: 0.3, scaleY: 0.3, sourceIn: 300 }),
      clip('kept', 'v3', 300, 400, { sourceIn: 400 }),
      clip('sound', 'a1', 0, 100),
      clip('title', 'v1', 200, 300, { type: 'text' }),
    ],
  );

describe('which clip something is hidden in', () => {
  it('is the one that is selected, wherever the playhead stands', () => {
    const { p } = film();
    expect(hideTarget(p, ['two'], 10)).toEqual({ id: 'two', why: null });
    // Its sound is selected with it.
    expect(hideTarget(p, ['one', 'sound'], 150)).toEqual({ id: 'one', why: null });
  });

  it('is else the one that is meant at the playhead, among the selected ones where there are several', () => {
    const { p } = film();
    // The small one in the corner is not what fills the film.
    expect(hideTarget(p, [], 50).id).toBe('one');
    expect(hideTarget(p, ['small'], 10).id).toBe('small');
    expect(hideTarget(p, ['one', 'two'], 50).id).toBe('one');
  });

  it('or nobody is told why not', () => {
    const { p } = film();
    expect(hideTarget(p, ['kept'], 0)).toEqual({ id: null, why: LOCKED });
    expect(hideTarget(p, ['title'], 210).why).toBe(
      'Only a video or a picture can have something hidden in it.',
    );
    expect(hideTarget(p, ['one', 'two'], 210).why).toBe(HIDE_ONE);
    expect(hideTarget(p, [], 900).why).toBe(NO_PICTURE_HERE);
  });
});

describe('a second area', () => {
  it('does not lie over the first', () => {
    const s = film();
    expect(freePlace(s.p, 'one', 10)).toEqual(FACE);
    const taken: [number, number][] = [];
    for (let i = 0; i < 4; i++) {
      const r = hideIn(s, 'one', 10, { area: freePlace(s.p, 'one', 10) });
      const at = hiddenAt(s.p, s.p.clips.one, r.effectId!, 10)!;
      for (const [x, y] of taken)
        expect(Math.abs(at.x - x) > FACE.w / 2 || Math.abs(at.y - y) > FACE.h / 2).toBe(true);
      taken.push([at.x, at.y]);
      // The newest is the last in the list, as it is counted there.
      expect(hiddenAreas(s.p.clips.one).at(-1)!.id).toBe(r.effectId);
    }
    expect(otherEffects(s.p.clips.one)).toEqual([]);
  });
});

describe('the other clips of the recording', () => {
  const both = () => {
    const s = film();
    const { effectId } = hideIn(s, 'one', 10);
    hideThereTooIn(s, 'one', effectId!, ['two']);
    return { s, id: effectId! };
  };
  const put = (s: ReturnType<typeof film>, id: string, params: object) => {
    const c = s.p.clips.one;
    s.store.commit([
      {
        op: 'updateClip',
        id: 'one',
        patch: {
          effects: c.effects.map((e) => (e.id === id ? { ...e, params: { ...e.params, ...params } } : e)),
        },
      },
    ]);
  };

  it('are named once the area lies elsewhere or is covered in another way', () => {
    const { s, id } = both();
    expect(otherwiseElsewhere(s.p, 'one', id)).toEqual([]);
    put(s, id, { x: 0.2 });
    expect(otherwiseElsewhere(s.p, 'one', id)).toEqual(['two']);
    const steps = s.steps;
    expect(sameThereIn(s, 'one', id, ['two']).said).toBe('It is the same in 1 other clip now.');
    expect(s.steps).toBe(steps + 1);
    expect(otherwiseElsewhere(s.p, 'one', id)).toEqual([]);
    expect(s.p.clips.two.effects[0].params.x).toBe(0.2);
    put(s, id, { style: 'solid' });
    expect(otherwiseElsewhere(s.p, 'one', id)).toEqual(['two']);
    // What nobody can change is not asked about.
    s.store.commit([{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    expect(otherwiseElsewhere(s.p, 'one', id)).toEqual([]);
  });

  it('are compared only where both show the same of it when the area moves', () => {
    const { s, id } = both();
    const way = [
      { t: 0, v: 0.2, e: 'linear' as const },
      { t: 60, v: 0.8, e: 'linear' as const },
    ];
    s.store.commit([{ op: 'updateClip', id: 'one', patch: { keyframes: { [fxPath(id, 'x')]: way } } }]);
    expect(otherwiseElsewhere(s.p, 'one', id)).toEqual(['two']);
    sameThereIn(s, 'one', id, ['two']);
    expect(otherwiseElsewhere(s.p, 'one', id)).toEqual([]);
    // Behind what the first clip shows, the second may have gone on by itself.
    const path = s.p.clips.two.keyframes[fxPath(id, 'x')]!;
    s.store.commit([
      {
        op: 'updateClip',
        id: 'two',
        patch: {
          keyframes: {
            ...s.p.clips.two.keyframes,
            [fxPath(id, 'x')]: [...path, { t: 70, v: 0.8, e: 'linear' }, { t: 90, v: 0.3, e: 'linear' }],
          },
        },
      },
    ]);
    expect(otherwiseElsewhere(s.p, 'one', id)).toEqual([]);
  });
});

describe('where something is hidden is known to', () => {
  it('the export, the sharing, the source monitor and the timeline', () => {
    const s = film();
    expect(hidesSomething(s.p)).toBe(false);
    expect(hiddenPlaces(s.p)).toEqual([]);
    const { effectId } = hideIn(s, 'two', 120);
    expect(hidesSomething(s.p)).toBe(true);
    expect(hiddenInFile(s.p, 'talk')).toBe(true);
    expect(hiddenInFile(s.p, 'other')).toBe(false);
    expect(hiddenPlaces(s.p)).toEqual([{ id: 'two', from: 100, to: 200 }]);
    expect(describeClip(s.p.clips.two, 'V1', s.p.settings)).toContain('something is hidden in it');
    // One that is switched off hides nothing.
    s.store.commit([
      {
        op: 'updateClip',
        id: 'two',
        patch: { effects: s.p.clips.two.effects.map((e) => ({ ...e, enabled: e.id !== effectId })) },
      },
    ]);
    expect(hidesSomething(s.p)).toBe(false);
    expect(hiddenPlaces(s.p)).toEqual([]);
    expect(describeClip(s.p.clips.two, 'V1', s.p.settings)).not.toContain('hidden');
  });

  it('the export also where it is hidden inside a compound clip', () => {
    const s = film();
    hideIn(s, 'two', 120);
    const made = makeCompound(s.p, ['two'], { name: 'Two', now: 0 });
    if ('refused' in made) throw new Error(made.refused);
    s.store.commit(made.edits);
    const [whole] = Object.values(s.p.clips).filter((c) => c.seqId);
    expect(hiddenPlaces(s.p)).toEqual([{ id: whole.id, from: 100, to: 200 }]);
    expect(unsurePlaces(s.p)).toEqual([]);
  });

  it('the export also where the same recording is shown with nothing over it', () => {
    const s = film();
    expect(barePlaces(s.p)).toEqual([]);
    const { clipId, effectId } = hideIn(s, 'two', 120);
    // The one on the locked track and the small one in the corner too, and not the title or the sound.
    const at = (id: string, from: number, to: number) => ({ id, from, to });
    expect(barePlaces(s.p)).toEqual([at('one', 0, 100), at('small', 40, 80), at('kept', 300, 400)]);
    // One with an area of its own has been looked at, and one that nobody sees shows nothing.
    hideIn(s, 'small', 50);
    s.store.commit([{ op: 'updateClip', id: 'kept', patch: { enabled: false } }]);
    expect(barePlaces(s.p)).toEqual([at('one', 0, 100)]);
    // The whole compound clip, when it is shown inside of one.
    const made = makeCompound(s.p, ['one'], { name: 'One', now: 0 });
    if ('refused' in made) throw new Error(made.refused);
    s.store.commit(made.edits);
    const [whole] = Object.values(s.p.clips).filter((c) => c.seqId);
    expect(barePlaces(s.p)).toEqual([at(whole.id, 0, 100)]);
    hideIn(s, whole.id, 50);
    expect(barePlaces(s.p)).toEqual([]);
    expect([clipId, typeof effectId]).toEqual(['two', 'string']);
  });

  it('the export, and where the area may lie beside what it hides', () => {
    const s = film();
    const { effectId } = hideIn(s, 'two', 120);
    const held = ([t, v]: [number, number]) => ({ t, v, e: 'hold' as const });
    const way = [0, 90].map((t) => ({ t, v: t / 100, e: 'linear' as const }));
    const area = { kind: 'area', effectId: effectId! } as const;
    const keyframes = {
      [fxPath(effectId!, 'x')]: way,
      [fxPath(effectId!, 'y')]: way,
      [doubtPath(area)]: (
        [
          [-1, 0],
          [20, 1],
          [30, 0],
          [80, 2],
        ] as [number, number][]
      ).map(held),
      // That a title went by guess is no matter of what is hidden.
      [doubtPath({ kind: 'clip' })]: (
        [
          [-1, 0],
          [50, 1],
          [60, 0],
        ] as [number, number][]
      ).map(held),
      ...{ x: way, y: way },
    };
    s.store.commit([{ op: 'updateClip', id: 'two', patch: { keyframes } }]);
    expect(unsurePlaces(s.p)).toEqual([
      { id: 'two', from: 120, to: 130 },
      { id: 'two', from: 180, to: 200 },
    ]);
    const made = makeCompound(s.p, ['two'], { name: 'Two', now: 0 });
    if ('refused' in made) throw new Error(made.refused);
    s.store.commit(made.edits);
    const [whole] = Object.values(s.p.clips).filter((c) => c.seqId);
    expect(unsurePlaces(s.p)).toEqual([{ id: whole.id, from: 100, to: 200 }]);
  });
});
