/**
 * The picture of a compound clip against its sound. A compound clip made of takes has two halves,
 * a picture and a sound, linked to one another; inside it the picture of each take is linked to
 * its sound in the same way. What `resolveFrame` draws through the picture half and what the plan
 * of the sound (`audioPlan`) lets be heard through the sound half have to be in step on every
 * frame: a take's picture and its sound are both there or both not, at the same frame of their
 * file. Neither side is worked out a second time here: the picture is taken from the frame as it
 * is resolved, the sound from the plan, and the two are held against each other.
 *
 * Two things are known to differ, and are counted rather than compared. On the one frame a
 * compound clip runs past the end of its sequence, the picture holds the last frame and the sound
 * is silent. And a compound clip that plays at another speed, backwards or held has a picture and
 * no sound.
 */
import { describe, expect, it } from 'vitest';
import {
  MAIN,
  MAX_NEST,
  applyEdits,
  audibleTracks,
  audioPlan,
  changeFrameRate,
  clamp,
  clipEnd,
  clipsOnTrack,
  everySequence,
  heardThrough,
  isRefused,
  makeClip,
  makeCompound,
  makeTrack,
  placeClips,
  resolveFrame,
  rootOf,
  secondsToFrame,
  sequenceSpan,
  slipClips,
  sourceTimeAt,
  splitClips,
  tracksOf,
  trimClips,
  viewOf,
  withLinked,
} from '../src';
import type { AudioPlan, AudioSend, AudioVoice, Clip, ClipLayer, Edit, FrameDesc, ID, Project } from '../src';
import { NOW, clip, make, put, stage } from './compound-helpers';
import { int, nextId, pick, randomProject, resetIds, seeded, some, type Rnd } from './compound-random';

/** How many projects the random tests try. They are the same on every run; `FUZZ_SEEDS` asks for more. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 600);

const apply = (p: Project, edits: Edit[]): Project => applyEdits(p, edits);
const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  apply(p, [{ op: 'updateClip', id, patch: change }]);

/** Whether a clip plays what it shows as it is: at normal speed, forwards, on no ramp, not held. */
const onClock = (c: Clip): boolean => c.speed === 1 && !c.ramp && !c.reverse && !c.freeze;

/** Whether two clips lie over the same frames and begin at the same place in what they play. */
const together = (a: Clip, b: Clip): boolean =>
  a.start === b.start && a.duration === b.duration && a.sourceIn === b.sourceIn;

/** Whether two clips that play a file go through it alike. */
const alike = (a: Clip, b: Clip): boolean =>
  a.speed === b.speed &&
  a.reverse === b.reverse &&
  !a.freeze &&
  !b.freeze &&
  JSON.stringify(a.ramp ?? null) === JSON.stringify(b.ramp ?? null);

const pairs = new WeakMap<Project['clips'], [Clip, Clip][]>();

/** The pairs of a timeline: a picture and a sound that are linked to one another and to nothing else. */
function pairsOf(view: Project): [Clip, Clip][] {
  let out = pairs.get(view.clips);
  if (out) return out;
  const groups = new Map<ID, Clip[]>();
  for (const c of Object.values(view.clips)) {
    if (!c.linkId) continue;
    const group = groups.get(c.linkId);
    if (group) group.push(c);
    else groups.set(c.linkId, [c]);
  }
  out = [];
  for (const group of groups.values()) {
    if (group.length !== 2) continue;
    const picture = group.find((c) => c.type === 'video');
    const sound = group.find((c) => c.type === 'audio');
    if (picture && sound) out.push([picture, sound]);
  }
  pairs.set(view.clips, out);
  return out;
}

/**
 * Whether nothing else that is switched on lies over the frames of `c` on its track. A track draws
 * one clip at a frame, so a picture with another over it is not drawn on all of its frames.
 */
function clear(view: Project, c: Clip): boolean {
  return clipsOnTrack(view, c.trackId).every(
    (o) => o.id === c.id || !o.enabled || o.start >= clipEnd(c) || clipEnd(o) <= c.start,
  );
}

