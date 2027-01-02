/**
 * What means the whole project goes by every timeline of it, whichever compound clip is open: the
 * media pool, the order of transfers, replacing a file, restoring a version, copying a project,
 * the frame rate. Each is run here while a compound clip is open.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  MAIN,
  ProjectStore,
  ReviewStore,
  applyEdits,
  changeFrameRate,
  everyClip,
  fpsOf,
  rootOf,
  sequenceEnd,
  viewOf,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { changeProjectFrameRate, withFrameRate } from '../src/features/inspector/frameRate';
import {
  assetsInUse,
  assetUsed,
  removalEdits,
  removalNotice,
  unusedAssets,
} from '../src/features/library/pool';
import { restoreEdits } from '../src/features/timeline/lostClipEdits';
import { SoundLosses } from '../src/features/timeline/soundLoss';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { byUrgency, keepUploads, repointEdits } from '../src/session/transfers';
import { copyOfProject, projectOfVersion } from '../src/session/whole';
import { contentsOf } from '../src/state/commands';
import { rippleDeleteClips } from '../src/state/edits';
import { commitEdits, withMarkers } from '../src/state/follow';
import { enterSequence, followSequences } from '../src/state/sequences';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { NOW, deck, hostOf, plain, staged, storeOf } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
const ids = (assets: Asset[]): ID[] => assets.map((a) => a.id);
const clipsOf = (p: Project, seq: ID): ID[] => Object.keys(viewOf(p, seq).clips).sort();

afterEach(() => {
  setCurrentSession(null);
  vi.mocked(toast).mockClear();
  ui().set({ seqPath: [], selection: [], selectedTransition: null, preview: null, ppf: 4, scrollX: 0 });
});

describe('the media pool, with a compound clip open', () => {
  it('counts a file as used wherever its clips are', () => {
    const { store, seq } = staged();
    // On the main timeline nothing shows `inner` or the LUT: their clips are inside “Scene”.
    expect(Object.values(store.get().clips).some((c) => c.assetId === 'inner')).toBe(false);
    for (const view of [MAIN, seq]) {
      store.look(view);
      const p = store.get();
      expect([
        assetUsed(p, 'inner'),
        assetUsed(p, 'lut'),
        assetUsed(p, 'outer'),
        assetUsed(p, 'spare'),
      ]).toEqual([true, true, true, false]);
      expect(assetUsed(p, 'constructor')).toBe(false);
    }
  });

  it('says which files are used, with the same set for as long as they are the same', () => {
    const { store, seq } = staged();
    const used = assetsInUse(store.get());
    expect([...used].sort()).toEqual(
      Object.keys(store.get().assets)
        .filter((id) => assetUsed(store.get(), id))
        .sort(),
    );
    // Another timeline is shown, and a clip of it is another one now: the files are the same.
    store.look(seq);
    expect(assetsInUse(store.get())).toBe(used);
    const [id] = Object.keys(store.get().clips);
    store.commit([{ op: 'updateClip', id, patch: { label: '#f00' } }]);
    expect(assetsInUse(store.get())).toBe(used);
    store.look(MAIN);
    store.commit(removalEdits(store.get(), ['outer']));
    expect([...assetsInUse(store.get())].sort()).toEqual([...used].filter((id) => id !== 'outer').sort());
  });

  it('offers for removal only what no timeline uses', () => {
    const { store, seq } = staged();
    expect(ids(unusedAssets(store.get(), store.hiddenClips()))).toEqual(['spare']);
    store.look(seq);
    // From inside, the file that only the main timeline uses is in use all the same.
    expect(ids(unusedAssets(store.get(), store.hiddenClips()))).toEqual(['spare']);
  });

  it('removes unused media without touching what a compound clip uses', () => {
    const { store, seq } = staged();
    store.look(seq);
    const before = store.root();
    const unused = ids(unusedAssets(store.get(), store.hiddenClips()));
    store.commit(removalEdits(store.get(), unused));
    expect(Object.keys(store.get().assets).sort()).toEqual(['inner', 'lut', 'outer']);
    expect(clipsOf(store.get(), seq)).toEqual(['b', 'c', 's', 't']);
    expect(clipsOf(store.get(), MAIN)).toEqual(clipsOf(before, MAIN));
    // One undo brings the file back.
    store.undo();
    expect(store.get().assets.spare).toBeDefined();
  });

  it('counts the clips whose track is gone for the moment, inside a compound clip too', () => {
    const { store, seq } = staged();
    store.look(seq);
    const sound = Object.values(store.get().tracks).find((t) => t.kind === 'audio')!;
    const picture = store.get().clips.b.trackId;
    // The tracks go and their clips stay in the document, shown nowhere.
    store.commit([
      { op: 'removeTrack', id: sound.id },
      { op: 'removeTrack', id: picture },
    ]);
    expect(clipsOf(store.get(), seq)).toEqual(['t']);
    expect(ids(unusedAssets(store.get()))).toEqual(['inner', 'lut', 'spare']);
    expect(ids(unusedAssets(store.get(), store.hiddenClips()))).toEqual(['spare']);
  });

  it('takes a file out of every timeline: its clips go, and a grade loses its LUT', () => {
    const { store, seq } = staged();
    // Asked from the main timeline, which shows none of these clips itself.
    const edits = removalEdits(store.get(), ['inner', 'lut']);
    expect(
      edits
        .filter((e) => e.op === 'removeClip')
        .map((e) => e.id)
        .sort(),
    ).toEqual(['b', 'c', 's']);
    store.commit(edits);
    expect(Object.keys(store.get().assets).sort()).toEqual(['outer', 'spare']);
    expect(clipsOf(store.get(), seq)).toEqual(['t']);
    expect(everyClip(store.get()).some((c) => c.assetId === 'inner' || c.grade?.lutId === 'lut')).toBe(false);

    // The LUT alone: the clip stays and is graded without it.
    const again = staged();
    again.store.look(again.seq);
    again.store.commit(removalEdits(again.store.get(), ['lut']));
    expect(again.store.get().clips.b.grade?.lutId).toBeNull();
    expect(again.store.get().assets.lut).toBeUndefined();
  });

  it('says which timelines out of sight lost something with a file', () => {
    const { store, seq } = staged();
    expect(removalNotice(store.get(), ['inner'])).toBe('Removed “inner.mp4” and its clips in Scene.');
    expect(removalNotice(store.get(), ['lut'])).toBe('Removed “lut.cube” from the grades in Scene.');
    expect(removalNotice(store.get(), ['inner', 'lut', 'spare', 'gone'])).toBe(
      'Removed 3 files and their clips in Scene.',
    );
    // What the open timeline loses can be seen, and a file that nothing uses takes nothing along.
    expect(removalNotice(store.get(), ['outer'])).toBeNull();
    expect(removalNotice(store.get(), ['spare'])).toBeNull();
    expect(removalNotice(plain(), ['inner'])).toBeNull();
    store.look(seq);
    expect(removalNotice(store.get(), ['inner'])).toBeNull();
    expect(removalNotice(store.get(), ['outer'])).toBe(
      'Removed “outer.mp4” and its clips in the main timeline.',
    );
    store.look(MAIN);

    // With a clip of the file on the open timeline as well, and one, two and more others.
    const own = { ...store.root().clips.a, start: 600, assetId: 'inner' };
    store.commit([{ op: 'addClip', clip: { ...own, id: 'a2' } }]);
    expect(removalNotice(store.get(), ['inner'])).toBe('Removed “inner.mp4” and its clips, also in Scene.');
    const more = (name: string, createdAt: number): Edit[] => [
      { op: 'addSequence', sequence: { id: name, name, createdAt } },
      { op: 'addTrack', track: { ...store.root().tracks.v1, id: `${name}-v`, seq: name } },
      { op: 'addClip', clip: { ...own, id: `${name}-c`, trackId: `${name}-v` } },
    ];
    store.commit(more('Beta', NOW + 1));
    expect(removalNotice(store.get(), ['inner'])).toBe(
      'Removed “inner.mp4” and its clips, also in Scene and Beta.',
    );
    store.commit(more('Gamma', NOW + 2));
    expect(removalNotice(store.get(), ['inner'])).toBe(
      'Removed “inner.mp4” and its clips, also in Scene and 2 other timelines.',
    );
    // In the order they were made, whatever order they stand in, after the main timeline.
    store.commit(more('Alpha', NOW - 1));
    expect(removalNotice(store.get(), ['inner'])).toBe(
      'Removed “inner.mp4” and its clips, also in Alpha and 3 other timelines.',
    );
    store.look('Beta');
    expect(removalNotice(store.get(), ['inner'])).toBe(
      'Removed “inner.mp4” and its clips, also in the main timeline and 3 other timelines.',
    );
  });

  it('is as before for a project without compound clips', () => {
    const p = plain();
    expect(ids(unusedAssets(p))).toEqual(['spare']);
    expect(assetUsed(p, 'inner')).toBe(true);
    expect(removalEdits(p, ['outer'])).toEqual([
      { op: 'removeClip', id: 'a' },
      { op: 'removeAsset', id: 'outer' },
    ]);
  });
});

describe('a file that is replaced, with a compound clip open', () => {
  it('is replaced under every clip of every timeline', () => {
    const { store, seq } = staged();
    for (const view of [MAIN, seq]) {
      store.look(view);
      const edits = repointEdits(store.get(), 'inner', 'fresh');
      expect(edits.map((e) => (e.op === 'updateClip' ? e.id : '')).sort()).toEqual(['b', 'c', 's']);
    }
    store.look(seq);
    store.commit([
      ...repointEdits(store.get(), 'lut', 'look2'),
      ...repointEdits(store.get(), 'outer', 'take2'),
    ]);
    expect(store.get().clips.b.grade?.lutId).toBe('look2');
    expect(store.root().clips.a.assetId).toBe('take2');
  });
});

describe('which media is fetched first, with compound clips', () => {
  const order = (p: Project, playhead: number): ID[] =>
    Object.values(p.assets)
      .sort(byUrgency(p, playhead))
      .map((a) => a.id);

  it('goes by where a compound clip shows its contents on the open timeline', () => {
    const { store, pic, snd } = staged();
    // Under the playhead through “Scene”: the file inside and the LUT. Then the file 71 frames back.
    expect(order(store.get(), 230)).toEqual(['inner', 'lut', 'outer', 'spare']);
    // Moved away, the contents are as far off as the compound clip is.
    store.commit([
      { op: 'updateClip', id: pic, patch: { start: 500 } },
      { op: 'updateClip', id: snd, patch: { start: 500 } },
    ]);
    expect(order(store.get(), 150)).toEqual(['outer', 'inner', 'lut', 'spare']);
    const far = byUrgency(store.get(), 150);
    const { inner, outer, lut } = store.get().assets;
    // `b`, with the LUT, begins where the compound clip does, 350 frames on; so does a clip of `inner`.
    expect(far(inner, lut)).toBe(0);
    expect(far(outer, inner)).toBeLessThan(0);
  });

  it('leaves out what a trimmed compound clip does not show', () => {
    const { store, pic, snd } = staged();
    // Only the second half is shown: `b`, which has the LUT, lies before it.
    const half = { start: 260, duration: 60, sourceIn: 260 / 30 };
    store.commit([
      { op: 'updateClip', id: pic, patch: half },
      { op: 'updateClip', id: snd, patch: half },
    ]);
    const urgent = byUrgency(store.get(), 270);
    const { inner, outer, lut, spare } = store.get().assets;
    expect(urgent(inner, outer)).toBeLessThan(0);
    // Still part of the edit, so before a file that nothing uses, and after one on this timeline.
    expect(urgent(outer, lut)).toBeLessThan(0);
    expect(urgent(lut, spare)).toBeLessThan(0);
  });

  it('goes by the timeline that is open, and still wants the rest of the edit before unused files', () => {
    const { store, seq } = staged();
    store.look(seq);
    expect(order(store.get(), 230)).toEqual(['inner', 'lut', 'outer', 'spare']);
    const urgent = byUrgency(store.get(), 230);
    const { outer, spare } = store.get().assets;
    expect(urgent(outer, spare)).toBeLessThan(0);
  });

  it('orders a project without compound clips as it always did', () => {
    const p = plain();
    /** The rule from before compound clips: the nearest clip of the file to the playhead. */
    const before = (playhead: number) => {
      const distance = new Map<string, number>();
      for (const c of Object.values(p.clips)) {
        const d = Math.max(0, c.start - playhead, playhead - (c.start + c.duration - 1));
        for (const id of [c.assetId, c.grade?.lutId]) {
          if (id) distance.set(id, Math.min(distance.get(id) ?? Infinity, d));
        }
      }
      const of = (a: Asset): number => distance.get(a.id) ?? Infinity;
      return (a: Asset, b: Asset) => (of(a) === of(b) ? a.createdAt - b.createdAt : of(a) < of(b) ? -1 : 1);
    };
    const all = Object.values(p.assets);
    for (const playhead of [0, 99, 130, 180, 230, 290, 319, 320, 1000]) {
      for (const a of all) {
        for (const b of all) {
          expect(Math.sign(byUrgency(p, playhead)(a, b)), `${a.id} ${b.id} at ${playhead}`).toBe(
            Math.sign(before(playhead)(a, b)),
          );
        }
      }
    }
  });
});

