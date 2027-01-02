import { describe, expect, it } from 'vitest';
import { arrangementOf, poseAt, splitClips } from '@tandem/core';
import { LOCKED_TRACK } from '../src/state/commands';
import { accessNotice } from '../src/state/access';
import {
  arrangeIn,
  changePlacesIn,
  nextZoom,
  slowMovesIn,
  stillIn,
  zoomBackIn,
  zoomTarget,
  zoomToIn,
} from '../src/state/zooms';
import { clip, LOCKED, stage, track } from './watch-stage';

const LEFT = { x: 0.25, y: 0.5, size: 0.5 };

const film = (role?: 'viewer') =>
  stage(
    [track('v1', 0), track('v2', 1), track('v3', 2, { locked: true }), track('a1', 0)],
    [
      clip('one', 'v1', 0, 100),
      clip('two', 'v1', 100, 200, { sourceIn: 50 }),
      clip('title', 'v2', 0, 60, { type: 'text' }),
      clip('kept', 'v3', 300, 400),
      clip('sound', 'a1', 0, 100),
    ],
    role,
  );

describe('zooming', () => {
  it('is said in the words of every other command where a track is locked', () => {
    expect(LOCKED).toBe(LOCKED_TRACK);
  });

  it('goes to the clip that is seen, the selected one first, and not to a title over it', () => {
    const { p } = film();
    expect(zoomTarget(p, [], 10)).toEqual({ id: 'one', locked: false });
    expect(zoomTarget(p, ['title'], 10)).toEqual({ id: 'one', locked: false });
    expect(zoomTarget(p, ['one'], 10)).toEqual({ id: 'one', locked: false });
    // Selected, and not there: nobody would see what they have done.
    expect(zoomTarget(p, ['two'], 10)).toEqual({ id: null, locked: false });
    // A title alone is nothing to zoom in on.
    const words = stage([track('v1', 0)], [clip('title', 'v1', 0, 60, { type: 'text' })]);
    expect(zoomTarget(words.p, [], 10)).toEqual({ id: null, locked: false });
    expect(zoomTarget(p, [], 310)).toEqual({ id: null, locked: true });
    expect(zoomTarget(p, [], 250)).toEqual({ id: null, locked: false });
  });

  it('is one step, goes there and back, and says how large the picture is shown', () => {
    const s = film();
    expect(nextZoom(s.p, 'one', 10)).toBe('in');
    expect(zoomToIn(s, 'one', 10, LEFT)).toEqual({ done: true, ids: ['one'], said: 'Zoomed in.' });
    expect(s.steps).toBe(1);
    expect(poseAt(s.p.clips.one, 40).scaleX).toBeCloseTo(2);
    expect(nextZoom(s.p, 'one', 40)).toBe('back');
    expect(zoomToIn(s, 'one', 40, LEFT).said).toBe(
      'Zoomed in. It is shown 4 times its size and can look soft.',
    );
    expect(zoomBackIn(s, 'one', 45).said).toMatch(
      /^Zoomed back out\. It takes the place of the move that was there\./,
    );
    s.store.undo();
    s.store.undo();
    s.store.undo();
    expect(s.p.clips.one.keyframes).toEqual({});
  });

  it('does not say of the picture that has gone back how large it was', () => {
    const s = film();
    const small = { x: 0.4, y: 0.4, size: 0.2 };
    expect(zoomToIn(s, 'one', 10, small).said).toMatch(/^Zoomed in\. It is shown .* times its size/);
    expect(zoomBackIn(s, 'one', 50).said).toBe('Zoomed back out.');
  });

  it('goes on over the cuts of a recording and says over how many', () => {
    const s = film();
    s.store.commit(splitClips(s.p, ['one'], 30).edits);
    const r = zoomToIn(s, 'one', 20, LEFT, { pieces: true });
    expect(r.said).toBe('Zoomed in, across 2 cuts.');
    // The clip after the two halves is a piece of the same recording.
    expect(r.ids).toHaveLength(3);
  });

  it('says that an edge is seen where the picture is smaller than the film', () => {
    const s = film();
    s.store.commit([{ op: 'updateClip', id: 'one', patch: { scaleX: 0.3, scaleY: 0.3 } }]);
    expect(zoomToIn(s, 'one', 10, { x: 0.5, y: 0.5, size: 0.8 }).said).toBe(
      'Zoomed in. The picture does not fill the film, so its edge is seen.',
    );
  });

  it('says why nothing was done, and does nothing then', () => {
    const s = film();
    expect(zoomBackIn(s, 'one', 10).said).toBe('The picture is not zoomed in here.');
    expect(zoomToIn(s, 'one', 98, LEFT).said).toBe(
      'Too little of the clip is left here for a zoom. Start it earlier.',
    );
    expect(zoomToIn(s, 'kept', 310, LEFT).said).toBe(LOCKED);
    for (const id of ['gone', 'title', 'sound'])
      expect(zoomToIn(s, id, 10, LEFT).said).toBe('Choose a video or a picture first.');
    expect(s.steps).toBe(0);
    const seen = film('viewer');
    expect(zoomToIn(seen, 'one', 10, LEFT)).toEqual({ done: false, ids: [], said: accessNotice('viewer') });
    expect(slowMovesIn(seen, ['one'], 'in').said).toBe(accessNotice('viewer'));
    expect(arrangeIn(seen, ['one'], 'corner').said).toBe(accessNotice('viewer'));
    expect(seen.p.clips.one.keyframes).toEqual({});
  });
});

