import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMPRESSOR,
  DEFAULT_EQ,
  DEFAULT_GRADE,
  DEFAULT_TEXT,
  MAIN,
  applyEdits,
  clearRegions,
  clipEnd,
  clipsOnTrack,
  derivedId,
  framesToSeconds,
  instancesOf,
  makeEffect,
  makeTransition,
  mediaAt,
  resolveFrame,
  rootOf,
  secondsToFrame,
  takeApart,
  tracksOf,
  viewOf,
  withLook,
} from '../src';
import type { Clip, ClipLayer, Edit, FrameDesc, ID, Layer, Project, Track } from '../src';
import { apart, clip, editsOf, make, put, random, refusal, stage, wellFormed } from './compound-helpers';

/** What shapes the picture or the sound of everything on a track. */
const settings = (t: Track) => ({
  kind: t.kind,
  hidden: t.hidden,
  volume: t.volume,
  pan: t.pan,
  eq: t.eq,
  compressor: t.compressor,
  muted: t.muted,
});

/** A clip without what names it and places it among the tracks. */
const bare = ({ id: _id, trackId: _trackId, linkId: _linkId, ...rest }: Clip) => rest;

/** Move a compound clip, picture and sound, to begin at `start`. */
const moveTo = (p: Project, ids: ID[], start: number): Project =>
  applyEdits(
    p,
    ids.map((id): Edit => ({ op: 'updateClip', id, patch: { start } })),
  );

/** Show only the frames `from` up to `to` of the sequence, counted in its own frames, beginning at `start`. */
const window = (p: Project, ids: ID[], from: number, to: number, start: number): Project =>
  applyEdits(
    p,
    ids.map((id): Edit => ({
      op: 'updateClip',
      id,
      patch: { start, duration: to - from, sourceIn: framesToSeconds(from, p.settings) },
    })),
  );

/** A shot with its sound on V1 and A1, frames 40 to 90, and a title over its second half on V2. */
function scene(tracks: Parameters<typeof stage>[0] = {}): Project {
  return put(
    stage(tracks),
    clip('shot', 'video', 'v1', 40, 50, { linkId: 'take', name: 'Shot' }),
    clip('sound', 'audio', 'a1', 40, 50, { linkId: 'take', name: 'Shot' }),
    clip('title', 'text', 'v2', 60, 60, { name: 'Title' }),
  );
}