/** Whether the picture `c` is drawn on its frames: switched on, on a track that is shown. */
const shown = (view: Project, c: Clip): boolean => c.enabled && !view.tracks[c.trackId].hidden;
/** Whether the sound `c` is heard on its frames: switched on, not muted, on a track that is heard. */
const sounding = (view: Project, c: Clip): boolean =>
  c.enabled && !c.audioMuted && audibleTracks(view).has(c.trackId);

/**
 * The layer a frame draws the clip `id` on, on the clip's own frames. In the handles of a
 * transition a clip is drawn before it begins or after it ends, where its sound is not heard: that
 * is not the clip's own frame, and is none here.
 */
function layerOf(desc: FrameDesc, id: ID): ClipLayer | undefined {
  for (const layer of desc.layers) {
    for (const l of layer.kind === 'clip' ? [layer.layer] : [layer.a, layer.b]) {
      if (l && l.clip.id === id) return l.localFrame >= 0 && l.localFrame < l.clip.duration ? l : undefined;
    }
  }
  return undefined;
}

/** The second of its file a clip is at on its local frame, held within the file as a layer holds it. */
function fileTime(p: Project, c: Clip, localFrame: number): number {
  const t = sourceTimeAt(c, localFrame, p);
  const asset = c.assetId ? p.assets[c.assetId] : undefined;
  if (asset && asset.duration > 0) return clamp(t, 0, Math.max(0, asset.duration - 1e-3));
  return Math.max(0, t);
}

/** What was held against what, over all the frames looked at. */
interface Tally {
  /** A take inside a compound clip whose picture is drawn and whose sound is heard, at the same frame of the file. */
  together: number;
  /** Of those, the ones inside a compound clip inside a compound clip. */
  deep: number;
  /** Of those, the ones heard through a piece of compound clips that continue one another. */
  pieces: number;
  /** A take of which only one is switched on: its picture is drawn and its sound is not, or the other way round. */
  onlyPicture: number;
  onlySound: number;
  /** The last frame of a compound clip that runs one past its sequence: the picture holds, nothing sounds. */
  held: number;
  /** A compound clip off the normal clock: its picture plays, it has no sound. */
  offClock: number;
  /** A compound clip that shows nothing and sounds nothing: its sequence is gone, shows itself, or lies too deep. */
  dead: number;
  /** A frame a compound clip's picture is not drawn on, on which its sound has to be silent too. */
  outside: number;
  /** A compound clip gone into: both halves play, in step. */
  entered: number;
  /** A pair whose halves the document itself puts out of step: not compared. */
  apart: number;
}

const tally = (): Tally => ({
  together: 0,
  deep: 0,
  pieces: 0,
  onlyPicture: 0,
  onlySound: 0,
  held: 0,
  offClock: 0,
  dead: 0,
  outside: 0,
  entered: 0,
  apart: 0,
});

const byKey = new WeakMap<AudioPlan, { voices: Map<string, AudioVoice>; sends: Map<string, AudioSend> }>();
function keyed(plan: AudioPlan) {
  let k = byKey.get(plan);
  if (!k) {
    k = {
      voices: new Map(plan.voices.map((v) => [v.key, v])),
      sends: new Map(plan.sends.map((s) => [s.key, s])),
    };
    byKey.set(plan, k);
  }
  return k;
}

/**
 * Hold the picture of frame `f` of the timeline `played` shows against its sound, pair by pair,
 * and through every compound clip whose two halves play in step, as deep as they go.
 */
