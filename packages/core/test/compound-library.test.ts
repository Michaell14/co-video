import { describe, expect, it } from 'vitest';
import {
  COMPOUND_MISSING,
  COMPOUND_TOO_LARGE,
  DUPLICATE_LIMIT,
  MAIN,
  MAX_NEST,
  NEST_DEEP,
  NEST_LOOP,
  above,
  addAssetToTimeline,
  addCompoundToTimeline,
  applyEdits,
  below,
  deleteSequence,
  deleteUnusedSequences,
  duplicateSequence,
  everySequence,
  findClip,
  framesToSeconds,
  innerFrameAt,
  instanceState,
  instancesOf,
  makeClip,
  makeIndependent,
  pasteClips,
  reaches,
  renameSequence,
  rootOf,
  sequenceSpan,
  tracksOf,
  viewOf,
} from '../src';
import type { Clip, Edit, ID, Project } from '../src';
import {
  MEDIA,
  NOW,
  clip,
  done,
  editsOf,
  graph,
  ladder,
  make,
  put,
  random,
  refusal,
  stage,
  wellFormed,
} from './compound-helpers';

/** A compound clip "Scene" of a shot with its sound and a title, frames 40 to 120, then deleted from the timeline. */
function library(): { p: Project; seq: ID } {
  const m = make(
    put(
      stage(),
      clip('shot', 'video', 'v1', 40, 50, { linkId: 'take' }),
      clip('sound', 'audio', 'a1', 40, 50, { linkId: 'take' }),
      clip('title', 'text', 'v2', 60, 60),
    ),
    ['shot', 'title'],
    'Scene',
  );
  const p = applyEdits(
    m.q,
    m.created.map((id): Edit => ({ op: 'removeClip', id })),
  );
  return { p, seq: m.seq };
}

/** Place the sequence, which must go through, and give the project and the two halves. */
function place(p: Project, seq: ID, o: Parameters<typeof addCompoundToTimeline>[2]) {
  const r = done(addCompoundToTimeline(p, seq, o));
  const q = applyEdits(p, r.edits);
  const halves = r.created.map((id) => q.clips[id]);
  return {
    ...r,
    q,
    pic: halves.find((c) => c.type === 'video'),
    snd: halves.find((c) => c.type === 'audio'),
  };
}