describe('what replacing the project takes away', () => {
  it('counts the clips and tracks of every timeline, whichever is open', () => {
    const { store, seq } = staged();
    // Main: `a`, `cap` and the two halves of “Scene” on three tracks. Inside: four clips on three.
    expect(contentsOf(store.get())).toEqual({ clips: 8, tracks: 6 });
    store.look(seq);
    expect(contentsOf(store.get())).toEqual({ clips: 8, tracks: 6 });
    expect(contentsOf(plain())).toEqual({ clips: 6, tracks: 3 });
  });
});

describe('a version that is restored', () => {
  /** The document of a store as the server keeps a version of it. */
  const versionOf = (store: ProjectStore): Uint8Array => Y.encodeStateAsUpdate(store.doc);

  it('is read from its main timeline, with everything inside its compound clips', () => {
    const { store, seq } = staged();
    const version = projectOfVersion(versionOf(store));
    expect(version.seq).toBe(MAIN);
    expect(version).toEqual(store.root());
    expect(clipsOf(version, seq)).toEqual(['b', 'c', 's', 't']);
  });

  it('takes the place of every timeline while a compound clip is open, and can be taken back', () => {
    const earlier = storeOf(plain());
    const version = projectOfVersion(versionOf(earlier));
    expect(Object.keys(version.sequences)).toEqual([MAIN]);

    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(230));
    const stop = followSequences(host);
    enterSequence(host, seq, pic);
    // An edit inside, after the version was saved.
    store.commit([{ op: 'updateClip', id: 'b', patch: { name: 'changed since' } }]);

    store.replaceAll(keepUploads(version, store.get()));

    // The compound clip is not part of the version: the person is back on the main timeline.
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    expect(vi.mocked(toast).mock.calls.map(([text]) => text)).toEqual([
      '“Scene” was removed. You are back on the main timeline.',
    ]);
    expect(Object.keys(store.get().sequences)).toEqual([MAIN]);
    expect(clipsOf(store.get(), MAIN)).toEqual(['a', 'b', 'c', 'cap', 's', 't']);
    expect(store.get().clips.b.name).toBe('');
    expect(store.get().clips).toEqual(version.clips);
    expect(store.get().tracks).toEqual(version.tracks);

    // One undo, and all of what was replaced is back: the compound clip with the edit inside it.
    store.undo();
    expect(clipsOf(store.get(), seq)).toEqual(['b', 'c', 's', 't']);
    expect(viewOf(store.get(), seq).clips.b.name).toBe('changed since');
    stop();
  });

  it('keeps the person inside a compound clip that the version has as well', () => {
    const { store, seq, pic } = staged();
    const version = projectOfVersion(versionOf(store));
    const host = hostOf(store, deck(230));
    const stop = followSequences(host);
    enterSequence(host, seq, pic);
    store.commit([{ op: 'removeClip', id: 'c' }]);
    store.commit([{ op: 'updateClip', id: 'a', patch: { start: 0 } }]);

    store.replaceAll(keepUploads(version, store.get()));

    expect(store.looking()).toBe(seq);
    expect(ui().seqPath.map((l) => l.seq)).toEqual([seq]);
    expect(vi.mocked(toast)).not.toHaveBeenCalled();
    expect(clipsOf(store.get(), seq)).toEqual(['b', 'c', 's', 't']);
    expect(store.root().clips.a.start).toBe(100);
    stop();
  });

  it('restores a version from before there were compound clips as it always did', () => {
    const BEFORE = JSON.parse(
      readFileSync(
        new URL('../../../packages/core/test/fixtures/before-sequences.json', import.meta.url),
        'utf8',
      ),
    ) as { update: string };
    const data = new Uint8Array(Buffer.from(BEFORE.update, 'base64'));
    const version = projectOfVersion(data);
    // What a store that knows of nothing else reads of the same document.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, data);
    const asRead = new ProjectStore(doc).get();
    expect(version).toEqual(asRead);
    expect(version.seq).toBe(MAIN);
    expect(Object.keys(version.sequences)).toEqual([MAIN]);
    expect(Object.keys(version.clips).length).toBeGreaterThan(0);
    expect(everyClip(version).every((c) => c.seqId == null)).toBe(true);

    // Restored over a project that has a compound clip open.
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(230));
    const stop = followSequences(host);
    enterSequence(host, seq, pic);
    store.replaceAll(keepUploads(version, store.get()));
    expect(store.looking()).toBe(MAIN);
    expect(store.get().settings).toEqual(version.settings);
    expect(store.get().tracks).toEqual(version.tracks);
    expect(store.get().clips).toEqual(version.clips);
    expect(store.get().markers).toEqual(version.markers);
    expect(Object.keys(store.get().sequences)).toEqual([MAIN]);
    stop();
  });
});