describe('taking a compound clip apart', () => {
  it('puts a copy of each clip inside where the compound clip was showing it', () => {
    const m = make(scene(), ['shot', 'title']);
    const [pic, snd] = [m.pic as Clip, m.snd as Clip];
    // The compound clip was moved 100 frames on since it was made.
    const p = moveTo(m.q, m.created, 140);
    const r = apart(p, pic.id);
    wellFormed(r.q);
    const inside = p.sequences[m.seq].clips;
    const root = [pic.id, snd.id].sort()[0];
    const link = derivedId(root, 'take');
    expect(r.q.clips).toEqual({
      [derivedId(pic.id, 'shot')]: {
        ...inside.shot,
        id: derivedId(pic.id, 'shot'),
        trackId: 'v1',
        start: 140,
        linkId: link,
      },
      [derivedId(pic.id, 'title')]: {
        ...inside.title,
        id: derivedId(pic.id, 'title'),
        trackId: 'v2',
        start: 160,
        linkId: null,
      },
      [derivedId(snd.id, 'sound')]: {
        ...inside.sound,
        id: derivedId(snd.id, 'sound'),
        trackId: 'a1',
        start: 140,
        linkId: link,
      },
    });
    expect([...r.created].sort()).toEqual(Object.keys(r.q.clips).sort());
    expect(r.dropped).toEqual([]);
    // Both halves go, then the copies come: nothing else is written.
    expect(r.edits.map((e) => e.op)).toEqual(['removeClip', 'removeClip', 'addClip', 'addClip', 'addClip']);
    expect(
      editsOf(r.edits, 'removeClip')
        .map((e) => e.id)
        .sort(),
    ).toEqual([pic.id, snd.id].sort());
    // The sequence stays in the library as it was.
    expect(r.q.sequences[m.seq]).toBe(p.sequences[m.seq]);
    expect(instancesOf(r.q, m.seq)).toEqual([]);
  });

  it('gives the same edits whoever asks, and whichever half is named', () => {
    const m = make(put(scene(), clip('music', 'audio', 'a2', 50, 60, { name: 'Music' })), [
      'shot',
      'title',
      'music',
    ]);
    const p = window(m.q, m.created, 55, 100, 300);
    const one = takeApart(p, m.pic?.id as string);
    const two = takeApart(p, m.pic?.id as string);
    const other = takeApart(p, m.snd?.id as string);
    expect(two).toEqual(one);
    expect(other).toEqual(one);
    // Every id that is made is worked out from ids that were there.
    const r = apart(p, m.pic?.id as string);
    const made = editsOf(r.edits, 'addTrack').map((e) => e.track);
    expect(made.map((t) => t.id)).toEqual([
      derivedId(m.snd?.id as string, m.q.sequences[m.seq].clips.music.trackId),
    ]);
    for (const e of editsOf(r.edits, 'addClip')) {
      const half = e.clip.type === 'audio' ? m.snd : m.pic;
      const from = Object.values(m.q.sequences[m.seq].clips).find(
        (c) => derivedId(half?.id as string, c.id) === e.clip.id,
      );
      expect(from, e.clip.id).toBeDefined();
    }
    // Applied twice, as it is when two people do it at once, the result is that of once.
    expect(applyEdits(r.q, r.edits).clips).toEqual(r.q.clips);
    expect(applyEdits(r.q, r.edits).tracks).toEqual(r.q.tracks);
  });

  describe('a clip that crosses the first or the last frame shown', () => {
    /**
     * A sequence whose clips are cut by a compound clip that shows its frames 100 to 200: on each
     * track one clip across frame 100, one across frame 200, and on the last one clip across both.
     */
    function cutScene(): { p: Project; seq: ID; pic: Clip; snd: Clip; q: Project } {
      const dissolve = makeTransition('dissolve', 12);
      const wipe = makeTransition('wipe', 8);
      const keys = {
        opacity: [
          { t: 0, v: 0, e: 'linear' as const },
          { t: 30, v: 1, e: 'linear' as const },
          { t: 70, v: 0.5, e: 'linear' as const },
        ],
      };
      const ramp = [
        { m: 10, v: 1 },
        { m: 12, v: 4 },
        { m: 16, v: 0.5 },
      ];
      const text = {
        ...DEFAULT_TEXT,
        animIn: { type: 'fade', duration: 10 },
        animOut: { type: 'fade', duration: 10 },
      };
      const base = put(
        stage({
          v4: { kind: 'video', order: 3 },
          v5: { kind: 'video', order: 4 },
          v6: { kind: 'video', order: 5 },
        }),
        // Fades, and a transition across the cut between the two, at frame 150.
        clip('fadeA', 'video', 'v1', 70, 80, {
          fadeIn: 10,
          fadeOut: 5,
          sourceIn: 3,
          transIn: wipe,
          linkId: 'la',
        }),
        clip('fadeB', 'video', 'v1', 150, 90, {
          transIn: dissolve,
          transOut: wipe,
          fadeOut: 12,
          sourceIn: 20,
        }),
        // Keyframes on one, a ramp on the other.
        clip('keyed', 'shape', 'v2', 60, 80, { keyframes: keys, fadeIn: 60 }),
        clip('ramped', 'video', 'v2', 160, 80, { ramp, sourceIn: 10, speed: 1 }),
        // A reversed clip and one at double speed.
        clip('back', 'video', 'v3', 80, 60, { reverse: true, sourceIn: 5, speed: 0.5 }),
        clip('fast', 'video', 'v3', 180, 60, { speed: 2, sourceIn: 30, keyframes: keys }),
        // Text that animates in and out, across both edges at once.
        clip('words', 'text', 'v4', 50, 200, {
          text,
          fadeIn: 20,
          fadeOut: 20,
          transIn: wipe,
          transOut: wipe,
        }),
        // Sound, linked to the first picture, and a second one that fades across the end.
        clip('soundA', 'audio', 'a1', 70, 80, { fadeIn: 40, fadeOut: 5, sourceIn: 3, linkId: 'la' }),
        clip('soundB', 'audio', 'a1', 190, 40, { fadeIn: 5, fadeOut: 35, volume: -3 }),
        // Clips that lie outside the frames shown, and one that lies inside them whole.
        clip('before', 'video', 'v5', 0, 100),
        clip('whole', 'solid', 'v5', 120, 30, { fadeIn: 5, fadeOut: 5, transIn: wipe, transOut: wipe }),
        clip('after', 'video', 'v5', 200, 50),
        // A ramp across the first frame shown.
        clip('rampHead', 'video', 'v6', 70, 80, { ramp, sourceIn: 10 }),
      );
      const withText = base;
      const m = make(withText, Object.keys(withText.clips));
      const q = window(m.q, m.created, 100, 200, 1000);
      return {
        p: withText,
        seq: m.seq,
        pic: q.clips[m.pic?.id as string],
        snd: q.clips[m.snd?.id as string],
        q,
      };
    }

    it('comes out cut there as an overwrite would cut it', () => {
      const { seq, pic, snd, q } = cutScene();
      const r = apart(q, pic.id);
      // The same cuts made by overwriting, inside the sequence, everything before frame 100 and
      // everything from frame 200.
      const inner = viewOf(q, seq);
      const cleared = Object.keys(inner.tracks).reduce(
        (v, trackId) =>
          applyEdits(
            v,
            clearRegions(v, trackId, [
              [0, 100],
              [200, 10_000],
            ]),
          ),
        inner,
      );
      const expected = Object.values(cleared.clips).map((c) => ({
        ...bare(c),
        start: c.start - 100 + 1000,
      }));
      const got = r.created.map((id) => r.q.clips[id]);
      const order = (a: { type: string; start: number }, b: { type: string; start: number }): number =>
        a.type.localeCompare(b.type) || a.start - b.start;
      expect(got.map(bare).sort(order)).toEqual(expected.sort(order));
      // Each copy is the copy of the clip it shows the rest of.
      for (const c of Object.values(cleared.clips)) {
        const half = c.type === 'audio' ? snd : pic;
        expect(bare(r.q.clips[derivedId(half.id, c.id)])).toEqual({ ...bare(c), start: c.start + 900 });
      }
      expect(r.created).toHaveLength(Object.keys(cleared.clips).length);
    });

    it('keeps what it showed on every frame, and loses what ran across the cut', () => {
      const { p, pic, snd, q } = cutScene();
      const r = apart(q, pic.id);
      const out = (id: ID, half: Clip = pic): Clip => r.q.clips[derivedId(half.id, id)];
      // Clips outside the frames shown do not come out; the one inside comes out whole.
      for (const id of ['before', 'after']) expect(out(id)).toBeUndefined();
      expect(bare(out('whole'))).toEqual({ ...bare(p.clips.whole), start: 1020 });

      // Cut at its head, 30 frames in: begins 30 frames later in its media, has no fade in and
      // no transition in, keeps its end.
      expect(out('fadeA')).toMatchObject({
        start: 1000,
        duration: 50,
        sourceIn: 4,
        fadeIn: 0,
        transIn: null,
        fadeOut: 5,
      });
      // Cut at its tail: keeps its head, the transition across the cut at frame 150 included.
      expect(out('fadeB')).toMatchObject({
        start: 1050,
        duration: 50,
        sourceIn: 20,
        transIn: p.clips.fadeB.transIn,
        transOut: null,
        fadeOut: 0,
      });
      // Keyframes are counted from the clip's first frame, so they move back by what was cut.
      expect(out('keyed').keyframes.opacity.map((k) => k.t)).toEqual([-40, -10, 30]);
      expect(out('keyed')).toMatchObject({ start: 1000, duration: 40, fadeIn: 0 });
      // A ramp stays where it is on the media; a cut at the tail changes only the length.
      expect(out('ramped')).toMatchObject({
        start: 1060,
        duration: 40,
        sourceIn: 10,
        ramp: p.clips.ramped.ramp,
      });
      // Cut at the head, a clip on a ramp begins where its ramp had brought it by then.
      expect(out('rampHead')).toMatchObject({ start: 1000, duration: 50, ramp: p.clips.rampHead.ramp });
      expect(out('rampHead').sourceIn).toBeCloseTo(mediaAt(p.clips.rampHead, 30, p), 9);
      expect(out('rampHead').sourceIn).toBeGreaterThan(11);
      // Keyframes of a clip cut at the tail stay where they are.
      expect(out('fast').keyframes).toEqual(p.clips.fast.keyframes);
      // Reversed, it is the tail that begins in the media: a cut at the head leaves that alone.
      expect(out('back')).toMatchObject({ start: 1000, duration: 40, sourceIn: 5, reverse: true });
      // At double speed a cut at the tail leaves the start alone.
      expect(out('fast')).toMatchObject({ start: 1080, duration: 20, sourceIn: 30, speed: 2 });
      // Text cut at both ends animates neither in nor out.
      const words = out('words');
      expect(words).toMatchObject({
        start: 1000,
        duration: 100,
        fadeIn: 0,
        fadeOut: 0,
        transIn: null,
        transOut: null,
      });
      expect(words.text?.animIn.type).toBe('none');
      expect(words.text?.animOut.type).toBe('none');
      // Sound is cut the same way, by the sound of the compound clip.
      expect(out('soundA', snd)).toMatchObject({
        start: 1000,
        duration: 50,
        sourceIn: 4,
        fadeIn: 0,
        fadeOut: 5,
      });
      expect(out('soundB', snd)).toMatchObject({
        start: 1090,
        duration: 10,
        fadeIn: 5,
        fadeOut: 0,
        volume: -3,
      });
      // Picture and sound that were linked still are.
      expect(out('fadeA').linkId).toBeTruthy();
      expect(out('fadeA').linkId).toBe(out('soundA', snd).linkId);
    });

    it('shows on every frame what the compound clip was showing of it', () => {
      const { seq, pic, q } = cutScene();
      const r = apart(q, pic.id);
      const inner = viewOf(q, seq);
      // Frame 1000 + n outside shows frame 100 + n inside. A transition that the cut took away is
      // gone, so only frames where none ran inside are compared: 112 to 143 and 157 to 190.
      const plain = (layer: Layer): unknown =>
        layer.kind === 'clip'
          ? {
              name: layer.layer.clip.name,
              id: 0,
              local: layer.layer.localFrame,
              at: layer.layer.sourceTime,
              v: layer.layer.v,
            }
          : null;
      for (const n of [12, 20, 30, 43, 57, 70, 80, 90]) {
        const inside = resolveFrame(inner, 100 + n).layers;
        const outside = resolveFrame(r.q, 1000 + n).layers;
        expect(outside.length, `frame ${n}`).toBe(inside.length);
        inside.forEach((layer, i) => {
          if (layer.kind !== 'clip' || outside[i].kind !== 'clip') return;
          const [a, b] = [layer.layer, (outside[i] as { layer: ClipLayer }).layer];
          expect(b.clip.id).toBe(derivedId(pic.id, a.clip.id));
          // Media is at the same second. (A clip without media counts from its own first frame.)
          if (a.clip.type === 'video')
            expect(b.sourceTime, `${a.clip.id} at ${n}`).toBeCloseTo(a.sourceTime, 9);
          expect(b.v).toEqual(a.v);
          expect(plain(outside[i])).not.toBeNull();
        });
      }
    });

    it('unlinks a clip whose other half lay outside the frames shown', () => {
      const p = put(
        stage(),
        clip('pic', 'video', 'v1', 0, 50, { linkId: 'pair' }),
        clip('snd', 'audio', 'a1', 60, 50, { linkId: 'pair' }),
        clip('pad', 'video', 'v2', 0, 120),
      );
      const m = make(p, ['pic', 'pad']);
      const q = window(m.q, m.created, 0, 55, 0);
      const r = apart(q, m.pic?.id as string);
      expect(r.created).toHaveLength(2);
      expect(r.q.clips[derivedId(m.pic?.id as string, 'pic')].linkId).toBeNull();
    });
  });

  it('brings a compound clip inside out as a compound clip', () => {
    // `Inner` is shown inside `Outer`, from frame 10 of it, and `Outer` on the main timeline.
    const first = make(scene(), ['shot'], 'Inner');
    const second = make(
      put(first.q, clip('extra', 'video', 'v3', 40, 50)),
      [...first.created, 'extra'],
      'Outer',
    );
    // The outer one shows frames 50 to 80 of its sequence, in which the inner one begins at 40.
    const p = window(second.q, second.created, 50, 80, 500);
    const r = apart(p, second.pic?.id as string);
    wellFormed(r.q);
    const pic = r.q.clips[derivedId(second.pic?.id as string, first.pic?.id as string)];
    const snd = r.q.clips[derivedId(second.snd?.id as string, first.snd?.id as string)];
    for (const half of [pic, snd]) {
      expect(half).toMatchObject({ seqId: first.seq, assetId: null, start: 500, duration: 30 });
      // It began at frame 40 of `Inner` and was cut 10 frames in.
      expect(secondsToFrame(half.sourceIn, p.settings)).toBe(50);
    }
    expect(pic.linkId).toBeTruthy();
    expect(pic.linkId).toBe(snd.linkId);
    expect(pic.linkId).not.toBe(first.pic?.linkId);
    // The main timeline now shows `Inner` itself, and `Outer` still shows it as before.
    expect(
      instancesOf(r.q, first.seq)
        .map((i) => i.seq)
        .sort(),
    ).toEqual([MAIN, MAIN, second.seq, second.seq].sort());
    expect(r.q.sequences[second.seq]).toBe(p.sequences[second.seq]);
    expect(r.q.sequences[first.seq]).toBe(p.sequences[first.seq]);
  });

  describe('where the picture lands', () => {
    /**
     * A compound clip made of one clip on each of the picture tracks V1, V2 and V3, frames 0 to
     * 50, then moved to `v1` at frame 200 with the tracks changed by `tracks` and `others` added.
     */
    function three(
      tracks: Record<ID, Partial<Track>> = {},
      others: Clip[] = [],
      inner: Record<string, Partial<Track>> = {},
    ) {
      const p = put(
        stage(),
        clip('low', 'video', 'v1', 0, 50, { name: 'low' }),
        clip('mid', 'shape', 'v2', 0, 50, { name: 'mid' }),
        clip('high', 'text', 'v3', 0, 50, { name: 'high' }),
      );
      const m = make(p, ['low', 'mid', 'high']);
      const within = m.q.sequences[m.seq].clips;
      const edits: Edit[] = [];
      for (const [id, patch] of Object.entries(tracks)) edits.push({ op: 'updateTrack', id, patch });
      for (const [name, patch] of Object.entries(inner))
        edits.push({ op: 'updateTrack', id: within[name].trackId, patch });
      const q = put(moveTo(applyEdits(m.q, edits), m.created, 200), ...others);
      const pic = q.clips[m.pic?.id as string];
      const r = apart(q, pic.id);
      wellFormed(r.q);
      const on = (name: string): Track => r.q.tracks[r.q.clips[derivedId(pic.id, name)].trackId];
      const made = editsOf(r.edits, 'addTrack').map((e) => e.track);
      return { q, r, pic, on, made, within, order: tracksOf(r.q).video.map((t) => t.id) };
    }

    it('is the track of the compound clip for the lowest track inside, and the free tracks above it for the rest', () => {
      const { on, made } = three();
      expect([on('low').id, on('mid').id, on('high').id]).toEqual(['v1', 'v2', 'v3']);
      expect(made).toEqual([]);
    });

    it('stays under a track that holds a clip over those frames, however many are free above it', () => {
      // V2 holds a clip from frame 240, which lay over the compound clip: the other two layers get
      // tracks of their own under it, although V3 is free.
      const { on, made, order, pic, within } = three({}, [clip('held', 'video', 'v2', 240, 30)]);
      expect(on('low').id).toBe('v1');
      expect(made).toHaveLength(2);
      expect(on('mid')).toBe(made[0]);
      expect(on('high')).toBe(made[1]);
      expect(made[0]).toMatchObject({
        id: derivedId(pic.id, within.mid.trackId),
        kind: 'video',
        seq: MAIN,
        order: 0.5,
        hidden: false,
        locked: false,
      });
      expect(order).toEqual(['v1', made[0].id, made[1].id, 'v2', 'v3']);
    });

    it('goes past a clip that is not seen, or not over those frames', () => {
      const off = three({}, [clip('held', 'video', 'v2', 240, 30, { enabled: false })]);
      expect([off.on('low').id, off.on('mid').id]).toEqual(['v1', 'v3']);
      expect(off.order).toEqual(['v1', 'v2', 'v3', off.made[0].id]);
      const dark = three({ v2: { hidden: true } }, [clip('held', 'video', 'v2', 240, 30)]);
      expect([dark.on('low').id, dark.on('mid').id]).toEqual(['v1', 'v3']);
      const beside = three({}, [clip('held', 'video', 'v2', 250, 30), clip('held2', 'video', 'v2', 150, 50)]);
      expect([beside.on('low').id, beside.on('mid').id, beside.on('high').id]).toEqual(['v1', 'v2', 'v3']);
      // One on a locked track is seen like any other.
      const locked = three({ v2: { locked: true } }, [clip('held', 'video', 'v2', 240, 30)]);
      expect(locked.order).toEqual(['v1', locked.made[0].id, locked.made[1].id, 'v2', 'v3']);
    });

    it('leaves room under a clip that lies over a layer further up', () => {
      // Two layers that never share a frame, and a clip on V2 over the upper one alone. On V2, where
      // the lower one would have room, it would leave the upper one no place under that clip.
      const p = put(
        stage(),
        clip('low', 'solid', 'v1', 200, 10),
        clip('mid', 'solid', 'v2', 210, 10),
        clip('high', 'solid', 'v3', 220, 30),
      );
      const { q, pic } = make(p, ['low', 'mid', 'high']);
      const over = put(q, clip('over', 'solid', 'v2', 230, 10));
      const r = apart(over, (pic as Clip).id);
      const at = tracksOf(r.q).video.map(({ id }) =>
        clipsOnTrack(r.q, id).map((c) => (c.id === 'over' ? 'over' : [c.start, c.duration])),
      );
      expect(at).toEqual([[[200, 10]], [[210, 10]], [[220, 30]], ['over'], []]);
    });

    it('takes a track above although a clip lies over a pause, or over what is hidden', () => {
      for (const [frame, hidden] of [
        [212, false],
        [230, true],
      ] as const) {
        const p = put(
          stage({ v3: { hidden } }),
          clip('low', 'solid', 'v1', 200, 50),
          clip('mid', 'solid', 'v2', 200, 10),
          clip('high', 'solid', 'v3', 220, 30),
        );
        const { q, pic } = make(p, ['low', 'mid', 'high']);
        const own = (pic as Clip).trackId;
        const next = tracksOf(q).video[tracksOf(q).video.findIndex((t) => t.id === own) + 1];
        const r = apart(put(q, clip('over', 'solid', next.id, frame, 4)), (pic as Clip).id);
        const mid = r.q.clips[derivedId((pic as Clip).id, 'mid')];
        expect(mid.trackId, `a clip at ${frame}`).toBe(next.id);
      }
    });

    it('keeps two linked compound clips on two tracks one over the other', () => {
      const p = put(stage(), clip('low', 'solid', 'v1', 200, 50), clip('high', 'solid', 'v2', 200, 50));
      const { q, pic } = make(p, ['low', 'high']);
      const one = { ...(pic as Clip), linkId: 'both' };
      for (const id of ['0', 'zzzzzzzzzzzzz']) {
        // Whichever of the two is gone through first.
        const two = put(applyEdits(q, [{ op: 'updateClip', id: one.id, patch: { linkId: 'both' } }]), {
          ...one,
          id,
          trackId: 'v2',
        });
        const r = apart(two, one.id);
        const at = tracksOf(r.q).video.map((t) => clipsOnTrack(r.q, t.id).map((c) => c.id));
        const from = (half: ID, name: ID): ID => derivedId(half, name);
        expect(at).toEqual([
          [from(one.id, 'low')],
          [from(one.id, 'high')],
          [from(id, 'low')],
          [from(id, 'high')],
        ]);
      }
    });

    it('leaves everything in the order it was seen in, whatever lies over the compound clip', () => {
      // The names of what is seen at a frame, from the bottom up, inside compound clips as well.
      const names = (p: Project, frame: number): string[] => {
        const out: string[] = [];
        const add = (desc: FrameDesc): void => {
          for (const l of desc.layers) {
            if (l.kind !== 'clip') throw new Error('no transitions here');
            if (l.layer.inner) add(l.layer.inner);
            else out.push(l.layer.clip.name);
          }
        };
        add(resolveFrame(p, frame));
        return out;
      };
      const rnd = random(4711);
      let over = 0;
      for (let round = 0; round < 300; round++) {
        const tracks: Record<ID, Partial<Track>> = {};
        for (const id of ['v2', 'v3']) {
          const roll = rnd();
          if (roll < 0.15) tracks[id] = { hidden: true };
          else if (roll < 0.3) tracks[id] = { locked: true };
        }
        const others: Clip[] = [];
        for (const id of ['v2', 'v3']) {
          let at = 180;
          while (at < 260 && rnd() < 0.7) {
            const start = at + Math.floor(rnd() * 30);
            const length = 1 + Math.floor(rnd() * 40);
            const name = `${id} at ${start}`;
            others.push(
              clip(`x${others.length}`, 'shape', id, start, length, { name, enabled: rnd() < 0.8 }),
            );
            at = start + length;
          }
        }
        const { q, r } = three(tracks, others);
        for (let frame = 195; frame < 255; frame++) {
          const before = names(q, frame);
          if (before.length > 3) over++;
          expect(names(r.q, frame), `round ${round}, frame ${frame}`).toEqual(before);
        }
      }
      expect(over).toBeGreaterThan(1000);
    });

    it('is not a locked track and not a hidden one', () => {
      const locked = three({ v2: { locked: true } });
      expect([locked.on('low').id, locked.on('mid').id]).toEqual(['v1', 'v3']);
      expect(locked.on('high')).toBe(locked.made[0]);
      const hidden = three({ v3: { hidden: true } });
      expect([hidden.on('low').id, hidden.on('mid').id]).toEqual(['v1', 'v2']);
      // V3 is hidden: the top layer gets a track directly above V2, under V3.
      expect(hidden.on('high')).toBe(hidden.made[0]);
      expect(hidden.made[0].order).toBe(1.5);
      expect(hidden.order).toEqual(['v1', 'v2', hidden.made[0].id, 'v3']);
    });

    it('is a new track directly above the last one used when no track above has room', () => {
      const { on, made, order } = three({}, [
        clip('held2', 'video', 'v2', 200, 10),
        clip('held3', 'video', 'v3', 249, 10),
      ]);
      expect(on('low').id).toBe('v1');
      expect(made).toHaveLength(2);
      expect(on('mid')).toBe(made[0]);
      expect(on('high')).toBe(made[1]);
      // Each directly above the one before: between V1 and V2, in the order they had inside.
      expect(order).toEqual(['v1', made[0].id, made[1].id, 'v2', 'v3']);
      expect(made[0].order).toBe(0.5);
      expect(made[1].order).toBe(0.75);
    });

    it('is a track that a neighbour would not start to dissolve with', () => {
      // On V2 a clip ends where the middle layer would begin, and the layer fades in from nothing
      // there: on V2 that would turn into a transition from that clip.
      const dissolve = makeTransition('dissolve', 10);
      const p = put(
        stage(),
        clip('low', 'video', 'v1', 0, 50),
        clip('mid', 'shape', 'v2', 0, 50, { transIn: dissolve }),
      );
      const m = make(p, ['low', 'mid']);
      const q = put(moveTo(m.q, m.created, 200), clip('ends', 'video', 'v2', 150, 50));
      const r = apart(q, m.pic?.id as string);
      expect(r.q.clips[derivedId(m.pic?.id as string, 'mid')].trackId).toBe('v3');
      // And the other way round: a clip on V2 that fades in where the layer ends.
      const q2 = put(
        moveTo(m.q, m.created, 200),
        clip('begins', 'video', 'v2', 250, 50, { transIn: dissolve }),
      );
      const r2 = apart(q2, m.pic?.id as string);
      expect(r2.q.clips[derivedId(m.pic?.id as string, 'mid')].trackId).toBe('v3');
      // Touching without a transition is no reason to move on.
      const q3 = put(moveTo(m.q, m.created, 200), clip('begins', 'video', 'v2', 250, 50));
      expect(apart(q3, m.pic?.id as string).q.clips[derivedId(m.pic?.id as string, 'mid')].trackId).toBe(
        'v2',
      );
    });

    it('is a new hidden track for a hidden track inside: under the picture when it was the lowest, else above the last one used', () => {
      const under = three({}, [], { low: { hidden: true } });
      // The lowest track that shows is the middle one: it takes the track of the compound clip.
      expect(under.on('mid').id).toBe('v1');
      expect(under.on('high').id).toBe('v2');
      expect(under.made).toHaveLength(1);
      expect(under.on('low')).toBe(under.made[0]);
      expect(under.made[0]).toMatchObject({ hidden: true, order: -1 });
      expect(under.order).toEqual([under.made[0].id, 'v1', 'v2', 'v3']);

      const between = three({}, [], { mid: { hidden: true } });
      expect(between.on('low').id).toBe('v1');
      expect(between.on('mid')).toBe(between.made[0]);
      expect(between.made[0]).toMatchObject({ hidden: true, order: 0.5 });
      // The top layer goes above the hidden one: V2 is the next track up with room.
      expect(between.on('high').id).toBe('v2');
      expect(between.order).toEqual(['v1', between.made[0].id, 'v2', 'v3']);

      const all = three({}, [], { low: { hidden: true }, mid: { hidden: true }, high: { hidden: true } });
      expect(all.made).toHaveLength(3);
      expect(all.made.every((t) => t.hidden)).toBe(true);
      // Nothing shows, so nothing lands on the track of the compound clip: they stack above it.
      expect(all.order).toEqual(['v1', all.made[0].id, all.made[1].id, all.made[2].id, 'v2', 'v3']);
      expect([all.on('low'), all.on('mid'), all.on('high')]).toEqual(all.made);
    });

    it('skips a track inside that shows nothing in the frames the compound clip shows', () => {
      const p = put(
        stage(),
        clip('early', 'video', 'v1', 0, 20),
        clip('mid', 'shape', 'v2', 0, 50),
        clip('high', 'text', 'v3', 30, 20),
      );
      const m = make(p, ['early', 'mid', 'high']);
      // Frames 25 to 50: the lowest track inside is empty there.
      const q = window(m.q, m.created, 25, 50, 400);
      const r = apart(q, m.pic?.id as string);
      const on = (name: string): ID => r.q.clips[derivedId(m.pic?.id as string, name)].trackId;
      expect(r.created).toHaveLength(2);
      expect([on('mid'), on('high')]).toEqual(['v1', 'v2']);
      expect(editsOf(r.edits, 'addTrack')).toEqual([]);
    });

    it('names a new track and sizes it like the track inside', () => {
      const p = put(
        stage({ v2: { name: 'Graphics', height: 33 } }),
        clip('low', 'video', 'v1', 0, 50),
        clip('mid', 'shape', 'v2', 0, 50),
      );
      const m = make(p, ['low', 'mid']);
      const q = put(
        moveTo(m.q, m.created, 200),
        clip('held2', 'video', 'v2', 200, 10),
        clip('held3', 'video', 'v3', 200, 10),
      );
      const r = apart(q, m.pic?.id as string);
      expect(editsOf(r.edits, 'addTrack').map((e) => e.track)).toMatchObject([
        { name: 'Graphics', height: 33, kind: 'video', seq: MAIN, solo: false, locked: false },
      ]);
    });
  });

  describe('where the sound lands', () => {
    const shaped: Partial<Track> = {
      volume: -6,
      pan: 0.3,
      muted: true,
      eq: { ...DEFAULT_EQ, enabled: true, low: 4 },
      compressor: { ...DEFAULT_COMPRESSOR, enabled: true },
    };

    it('is the track of the sound for the first track inside with plain settings', () => {
      // Made from one track with nothing else on it: the track inside is plain, the outer one shapes.
      const m = make(scene({ a1: shaped }), ['shot']);
      const r = apart(m.q, m.snd?.id as string);
      expect(r.q.clips[derivedId(m.snd?.id as string, 'sound')].trackId).toBe('a1');
      expect(editsOf(r.edits, 'addTrack')).toEqual([]);
      expect(settings(r.q.tracks.a1)).toEqual(settings(m.q.tracks.a1));
    });

    it('is a new track with the settings of the track inside for every other', () => {
      const p = put(
        scene({ a1: shaped, a2: { volume: 3, pan: -1, name: 'Music', height: 44 } }),
        clip('music', 'audio', 'a2', 30, 100),
        clip('room', 'audio', 'a3', 30, 100),
      );
      // Three tracks of sound: the first shaped, the second shaped, the third plain.
      const staged = applyEdits(
        put(
          stage({
            a1: shaped,
            a2: { volume: 3, pan: -1, name: 'Music', height: 44 },
            a3: { kind: 'audio', order: 2 },
          }),
          ...Object.values(p.clips),
        ),
        [],
      );
      const m = make(staged, ['shot', 'music', 'room']);
      const snd = m.snd as Clip;
      const r = apart(m.q, snd.id);
      wellFormed(r.q);
      const on = (id: string): Track => r.q.tracks[r.q.clips[derivedId(snd.id, id)].trackId];
      // The plain one takes the place of the compound clip's sound, a plain track itself.
      expect(on('room').id).toBe(snd.trackId);
      const made = editsOf(r.edits, 'addTrack')
        .map((e) => e.track)
        .filter((t) => t.kind === 'audio');
      expect(made).toHaveLength(2);
      expect([on('sound'), on('music')]).toEqual(made);
      expect(settings(on('sound'))).toEqual(settings(staged.tracks.a1));
      expect(settings(on('music'))).toEqual(settings(staged.tracks.a2));
      expect(on('music')).toMatchObject({ name: 'Music', height: 44, solo: false, locked: false, seq: MAIN });
      // New tracks of sound go at the end, in the order they had inside.
      const order = tracksOf(r.q).audio.map((t) => t.id);
      expect(order.slice(-2)).toEqual(made.map((t) => t.id));
      expect(made.map((t) => t.id)).toEqual([
        derivedId(snd.id, m.q.sequences[m.seq].clips.sound.trackId),
        derivedId(snd.id, m.q.sequences[m.seq].clips.music.trackId),
      ]);
    });

    it('is a new track for each when none inside is plain, and the track of the sound stays empty', () => {
      const staged = put(
        stage({ a1: shaped, a2: { volume: 3 } }),
        clip('one', 'audio', 'a1', 0, 50),
        clip('two', 'audio', 'a2', 0, 50),
      );
      const m = make(staged, ['one', 'two']);
      const snd = m.snd as Clip;
      const r = apart(m.q, snd.id);
      expect(editsOf(r.edits, 'addTrack')).toHaveLength(2);
      expect(clipsOnTrack(r.q, snd.trackId)).toEqual([]);
      for (const id of ['one', 'two']) {
        const t = r.q.tracks[r.q.clips[derivedId(snd.id, id)].trackId];
        expect(settings(t)).toEqual(settings(staged.tracks[staged.clips[id].trackId]));
      }
    });
  });

  it('brings out only what the half that is left shows, when the other was deleted', () => {
    const m = make(scene(), ['shot', 'title']);
    const soundOnly = applyEdits(m.q, [{ op: 'removeClip', id: m.pic?.id as string }]);
    const r = apart(soundOnly, m.snd?.id as string);
    expect(r.created).toEqual([derivedId(m.snd?.id as string, 'sound')]);
    expect(r.q.clips[r.created[0]].linkId).toBeNull();
    const pictureOnly = applyEdits(m.q, [{ op: 'removeClip', id: m.snd?.id as string }]);
    const r2 = apart(pictureOnly, m.pic?.id as string);
    expect(r2.created.sort()).toEqual(
      [derivedId(m.pic?.id as string, 'shot'), derivedId(m.pic?.id as string, 'title')].sort(),
    );
  });

  it('leaves alone a clip of the same sequence that is linked to nothing, and every other compound clip', () => {
    const m = make(scene(), ['shot', 'title']);
    const second = put(
      m.q,
      { ...(m.pic as Clip), id: 'again', start: 600, linkId: null },
      { ...(m.snd as Clip), id: 'again-snd', start: 600, linkId: null },
    );
    const r = apart(second, m.pic?.id as string);
    expect(r.q.clips.again).toBe(second.clips.again);
    expect(r.q.clips['again-snd']).toBe(second.clips['again-snd']);
    expect(
      instancesOf(r.q, m.seq)
        .map((i) => i.clip.id)
        .sort(),
    ).toEqual(['again', 'again-snd']);
    // Taking apart one that is not linked brings out its own half only.
    const lone = apart(second, 'again');
    expect(lone.created.map((id) => lone.q.clips[id].type).sort()).toEqual(['text', 'video']);
    expect(lone.q.clips['again-snd']).toBe(second.clips['again-snd']);
  });

  it('works inside a compound clip, on the sequence being edited', () => {
    const first = make(scene(), ['shot', 'title'], 'Inner');
    const second = make(
      put(first.q, clip('extra', 'video', 'v3', 40, 50)),
      [...first.created, 'extra'],
      'Outer',
    );
    const inside = viewOf(second.q, second.seq);
    const r = apart(inside, first.pic?.id as string);
    wellFormed(r.q);
    expect(r.q.seq).toBe(second.seq);
    expect(Object.keys(r.q.clips).sort()).toEqual(
      [
        'extra',
        derivedId(first.pic?.id as string, 'shot'),
        derivedId(first.pic?.id as string, 'title'),
        derivedId(first.snd?.id as string, 'sound'),
      ].sort(),
    );
    for (const e of editsOf(r.edits, 'addTrack')) expect(e.track.seq).toBe(second.seq);
    // The main timeline is not touched.
    expect(rootOf(r.q).clips).toBe(second.q.clips);
    expect(rootOf(r.q).tracks).toBe(second.q.tracks);
  });

  describe('what the compound clip had of its own', () => {
    it('is listed, in words, for the question before it is lost', () => {
      const m = make(scene(), ['shot', 'title']);
      const own = (id: ID, patch: Partial<Clip>): string[] =>
        apart(applyEdits(m.q, [{ op: 'updateClip', id, patch }]), m.pic?.id as string).dropped;
      const pic = m.pic?.id as string;
      const snd = m.snd?.id as string;
      expect(own(pic, { x: 10 })).toEqual(['transform']);
      expect(own(pic, { scaleX: 0.5 })).toEqual(['transform']);
      expect(own(pic, { rotation: 5 })).toEqual(['transform']);
      expect(own(pic, { flipH: true })).toEqual(['transform']);
      expect(own(pic, { opacity: 0.5 })).toEqual(['opacity']);
      expect(own(pic, { blend: 'multiply' })).toEqual(['blend mode']);
      expect(own(pic, { cropL: 0.1 })).toEqual(['crop']);
      expect(own(pic, { effects: [makeEffect('blur')] })).toEqual(['effects']);
      const look = withLook(m.pic!, 'winter').effects!;
      expect(own(pic, { effects: look })).toEqual(['look']);
      expect(own(pic, { effects: [makeEffect('blur'), ...look] })).toEqual(['look', 'effects']);
      expect(own(pic, { grade: { ...DEFAULT_GRADE, exposure: 0.4 } })).toEqual(['grade']);
      expect(own(pic, { grade: { ...DEFAULT_GRADE } })).toEqual([]);
      expect(own(pic, { keyframes: { opacity: [{ t: 0, v: 1, e: 'linear' }] } })).toEqual(['keyframes']);
      expect(own(pic, { keyframes: { opacity: [] } })).toEqual([]);
      expect(own(pic, { transIn: makeTransition('dissolve', 10) })).toEqual(['transitions']);
      expect(own(pic, { transOut: makeTransition('dissolve', 10) })).toEqual(['transitions']);
      expect(own(snd, { volume: -3 })).toEqual(['volume']);
      expect(own(snd, { audioMuted: true })).toEqual(['mute']);
      expect(own(snd, { pan: 1 })).toEqual(['pan']);
      expect(own(snd, { fadeIn: 5 })).toEqual(['fades']);
      expect(own(pic, { fadeOut: 5 })).toEqual(['fades']);
    });

    it('is listed once and in one order, whichever half has it, and is not handed on', () => {
      const m = make(scene(), ['shot', 'title']);
      const p = applyEdits(m.q, [
        { op: 'updateClip', id: m.snd?.id as string, patch: { fadeIn: 5, volume: -3 } },
        {
          op: 'updateClip',
          id: m.pic?.id as string,
          patch: { fadeOut: 5, opacity: 0.4, effects: [makeEffect('blur')], x: 3 },
        },
      ]);
      const r = apart(p, m.snd?.id as string);
      expect(r.dropped).toEqual(['transform', 'opacity', 'effects', 'volume', 'fades']);
      const inside = p.sequences[m.seq].clips;
      for (const id of r.created) {
        const c = r.q.clips[id];
        const from = Object.values(inside).find((x) => x.name === c.name && x.type === c.type) as Clip;
        expect(bare(c)).toEqual(bare(from));
      }
    });
  });

  describe('is refused', () => {
    it('for a clip that is not a compound clip', () => {
      const p = scene();
      expect(refusal(takeApart(p, 'shot'))).toBe('Select a compound clip first.');
      expect(refusal(takeApart(p, 'nowhere'))).toBe('Select a compound clip first.');
    });

    it('when the sequence it shows is gone', () => {
      const p = put(stage(), clip('ghost', 'video', 'v1', 0, 50, { assetId: null, seqId: 'gone' }));
      expect(refusal(takeApart(p, 'ghost'))).toBe('The compound clip this shows no longer exists.');
    });

    it('when its picture or its sound is on a locked track, and names the track', () => {
      const m = make(scene(), ['shot', 'title']);
      const lock = (id: ID, patch: Partial<Track>): Project =>
        applyEdits(m.q, [{ op: 'updateTrack', id, patch }]);
      expect(refusal(takeApart(lock('v1', { locked: true }), m.pic?.id as string))).toBe('Unlock V1 first.');
      // Asked for by the picture, refused for the sound.
      expect(refusal(takeApart(lock('a1', { locked: true, name: 'Dialogue' }), m.pic?.id as string))).toBe(
        'Unlock Dialogue first.',
      );
      // A locked track that nothing has to leave is no reason.
      expect(apart(lock('a2', { locked: true }), m.pic?.id as string).created).toHaveLength(3);
    });

    it('when it does not play at normal speed, and names it', () => {
      const m = make(scene(), ['shot', 'title']);
      const pic = m.pic?.id as string;
      const set = (patch: Partial<Clip>): Project => applyEdits(m.q, [{ op: 'updateClip', id: pic, patch }]);
      const sentence = 'Set “Compound 1” to normal speed before taking it apart.';
      expect(refusal(takeApart(set({ speed: 2, duration: 40 }), pic))).toBe(sentence);
      expect(refusal(takeApart(set({ reverse: true }), pic))).toBe(sentence);
      expect(refusal(takeApart(set({ freeze: true }), pic))).toBe(sentence);
      expect(
        refusal(
          takeApart(
            set({
              ramp: [
                { m: 1, v: 1 },
                { m: 2, v: 2 },
              ],
            }),
            pic,
          ),
        ),
      ).toBe(sentence);
      // Asked for by the sound, which plays at normal speed: refused for the picture all the same.
      expect(refusal(takeApart(set({ speed: 0.5 }), m.snd?.id as string))).toBe(sentence);
      expect(refusal(takeApart(set({ speed: 0.5, name: 'Intro' }), pic))).toBe(
        'Set “Compound 1” to normal speed before taking it apart.',
      );
    });
  });
});