describe('placing a compound clip from the library', () => {
  it('shows all the sequence holds now, from the frame it is dropped at', () => {
    const { p, seq } = library();
    const r = place(p, seq, { frame: 300 });
    wellFormed(r.q);
    const half = {
      seqId: seq,
      assetId: null,
      start: 300,
      duration: 80,
      sourceIn: framesToSeconds(40, p.settings),
      name: '',
    };
    expect(r.pic).toMatchObject({ ...half, type: 'video', trackId: 'v1' });
    expect(r.snd).toMatchObject({ ...half, type: 'audio', trackId: 'a1' });
    expect(r.pic?.linkId).toBeTruthy();
    expect(r.pic?.linkId).toBe(r.snd?.linkId);
    expect(instanceState(r.q, r.pic as Clip)).toBe('ok');
    // From the first frame of the contents to the last.
    expect(innerFrameAt(r.pic as Clip, 0, r.q)).toBe(40);
    expect(innerFrameAt(r.pic as Clip, 79, r.q)).toBe(119);
    expect(sequenceSpan(r.q, seq)).toEqual({ start: 40, end: 120 });
    // The sequence is not changed by being shown once more.
    expect(r.q.sequences[seq]).toBe(p.sequences[seq]);
  });

  it('follows the contents as they are now, not as they were when it was made', () => {
    const { p, seq } = library();
    const inside = viewOf(p, seq);
    const longer = rootOf(put(inside, clip('more', 'video', inside.clips.shot.trackId, 0, 20)));
    const r = place(longer, seq, { frame: 0 });
    expect(r.pic).toMatchObject({ start: 0, duration: 120, sourceIn: 0 });
    // Without the sound inside, there is no sound to place, and no link.
    const silent = rootOf(applyEdits(inside, [{ op: 'removeClip', id: 'sound' }]));
    const s = place(silent, seq, { frame: 0 });
    expect(s.created).toHaveLength(1);
    expect(s.pic).toMatchObject({ type: 'video', linkId: null });
    // And with only the sound, no picture.
    const blind = rootOf(
      applyEdits(inside, [
        { op: 'removeClip', id: 'shot' },
        { op: 'removeClip', id: 'title' },
      ]),
    );
    const b = place(blind, seq, { frame: 0 });
    expect(b.created).toHaveLength(1);
    expect(b.snd).toMatchObject({ type: 'audio', linkId: null, duration: 50 });
  });

  it('goes on the tracks a media file of that length would go on', () => {
    const { p, seq } = library();
    const busy = put(p, clip('held', 'video', 'v1', 320, 10), clip('heldS', 'audio', 'a1', 250, 60));
    const asset = { ...MEDIA, id: 'same-length', duration: 80 / 30 };
    for (const o of [
      { frame: 300 },
      { frame: 300, videoTrackId: 'v1' },
      { frame: 300, videoTrackId: 'v3', audioTrackId: 'a1' },
      { frame: 0 },
    ]) {
      const r = place(busy, seq, o);
      const file = addAssetToTimeline({ ...busy, assets: { ...busy.assets, [asset.id]: asset } }, asset, o);
      const q = applyEdits(busy, file.edits);
      const tracks = (ids: ID[], v: Project): string[] => ids.map((id) => v.clips[id].trackId);
      expect(tracks(r.created, r.q), JSON.stringify(o)).toEqual(tracks(file.created, q));
    }
    // Nothing asked for: the first tracks with room.
    const free = place(busy, seq, { frame: 300 });
    expect([free.pic?.trackId, free.snd?.trackId]).toEqual(['v2', 'a2']);
    expect(free.q.clips.held).toBe(busy.clips.held);
    // A track asked for: there, over what lies there.
    const over = place(busy, seq, { frame: 300, videoTrackId: 'v1' });
    expect(over.pic?.trackId).toBe('v1');
    expect(over.q.clips.held).toBeUndefined();
  });

  it('gets new tracks when none has room, added before the clips that go on them', () => {
    const { p, seq } = library();
    const full = put(
      p,
      clip('h1', 'video', 'v1', 0, 900),
      clip('h2', 'video', 'v2', 0, 900),
      clip('h3', 'video', 'v3', 0, 900),
      clip('s1', 'audio', 'a1', 0, 900),
      clip('s2', 'audio', 'a2', 0, 900),
    );
    const r = place(full, seq, { frame: 300 });
    wellFormed(r.q);
    expect(r.edits.map((e) => e.op)).toEqual(['addTrack', 'addTrack', 'addClip', 'addClip']);
    expect(tracksOf(r.q).video.at(-1)?.id).toBe(r.pic?.trackId);
    expect(tracksOf(r.q).audio.at(-1)?.id).toBe(r.snd?.trackId);
    for (const id of ['h1', 'h2', 'h3', 's1', 's2']) expect(r.q.clips[id]).toBe(full.clips[id]);
  });

  it('begins on a whole frame, and not before the timeline does', () => {
    const { p, seq } = library();
    expect(place(p, seq, { frame: -20 }).pic?.start).toBe(0);
    expect(place(p, seq, { frame: 12.6 }).pic?.start).toBe(13);
  });

  it('goes into the sequence being edited, inside another compound clip', () => {
    const { p, seq } = library();
    const other = make(put(p, clip('far', 'video', 'v1', 0, 30)), ['far'], 'Other');
    const inside = viewOf(other.q, other.seq);
    const r = place(inside, seq, { frame: 100 });
    wellFormed(r.q);
    for (const id of r.created) expect(findClip(r.q, id)?.seq).toBe(other.seq);
    for (const e of editsOf(r.edits, 'addTrack')) expect(e.track.seq).toBe(other.seq);
    expect(rootOf(r.q).clips).toBe(other.q.clips);
    expect(below(r.q, other.seq)).toBe(1);
  });

  describe('is refused', () => {
    it('inside itself, and inside anything it shows', () => {
      const p = graph({ [MAIN]: ['a'], a: ['b'], b: [] });
      const sentence = 'A compound clip cannot be placed inside itself.';
      expect(NEST_LOOP).toBe(sentence);
      expect(refusal(addCompoundToTimeline(viewOf(p, 'a'), 'a', { frame: 0 }))).toBe(sentence);
      // `a` shows `b`: inside `b`, `a` would show itself.
      expect(refusal(addCompoundToTimeline(viewOf(p, 'b'), 'a', { frame: 0 }))).toBe(sentence);
      // The main timeline goes into nothing.
      expect(refusal(addCompoundToTimeline(viewOf(p, 'b'), MAIN, { frame: 0 }))).toBe(sentence);
      // The other way round is fine: `b` once more inside `a`, or on the main timeline.
      expect(place(viewOf(p, 'a'), 'b', { frame: 500 }).created).toHaveLength(1);
      expect(place(p, 'b', { frame: 500 }).created).toHaveLength(1);
    });

    it('one level deeper than compound clips go, and not one before', () => {
      // main > s1 > s2 > s3, and beside them `x`, and `y` which shows `z`.
      const p = graph({ [MAIN]: ['s1'], s1: ['s2'], s2: ['s3'], s3: [], x: [], y: ['z'], z: [] });
      const three = viewOf(p, 's3');
      expect(above(p, 's3')).toBe(MAX_NEST - 1);
      // `x` in `s3` is the fourth level: allowed.
      const r = place(three, 'x', { frame: 500 });
      expect(above(r.q, 'x')).toBe(MAX_NEST);
      // `y` in `s3` would put `z` on a fifth.
      expect(refusal(addCompoundToTimeline(three, 'y', { frame: 500 }))).toBe(
        'Compound clips can be nested 4 deep at most.',
      );
      expect(place(viewOf(p, 's2'), 'y', { frame: 500 }).created).toHaveLength(1);
      // And nothing more goes into the fourth level.
      const deep = ladder(MAX_NEST);
      const four = viewOf(graph({ ...ladderHolds(MAX_NEST), x: [] }), `s${MAX_NEST}`);
      expect(refusal(addCompoundToTimeline(four, 'x', { frame: 500 }))).toBe(NEST_DEEP);
      expect(above(deep, `s${MAX_NEST}`)).toBe(MAX_NEST);
    });

    it('when there is no such sequence', () => {
      const { p } = library();
      expect(refusal(addCompoundToTimeline(p, 'gone', { frame: 0 }))).toBe(
        'The compound clip this shows no longer exists.',
      );
    });

    it('when the sequence is empty, and names it', () => {
      const { p, seq } = library();
      const emptied = applyEdits(
        p,
        ['shot', 'sound', 'title'].map((id): Edit => ({ op: 'removeClip', id })),
      );
      expect(refusal(addCompoundToTimeline(emptied, seq, { frame: 0 }))).toBe(
        '“Scene” is empty. Open it and add clips first.',
      );
    });
  });
});

