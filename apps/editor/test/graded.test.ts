import { afterEach, describe, expect, it } from 'vitest';
import {
  applyEdits,
  emptyProject,
  makeClip,
  makeTrack,
  withLook,
  type Clip,
  type Edit,
  type Project,
} from '@tandem/core';
import {
  awayFrom,
  awayNotice,
  calledGraded,
  graded,
  heldGraded,
  lockedNotice,
  lookLine,
  sameGraded,
} from '../src/features/color/graded';
import { setCurrentSession } from '../src/session/hooks';
import { cmd } from '../src/state/commands';
import { lookSwitched, lookTargets } from '../src/state/looks';
import { useUI } from '../src/state/ui';
import { storeOf } from './compound-stage';
import { open } from './session-stage';

/** Two shots with a gap behind them and a third one, a layer and a title over them, and the sound of the first. */
function film(...changes: Edit[]): Project {
  const [below, over, top] = ['v1', 'v2', 'v3'].map((id, i) => ({ ...makeTrack('video', i), id }));
  const sound = { ...makeTrack('audio', 0), id: 'a1' };
  const put = (type: Clip['type'], track: string, start: number, duration: number, id: string): Edit => ({
    op: 'addClip',
    clip: makeClip(type, track, { id, name: id, start, duration }),
  });
  return applyEdits(emptyProject(), [
    ...[below, over, top, sound].map((track): Edit => ({ op: 'addTrack', track })),
    put('video', 'v1', 0, 100, 'one'),
    put('video', 'v1', 100, 101, 'two'),
    put('video', 'v1', 300, 100, 'three'),
    put('adjustment', 'v2', 0, 400, 'layer'),
    put('text', 'v3', 0, 30, 'title'),
    put('audio', 'a1', 0, 100, 'sound'),
    ...changes,
  ]);
}
const lock = (id: string): Edit => ({ op: 'updateTrack', id, patch: { locked: true } });
const hide = (id: string): Edit => ({ op: 'updateTrack', id, patch: { hidden: true } });
const off = (id: string): Edit => ({ op: 'updateClip', id, patch: { enabled: false } });
const seen = (p: Project, selection: string[], frame: number) => {
  const { shown, ids, locked, away } = graded(p, selection, frame);
  return { shown: shown?.id ?? null, ids, locked, away };
};