describe('slow moves', () => {
  it('are one step for all of them, and say what stayed as it was', () => {
    const s = film();
    expect(slowMovesIn(s, ['one', 'two', 'kept', 'sound'], 'in')).toEqual({
      done: true,
      ids: ['one', 'two'],
      said: '2 pictures move slowly now. 1 more is on a locked track and stays as it is.',
    });
    expect(s.steps).toBe(1);
    expect(slowMovesIn(s, ['one'], 'left').said).toBe(
      'The picture moves slowly now. The move it had is gone.',
    );
    expect(slowMovesIn(s, ['one', 'two'], 'left').said).toBe(
      '2 pictures move slowly now. The moves that 2 of them had are gone.',
    );
    expect(slowMovesIn(s, ['kept'], 'in').said).toBe(LOCKED);
    // Of several it is said how large the largest of them is shown.
    const large = film();
    large.store.commit([{ op: 'updateClip', id: 'two', patch: { scaleX: 3, scaleY: 3 } }]);
    expect(slowMovesIn(large, ['one', 'two'], 'left').said).toMatch(
      /^2 pictures move slowly now\. Shown up to \d(\.\d)? times their size, they can look soft\.$/,
    );
    s.store.commit([{ op: 'updateClip', id: 'two', patch: { duration: 1 } }]);
    expect(slowMovesIn(s, ['one', 'two'], 'in').said).toBe(
      'The picture moves slowly now. The move it had is gone. 1 is too short and stays as it is.',
    );
    expect(slowMovesIn(s, ['two'], 'in').said).toBe('These clips are too short for a slow move.');
    expect(slowMovesIn(s, ['title'], 'in').said).toBe('Choose a video or a picture first.');
  });
});

describe('standing still again', () => {
  it('ends slow moves and zooms, in one step', () => {
    const s = film();
    slowMovesIn(s, ['one'], 'in');
    zoomToIn(s, 'two', 120, LEFT);
    const steps = s.steps;
    expect(stillIn(s, ['one', 'two', 'kept'])).toEqual({
      done: true,
      ids: ['one', 'two'],
      said: '2 pictures stand still again. 1 more is on a locked track and stays as it is.',
    });
    expect(s.steps).toBe(steps + 1);
    expect([s.p.clips.one.keyframes, s.p.clips.two.keyframes]).toEqual([{}, {}]);
    expect(stillIn(s, ['one']).said).toBe('Nothing moves here.');
    expect(stillIn(s, ['kept']).said).toBe(LOCKED);
    expect(stillIn(film('viewer'), ['one']).said).toBe(accessNotice('viewer'));
  });
});