/** What `ladder(n)` is put together from. */
function ladderHolds(n: number): Record<ID, ID[]> {
  const holds: Record<ID, ID[]> = { [MAIN]: ['s1'] };
  for (let i = 1; i <= n; i++) holds[`s${i}`] = i < n ? [`s${i + 1}`] : [];
  return holds;
}

describe('pasting compound clips', () => {
  it('pastes another clip that shows the same sequence', () => {
    const { p, seq } = library();
    const placed = place(p, seq, { frame: 0 });
    const copied = placed.created.map((id) => placed.q.clips[id]);
    const r = pasteClips(placed.q, copied, 400);
    expect(r).toMatchObject({ leftOut: 0, notes: [] });
    const q = applyEdits(placed.q, r.edits);
    expect(r.created).toHaveLength(2);
    for (const id of r.created) {
      expect(q.clips[id]).toMatchObject({
        seqId: seq,
        start: 400,
        duration: 80,
        sourceIn: copied[0].sourceIn,
      });
    }
    // The pasted picture and sound are linked to each other, not to the ones copied.
    const [a, b] = r.created.map((id) => q.clips[id]);
    expect(a.linkId).toBeTruthy();
    expect(a.linkId).toBe(b.linkId);
    expect(a.linkId).not.toBe(copied[0].linkId);
    expect(instancesOf(q, seq)).toHaveLength(4);
    expect(q.sequences[seq]).toBe(placed.q.sequences[seq]);
  });

  it('leaves out one whose sequence the project does not have, and says why', () => {
    const { p } = library();
    const foreign = [
      makeClip('video', 'v1', { id: 'f1', seqId: 'elsewhere', start: 10, duration: 40, linkId: 'l' }),
      makeClip('audio', 'a1', { id: 'f2', seqId: 'elsewhere', start: 10, duration: 40, linkId: 'l' }),
    ];
    const r = pasteClips(p, foreign, 0);
    expect(r).toEqual({
      edits: [],
      created: [],
      leftOut: 2,
      notes: ['Compound clips cannot be pasted into another project.'],
    });
    // Ordinary clips copied with it are pasted, where they would have been.
    const mixed = pasteClips(p, [...foreign, clip('plain', 'video', 'v2', 30, 20)], 100);
    expect(mixed.leftOut).toBe(2);
    expect(mixed.notes).toEqual(['Compound clips cannot be pasted into another project.']);
    expect(mixed.created).toHaveLength(1);
    const q = applyEdits(p, mixed.edits);
    expect(q.clips[mixed.created[0]]).toMatchObject({ start: 100, duration: 20, trackId: 'v2' });
  });

  it('leaves out one that would lie inside itself, and says why', () => {
    const p = graph({ [MAIN]: ['a'], a: ['b'], b: [] });
    const copied = [p.clips['main>a']];
    for (const view of ['a', 'b']) {
      const r = pasteClips(viewOf(p, view), copied, 300);
      expect(r).toEqual({
        edits: [],
        created: [],
        leftOut: 1,
        notes: ['A compound clip cannot be placed inside itself.'],
      });
    }
    expect(pasteClips(p, copied, 300)).toMatchObject({ leftOut: 0, notes: [] });
  });

  it('leaves out one that would lie too deep, at the level where placing one is refused', () => {
    const p = graph({ [MAIN]: ['s1', 'x', 'y'], s1: ['s2'], s2: ['s3'], s3: [], x: [], y: ['z'], z: [] });
    const three = viewOf(p, 's3');
    // `x` goes in as the fourth level.
    const ok = pasteClips(three, [p.clips['main>x']], 500);
    expect(ok).toMatchObject({ leftOut: 0, notes: [] });
    expect(above(applyEdits(three, ok.edits), 'x')).toBe(MAX_NEST);
    // `y` brings a fifth.
    expect(pasteClips(three, [p.clips['main>y']], 500)).toEqual({
      edits: [],
      created: [],
      leftOut: 1,
      notes: ['Compound clips can be nested 4 deep at most.'],
    });
    // One level up it goes in. And every reason is given once, however many clips it was for.
    expect(pasteClips(viewOf(p, 's2'), [p.clips['main>y']], 500).leftOut).toBe(0);
    const both = pasteClips(
      three,
      [p.clips['main>y'], p.clips['main>s1'], p.clips['main>x'], p.clips['main>y']],
      500,
    );
    expect(both.leftOut).toBe(3);
    expect(both.notes).toEqual([NEST_DEEP, NEST_LOOP]);
    expect(both.created).toHaveLength(1);
  });
});