describe('what the Colour panel changes', () => {
  it('is the shot under the playhead with nothing selected, as for a look', () => {
    const p = film();
    for (const frame of [0, 10, 99, 100, 250, 300, 400]) {
      const { clips } = lookTargets(p, [], frame);
      expect(graded(p, [], frame).ids).toEqual(clips);
    }
    // The title and the adjustment layer that lie over the film are not graded by accident.
    expect(seen(p, [], 10)).toEqual({ shown: 'one', ids: ['one'], locked: 0, away: null });
    // Over a gap the layer is all there is to grade, and past the end it is the last shot.
    expect(seen(p, [], 250).ids).toEqual(['layer']);
    expect(seen(p, [], 400).ids).toEqual(['three']);
    expect(seen(emptyProject(), [], 0)).toEqual({ shown: null, ids: [], locked: 0, away: null });
  });

  it('is every selected clip that has a picture, and shows the one that is in the picture', () => {
    const p = film();
    expect(seen(p, ['one', 'two', 'three', 'sound'], 320)).toEqual({
      shown: 'three',
      ids: ['one', 'two', 'three'],
      locked: 0,
      away: null,
    });
    // None of them is in the picture: the first is named, and the panel says so.
    expect(seen(p, ['two', 'three'], 50)).toMatchObject({
      shown: 'two',
      ids: ['two', 'three'],
      away: 'time',
    });
    // With only the sound selected it is the shot under the playhead again.
    expect(seen(p, ['sound'], 110)).toMatchObject({ shown: 'two', ids: ['two'] });
    expect(seen(p, ['gone'], 110)).toMatchObject({ shown: 'two', ids: ['two'] });
  });

  it('leaves titles and layers out where shots are selected with them', () => {
    const p = film();
    expect(seen(p, ['title', 'layer', 'one', 'two'], 10)).toMatchObject({
      shown: 'one',
      ids: ['one', 'two'],
    });
    expect(seen(p, ['title', 'layer'], 10)).toMatchObject({ shown: 'title', ids: ['title', 'layer'] });
    expect(seen(p, ['layer'], 10)).toMatchObject({ shown: 'layer', ids: ['layer'] });
  });

  it('is nothing on a locked track, and what stays is counted', () => {
    const p = film(lock('v1'));
    // Shown all the same, so that the panel can say that its track is locked.
    expect(seen(p, ['one'], 10)).toEqual({ shown: 'one', ids: [], locked: 1, away: null });
    // Nor does a lock on the film pass on to what lies over it, as for a look: the film was meant.
    expect(seen(p, [], 50)).toEqual({ shown: 'one', ids: [], locked: 1, away: null });
    expect(seen(film(lock('v1'), lock('v2')), [], 200)).toMatchObject({ shown: 'two', ids: [], locked: 1 });
    const other: Edit = { op: 'updateClip', id: 'two', patch: { trackId: 'v3' } };
    expect(seen(film(other, lock('v3')), ['one', 'two'], 150)).toMatchObject({
      shown: 'one',
      ids: ['one'],
      locked: 1,
      away: 'time',
    });
  });

  it('is never a locked clip that is not in the picture itself', () => {
    const locked = [lock('v1'), lock('v2')];
    expect(seen(film(...locked), [], 50)).toMatchObject({ shown: 'one', ids: [], locked: 1 });
    expect(seen(film(...locked, off('one')), [], 50)).toMatchObject({ shown: 'layer', ids: [], locked: 1 });
    expect(seen(film(...locked, hide('v1')), [], 50)).toMatchObject({ shown: 'layer', ids: [], locked: 1 });
  });

  it('says why it is not in the picture', () => {
    const p = film();
    expect(awayFrom(p, p.clips.two, 99)).toBe('time');
    expect(awayFrom(p, p.clips.two, 100)).toBeNull();
    expect(awayFrom(p, p.clips.two, 200)).toBeNull();
    expect(awayFrom(p, p.clips.two, 201)).toBe('time');
    // At the very end of the film its last frame is what is seen.
    expect(awayFrom(p, p.clips.three, 400)).toBeNull();
    const hidden = film(hide('v1'));
    expect(seen(hidden, ['two'], 150).away).toBe('track');
    expect(seen(hidden, ['two'], 50).away).toBe('time');
    expect(seen(film(off('two')), ['two'], 150).away).toBe('off');
    expect(awayNotice(p, graded(p, ['two'], 50))).toBe('Not in the picture: go to it');
    expect(awayNotice(hidden, graded(hidden, ['two'], 150))).toBe('Not in the picture: V1 is hidden');
    const disabled = film(off('two'));
    expect(awayNotice(disabled, graded(disabled, ['two'], 150))).toBe(
      'Not in the picture: the clip is disabled',
    );
    expect(awayNotice(p, graded(p, ['two'], 150))).toBe('');
  });

  it('is told apart by what the panel shows, and by nothing else', () => {
    const p = film();
    const now = graded(p, ['one', 'two'], 10);
    expect(sameGraded(now, graded(p, ['one', 'two'], 20))).toBe(true);
    expect(sameGraded(now, graded(film(hide('v2')), ['one', 'two'], 20))).toBe(false);
    const moved = applyEdits(p, [{ op: 'updateClip', id: 'three', patch: { start: 500 } }]);
    expect(sameGraded(now, graded(moved, ['one', 'two'], 10))).toBe(true);
    expect(sameGraded(now, graded(p, ['one', 'three'], 10))).toBe(false);
    expect(sameGraded(now, graded(p, ['one', 'two'], 120))).toBe(false);
    expect(sameGraded(now, graded(p, ['one', 'two', 'three'], 10))).toBe(false);
  });

  it('stays the same for as long as a control is held', () => {
    const p = film();
    const held = graded(p, [], 10);
    const louder = applyEdits(p, [{ op: 'updateClip', id: 'one', patch: { opacity: 0.5 } }]);
    expect(heldGraded(louder, held)).toMatchObject({ shown: louder.clips.one, ids: ['one'] });
    // What is taken away or locked meanwhile is let go of.
    const several = graded(p, ['one', 'two'], 10);
    expect(heldGraded(applyEdits(p, [{ op: 'removeClip', id: 'two' }]), several)?.ids).toEqual(['one']);
    expect(heldGraded(applyEdits(p, [{ op: 'removeClip', id: 'one' }]), several)).toBeNull();
    expect(heldGraded(applyEdits(p, [lock('v1')]), several)?.ids).toEqual([]);
  });

  it('is called by its name and by how many there are', () => {
    expect(calledGraded('Shot 4', 0)).toBe('Shot 4');
    expect(calledGraded('Shot 4', 1)).toBe('Shot 4');
    expect(calledGraded('Shot 4', 3)).toBe('Shot 4 and 2 more');
    expect(lockedNotice(1)).toBe('1 of them is on a locked track and stays as it is.');
    expect(lockedNotice(2)).toBe('2 of them are on locked tracks and stay as they are.');
  });

  it('names the look that lies over it, and counts them where they differ', () => {
    const p = film();
    const { one, two, three } = p.clips;
    const has = (clip: Clip, look: string, on = true): Clip => {
      const worn = { ...clip, ...withLook(clip, look) };
      return { ...worn, ...lookSwitched(worn, on) };
    };
    expect(lookLine([one])).toBeNull();
    expect(lookLine([has(one, 'vivid')])).toBe('Vivid lies over this grade.');
    expect(lookLine([has(one, 'vivid', false)])).toBe('Vivid is switched off.');
    expect(lookLine([has(one, 'vivid'), has(two, 'vivid')])).toBe('Vivid lies over this grade.');
    // The switch is for all of them, whichever of them the panel shows.
    expect(lookLine([one, has(two, 'vivid'), three])).toBe('1 of these 3 clips has a look.');
    expect(lookLine([has(one, 'winter'), has(two, 'vivid'), three])).toBe('2 of these 3 clips have a look.');
    expect(lookLine([has(one, 'winter'), has(two, 'vivid')])).toBe('These 2 clips have different looks.');
    expect(lookLine([has(one, 'vivid'), has(two, 'vivid', false)])).toBe(
      'Their look is on for 1 of 2 clips.',
    );
  });
});