describe('a copy of a project', () => {
  it('has every timeline of it, from whichever of them it is taken', () => {
    const { store, seq } = staged();
    store.commit([{ op: 'updateAsset', id: 'inner', patch: { uploaded: true } }]);
    store.look(seq);
    const copy = copyOfProject(store.get());
    expect(copy.seq).toBe(MAIN);
    expect(copy.settings.name).toBe('Stage copy');
    expect(clipsOf(copy, MAIN)).toEqual(clipsOf(store.root(), MAIN));
    expect(clipsOf(copy, seq)).toEqual(['b', 'c', 's', 't']);
    expect(Object.values(copy.assets).some((a) => a.uploaded)).toBe(false);
    // Written into a document of its own it is the same project under the new name.
    const made = storeOf(copy);
    expect(made.root().clips).toEqual(store.root().clips);
    expect(viewOf(made.get(), seq).clips).toEqual(viewOf(store.get(), seq).clips);
    expect(made.get().sequences[seq].name).toBe('Scene');
  });

  it('is as before for a project without compound clips', () => {
    const p = plain();
    const copy = copyOfProject(p);
    expect(copy).toEqual({ ...p, settings: { ...p.settings, name: 'Stage copy' } });
  });
});

describe('the frame rate, changed while a compound clip is open', () => {
  /** As much of a session as a change of frame rate asks for. */
  function seated() {
    const made = staged();
    const { store, seq, pic } = made;
    const review = new ReviewStore();
    review.add({
      authorId: 'u',
      authorName: 'U',
      authorColor: '#fff',
      frame: 300,
      text: 'here',
      x: null,
      y: null,
    });
    const player = deck(230);
    const session = {
      store,
      review,
      reviewDoc: review.doc,
      player,
      canEdit: true,
      getMeta: () => ({ role: 'owner', newer: false }),
    };
    setCurrentSession(session as unknown as Session);
    player.range = { in: 100, out: 400 };
    enterSequence(session, seq, pic);
    player.seek(245);
    player.setRange({ in: 210, out: 250 });
    return { ...made, session: session as unknown as Session, player, review };
  }
  const starts = (p: Project, seq: ID, which: ID[]): number[] =>
    which.map((id) => viewOf(p, seq).clips[id].start);

  it('re-times every timeline, this person’s place on the open one and what was left behind', () => {
    const { store, seq, pic, session, player, review } = seated();
    expect(fpsOf(store.get().settings)).toBe(30);

    changeProjectFrameRate(session, 60, 1);

    expect(fpsOf(store.get().settings)).toBe(60);
    expect(store.looking()).toBe(seq);
    // Inside and outside alike: every clip at twice the frame.
    expect(starts(store.get(), seq, ['b', 'c', 't', 's'])).toEqual([400, 520, 400, 400]);
    expect(starts(store.get(), MAIN, ['a', 'cap', pic])).toEqual([200, 800, 400]);
    expect(sequenceEnd(store.root())).toBe(920);
    // The comment, which is on the main timeline.
    expect(review.get().map((c) => c.frame)).toEqual([600]);
    // The playhead and the range of the open timeline.
    expect(player.frame).toBe(490);
    expect(player.range).toEqual({ in: 420, out: 500 });
    // And the main timeline as it was left: its playhead, its range and its zoom.
    expect(ui().seqPath).toEqual([
      { seq, via: pic, frame: 460, range: { in: 200, out: 800 }, scrollX: 0, ppf: 2, fitted: false },
    ]);

    // Taken back, everything is where it was.
    store.undo();
    expect(fpsOf(store.get().settings)).toBe(30);
    expect(starts(store.get(), seq, ['b', 'c', 't', 's'])).toEqual([200, 260, 200, 200]);
    expect(starts(store.get(), MAIN, ['a', 'cap', pic])).toEqual([100, 400, 200]);
    expect(review.get().map((c) => c.frame)).toEqual([300]);
    expect(player.frame).toBe(245);
    expect(player.range).toEqual({ in: 210, out: 250 });
    expect(ui().seqPath).toEqual([
      { seq, via: pic, frame: 230, range: { in: 100, out: 400 }, scrollX: 0, ppf: 4, fitted: false },
    ]);
  });
});

