import { describe, expect, it } from 'vitest';
import { splitClips } from '@tandem/core';
import { accessNotice } from '../src/state/access';
import { canHide, hiddenAreas, hideIn, hideOverAllIn, hideThereTooIn } from '../src/state/hiding';
import { clip, LOCKED, stage, track } from './watch-stage';

const film = (role?: 'commenter') =>
  stage(
    [track('v1', 0), track('v2', 1, { locked: true }), track('a1', 0)],
    [
      clip('one', 'v1', 0, 100),
      clip('two', 'v1', 100, 200, { sourceIn: 50 }),
      clip('three', 'v1', 200, 300, { sourceIn: 90 }),
      clip('kept', 'v2', 0, 100),
      clip('sound', 'a1', 0, 100),
      clip('title', 'v1', 300, 400, { type: 'text' }),
      clip('layer', 'v1', 400, 500, { type: 'adjustment' }),
    ],
    role,
  );

describe('hiding an area', () => {
  it('is one step, and says where the same recording still shows it', () => {
    const s = film();
    const r = hideIn(s, 'one', 10, { style: 'solid' });
    expect(r).toMatchObject({ done: true, clipId: 'one', ids: ['one'] });
    expect(r.said).toBe(
      'This area is hidden in the whole clip. 3 other clips of the same recording do not hide it.',
    );
    expect([...r.elsewhere].sort()).toEqual(['kept', 'three', 'two']);
    expect(hiddenAreas(s.p.clips.one).map((e) => e.id)).toEqual([r.effectId]);
    expect(s.steps).toBe(1);
  });

  it('says nothing of others where there are none', () => {
    const s = film();
    s.store.commit(['two', 'three', 'kept'].map((id) => ({ op: 'removeClip', id })));
    expect(hideIn(s, 'one', 10).said).toBe('This area is hidden in the whole clip.');
    // Both halves of a cut have it already.
    s.store.commit(splitClips(s.p, ['one'], 50).edits);
    const fx = hiddenAreas(s.p.clips.one)[0].id;
    expect(hideThereTooIn(s, 'one', fx).said).toBe('No other clip shows it.');
  });

  it('is put on the others as well, in one step, and says which still show it', () => {
    const s = film();
    const { effectId } = hideIn(s, 'one', 10);
    const r = hideThereTooIn(s, 'one', effectId!);
    expect(r.said).toBe('Hidden in 2 more clips. 1 clip on a locked track still shows it.');
    expect(r.ids.sort()).toEqual(['three', 'two']);
    expect(s.steps).toBe(2);
    expect(hideThereTooIn(s, 'one', effectId!, ['kept', 'elsewhere'])).toMatchObject({
      done: false,
      said:
        '1 clip on a locked track still shows it. ' +
        '1 clip on another timeline still shows it. Open that timeline to hide it there.',
    });
  });

  it('says where nobody knows whether an area that moves covers it', () => {
    const s = film();
    s.store.commit([
      { op: 'removeClip', id: 'kept' },
      { op: 'updateClip', id: 'two', patch: { sourceIn: 1, duration: 40 } },
    ]);
    const { effectId } = hideIn(s, 'one', 10);
    const way = [
      { t: 0, v: 0.2, e: 'linear' as const },
      { t: 99, v: 0.8, e: 'linear' as const },
    ];
    s.store.commit([{ op: 'updateClip', id: 'one', patch: { keyframes: { [`fx:${effectId}:x`]: way } } }]);
    expect(hideThereTooIn(s, 'one', effectId!, ['two']).said).toBe('Hidden in 1 more clip.');
    expect(hideThereTooIn(s, 'one', effectId!, ['three']).said).toBe(
      'Hidden in 1 more clip. 1 clip shows other parts of the recording too, where the area may lie beside what it is to hide. Look there.',
    );
    s.store.undoManager.undo();
    s.store.undoManager.undo();
    expect(hideThereTooIn(s, 'one', effectId!, ['two', 'three']).said).toMatch(
      /^Hidden in 2 more clips\. 1 clip shows other parts of the recording too,/,
    );
  });

  it('says why nothing was hidden', () => {
    const s = film();
    expect(hideIn(s, 'kept', 10).said).toBe(LOCKED);
    expect(hideIn(s, 'title', 310).said).toBe('Choose a video or a picture first.');
    s.store.commit([{ op: 'updateClip', id: 'one', patch: { scaleX: 0.3, scaleY: 0.3 } }]);
    const beside = hideIn(s, 'one', 10, { area: { x: 0.05, y: 0.05, w: 0.05, h: 0.05 } });
    expect(beside.said).toBe('That lies beside the picture. Put the frame on what is to be hidden.');
    expect(beside).toMatchObject({ done: false, clipId: null, effectId: null, elsewhere: [] });
    const seen = film('commenter');
    expect(hideIn(seen, 'one', 10).said).toBe(accessNotice('commenter'));
    expect(hideThereTooIn(seen, 'one', 'x').said).toBe(accessNotice('commenter'));
    expect(hideOverAllIn(seen, 0, 60).said).toBe(accessNotice('commenter'));
  });

  it('covers a place of the film for as long as it was asked for', () => {
    const s = film();
    const r = hideOverAllIn(s, 30, 75);
    expect(r.said).toBe(
      'This place of the film is hidden for 1.5 seconds. It stays where it is when a picture moves.',
    );
    expect(s.p.clips[r.clipId!]).toMatchObject({ type: 'adjustment', start: 30, duration: 45 });
    expect(hiddenAreas(s.p.clips[r.clipId!])[0].id).toBe(r.effectId);
    expect(s.steps).toBe(1);
  });

  it('is offered for pictures and layers that are not locked', () => {
    const { p } = film();
    expect(['one', 'layer'].map((id) => canHide(p, p.clips[id]))).toEqual([true, true]);
    for (const id of ['kept', 'title', 'sound', 'gone']) expect(canHide(p, p.clips[id])).toBe(false);
  });
});