function inStep(
  played: Project,
  f: number,
  count: Tally,
  label: string,
  plan: AudioPlan = audioPlan(played),
): void {
  const { voices, sends } = keyed(plan);
  const fail: (what: string) => never = (what) => {
    throw new Error(`${label}, frame ${f}: ${what}`);
  };
  /**
   * `view` is a sequence that both halves of the compound clips gone through are at: `desc` is the
   * frame of it the picture draws, and the keys of what sounds of it begin with `prefix`.
   */
  const level = (view: Project, desc: FrameDesc, prefix: string, depth: number, cut: boolean): void => {
    for (const [a, b] of pairsOf(view)) {
      const name = `${prefix}${a.id} and ${prefix}${b.id}`;
      if (!clear(view, a)) continue;
      const picture = layerOf(desc, a.id);
      if (a.seqId == null && b.seqId == null) {
        // A take: a picture and a sound of one file.
        if (!a.assetId || a.assetId !== b.assetId) continue;
        if (!together(a, b) || !alike(a, b)) {
          if (picture) count.apart++;
          continue;
        }
        const voice = voices.get(prefix + b.id);
        const sound = voice && voice.from <= f && f < voice.to ? voice : undefined;
        if (!picture && !sound) continue;
        // One of them is there, so the frame is one of the take's: each is there if it is switched on.
        if (!!picture !== shown(view, a)) fail(`the picture of ${name} is ${picture ? '' : 'not '}drawn`);
        if (!!sound !== sounding(view, b)) fail(`the sound of ${name} is ${sound ? '' : 'not '}heard`);
        if (picture && sound) {
          const local = f - sound.clip.start;
          if (picture.localFrame !== local)
            fail(`${name}: the picture is at frame ${picture.localFrame} of the take, the sound at ${local}`);
          expect(picture.sourceTime, `${label}, frame ${f}: ${name}`).toBeCloseTo(
            fileTime(played, sound.clip, local),
            9,
          );
          if (depth > 0) count.together++;
          if (depth > 1) count.deep++;
          if (depth > 0 && cut) count.pieces++;
        } else if (picture) count.onlyPicture++;
        else count.onlySound++;
        continue;
      }
      // The two halves of a compound clip.
      if (a.seqId == null || a.seqId !== b.seqId) continue;
      if (!together(a, b)) {
        if (picture) count.apart++;
        continue;
      }
      const piece = sends.get(prefix + b.id);
      const send = piece && piece.from <= f && f < piece.to ? piece : undefined;
      if (!picture) {
        // Not a frame of the picture half, which is drawn on all of its own: then not one of the sound half.
        if (shown(view, a)) {
          if (send) fail(`${name}: the sound is heard on a frame the picture is not drawn on`);
          count.outside++;
        }
        continue;
      }
      if (picture.inner === undefined)
        fail(`${name}: the picture of a compound clip shows no frame of its sequence`);
      const heard = send ? heardThrough(plan, send.key).filter((h) => h.from <= f && f < h.to) : [];
      if (picture.inner === null) {
        if (send) fail(`${name}: the picture draws nothing and the sound is heard`);
        count.dead++;
        continue;
      }
      if (!onClock(b)) {
        if (send) fail(`${name}: a compound clip off the normal clock is heard`);
        count.offClock++;
        continue;
      }
      if (!sounding(view, b)) {
        if (send) fail(`${name}: a sound half that is switched off is heard`);
        continue;
      }
      if (!onClock(a)) {
        // The picture alone was put on another clock: the sound plays on as it was.
        count.apart++;
        continue;
      }
      if (!send) fail(`${name}: the picture is drawn and the sound half is not heard`);
      const span = sequenceSpan(played, a.seqId);
      const plain = secondsToFrame(a.sourceIn, played.settings) + picture.localFrame;
      if (span && span.end > span.start && picture.localFrame === a.duration - 1 && plain === span.end) {
        // One frame past the end of the sequence: the picture holds its last frame, and nothing sounds.
        if (picture.inner.frame !== span.end - 1)
          fail(`${name}: one frame past its sequence the picture shows frame ${picture.inner.frame}`);
        if (heard.length) fail(`${name}: ${heard[0].voice.key} sounds on the frame the picture holds`);
        count.held++;
        continue;
      }
      count.entered++;
      level(
        viewOf(played, a.seqId),
        picture.inner,
        `${send.mix ?? send.key}/`,
        depth + 1,
        cut || send.mix !== undefined,
      );
    }
  };
  level(played, resolveFrame(played, f), '', 0, false);
}

/** The last frame anything of `p` can show or sound at. */
const lastFrame = (p: Project): number => Math.max(0, ...Object.values(p.clips).map(clipEnd));