describe('a project at another frame rate that takes the place of the open one', () => {
  it('re-times the main timeline’s playhead when the compound clip that was open is not in it', () => {
    const { store, seq, pic } = staged();
    const review = new ReviewStore();
    const player = deck(230);
    player.range = { in: 100, out: 400 };
    const session = {
      store,
      review,
      reviewDoc: review.doc,
      player,
      canEdit: true,
      getMeta: () => ({ role: 'owner', newer: false }),
    } as unknown as Session;
    setCurrentSession(session);
    const stop = followSequences(session);
    enterSequence(session, seq, pic);
    player.seek(245);
    player.setRange({ in: 210, out: 250 });

    // The project as it was before the compound clip, at 60 frames a second.
    const before = plain();
    const at60 = applyEdits(before, changeFrameRate(before, 60, 1));
    withFrameRate(session, () => store.replaceAll(keepUploads(at60, store.get())));

    expect(fpsOf(store.get().settings)).toBe(60);
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    // Back where the main timeline was left, at twice the frame numbers: not at the frame that
    // was showing inside.
    expect(player.frame).toBe(460);
    expect(player.range).toEqual({ in: 200, out: 800 });
    expect(ui().ppf).toBe(2);

    // Taken back, the project is at 30 again with its compound clip, and the playhead follows.
    store.undo();
    expect(fpsOf(store.get().settings)).toBe(30);
    expect(Object.hasOwn(store.get().sequences, seq)).toBe(true);
    expect(store.looking()).toBe(MAIN);
    expect(player.frame).toBe(230);
    expect(player.range).toEqual({ in: 100, out: 400 });
    stop();
  });
});