describe('copying a sequence in the library', () => {
  it('makes a sequence called "‹name› copy" with the same tracks and clips under new ids', () => {
    const { p, seq } = library();
    const r = done(duplicateSequence(p, seq, NOW + 5));
    const q = applyEdits(p, r.edits);
    wellFormed(q);
    expect(r.edits[0]).toEqual({
      op: 'addSequence',
      sequence: { id: r.seq, name: 'Scene copy', createdAt: NOW + 5 },
    });
    const [from, to] = [q.sequences[seq], q.sequences[r.seq]];
    expect(from).toBe(p.sequences[seq]);
    const strip = ({ id: _id, trackId: _t, linkId: _l, ...rest }: Clip) => rest;
    const byStart = (a: Clip, b: Clip): number => a.type.localeCompare(b.type) || a.start - b.start;
    expect(Object.values(to.clips).sort(byStart).map(strip)).toEqual(
      Object.values(from.clips).sort(byStart).map(strip),
    );
    // No id is shared: not of a clip, not of a track.
    for (const id of Object.keys(to.clips)) expect(from.clips[id]).toBeUndefined();
    for (const id of Object.keys(to.tracks)) expect(from.tracks[id]).toBeUndefined();
    // Each track is the one it was copied from, in the new sequence; each clip is on the copy of its track.
    const tracks = (v: Project) => [...tracksOf(v).video, ...tracksOf(v).audio];
    const [a, b] = [tracks(viewOf(q, seq)), tracks(viewOf(q, r.seq))];
    expect(b.map(({ id: _id, seq: _seq, ...rest }) => rest)).toEqual(
      a.map(({ id: _id, seq: _seq, ...rest }) => rest),
    );
    for (const c of Object.values(to.clips)) {
      const original = Object.values(from.clips).find(
        (x) => x.type === c.type && x.start === c.start,
      ) as Clip;
      expect(b.findIndex((t) => t.id === c.trackId)).toBe(a.findIndex((t) => t.id === original.trackId));
    }
    // What was linked is linked, with a link of its own.
    const links = Object.values(to.clips).map((c) => c.linkId);
    expect(links.filter(Boolean)).toHaveLength(2);
    expect(new Set(links.filter(Boolean)).size).toBe(1);
    expect(links).not.toContain('take');
    // Nothing shows the copy yet.
    expect(instancesOf(q, r.seq)).toEqual([]);
  });

  it('leaves a compound clip inside showing the sequence it showed', () => {
    const p = graph({ [MAIN]: ['a'], a: ['b'], b: [] });
    const r = done(duplicateSequence(p, 'a', NOW));
    const q = applyEdits(p, r.edits);
    const nested = Object.values(q.sequences[r.seq].clips).filter((c) => c.seqId != null);
    expect(nested.map((c) => c.seqId)).toEqual(['b']);
    expect(Object.keys(everySequence(q)).sort()).toEqual([MAIN, 'a', 'b', r.seq].sort());
    expect(instancesOf(q, 'b')).toHaveLength(2);
  });

  it('keeps the name within 200 characters', () => {
    const { p, seq } = library();
    const long = applyEdits(p, [{ op: 'updateSequence', id: seq, patch: { name: 'x'.repeat(200) } }]);
    const r = done(duplicateSequence(long, seq, NOW));
    const name = applyEdits(long, r.edits).sequences[r.seq].name;
    expect(name).toHaveLength(200);
    expect(name.endsWith(' copy')).toBe(true);
  });

  /** A project whose sequence `big` holds `count` clips. */
  function big(count: number): Project {
    const p = graph({ [MAIN]: ['big'], big: [] }, ['big']);
    const s = p.sequences.big;
    const [trackId] = Object.keys(s.tracks);
    const clips: Record<ID, Clip> = {};
    for (let i = 0; i < count; i++) {
      const c = makeClip('video', trackId, { id: `c${i}`, assetId: MEDIA.id, start: i * 2, duration: 2 });
      clips[c.id] = c;
    }
    return { ...p, sequences: { ...p.sequences, big: { ...s, clips } } };
  }

  it('copies a sequence of 5,000 clips, and refuses one of 5,001', () => {
    expect(DUPLICATE_LIMIT).toBe(5000);
    const most = done(duplicateSequence(big(5000), 'big', NOW));
    expect(editsOf(most.edits, 'addClip')).toHaveLength(5000);
    expect(refusal(duplicateSequence(big(5001), 'big', NOW))).toBe(
      'This compound clip is too large to duplicate.',
    );
    expect(refusal(makeIndependent(big(5001), 'main>big', NOW))).toBe(COMPOUND_TOO_LARGE);
  });

  it('is refused for a sequence that is not there, and for the main timeline', () => {
    const { p } = library();
    expect(refusal(duplicateSequence(p, 'gone', NOW))).toBe(COMPOUND_MISSING);
    expect(refusal(duplicateSequence(p, MAIN, NOW))).toBe('The compound clip this shows no longer exists.');
  });
});