/** Hold picture against sound on every frame of every timeline of `p`. */
function inStepThroughout(p: Project, count: Tally, label: string): void {
  for (const seq of Object.keys(everySequence(p))) {
    const view = viewOf(p, seq);
    for (let f = 0; f <= lastFrame(view) + 2; f++) inStep(view, f, count, `${label}, played from ${seq}`);
  }
}

/**
 * `p` with takes: the links it came with are undone, and most of its pictures of a file get a
 * sound of the same file that lies over the same frames, plays the same part of it at the same
 * speed, and is linked to it. The sounds of the pictures of one track lie on one new sound track.
 */
function withTakes(p: Project, rnd: Rnd): Project {
  const edits: Edit[] = [];
  for (const c of Object.values(p.clips))
    if (c.linkId) edits.push({ op: 'updateClip', id: c.id, patch: { linkId: null } });
  let order = tracksOf(p).audio.length;
  for (const t of tracksOf(p).video) {
    const beside = { ...makeTrack('audio', order++), id: nextId('a'), muted: rnd() < 0.1 };
    edits.push({ op: 'addTrack', track: beside });
    for (const c of clipsOnTrack(p, t.id)) {
      if (c.type !== 'video' || !c.assetId || c.freeze || rnd() < 0.25) continue;
      const linkId = nextId('l');
      edits.push({ op: 'updateClip', id: c.id, patch: { linkId } });
      edits.push({
        op: 'addClip',
        clip: makeClip('audio', beside.id, {
          id: nextId('c'),
          assetId: c.assetId,
          start: c.start,
          duration: c.duration,
          sourceIn: c.sourceIn,
          speed: c.speed,
          reverse: c.reverse,
          ramp: c.ramp,
          enabled: rnd() > 0.08,
          audioMuted: rnd() < 0.05,
          linkId,
        }),
      });
    }
  }
  return apply(p, edits);
}