describe('edits inside a compound clip and what stands on the main timeline', () => {
  it('move neither markers nor comments: a ripple inside closes a gap inside and nothing else', () => {
    const { store, seq } = staged();
    const review = new ReviewStore();
    const seat = { store, review };
    store.commit([
      { op: 'setMarker', marker: { id: 'm', frame: 300, name: 'beat', color: '#f00', note: '' } },
    ]);
    review.add({
      authorId: 'u',
      authorName: 'U',
      authorColor: '#fff',
      frame: 300,
      text: 'here',
      x: null,
      y: null,
    });

    store.look(seq);
    const inside = store.get();
    expect(inside.markers).toEqual({});
    commitEdits(seat, withMarkers(inside, rippleDeleteClips(inside, ['b'])));
    // The ripple did its work inside.
    expect(store.get().clips.b).toBeUndefined();
    expect(store.get().clips.c.start).toBe(200);
    // Frame 300 of the main timeline is not a frame of this one: what stands there stays.
    expect(store.root().markers.m.frame).toBe(300);
    expect(review.get().map((c) => c.frame)).toEqual([300]);

    // The same edit on the main timeline takes both along, as it always did.
    store.look(MAIN);
    const main = store.get();
    commitEdits(seat, withMarkers(main, rippleDeleteClips(main, ['a'])));
    expect(store.get().markers.m.frame).toBe(240);
    expect(review.get().map((c) => c.frame)).toEqual([240]);
  });
});