describe('giving a compound clip contents of its own', () => {
  it('copies the sequence and shows the copy by this clip and the clips linked to it', () => {
    const { p, seq } = library();
    const one = place(p, seq, { frame: 0 });
    const two = place(one.q, seq, { frame: 200 });
    const r = done(makeIndependent(two.q, two.snd?.id as string, NOW));
    const q = applyEdits(two.q, r.edits);
    wellFormed(q);
    expect(q.sequences[r.seq].name).toBe('Scene copy');
    // Asked for by the sound: the picture linked to it follows. Nothing else of them changes.
    for (const half of [two.pic as Clip, two.snd as Clip]) {
      expect(q.clips[half.id]).toEqual({ ...half, seqId: r.seq });
    }
    // The first one goes on showing what it showed.
    for (const id of one.created) expect(q.clips[id]).toBe(two.q.clips[id]);
    expect(q.sequences[seq]).toBe(two.q.sequences[seq]);
    expect(
      instancesOf(q, seq)
        .map((i) => i.clip.id)
        .sort(),
    ).toEqual([...one.created].sort());
    expect(
      instancesOf(q, r.seq)
        .map((i) => i.clip.id)
        .sort(),
    ).toEqual([...two.created].sort());
    // The copy first, then the two clips: one list.
    expect(r.edits[0].op).toBe('addSequence');
    expect(r.edits.slice(-2)).toEqual(
      expect.arrayContaining(
        [two.pic, two.snd].map((c) => ({ op: 'updateClip', id: (c as Clip).id, patch: { seqId: r.seq } })),
      ),
    );
    expect(editsOf(r.edits, 'updateClip')).toHaveLength(2);
    // A change inside the copy shows in the second one only.
    const inside = viewOf(q, r.seq);
    const [first] = Object.values(inside.clips);
    const changed = rootOf(applyEdits(inside, [{ op: 'updateClip', id: first.id, patch: { opacity: 0.2 } }]));
    expect(changed.sequences[seq]).toBe(q.sequences[seq]);
  });

  it('leaves a linked clip that shows something else as it is', () => {
    const p = graph({ [MAIN]: ['a', 'b'], a: [], b: [] });
    const linked = applyEdits(p, [
      { op: 'updateClip', id: 'main>a', patch: { linkId: 'group' } },
      { op: 'updateClip', id: 'main>b', patch: { linkId: 'group' } },
      { op: 'updateClip', id: 'own:main', patch: { linkId: 'group' } },
    ]);
    const r = done(makeIndependent(linked, 'main>a', NOW));
    expect(editsOf(r.edits, 'updateClip')).toEqual([
      { op: 'updateClip', id: 'main>a', patch: { seqId: r.seq } },
    ]);
  });

  it('is refused for a clip that is not a compound clip, on a locked track, or without its sequence', () => {
    const { p, seq } = library();
    const one = place(p, seq, { frame: 0 });
    expect(refusal(makeIndependent(one.q, 'nowhere', NOW))).toBe('Select a compound clip first.');
    const plain = put(one.q, clip('plain', 'video', 'v3', 0, 10));
    expect(refusal(makeIndependent(plain, 'plain', NOW))).toBe('Select a compound clip first.');
    const locked = applyEdits(one.q, [{ op: 'updateTrack', id: 'a1', patch: { locked: true } }]);
    expect(refusal(makeIndependent(locked, one.pic?.id as string, NOW))).toBe('Unlock A1 first.');
    const ghost = put(p, clip('ghost', 'video', 'v1', 0, 50, { assetId: null, seqId: 'gone' }));
    expect(refusal(makeIndependent(ghost, 'ghost', NOW))).toBe(
      'The compound clip this shows no longer exists.',
    );
  });
});