describe('the picture and the sound of a compound clip', () => {
  /** A take over frames 10 to 70 of `v1` and `a1`, and one over 70 to 100, made into one compound clip. */
  function scene() {
    const p = put(
      stage(),
      clip('pv', 'video', 'v1', 10, 60, { linkId: 'one', sourceIn: 2 }),
      clip('pa', 'audio', 'a1', 10, 60, { linkId: 'one', sourceIn: 2 }),
      clip('qv', 'video', 'v1', 70, 30, { linkId: 'two' }),
      clip('qa', 'audio', 'a1', 70, 30, { linkId: 'two' }),
    );
    const m = make(p, ['pv', 'pa', 'qv', 'qa']);
    return { q: m.q, P: m.pic!.id, S: m.snd!.id, seq: m.seq };
  }

  it('are at the same frame of every take on every frame', () => {
    const { q, P, S } = scene();
    const count = tally();
    inStepThroughout(q, count, 'made');
    // Ninety frames of takes, each seen and heard through the compound clip.
    expect(count).toMatchObject({ together: 90, entered: 90, held: 0, offClock: 0, apart: 0 });
    expect(count.outside).toBeGreaterThan(0);

    // Moved, trimmed at both ends and slipped as one, they still are.
    let edited = apply(
      q,
      placeClips(
        q,
        [P, S].map((id) => ({ id, start: 40, trackId: q.clips[id].trackId })),
      ),
    );
    edited = apply(edited, trimClips(edited, [P, S], 'start', 7));
    edited = apply(edited, trimClips(edited, [P, S], 'end', -9));
    edited = apply(edited, slipClips(edited, [P, S], 4));
    expect(edited.clips[P]).toMatchObject({ start: 47, duration: 74 });
    expect(secondsToFrame(edited.clips[P].sourceIn, edited.settings)).toBe(21);
    const after = tally();
    inStepThroughout(edited, after, 'edited');
    expect(after).toMatchObject({ together: 74, entered: 74, apart: 0 });

    // Cut in two, each piece of the picture has its piece of the sound.
    const split = apply(edited, splitClips(edited, [P, S], 80).edits);
    const cut = tally();
    inStepThroughout(split, cut, 'cut');
    expect(cut).toMatchObject({ together: 74, entered: 74, pieces: 74, apart: 0 });
  });

  it('are not taken to be in step when the sound is a frame out, cut short or left out', () => {
    const { q, S } = scene();
    const plan = audioPlan(q);
    expect(() => inStep(q, 30, tally(), 'as it is', plan)).not.toThrow();
    // What is inside placed one frame late.
    const late: AudioPlan = {
      ...plan,
      voices: plan.voices.map((v) => ({ ...v, clip: { ...v.clip, start: v.clip.start + 1 } })),
    };
    expect(() => inStep(q, 30, tally(), 'late', late)).toThrow(
      'the picture is at frame 20 of the take, the sound at 19',
    );
    // A take that stops sounding a frame before its picture ends, and one that goes on a frame after.
    const short: AudioPlan = { ...plan, voices: plan.voices.map((v) => ({ ...v, to: v.to - 1 })) };
    expect(() => inStep(q, 68, tally(), 'short', short)).not.toThrow();
    expect(() => inStep(q, 69, tally(), 'short', short)).toThrow(
      `the sound of ${S}/pv and ${S}/pa is not heard`,
    );
    const long: AudioPlan = { ...plan, voices: plan.voices.map((v) => ({ ...v, to: v.to + 1 })) };
    expect(() => inStep(q, 70, tally(), 'long', long)).toThrow(
      `the picture of ${S}/pv and ${S}/pa is not drawn`,
    );
    // The sound half itself: heard a frame less than the picture is drawn, and a frame more.
    const less: AudioPlan = { ...plan, sends: plan.sends.map((s) => ({ ...s, to: s.to - 1 })) };
    expect(() => inStep(q, 99, tally(), 'less', less)).toThrow(
      'the picture is drawn and the sound half is not heard',
    );
    const more: AudioPlan = { ...plan, sends: plan.sends.map((s) => ({ ...s, to: s.to + 1 })) };
    expect(() => inStep(q, 100, tally(), 'more', more)).toThrow(
      'the sound is heard on a frame the picture is not drawn on',
    );
    // Nothing inside at all.
    expect(() => inStep(q, 30, tally(), 'empty', { ...plan, voices: [] })).toThrow('is not heard');
  });

  it('differ on the one frame a compound clip runs past its sequence: the picture holds, nothing sounds', () => {
    const { q, P, S } = scene();
    // As a change of frame rate can leave it: both halves a frame longer than what they show.
    const long = apply(q, [
      { op: 'updateClip', id: P, patch: { duration: 91 } },
      { op: 'updateClip', id: S, patch: { duration: 91 } },
    ]);
    const count = tally();
    inStepThroughout(long, count, 'long');
    expect(count).toMatchObject({ together: 90, entered: 90, held: 1 });
    // The frame held is the last of the second take, drawn a second time.
    const [last, held] = [resolveFrame(long, 99), resolveFrame(long, 100)].map((d) => layerOf(d, P)!.inner!);
    expect([last.frame, held.frame]).toEqual([99, 99]);
    expect(audioPlan(long).voices.every((v) => v.to <= 100)).toBe(true);
  });

  it('differ when the compound clip is off the normal clock: its picture plays and it has no sound', () => {
    const { q, P, S } = scene();
    for (const change of [{ speed: 2 }, { speed: 0.5 }, { reverse: true }] satisfies Partial<Clip>[]) {
      const off = patch(patch(q, P, change), S, change);
      const count = tally();
      inStepThroughout(off, count, JSON.stringify(change));
      expect(count).toMatchObject({ together: 0, entered: 0, offClock: 90 });
      expect(layerOf(resolveFrame(off, 30), P)!.inner!.layers.length).toBe(1);
      expect(audioPlan(off).voices).toEqual([]);
    }
  });

  it('are both nothing where the compound clip shows a sequence it is inside of, one that is gone, or one too deep', () => {
    const { q, P, S, seq } = scene();
    // Inside the sequence, two halves that show that same sequence.
    const inside = viewOf(q, seq);
    const looped = rootOf(
      put(
        inside,
        clip('lv', 'video', inside.clips.pv.trackId, 120, 40, { assetId: null, seqId: seq, linkId: 'loop' }),
        clip('la', 'audio', inside.clips.pa.trackId, 120, 40, { assetId: null, seqId: seq, linkId: 'loop' }),
      ),
    );
    const longer = patch(patch(looped, P, { duration: 150 }), S, { duration: 150 });
    const loop = tally();
    inStepThroughout(longer, loop, 'loop');
    // Forty frames from the main timeline; played from the sequence itself they are the clip's own.
    expect(loop.dead).toBe(40 + 40);
    expect(loop.together).toBe(90);

    const gone = apply(q, [{ op: 'removeSequence', id: seq }]);
    const missing = tally();
    inStepThroughout(gone, missing, 'gone');
    expect(missing).toMatchObject({ together: 0, entered: 0, dead: 90 });

    // A compound clip of a compound clip of …, as deep as they go, and by hand one deeper.
    let deep = q;
    let halves = [P, S];
    for (let level = 1; level < MAX_NEST; level++) {
      const next = make(deep, halves);
      [deep, halves] = [next.q, [next.pic!.id, next.snd!.id]];
    }
    const whole = tally();
    inStep(deep, 30, whole, 'nested');
    expect(whole).toMatchObject({ together: 1, deep: 1, entered: MAX_NEST, dead: 0 });
    const [picture, sound] = halves.map((id) => deep.clips[id]);
    const wrapped = apply(deep, [
      { op: 'addSequence', sequence: { id: 'wrap', name: 'wrap', createdAt: 0 } },
      { op: 'addTrack', track: { ...makeTrack('video', 0, undefined, 'wrap'), id: 'wv' } },
      { op: 'addTrack', track: { ...makeTrack('audio', 0, undefined, 'wrap'), id: 'wa' } },
      { op: 'addClip', clip: { ...picture, id: 'cv', trackId: 'wv', linkId: 'copy' } },
      { op: 'addClip', clip: { ...sound, id: 'ca', trackId: 'wa', linkId: 'copy' } },
      {
        op: 'addClip',
        clip: clip('ov', 'video', 'v2', 200, 90, {
          assetId: null,
          seqId: 'wrap',
          sourceIn: 10 / 30,
          linkId: 'over',
        }),
      },
      {
        op: 'addClip',
        clip: clip('oa', 'audio', 'a2', 200, 90, {
          assetId: null,
          seqId: 'wrap',
          sourceIn: 10 / 30,
          linkId: 'over',
        }),
      },
    ]);
    const over = tally();
    inStep(wrapped, 220, over, 'too deep');
    // Every level is gone into but the last, where neither half gives anything.
    expect(over).toMatchObject({ together: 0, entered: MAX_NEST, dead: 1 });
  });
});