describe('from edit to edit', () => {
  afterEach(() => {
    setCurrentSession(null);
    useUI.setState({ selection: [], workspace: 'edit' });
  });
  const stage = (workspace: 'edit' | 'color', selection: string[], frame = 0, p = film()) => {
    const player = open(storeOf(p), frame);
    useUI.setState({ workspace, selection });
    return { player, selected: () => useUI.getState().selection };
  };

  it('selects the shot one arrives at in the Colour workspace', () => {
    const { player, selected } = stage('color', ['one']);
    cmd.nextEdit(); // The end of the title.
    expect([player.frame, selected()]).toEqual([30, ['one']]);
    cmd.nextEdit();
    expect([player.frame, selected()]).toEqual([100, ['two']]);
    cmd.nextEdit(); // Past the second shot there is only the layer.
    expect([player.frame, selected()]).toEqual([201, ['layer']]);
    cmd.prevEdit();
    expect([player.frame, selected()]).toEqual([100, ['two']]);
  });

  it('keeps several selected ones while one walks among them, and leaves the other workspaces alone', () => {
    const { selected } = stage('color', ['one', 'two']);
    cmd.nextEdit();
    cmd.nextEdit();
    expect(selected()).toEqual(['one', 'two']);
    cmd.nextEdit();
    expect(selected()).toEqual(['layer']);
    const edit = stage('edit', ['one']);
    cmd.nextEdit();
    cmd.nextEdit();
    expect(edit.selected()).toEqual(['one']);
  });

  it('selects nothing where there is nothing to grade', () => {
    const bare = applyEdits(film(), [{ op: 'removeClip', id: 'layer' }]);
    const { player, selected } = stage('color', ['two'], 100, bare);
    cmd.nextEdit();
    expect([player.frame, selected()]).toEqual([201, []]);
  });
});