describe('renaming a sequence', () => {
  it('writes the name, trimmed and kept to 200 characters', () => {
    const { p, seq } = library();
    expect(renameSequence(p, seq, '  Opening  ')).toEqual([
      { op: 'updateSequence', id: seq, patch: { name: 'Opening' } },
    ]);
    const [long] = renameSequence(p, seq, 'y'.repeat(300));
    expect(long).toMatchObject({ op: 'updateSequence', patch: { name: 'y'.repeat(200) } });
    expect(applyEdits(p, renameSequence(p, seq, 'Opening')).sequences[seq].name).toBe('Opening');
  });

  it('changes nothing for an empty name, the same name, a missing sequence or the main timeline', () => {
    const { p, seq } = library();
    expect(renameSequence(p, seq, '   ')).toEqual([]);
    expect(renameSequence(p, seq, ' Scene ')).toEqual([]);
    expect(renameSequence(p, 'gone', 'Name')).toEqual([]);
    expect(renameSequence(p, MAIN, 'Name')).toEqual([]);
  });
});

describe('deleting a sequence from the library', () => {
  /** `a` is shown on the main timeline and inside `x`; `a` itself shows `b`, which `x` shows too. */
  const world = (): Project => graph({ [MAIN]: ['a', 'x', 'a'], x: ['a', 'b'], a: ['b'], b: [] });

  it('removes every clip that shows it, in every sequence, with all it holds and its entry', () => {
    const base = world();
    // The second clip on the main timeline that shows `a` needs an id of its own.
    const p = put(base, clip('again', 'audio', 'track:main', 700, 50, { assetId: null, seqId: 'a' }));
    const edits = deleteSequence(p, 'a');
    const q = applyEdits(p, edits);
    wellFormed(q);
    expect(Object.keys(everySequence(q)).sort()).toEqual([MAIN, 'b', 'x'].sort());
    expect(instancesOf(q, 'a')).toEqual([]);
    expect(Object.keys(q.clips).sort()).toEqual(['main>x', 'own:main']);
    expect(Object.keys(q.sequences.x.clips).sort()).toEqual(['own:x', 'x>b']);
    // What it showed stays in the library, with its other clip.
    expect(q.sequences.b).toBe(p.sequences.b);
    expect(instancesOf(q, 'b').map((i) => i.clip.id)).toEqual(['x>b']);

    // Each clip and each track is removed by an edit of its own: the clips that show it, the
    // clips inside, then its tracks, then the entry.
    const gone = editsOf(edits, 'removeClip').map((e) => e.id);
    expect(gone.slice().sort()).toEqual(['a>b', 'again', 'main>a', 'own:a', 'x>a'].sort());
    expect(new Set(gone).size).toBe(gone.length);
    expect(editsOf(edits, 'removeTrack')).toEqual([{ op: 'removeTrack', id: 'track:a' }]);
    expect(edits.at(-1)).toEqual({ op: 'removeSequence', id: 'a' });
    expect(edits.map((e) => e.op)).toEqual([
      ...gone.map(() => 'removeClip'),
      'removeTrack',
      'removeSequence',
    ]);
  });

  it('is the same from every view', () => {
    const p = world();
    const edits = deleteSequence(p, 'a');
    for (const view of ['a', 'b', 'x']) {
      expect(deleteSequence(viewOf(p, view), 'a')).toEqual(edits);
    }
    // Applied while another sequence is open, the whole project comes out the same.
    const whole = applyEdits(p, edits);
    for (const view of ['b', 'x']) {
      const q = applyEdits(viewOf(p, view), edits);
      expect(q.seq).toBe(view);
      expect(rootOf(q).sequences).toEqual(whole.sequences);
    }
  });

  it('removes a sequence that nothing shows', () => {
    const { p, seq } = library();
    const edits = deleteSequence(p, seq);
    expect(
      editsOf(edits, 'removeClip')
        .map((e) => e.id)
        .sort(),
    ).toEqual(['shot', 'sound', 'title']);
    expect(editsOf(edits, 'removeTrack')).toHaveLength(3);
    const q = applyEdits(p, edits);
    expect(Object.keys(everySequence(q))).toEqual([MAIN]);
    expect(q.tracks).toBe(p.tracks);
  });

  it('does nothing for the main timeline or a sequence that is not there', () => {
    const p = world();
    expect(deleteSequence(p, MAIN)).toEqual([]);
    expect(deleteSequence(p, 'gone')).toEqual([]);
  });
});