// ───────────────────────────────────────────────────── there and back again ──

/** A layer of a drawn frame without the ids in it, for comparing two projects. */
function plainLayer(layer: Layer): unknown {
  const side = (l: ClipLayer | null): unknown =>
    l && {
      clip: bare(l.clip),
      track: settings(l.track),
      localFrame: l.localFrame,
      sourceTime: l.sourceTime,
      v: l.v,
      anim: l.anim,
    };
  return layer.kind === 'clip'
    ? { kind: 'clip', layer: side(layer.layer) }
    : {
        kind: 'transition',
        a: side(layer.a),
        b: side(layer.b),
        transition: layer.transition,
        progress: layer.progress,
      };
}

/** The clips `ids` of `p` as they are apart from ids, each with the settings of its track, and how they are linked. */
function described(p: Project, ids: ID[]): { clips: unknown[]; links: string[][] } {
  const key = (c: Clip): string => JSON.stringify([c.type, c.name, c.start, c.duration, c.sourceIn]);
  const clips = ids
    .map((id) => p.clips[id])
    .sort((a, b) => key(a).localeCompare(key(b)))
    .map((c) => ({ ...bare(c), track: settings(p.tracks[c.trackId]) }));
  const groups = new Map<ID, string[]>();
  for (const id of ids) {
    const c = p.clips[id];
    if (c.linkId) groups.set(c.linkId, [...(groups.get(c.linkId) ?? []), key(c)]);
  }
  const links = [...groups.values()].map((g) => g.sort()).sort((a, b) => a[0].localeCompare(b[0]));
  return { clips, links };
}