describe('clips without a track, with a compound clip open', () => {
  it('are given a track of the timeline that is open', () => {
    const { store, seq } = staged();
    store.look(seq);
    const tracks = Object.keys(store.get().tracks);
    store.commit([{ op: 'removeTrack', id: store.get().clips.b.trackId }]);
    const lost = store.hiddenClips();
    expect(lost.map((c) => c.id).sort()).toEqual(['b', 'c']);

    store.commit(restoreEdits(store.get(), lost));

    expect(store.hiddenClips()).toEqual([]);
    expect(clipsOf(store.get(), seq)).toEqual(['b', 'c', 's', 't']);
    const made = store.get().clips.b.trackId;
    expect(tracks).not.toContain(made);
    expect(store.get().tracks[made]).toMatchObject({ kind: 'video', seq });
    // Nothing of it reached the main timeline.
    expect(Object.keys(store.root().tracks).sort()).toEqual(['a1', 'v1', 'v2']);
    expect(clipsOf(store.get(), MAIN)).not.toContain('b');
  });
});

describe('sound a clip was heard to play without', () => {
  const lossOf = (clip: Clip) => ({
    reason: 'decode-error' as const,
    clipId: clip.id,
    assetId: clip.assetId as ID,
    lost: 'stretch' as const,
    at: (clip.start + 10) / 30,
    cause: 'damaged',
  });

  it('is kept while its clip is on any timeline of the project, open or not', () => {
    const { store, seq } = staged();
    const losses = new SoundLosses();
    store.look(seq);
    const inside = store.get();
    expect(losses.note(lossOf(inside.clips.s), inside)).toBe(true);
    expect(losses.of(inside.clips.s, inside)).toHaveLength(1);

    // The project changes, and is followed from its main timeline, where the clip is not.
    store.commit([{ op: 'updateClip', id: 'a', patch: { start: 90 } }]);
    expect(losses.keep(store.root())).toBe(false);
    store.look(MAIN);
    expect(losses.keep(store.get())).toBe(false);
    store.look(seq);
    expect(losses.of(store.get().clips.s, store.get())).toHaveLength(1);

    // Gone from every timeline, it is let go.
    store.commit([{ op: 'removeClip', id: 's' }]);
    expect(losses.keep(store.root())).toBe(true);
  });

  it('is kept and let go as before in a project without compound clips', () => {
    const p = applyEdits(plain(), []);
    const losses = new SoundLosses();
    expect(losses.note(lossOf(p.clips.s), p)).toBe(true);
    expect(losses.keep(p)).toBe(false);
    const without = applyEdits(p, [{ op: 'removeClip', id: 's' }]);
    expect(losses.keep(without)).toBe(true);
    expect(losses.keep(rootOf(without))).toBe(false);
  });
});