describe('deleting the sequences that nothing shows', () => {
  // The main timeline leads to `a` and through it to `b`. `c` is shown nowhere. `d` and `e` show
  // only each other. `f` is shown nowhere and shows `g`.
  const world = (): Project =>
    graph({ [MAIN]: ['a'], a: ['b'], b: [], c: [], d: ['e'], e: ['d'], f: ['g'], g: [] });

  it('removes each one the main timeline does not lead to, the ones that only show each other too', () => {
    const p = world();
    const r = deleteUnusedSequences(p, []);
    expect(r.count).toBe(5);
    const q = applyEdits(p, r.edits);
    wellFormed(q);
    expect(Object.keys(everySequence(q)).sort()).toEqual(['a', 'b', MAIN]);
    expect(q.sequences.a).toBe(p.sequences.a);
    expect(q.clips).toBe(p.clips);
    expect(
      editsOf(r.edits, 'removeSequence')
        .map((e) => e.id)
        .sort(),
    ).toEqual(['c', 'd', 'e', 'f', 'g']);
    // With all they hold, clip by clip and track by track, each once.
    const clips = editsOf(r.edits, 'removeClip').map((e) => e.id);
    expect(clips.slice().sort()).toEqual(
      ['d>e', 'e>d', 'f>g', 'own:c', 'own:d', 'own:e', 'own:f', 'own:g'].sort(),
    );
    expect(new Set(clips).size).toBe(clips.length);
    expect(
      editsOf(r.edits, 'removeTrack')
        .map((e) => e.id)
        .sort(),
    ).toEqual(['c', 'd', 'e', 'f', 'g'].map((id) => `track:${id}`));
  });

  it('keeps the ones that are open, and what they lead to', () => {
    const p = world();
    const r = deleteUnusedSequences(p, ['f']);
    expect(r.count).toBe(3);
    expect(Object.keys(everySequence(applyEdits(p, r.edits))).sort()).toEqual(['a', 'b', 'f', 'g', MAIN]);
    expect(deleteUnusedSequences(p, ['d', 'c']).count).toBe(2);
    // The answer does not depend on which sequence is being looked at.
    expect(deleteUnusedSequences(viewOf(p, 'c'), ['c'])).toEqual(deleteUnusedSequences(p, ['c']));
  });

  it('removes nothing when everything is shown', () => {
    const p = graph({ [MAIN]: ['a'], a: ['b'], b: [] });
    expect(deleteUnusedSequences(p, [])).toEqual({ edits: [], count: 0 });
  });

  /** What is to be removed, said the long way: by asking of every sequence what shows it and what leads to it. */
  function theLongWay(p: Project, keep: readonly ID[]): ReturnType<typeof deleteUnusedSequences> {
    const roots = [MAIN, ...keep];
    const gone = Object.values(everySequence(p)).filter(
      (s) => !roots.includes(s.id) && !roots.some((root) => reaches(p, root, s.id)),
    );
    const clips = new Set<ID>();
    for (const s of gone) {
      for (const { clip } of instancesOf(p, s.id)) clips.add(clip.id);
      for (const id of Object.keys(s.clips)) clips.add(id);
    }
    const edits: Edit[] = Array.from(clips, (id): Edit => ({ op: 'removeClip', id }));
    for (const s of gone) for (const id of Object.keys(s.tracks)) edits.push({ op: 'removeTrack', id });
    for (const s of gone) edits.push({ op: 'removeSequence', id: s.id });
    return { edits, count: gone.length };
  }

  it('gives the edits that asking of every sequence by itself gives, in the same order', () => {
    const rnd = random(99);
    let some = 0;
    for (let round = 0; round < 300; round++) {
      const ids = Array.from({ length: 1 + Math.floor(rnd() * 12) }, (_, i) => `s${i}`);
      const holds: Record<ID, ID[]> = {};
      for (const id of [MAIN, ...ids]) holds[id] = ids.filter(() => rnd() < 1.2 / ids.length);
      const p = graph(holds);
      const keep = ids.filter(() => rnd() < 0.1);
      const view = viewOf(p, rnd() < 0.5 ? MAIN : ids[0]);
      const r = deleteUnusedSequences(view, keep);
      expect(r, `round ${round}`).toEqual(theLongWay(view, keep));
      some += r.count;
      for (const id of ids) {
        const one = deleteSequence(view, id);
        expect(one.filter((e) => e.op === 'removeClip').map((e) => (e as { id: ID }).id)).toEqual([
          ...new Set([
            ...instancesOf(view, id).map(({ clip }) => clip.id),
            ...Object.keys(everySequence(view)[id].clips),
          ]),
        ]);
      }
    }
    expect(some).toBeGreaterThan(300);
  });

  it('looks at each sequence a few times, however many there are', () => {
    // Half of them are shown one after another from the main timeline, the other half by nothing.
    const count = 1000;
    const holds: Record<ID, ID[]> = { [MAIN]: [] };
    for (let i = 0; i < count; i++) {
      holds[`s${i}`] = i % 2 === 0 && i > 1 ? [`s${i - 2}`] : [];
      if (i % 50 === 0) holds[MAIN].push(`s${i}`);
    }
    const plain = graph(holds);
    let looks = 0;
    const sequences = Object.fromEntries(
      Object.entries(plain.sequences).map(([id, s]) => [
        id,
        new Proxy(s, {
          get: (of, key) => {
            if (key === 'clips') looks++;
            return Reflect.get(of, key) as unknown;
          },
        }),
      ]),
    );
    const r = deleteUnusedSequences({ ...plain, sequences }, []);
    // The odd ones, and the even ones after the last that the main timeline shows.
    expect(r.count).toBe(500 + 24);
    expect(looks).toBeLessThan(10 * count);
  });
});