describe('the picture and the sound of compound clips put together at random', () => {
  it('are in step on every frame, from every timeline, after moving, trimming, slipping and cutting them and changing the frame rate', () => {
    const count = tally();
    let lengthened = 0;
    let rates = 0;
    let heldAfterRate = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 32452843);
      const label = `seed ${seed}`;
      let p = withTakes(
        randomProject(rnd, {
          fps: seed % 3 === 0 ? [30000, 1001] : undefined,
          speeds: seed % 2 === 0,
          touching: 0.6,
        }),
        rnd,
      );
      // Make compound clips of takes and of what lies around them, some inside the ones made before.
      for (let round = 0; round < 4; round++) {
        const view = viewOf(p, round === 0 ? MAIN : pick(rnd, Object.keys(everySequence(p))));
        const all = Object.values(view.clips);
        if (!all.length) continue;
        const chosen = some(rnd, all, pick(rnd, [0.3, 0.6, 0.9])).map((c) => c.id);
        if (!chosen.length) chosen.push(pick(rnd, all).id);
        const r = makeCompound(view, withLinked(view, chosen), { now: NOW });
        if (isRefused(r)) continue;
        p = rootOf(apply(view, r.edits));
      }
      // Change takes and compound clips as an editor does: both halves at once.
      for (const seq of Object.keys(everySequence(p))) {
        let view = viewOf(p, seq);
        for (const [a, b] of pairsOf(view)) {
          const [now, half] = [view.clips[a.id], view.clips[b.id]];
          if (!now || !half || !together(now, half)) continue;
          const ids = [a.id, b.id];
          const roll = rnd();
          if (roll < 0.15) {
            const start = Math.max(0, now.start + int(rnd, 30) - 8);
            view = apply(
              view,
              placeClips(
                view,
                ids.map((id) => ({ id, start, trackId: view.clips[id].trackId })),
              ),
            );
          } else if (roll < 0.28) view = apply(view, trimClips(view, ids, 'start', 1 + int(rnd, 8)));
          else if (roll < 0.4) view = apply(view, trimClips(view, ids, 'end', -1 - int(rnd, 8)));
          else if (roll < 0.5) view = apply(view, slipClips(view, ids, int(rnd, 13) - 6));
          else if (roll < 0.7 && now.duration > 1)
            view = apply(view, splitClips(view, ids, now.start + 1 + int(rnd, now.duration - 1)).edits);
          else if (now.seqId != null && roll < 0.76) {
            // Another speed, or backwards: for both halves, or for one of them alone.
            const change: Partial<Clip> = rnd() < 0.5 ? { speed: pick(rnd, [0.5, 2]) } : { reverse: true };
            const which = pick(rnd, [ids, ids, [b.id], [a.id]]);
            for (const id of which) view = patch(view, id, change);
          }
        }
        p = rootOf(view);
      }
      const before = count.held;
      if (seed % 4 === 0) {
        // Another frame rate, which can leave a compound clip a frame longer than what it shows.
        const [fpsNum, fpsDen] = pick(rnd, [
          [24, 1],
          [25, 1],
          [30000, 1001],
          [60, 1],
          [50, 1],
        ]);
        p = apply(p, changeFrameRate(p, fpsNum, fpsDen));
        rates++;
      } else {
        // The same by hand: a compound clip that shows its sequence to the end, made a frame longer.
        for (const seq of Object.keys(everySequence(p))) {
          const view = viewOf(p, seq);
          for (const [a, b] of pairsOf(view)) {
            if (a.seqId == null || a.seqId !== b.seqId || !together(a, b) || !onClock(a) || !onClock(b))
              continue;
            const span = sequenceSpan(p, a.seqId);
            if (!span || secondsToFrame(a.sourceIn, p.settings) + a.duration !== span.end || rnd() < 0.5)
              continue;
            const longer = [a, b].map((c) => ({ ...c, duration: c.duration + 1 }));
            if (!longer.every((c) => clear(view, c))) continue;
            p = rootOf(
              apply(
                view,
                longer.map((c): Edit => ({ op: 'updateClip', id: c.id, patch: { duration: c.duration } })),
              ),
            );
            lengthened++;
            break;
          }
        }
      }
      inStepThroughout(p, count, label);
      if (seed % 4 === 0) heldAfterRate += count.held - before;
    }
    // The projects went where they were meant to: what was compared is not a handful.
    expect(count.together).toBeGreaterThan(SEEDS * 50);
    expect(count.deep).toBeGreaterThan(SEEDS * 20);
    expect(count.pieces).toBeGreaterThan(SEEDS * 10);
    expect(count.entered).toBeGreaterThan(SEEDS * 300);
    expect(count.outside).toBeGreaterThan(SEEDS * 100);
    expect(count.onlyPicture).toBeGreaterThan(SEEDS * 10);
    expect(count.onlySound).toBeGreaterThan(SEEDS * 10);
    expect(count.offClock).toBeGreaterThan(SEEDS * 10);
    expect(count.held).toBeGreaterThan(SEEDS / 2);
    expect(lengthened).toBeGreaterThan(SEEDS / 3);
    expect(rates).toBe(Math.floor(SEEDS / 4));
    // Changing the frame rate leaves such a frame now and then, without any help.
    expect(heldAfterRate).toBeGreaterThanOrEqual(Math.floor(SEEDS / 300));
    // What the document itself put out of step is not compared, and is the smaller part.
    expect(count.apart).toBeLessThan(count.entered / 10);
  }, 120_000);
});