describe('several clips on one screen', () => {
  it('are put there in one step, and what else had to change is said', () => {
    const s = film();
    const r = arrangeIn(s, ['one', 'two', 'kept'], 'beside');
    expect(r.said).toBe(
      '2 pictures are side by side now. They begin together now. 1 more is on a locked track and stays as it is.',
    );
    expect(s.p.clips.two.start).toBe(0);
    expect(s.steps).toBe(1);
    s.store.undo();
    expect(s.p.clips.two.start).toBe(100);
  });

  it('says that not all of them last equally long, and that there are too many', () => {
    const s = film();
    s.store.commit([{ op: 'updateClip', id: 'two', patch: { duration: 55 } }]);
    expect(arrangeIn(s, ['one', 'two'], 'above').said).toBe(
      '2 pictures are one above the other now. They begin together now. For 1.5 seconds not all of them are there.',
    );
    expect(arrangeIn(s, ['one'], 'whole').said).toBe('The picture fills the film again.');
    s.store.commit(
      [1, 2, 3, 4, 5].map((i) => ({ op: 'addClip', clip: clip(`m${i}`, 'v1', 500 + i * 50, 540 + i * 50) })),
    );
    const many = ['m1', 'm2', 'm3', 'm4', 'm5'];
    expect(arrangeIn(s, many, 'four').said).toBe('Choose up to 4 clips for one screen.');
    expect(arrangeIn(s, many, 'corner').done).toBe(true);
    expect(arrangeIn(s, [...many, 'one'], 'corner').said).toBe('Choose up to 5 clips for one screen.');
    expect(arrangeIn(s, ['kept'], 'corner').said).toBe(LOCKED);
    expect(arrangeIn(s, ['title'], 'corner').said).toBe('Choose a video or a picture first.');
  });

  it('says that keyframes went and that a picture was straightened', () => {
    const s = film();
    slowMovesIn(s, ['one'], 'in');
    s.store.commit([{ op: 'updateClip', id: 'one', patch: { rotation: 10 } }]);
    expect(arrangeIn(s, ['one'], 'corner').said).toBe(
      'The picture is in the corner now. Moves that would lead a picture out of its place are gone. ' +
        'A picture that was askew stands straight now.',
    );
  });

  it('change places in one step, side by side as in a corner', () => {
    const s = film();
    expect(changePlacesIn(s, ['one', 'two']).said).toBe('Arrange them on one screen first.');
    const of = (): string[] => ['one', 'two'].map((id) => arrangementOf(s.p, [id])?.how ?? 'part');
    const x = (): number[] => ['one', 'two'].map((id) => s.p.clips[id].x);
    arrangeIn(s, ['one', 'two'], 'beside');
    expect(x()).toEqual([-0.25, 0.25]);
    const steps = s.steps;
    expect(changePlacesIn(s, ['one', 'two', 'sound'])).toEqual({
      done: true,
      ids: ['one', 'two'],
      said: 'They have changed places.',
    });
    expect(x()).toEqual([0.25, -0.25]);
    changePlacesIn(s, ['one', 'two']);
    expect(x()).toEqual([-0.25, 0.25]);

    arrangeIn(s, ['one', 'two'], 'corner', { corner: 'top-left' });
    // Side by side they were cut to their halves: the large one stays what it was.
    arrangeIn(s, ['one'], 'whole');
    expect(of()).toEqual(['whole', 'corner']);
    slowMovesIn(s, ['one'], 'in');
    expect(changePlacesIn(s, ['one', 'two']).said).toBe(
      'They have changed places. Moves that would lead a picture out of its place are gone.',
    );
    expect(of()).toEqual(['corner', 'whole']);
    expect(arrangementOf(s.p, ['one', 'two'])).toMatchObject({ how: 'corner', corner: 'top-left' });
    expect(s.steps).toBe(steps + 6);
    s.store.undo();
    expect(of()).toEqual(['whole', 'corner']);
  });
});
