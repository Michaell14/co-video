/** A file that one person takes out of the project while another puts it on the timeline. */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { ASSET_DEFAULTS, addAssetToTimeline, MAIN, ProjectStore, type Asset } from '@tandem/core';
import { removalEdits } from '../src/features/library/pool';
import { broughtBack, LostAssets } from '../src/session/lostAssets';

const picture = (id: string): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.png`,
  kind: 'image',
  width: 64,
  height: 64,
  uploaded: true,
  createdAt: 1,
});

/** Two people with the same project, who hear of each other when `meet` is called. */
function two() {
  const make = () => {
    const doc = new Y.Doc();
    const store = new ProjectStore(doc);
    return { doc, store };
  };
  const a = make();
  a.store.initIfEmpty({});
  a.store.commit([{ op: 'addAsset', asset: picture('x') }]);
  const b = make();
  const meet = (): void => {
    const [fromA, fromB] = [a, b].map(({ doc }) => Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(b.doc, fromA, 'far');
    Y.applyUpdate(a.doc, fromB, 'far');
  };
  meet();
  const people = [a, b].map((one) => ({ ...one, lost: new LostAssets(one.store) }));
  return { a: people[0], b: people[1], meet };
}

const place = (store: ProjectStore): void => {
  const p = store.get();
  store.commit(addAssetToTimeline(p, p.assets.x, { frame: 0 }).edits);
};

describe('a file that is deleted while somebody else uses it', () => {
  it('comes back for both, as it was', () => {
    const { a, b, meet } = two();
    a.store.commit(removalEdits(a.store.get(), ['x']));
    place(b.store);
    meet();
    for (const { store } of [a, b]) {
      expect(store.get().assets).toEqual({});
      expect(Object.values(store.get().clips).map((c) => c.assetId)).toEqual(['x']);
    }
    // Both see to it at once, and it is there once.
    expect(a.lost.bringBack().map((asset) => asset.id)).toEqual(['x']);
    expect(b.lost.bringBack().map((asset) => asset.id)).toEqual(['x']);
    meet();
    for (const { store, lost } of [a, b]) {
      expect(store.get().assets).toEqual({ x: picture('x') });
      expect(lost.bringBack()).toEqual([]);
    }
  });

  it('is nobody’s step to undo: that takes back what the person did last', () => {
    const { a, b, meet } = two();
    a.store.commit(removalEdits(a.store.get(), ['x']));
    place(b.store);
    meet();
    b.lost.bringBack();
    b.store.undo();
    expect(Object.keys(b.store.get().assets)).toEqual(['x']);
    expect(Object.keys(b.store.get().clips)).toEqual([]);
  });

  it('comes back also when the clip is inside a compound clip that nobody looks at', () => {
    const { a, b, meet } = two();
    b.store.commit([
      { op: 'addSequence', sequence: { id: 's1', name: 'Inside', createdAt: 1 } },
      ...addTrackIn(b.store, 's1'),
    ]);
    b.store.look('s1');
    place(b.store);
    b.store.look(MAIN);
    a.store.commit(removalEdits(a.store.get(), ['x']));
    meet();
    expect(b.lost.bringBack().map((asset) => asset.id)).toEqual(['x']);
  });

  it('stays gone where no clip uses it, and where nobody here has ever seen it', () => {
    const { a, b, meet } = two();
    a.store.commit(removalEdits(a.store.get(), ['x']));
    meet();
    expect(b.lost.bringBack()).toEqual([]);

    const again = two();
    again.a.store.commit(removalEdits(again.a.store.get(), ['x']));
    place(again.b.store);
    again.meet();
    // Someone who opens the project only now has nothing to go by.
    expect(new LostAssets(again.b.store).bringBack()).toEqual([]);
  });

  it('is said by its name, or by how many there are', () => {
    expect(broughtBack([picture('x')])).toContain('“x.png” was deleted while a clip used it');
    expect(broughtBack([picture('x'), picture('y')])).toMatch(/^2 files that were deleted/);
  });
});

/** A lane for pictures inside a compound clip. */
function addTrackIn(store: ProjectStore, seq: string) {
  const like = Object.values(store.get().tracks).find((t) => t.kind === 'video')!;
  return [{ op: 'addTrack' as const, track: { ...like, id: 'inner', seq } }];
}