/**
 * Make a compound clip of `ids` and take it apart again. The clips must be the ones there were,
 * and every frame of the span must draw the same layers, from the bottom up, that it drew before.
 */
function thereAndBack(p: Project, ids: ID[], label = ''): Project {
  const chosen = new Set(ids);
  for (const c of Object.values(p.clips))
    if (c.linkId && ids.some((id) => p.clips[id].linkId === c.linkId)) chosen.add(c.id);
  const before = described(p, [...chosen]);
  const m = make(p, ids);
  const r = apart(m.q, m.created[0]);
  wellFormed(r.q);
  expect(r.dropped, label).toEqual([]);
  expect(described(r.q, r.created), label).toEqual(before);
  // Everything that was not chosen is as it was.
  for (const c of Object.values(p.clips)) if (!chosen.has(c.id)) expect(r.q.clips[c.id]).toBe(c);
  expect(Object.keys(r.q.clips)).toHaveLength(Object.keys(p.clips).length);
  // The layers that the chosen clips draw, frame by frame over all they span and a little more.
  const made = new Set(r.created);
  const of = (q: Project, frame: number, mine: ReadonlySet<ID>): unknown[] =>
    resolveFrame(q, frame)
      .layers.filter((l) =>
        l.kind === 'clip' ? mine.has(l.layer.clip.id) : [l.a, l.b].some((s) => s && mine.has(s.clip.id)),
      )
      .map(plainLayer);
  const all = [...chosen].map((id) => p.clips[id]);
  const from = Math.max(0, Math.min(...all.map((c) => c.start)) - 15);
  const to = Math.max(...all.map(clipEnd)) + 15;
  for (let f = from; f < to; f++) expect(of(r.q, f, made), `${label} frame ${f}`).toEqual(of(p, f, chosen));
  return r.q;
}

