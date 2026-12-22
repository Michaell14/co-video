/**
 * Media that is used only two levels down: by a clip inside a compound clip that is inside
 * another. From whichever timeline is open it counts as used, it is not offered as unused, it is
 * fetched with the rest of the edit, and a replacement reaches the clip. The same holds while the
 * track the clip is on is gone for the moment.
 */
import { describe, expect, it } from 'vitest';
import { MAIN, everyClip, viewOf, type ID, type ProjectStore } from '@tandem/core';
import { assetUsed, removalEdits, unusedAssets } from '../src/features/library/pool';
import { byUrgency, repointEdits } from '../src/session/transfers';
import { compound, staged } from './compound-stage';

/** “Scene” on the main timeline, and inside it a compound clip of `b`, the one clip graded with the LUT. */
function nested(): { store: ProjectStore; outer: ID; inner: ID } {
  const { store, seq } = staged();
  store.look(seq);
  const made = compound(store, ['b'], 'Shot');
  store.look(MAIN);
  return { store, outer: seq, inner: made.seq };
}

const ids = (assets: { id: ID }[]): ID[] => assets.map((a) => a.id).sort();

describe('a file that only a clip two levels down uses', () => {
  it('is in use from every timeline, and is not offered as unused', () => {
    const { store, outer, inner } = nested();
    expect(Object.keys(viewOf(store.root(), inner).clips)).toEqual(['b']);
    for (const view of [MAIN, outer, inner]) {
      store.look(view);
      const p = store.get();
      expect(assetUsed(p, 'lut'), view).toBe(true);
      expect(ids(unusedAssets(p, store.hiddenClips())), view).toEqual(['spare']);
    }
  });

  it('stays when the unused media is removed from the main timeline', () => {
    const { store, inner } = nested();
    store.commit(removalEdits(store.get(), ids(unusedAssets(store.get(), store.hiddenClips()))));
    expect(Object.keys(store.root().assets).sort()).toEqual(['inner', 'lut', 'outer']);
    expect(viewOf(store.root(), inner).clips.b.grade?.lutId).toBe('lut');
  });

  it('is not offered as unused while the track of its clip is gone', () => {
    const { store, outer, inner } = nested();
    const track = viewOf(store.root(), inner).clips.b.trackId;
    store.commit([{ op: 'removeTrack', id: track }]);
    expect(Object.keys(viewOf(store.root(), inner).clips)).toEqual([]);
    expect(store.hiddenClips().map((c) => c.id)).toEqual(['b']);
    for (const view of [MAIN, outer, inner]) {
      store.look(view);
      expect(ids(unusedAssets(store.get(), store.hiddenClips())), view).toEqual(['spare']);
    }
  });

  it('is replaced under the clip, and removed with its use, from the main timeline', () => {
    const { store, inner } = nested();
    store.commit(repointEdits(store.get(), 'lut', 'spare'));
    expect(viewOf(store.root(), inner).clips.b.grade?.lutId).toBe('spare');
    store.commit(removalEdits(store.get(), ['spare']));
    expect(viewOf(store.root(), inner).clips.b.grade?.lutId ?? null).toBeNull();
    store.commit(removalEdits(store.get(), ['inner']));
    expect(everyClip(store.root()).some((c) => c.assetId === 'inner')).toBe(false);
    expect(Object.keys(viewOf(store.root(), inner).clips)).toEqual([]);
  });

  it('is fetched before the files that nothing uses', () => {
    const { store } = nested();
    for (const playhead of [0, 230]) {
      const order = Object.values(store.get().assets)
        .sort(byUrgency(store.get(), playhead))
        .map((asset) => asset.id);
      expect(order.indexOf('inner'), `${order}`).toBeLessThan(order.indexOf('spare'));
      expect(order.indexOf('lut'), `${order}`).toBeLessThan(order.indexOf('spare'));
    }
  });
});
