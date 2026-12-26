import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  DEFAULT_TEXT,
  emptyProject,
  makeClip,
  makeTrack,
  slipClips,
  type Edit,
} from '@tandem/core';
import { slipFrom, stands, whyLost } from '../src/features/timeline/holding';

/** Two shots side by side, a cut between them, and a title on the track above. */
function fixture() {
  const v1 = makeTrack('video', 0);
  const v2 = makeTrack('video', 1, 'Titles');
  const left = makeClip('video', v1.id, { name: 'left', assetId: 'film', start: 0, duration: 100 });
  const right = makeClip('video', v1.id, {
    name: 'right',
    assetId: 'film',
    start: 100,
    duration: 100,
    sourceIn: 5,
  });
  const text = { ...DEFAULT_TEXT, content: 'Hello there' };
  const title = makeClip('text', v2.id, { name: 'Text', start: 20, duration: 50, text });
  const p = applyEdits(emptyProject(), [
    { op: 'addTrack', track: v1 },
    { op: 'addTrack', track: v2 },
    {
      op: 'addAsset',
      asset: { ...ASSET_DEFAULTS, id: 'film', name: 'film.mp4', kind: 'video', duration: 60 },
    },
    ...[left, right, title].map((clip) => ({ op: 'addClip', clip }) as const),
  ]);
  return { p, v1, v2, left, right, title };
}

describe('what a drag holds', () => {
  it('is held for as long as it is there to be changed', () => {
    const f = fixture();
    const held = [f.left, f.title];
    const after = (...edits: Edit[]) => applyEdits(f.p, edits);
    expect(whyLost(f.p, held)).toBeNull();
    // Moved, trimmed or renamed by somebody else, it is still the clip that is held.
    const moved = after({ op: 'updateClip', id: f.left.id, patch: { start: 300, duration: 20 } });
    expect(whyLost(moved, held)).toBeNull();
    // Of a clip that is gone the drag says nothing: who took it is told by `watchTaken`.
    for (const { id } of held) expect(whyLost(after({ op: 'removeClip', id }), held)).toEqual({ say: null });
    const lock = (id: string) => after({ op: 'updateTrack', id, patch: { locked: true } });
    expect(whyLost(lock(f.v1.id), held)).toEqual({ say: 'V1 is locked now.' });
    expect(whyLost(lock(f.v2.id), held)).toEqual({ say: 'Titles is locked now.' });
    // One that is still there, and has only gone to a track that is locked, is not told of elsewhere.
    const away = applyEdits(lock(f.v2.id), [
      { op: 'updateClip', id: f.left.id, patch: { trackId: f.v2.id, start: 300 } },
    ]);
    expect(whyLost(away, [f.left])).toEqual({ say: 'Titles is locked now.' });
    expect(whyLost(lock(f.v2.id), [f.left])).toBeNull();
  });

  it('is a cut only while the two clips touch', () => {
    const f = fixture();
    const cuts = [[f.left.id, f.right.id]] as [string, string][];
    expect(stands(f.p, cuts[0])).toBe(true);
    expect(whyLost(f.p, [f.right], cuts)).toBeNull();
    const apart = applyEdits(f.p, [{ op: 'updateClip', id: f.right.id, patch: { start: 120 } }]);
    expect(stands(apart, cuts[0])).toBe(false);
    expect(whyLost(apart, [f.right], cuts)).toEqual({ say: 'That cut is no longer there.' });
    expect(whyLost(apart, [f.right])).toBeNull();
    const alone = applyEdits(f.p, [{ op: 'removeClip', id: f.left.id }]);
    expect(stands(alone, cuts[0])).toBe(false);
  });
});

describe('a slip', () => {
  it('counts from what was taken hold of, whoever else slips the clip meanwhile', () => {
    const f = fixture();
    const other = applyEdits(f.p, slipClips(f.p, [f.right.id], 60));
    expect(other.clips[f.right.id].sourceIn).toBe(7);
    const mine = applyEdits(other, slipClips(slipFrom(other, [f.right]), [f.right.id], 30));
    expect(mine.clips[f.right.id].sourceIn).toBe(6);
    expect(slipFrom(f.p, [f.right])).toBe(f.p);
  });

  it('takes a clip that was trimmed since as it is now', () => {
    const f = fixture();
    const trimmed = applyEdits(f.p, [
      { op: 'updateClip', id: f.right.id, patch: { start: 130, duration: 70, sourceIn: 6 } },
    ]);
    expect(slipFrom(trimmed, [f.right])).toBe(trimmed);
    const gone = applyEdits(f.p, [{ op: 'removeClip', id: f.right.id }]);
    expect(slipFrom(gone, [f.right])).toBe(gone);
  });
});