describe('making a compound clip and taking it apart again', () => {
  it('gives back the clips of a scene: positions, media, links, and tracks of the same kind and settings', () => {
    const p = put(
      scene({ a1: { volume: -4, pan: 0.2 }, a2: { muted: true } }),
      clip('music', 'audio', 'a2', 0, 200, { fadeIn: 30, fadeOut: 30, volume: -8 }),
      clip('logo', 'image', 'v3', 45, 70, {
        opacity: 0.6,
        x: 100,
        keyframes: {
          x: [
            { t: 0, v: 0, e: 'linear' },
            { t: 40, v: 100, e: 'easeOut' },
          ],
        },
      }),
    );
    const q = thereAndBack(p, ['shot', 'title', 'logo', 'music']);
    // With nothing else on the tracks, every picture is back on the track it came from. The
    // sounds are on tracks of their own that are set as the ones they came from.
    const on = (type: string): ID => (Object.values(q.clips).find((c) => c.type === type) as Clip).trackId;
    expect(['video', 'text', 'image'].map(on)).toEqual(['v1', 'v2', 'v3']);
  });

  it('gives back transitions, fades, speed changes and compound clips that were inside', () => {
    const dissolve = makeTransition('dissolve', 14);
    const inner = make(
      put(
        stage(),
        clip('deep', 'video', 'v1', 500, 40, { linkId: 'd' }),
        clip('deepS', 'audio', 'a1', 500, 40, { linkId: 'd' }),
      ),
      ['deep'],
    );
    const p = put(
      inner.q,
      clip('a', 'video', 'v1', 10, 50, { transIn: dissolve, fadeIn: 5 }),
      clip('b', 'video', 'v1', 60, 50, { transIn: dissolve, speed: 2, sourceIn: 12 }),
      clip('c', 'video', 'v1', 110, 30, { transOut: dissolve, reverse: true, sourceIn: 7 }),
      clip('ramp', 'video', 'v2', 20, 60, {
        ramp: [
          { m: 4, v: 1 },
          { m: 6, v: 3 },
        ],
        sourceIn: 4,
      }),
      clip('still', 'video', 'v2', 90, 30, { freeze: true, sourceIn: 9 }),
      clip('off', 'shape', 'v3', 10, 100, { enabled: false }),
    );
    thereAndBack(p, ['a', 'b', 'c', 'ramp', 'still', 'off', ...inner.created]);
    thereAndBack(p, ['a', 'b', 'c']);
    thereAndBack(p, inner.created);
  });

  it('gives back clips on hidden and on several shaped tracks', () => {
    const p = put(
      stage({
        v2: { hidden: true },
        a1: { volume: -5 },
        a2: { pan: -0.5, eq: { ...DEFAULT_EQ, enabled: true, high: -3 } },
      }),
      clip('low', 'video', 'v1', 0, 60),
      clip('hid', 'text', 'v2', 10, 30),
      clip('top', 'shape', 'v3', 20, 60),
      clip('one', 'audio', 'a1', 0, 60),
      clip('two', 'audio', 'a2', 5, 70),
    );
    thereAndBack(p, ['low', 'hid', 'top', 'one', 'two']);
    thereAndBack(p, ['hid', 'top']);
    thereAndBack(p, ['one']);
    thereAndBack(p, ['two', 'low']);
  });

  it('gives back the chosen clips among clips that were not chosen', () => {
    const p = put(
      scene(),
      clip('under', 'video', 'v1', 90, 100),
      clip('before', 'video', 'v1', 0, 40),
      clip('above', 'shape', 'v3', 0, 300),
      clip('music', 'audio', 'a1', 90, 100),
      clip('bed', 'audio', 'a2', 0, 300),
    );
    thereAndBack(p, ['shot', 'title']);
    thereAndBack(p, ['title']);
    thereAndBack(p, ['shot']);
    thereAndBack(p, ['under', 'music']);
  });

  it('gives back the clips inside a compound clip, made and taken apart in there', () => {
    const outer = make(put(scene(), clip('extra', 'shape', 'v3', 50, 30)), ['shot', 'title', 'extra']);
    const q = thereAndBack(viewOf(outer.q, outer.seq), ['shot', 'title']);
    expect(rootOf(q).clips).toBe(outer.q.clips);
  });

  it('gives back the chosen clips of projects put together at random', () => {
    const rnd = random(20240611);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
    const fades = makeTransition('dissolve', 6);
    let rounds = 0;
    for (let n = 0; n < 60; n++) {
      // Up to five clips a track with at least a frame between them, so that no transition runs
      // across a cut between a chosen clip and one that is not.
      const clips: Clip[] = [];
      for (const trackId of ['v1', 'v2', 'v3', 'a1', 'a2']) {
        let at = Math.floor(rnd() * 30);
        const count = Math.floor(rnd() * 5);
        for (let i = 0; i < count; i++) {
          const duration = 8 + Math.floor(rnd() * 60);
          const audio = trackId.startsWith('a');
          const type = audio
            ? 'audio'
            : pick(['video', 'video', 'text', 'shape', 'solid', 'adjustment'] as const);
          clips.push(
            clip(`${trackId}-${i}`, type, trackId, at, duration, {
              name: `${trackId}-${i}`,
              sourceIn: Math.floor(rnd() * 200) / 10,
              speed: pick([1, 1, 1, 0.5, 2]),
              fadeIn: rnd() < 0.3 ? 4 : 0,
              fadeOut: rnd() < 0.3 ? 4 : 0,
              transIn: !audio && rnd() < 0.3 ? fades : null,
              transOut: !audio && rnd() < 0.3 ? fades : null,
              opacity: pick([1, 1, 0.5]),
              enabled: rnd() > 0.1,
            }),
          );
          at += duration + 1 + Math.floor(rnd() * 20);
        }
      }
      if (!clips.length) continue;
      // Link some pictures to some sounds.
      const pictures = clips.filter((c) => c.trackId.startsWith('v'));
      const sounds = clips.filter((c) => c.type === 'audio');
      for (let i = 0; i < Math.min(pictures.length, sounds.length); i++) {
        if (rnd() < 0.4) pictures[i].linkId = sounds[i].linkId = `link${i}`;
      }
      const p = put(
        stage({
          v2: { hidden: rnd() < 0.2 },
          a1: { volume: pick([0, 0, -6]), muted: rnd() < 0.2 },
          a2: { pan: pick([0, 0.5]) },
        }),
        ...clips,
      );
      const ids = clips.filter(() => rnd() < 0.5).map((c) => c.id);
      if (!ids.length) continue;
      thereAndBack(p, ids, `round ${n}`);
      rounds++;
    }
    expect(rounds).toBeGreaterThan(40);
  });
});
