/**
 * What a compound clip says of a part of it that cannot be shown or heard: the walk that finds it,
 * the chips, the lines of the inspector and the words that are read out.
 */
import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  MAIN,
  MAX_NEST,
  addCompoundSound,
  applyEdits,
  audibleTracks,
  clipEnd,
  emptyProject,
  everySequence,
  innerFrameAt,
  instanceState,
  isRefused,
  makeClip,
  makeTrack,
  viewOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { troubleInside } from '../src/features/inspector/compound';
import {
  chipsOf,
  compoundFacts,
  unheardSentence,
  type ChipFacts,
} from '../src/features/timeline/compoundChips';
import {
  atAnotherSpeed,
  faultInside,
  faultSentence,
  heardInside,
  lacksFile,
  sameInside,
} from '../src/features/timeline/compoundLook';
import { describeClip, describePlace } from '../src/features/timeline/describe';
import { keptTops, topAfter } from '../src/features/timeline/keptScroll';
import type { SeqLevel } from '../src/state/ui';
import { staged } from './compound-stage';

const well: ChipFacts = {
  missing: false,
  undecodable: false,
  gap: null,
  soundLost: null,
  overlapping: false,
  drift: null,
  speed: null,
  speeds: null,
};

/** One compound clip on a timeline: the sequence it shows, 100 frames of it from its first on, or as `init` says. */
type Shows = [seq: ID, init?: Partial<Clip>];

/**
 * A project put together sequence by sequence: `holds` has for each the compound clips on it, as
 * pictures on the track `v:‹sequence›` one after the other, the first called `‹sequence›>0`. Every
 * sequence but `main` is as long as what it holds, and has a solid of 100 frames on a track above.
 */
function build(holds: Record<ID, Shows[]>): Project {
  const edits: Edit[] = [];
  for (const [id, shown] of Object.entries(holds)) {
    if (id !== MAIN)
      edits.push({ op: 'addSequence', sequence: { id, name: id.toUpperCase(), createdAt: 1 } });
    for (const [kind, order] of [
      ['video', 0],
      ['audio', 0],
    ] as const)
      edits.push({
        op: 'addTrack',
        track: { ...makeTrack(kind, order, undefined, id), id: `${kind[0]}:${id}` },
      });
    edits.push({ op: 'addTrack', track: { ...makeTrack('video', 1, undefined, id), id: `w:${id}` } });
    if (id !== MAIN)
      edits.push({ op: 'addClip', clip: makeClip('solid', `w:${id}`, { id: `own:${id}`, duration: 100 }) });
    shown.forEach(([seqId, init], i) => {
      const type = init?.type ?? 'video';
      const clip = makeClip(type, `${type === 'audio' ? 'a' : 'v'}:${id}`, {
        id: `${id}>${i}`,
        seqId,
        start: i * 100,
        duration: 100,
        ...init,
      });
      edits.push({ op: 'addClip', clip });
    });
  }
  return applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), edits);
}

const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch: change }]);

/** `main` shows `a`, `a` shows `b`, and so on down to the last. */
const chain = (...ids: ID[]): Project =>
  build(Object.fromEntries([MAIN, ...ids].map((id, i) => [id, i < ids.length ? [[ids[i]] as Shows] : []])));

const first = (p: Project): Clip => p.clips[`${p.seq}>0`];

describe('a part of a compound clip that is not shown', () => {
  it('is none as deep as compound clips go, and is found one deeper, from the timeline that is open', () => {
    expect(MAX_NEST).toBe(4);
    const four = chain('a', 'b', 'c', 'd');
    expect(faultInside(four, first(four))).toBeNull();
    const five = chain('a', 'b', 'c', 'd', 'e');
    expect(faultInside(five, first(five))).toEqual({ why: 'deep', seq: 'e', within: 'd' });
    // Counted from inside the outermost one, it is no longer too deep.
    const inside = viewOf(five, 'a');
    expect(faultInside(inside, first(inside))).toBeNull();
    // The clip that is itself too deep, or shows nothing, says that and nothing of a part.
    const own = patch(five, 'main>0', { seqId: 'gone' });
    expect(faultInside(own, first(own))).toBeNull();
    expect(compoundFacts(own, first(own))).toMatchObject({ state: 'missing', part: null });
  });

  it('is one that has been deleted, however deep, and one that comes round to itself', () => {
    const gone = build({ [MAIN]: [['a']], a: [['b']], b: [['nowhere']] });
    expect(faultInside(gone, first(gone))).toEqual({ why: 'missing', seq: 'nowhere', within: 'b' });
    const round = build({ [MAIN]: [['a']], a: [['b']], b: [['a']] });
    expect(faultInside(round, first(round))).toEqual({ why: 'loop', seq: 'a', within: 'b' });
    // The nearest is named first.
    const both = build({ [MAIN]: [['a', { duration: 200 }]], a: [['b'], ['nowhere']], b: [['a']] });
    expect(faultInside(both, first(both))).toMatchObject({ why: 'missing', within: 'a' });
    // An empty one is not at fault, only empty.
    const empty = applyEdits(chain('a', 'b'), [{ op: 'removeClip', id: 'own:b' }]);
    expect(instanceState(viewOf(empty, 'a'), viewOf(empty, 'a').clips['a>0'])).toBe('empty');
    expect(faultInside(empty, first(empty))).toBeNull();
  });

  it('is not what would not be drawn: switched off, on a hidden track, or outside the frames that are shown', () => {
    const p = build({ [MAIN]: [['a', { duration: 200 }]], a: [['b'], ['nowhere']], b: [] });
    expect(faultInside(p, first(p))).not.toBeNull();
    const fine = (q: Project): void => expect(faultInside(q, first(q))).toBeNull();
    fine(patch(p, 'a>1', { enabled: false }));
    fine(applyEdits(p, [{ op: 'updateTrack', id: 'v:a', patch: { hidden: true } }]));
    // It lies at the frames 100 to 200 of A: up to its first is as far as it can be shown without it.
    fine(patch(p, 'main>0', { duration: 100 }));
    expect(faultInside(patch(p, 'main>0', { duration: 101 }), first(p))).not.toBeNull();
    const cut = patch(p, 'main>0', { duration: 101 });
    expect(faultInside(cut, first(cut))).not.toBeNull();
    fine(patch(p, 'main>0', { duration: 50, speed: 2 }));
    const fast = patch(p, 'main>0', { duration: 60, speed: 2 });
    expect(faultInside(fast, first(fast))).not.toBeNull();
    fine(patch(p, 'main>0', { freeze: true, sourceIn: 1 }));
    const backwards = patch(p, 'main>0', { reverse: true });
    expect(faultInside(backwards, first(backwards))).not.toBeNull();
    // Nor is a sound: that is for the sound half to say.
    fine(patch(p, 'a>1', { type: 'audio', trackId: 'a:a' }));
  });

  it('is for the sound of a compound clip one that would be heard', () => {
    const audio = { type: 'audio' as const };
    const p = build({ [MAIN]: [['a', audio]], a: [['nowhere', audio]] });
    expect(faultInside(p, first(p))).toEqual({ why: 'missing', seq: 'nowhere', within: 'a' });
    const fine = (q: Project): void => expect(faultInside(q, first(q))).toBeNull();
    fine(patch(p, 'a>0', { audioMuted: true }));
    fine(patch(p, 'a>0', { speed: 2 }));
    fine(patch(p, 'main>0', { speed: 2 }));
    fine(applyEdits(p, [{ op: 'updateTrack', id: 'a:a', patch: { muted: true } }]));
    fine(patch(p, 'a>0', { type: 'video', trackId: 'v:a' }));
  });

  it('is one of the frames that are shown, from the first to the last of them', () => {
    // The one that is gone ends where what is shown begins.
    const before = build({ [MAIN]: [['a', { sourceIn: 100 / 30 }]], a: [['nowhere'], ['b']], b: [] });
    expect(faultInside(before, first(before))).toBeNull();
    // One further down: it begins at the frame 50 of B.
    const upTo = (duration: number) => {
      const p = build({ [MAIN]: [['a']], a: [['b', { duration }]], b: [['nowhere', { start: 50 }]] });
      return faultInside(p, first(p));
    };
    expect(upTo(50)).toBeNull();
    expect(upTo(51)).toMatchObject({ why: 'missing', within: 'b' });
  });

  it('is found whichever of the clips in there was made first', () => {
    const p = build({
      [MAIN]: [['a']],
      a: [
        ['b', { start: 200 }],
        ['nowhere', { start: 50 }],
      ],
      b: [],
    });
    expect(faultInside(p, first(p))).toEqual({ why: 'missing', seq: 'nowhere', within: 'a' });
  });

  it('is one thing for the picture and another for the sound, and for each way to the same sequence', () => {
    const audio = { type: 'audio' as const };
    // The picture is asked first and has nothing wrong with it.
    const p = build({ [MAIN]: [['a'], ['a', audio]], a: [['nowhere', audio]] });
    expect(faultInside(p, p.clips['main>0'])).toBeNull();
    expect(faultInside(p, p.clips['main>1'])).toMatchObject({ why: 'missing' });
    // C by itself is well, and holds more than there is room for by way of A and B.
    const q = build({ [MAIN]: [['c'], ['a']], a: [['b']], b: [['c']], c: [['d']], d: [['e']], e: [] });
    expect(faultInside(q, q.clips['main>0'])).toBeNull();
    expect(faultInside(q, q.clips['main>1'])).toEqual({ why: 'deep', seq: 'e', within: 'd' });
    // X shows P. By way of Q that is well, and by way of P it lies in itself.
    const r = build({
      [MAIN]: [['q'], ['p', { duration: 200 }]],
      q: [['x']],
      p: [['x', { start: 100 }]],
      x: [['p']],
    });
    expect(faultInside(r, r.clips['main>0'])).toBeNull();
    expect(faultInside(r, r.clips['main>1'])).toEqual({ why: 'loop', seq: 'p', within: 'x' });
  });

  it('is asked again at another frame rate, at which other frames are shown', () => {
    const p = build({
      // The second 2 of B is its frame 60, and at twice the rate its frame 120.
      [MAIN]: [
        ['a', { duration: 30 }],
        ['b', { duration: 30, sourceIn: 2 }],
      ],
      a: [['b', { duration: 30, sourceIn: 2 }]],
      b: [['nowhere', { start: 100 }]],
    });
    const fast = { ...p, settings: { ...p.settings, fpsNum: 60 } };
    for (const id of ['main>0', 'main>1']) {
      expect(faultInside(p, p.clips[id]), id).toBeNull();
      expect(faultInside(fast, p.clips[id]), id).toMatchObject({ why: 'missing', within: 'b' });
      expect(faultInside(p, p.clips[id]), id).toBeNull();
    }
  });

  it('is what going down at every single frame finds, whatever shows what', () => {
    let seed = 77;
    const pick = (below: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * below);
    };
    /** Every fault a frame of `c` comes to. */
    const at = (p: Project, c: Clip, local: number, path: ID[], out: Set<string>): void => {
      const seq = c.seqId as ID;
      const view = viewOf(p, seq);
      const frame = innerFrameAt(c, local, p);
      const heard = audibleTracks(view);
      for (const x of Object.values(view.clips)) {
        if (x.seqId == null || !x.enabled || frame < x.start || frame >= clipEnd(x)) continue;
        if (x.type !== c.type) continue;
        if (x.type === 'audio' ? !heard.has(x.trackId) || atAnotherSpeed(x) : view.tracks[x.trackId].hidden)
          continue;
        const state = instanceState(p, x, [...path, seq]);
        if (state === 'ok') at(p, x, frame - x.start, [...path, seq], out);
        else if (state !== 'empty') out.add(`${state} ${x.seqId} ${seq}`);
      }
    };
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    let faults = 0;
    let none = 0;
    for (let round = 0; round < 250; round++) {
      const type = pick(4) ? ('video' as const) : ('audio' as const);
      const holds: Record<ID, Shows[]> = { [MAIN]: [] };
      ids.forEach((id, k) => {
        holds[id] = Array.from({ length: pick(4) }, (): Shows => [
          // Mostly the next one down, now and then any, or one that is not there.
          pick(3) ? (ids[k + 1 + pick(2)] ?? 'f') : pick(2) ? ids[pick(ids.length)] : 'nowhere',
          {
            type,
            duration: 1 + pick(60),
            sourceIn: pick(200) / 30,
            speed: pick(5) ? 1 : 2,
            reverse: !pick(9),
            enabled: pick(7) > 0,
          },
        ]);
      });
      holds[MAIN] = [0, 1, 2].map((): Shows => [
        ids[pick(3)],
        { type, duration: 1 + pick(250), sourceIn: pick(90) / 30 },
      ]);
      const p = build(holds);
      for (const c of Object.values(p.clips)) {
        const found = new Set<string>();
        if (instanceState(p, c) === 'ok') for (let f = 0; f < c.duration; f++) at(p, c, f, [MAIN], found);
        const fault = faultInside(p, c);
        const said = fault && `${fault.why} ${fault.seq} ${fault.within}`;
        if (found.size) expect([...found], `round ${round} ${c.id}`).toContain(said);
        else expect(said, `round ${round} ${c.id}`).toBeNull();
        if (found.size) faults++;
        else none++;
      }
    }
    expect(faults).toBeGreaterThan(100);
    expect(none).toBeGreaterThan(100);
  });

  it('is said with the compound clip that is at fault, and what to do about it', () => {
    const five = chain('a', 'b', 'c', 'd', 'e');
    const [clip] = [first(five)];
    const facts = compoundFacts(five, clip)!;
    expect(facts.part).toBe(
      '“E” inside “D” lies more than 4 compound clips deep here, so that part shows nothing; take apart one of those around it.',
    );
    const [chip, ...rest] = chipsOf(clip, facts, well);
    expect(chip).toEqual({ id: 'part', texts: ['Part not shown', ''], tip: facts.part, warn: true });
    expect(rest).toEqual([]);
    expect(troubleInside(five, clip)).toEqual({ part: `Part not shown: ${facts.part}`, unheard: null });
    expect(describeClip(clip, 'V1', five.settings, {}, facts)).toBe(
      'A, compound clip, V1, 0:00.00 to 0:03.10, part of it is not shown',
    );
    const missing = { why: 'missing', seq: 'nowhere', within: 'b' } as const;
    expect(faultSentence(five, missing, false)).toBe(
      'A compound clip inside “B” has been deleted, so that part shows nothing; open “B” and delete the clip that is left.',
    );
    expect(faultSentence(five, { why: 'loop', seq: 'a', within: 'b' }, true)).toBe(
      '“A” lies inside itself, so that part plays nothing; open “B” and delete it there.',
    );
    const audio = { type: 'audio' as const };
    const p = build({ [MAIN]: [['a', audio]], a: [['nowhere', audio]] });
    expect(chipsOf(first(p), compoundFacts(p, first(p))!, well)[0].texts).toEqual(['Part not heard', '']);
    expect(describeClip(first(p), 'A1', p.settings, {}, compoundFacts(p, first(p)))).toContain(
      ', part of it is not heard',
    );
  });
});

describe('what the inspector says of the picture and the sound of a compound clip', () => {
  const audio = { type: 'audio' as const };
  const pair = { linkId: 'pair', start: 0 };

  it('is the same whichever of the two is selected', () => {
    const p = build({
      [MAIN]: [
        ['a', pair],
        ['a', { ...audio, ...pair }],
      ],
      a: [['b'], ['nowhere', { ...audio, start: 0 }]],
      b: [],
    });
    const said =
      'Part not heard: a compound clip inside “A” has been deleted, so that part plays nothing; open “A” and delete the clip that is left.';
    for (const id of ['main>0', 'main>1'])
      expect(troubleInside(p, p.clips[id]), id).toEqual({ part: said, unheard: null });
    // With one in the picture as well it is the picture that is spoken of.
    const both = patch(p, 'a>0', { seqId: 'nowhere' });
    expect(troubleInside(both, both.clips['main>0']).part).toMatch(/^Part not shown: a compound clip/);
  });

  it('is nothing of another compound clip that is linked to it', () => {
    const p = build({
      [MAIN]: [
        ['a', pair],
        ['b', { ...pair, start: 100 }],
      ],
      a: [],
      b: [['nowhere']],
    });
    expect(troubleInside(p, p.clips['main>0'])).toEqual({ part: null, unheard: null });
    expect(troubleInside(p, p.clips['main>1']).part).toMatch(/^Part not shown: /);
  });

  it('is that the speed comes first, where there is a sound to add at another one', () => {
    const p = build({ [MAIN]: [['a', { speed: 2, duration: 50 }]], a: [] });
    const heard = applyEdits(p, [
      {
        op: 'addAsset',
        asset: { ...ASSET_DEFAULTS, id: 'tone', name: 'tone.wav', kind: 'audio', duration: 4 },
      },
      { op: 'addClip', clip: makeClip('audio', 'a:a', { id: 'tone', assetId: 'tone', duration: 100 }) },
    ]);
    expect(troubleInside(heard, first(heard))).toEqual({
      part: null,
      unheard:
        'Sound inside not heard: this clip has a picture only. Set it to normal speed to add its sound.',
    });
  });
});

describe('what it costs to find out', () => {
  /** How often the clips inside, those of every sequence but `main`, are read. */
  function counted(p: Project): { project: Project; looks: () => number } {
    let looks = 0;
    const sequences = Object.fromEntries(
      Object.entries(everySequence(p)).map(([id, s]) => {
        if (id === MAIN) return [id, s];
        const clips = Object.fromEntries(
          Object.entries(s.clips).map(([cid, clip]) => [
            cid,
            new Proxy(clip, {
              get(target, key, receiver) {
                looks++;
                return Reflect.get(target, key, receiver);
              },
            }),
          ]),
        );
        return [id, { ...s, clips }];
      }),
    );
    return { project: { ...p, sequences }, looks: () => looks };
  }

  it('is what there is inside, once, for five hundred clips that show the same', () => {
    const inner = Array.from({ length: 200 }, (): Shows => ['b']);
    const p = build({
      [MAIN]: Array.from({ length: 500 }, (): Shows => ['a', { duration: 20_000 }]),
      a: inner,
      b: [],
    });
    const { project, looks } = counted(p);
    for (const c of Object.values(project.clips)) expect(faultInside(project, c)).toBeNull();
    const once = looks();
    expect(once).toBeLessThan(200 * 60);
    // An edit of the timeline outside costs nothing in here, and one of a clip asks for that clip.
    const taller = applyEdits(project, [{ op: 'updateTrack', id: 'v:main', patch: { height: 80 } }]);
    for (const c of Object.values(taller.clips)) expect(faultInside(taller, c)).toBeNull();
    expect(looks()).toBe(once);
    const moved = patch(taller, 'main>7', { start: 90_000 });
    for (const c of Object.values(moved.clips)) expect(faultInside(moved, c)).toBeNull();
    expect(looks()).toBeLessThanOrEqual(2 * once);
  });

  it('is for each piece of a long one what lies in that piece', () => {
    const p = build({
      [MAIN]: Array.from({ length: 400 }, (_, i): Shows => ['a', { sourceIn: (i * 100) / 30 }]),
      a: Array.from({ length: 400 }, (): Shows => ['b']),
      b: [],
    });
    const { project, looks } = counted(p);
    for (const c of Object.values(project.clips)) expect(faultInside(project, c)).toBeNull();
    expect(looks()).toBeLessThan(400 * 100);
  });

  it('is one look at each file inside, however many clips show them, whenever a file changes', () => {
    const files = Array.from({ length: 200 }, (_, i) => `f${i}`);
    const p = applyEdits(
      build({ [MAIN]: Array.from({ length: 100 }, (): Shows => ['a', { duration: 20_000 }]), a: [] }),
      files.flatMap((id, i): Edit[] => [
        { op: 'addAsset', asset: { ...ASSET_DEFAULTS, id, name: id, kind: 'video', duration: 9 } },
        { op: 'addClip', clip: makeClip('video', 'v:a', { id: `c:${id}`, assetId: id, start: i * 10 }) },
        { op: 'addClip', clip: makeClip('audio', 'a:a', { id: `s:${id}`, assetId: id, start: i * 10 }) },
      ]),
    );
    let looks = 0;
    const watch = (assets: Project['assets']): Project['assets'] =>
      new Proxy(assets, {
        get: (all, id, receiver) => (looks++, Reflect.get(all, id, receiver)),
        getOwnPropertyDescriptor: (all, id) => (looks++, Reflect.getOwnPropertyDescriptor(all, id)),
      });
    const online = new Set<ID>();
    const ask = (q: Project, before: Project): boolean[] =>
      Object.values(q.clips).map((c) => {
        expect(compoundFacts(q, c)?.unheard).toBe(true);
        expect(lacksFile(q, c, online)).toBe(false);
        return sameInside({ project: before, offline: online }, { project: q, offline: online }, c);
      });
    const start = { ...p, assets: watch(p.assets) };
    ask(start, start);
    looks = 0;
    // Another file than any inside, and then one of those.
    const spare = { ...ASSET_DEFAULTS, id: 'spare', name: 'spare', kind: 'image' as const };
    const more = { ...start, assets: watch({ ...p.assets, spare }) };
    expect(new Set(ask(more, start))).toEqual(new Set([true]));
    const renamed = { ...more, assets: watch({ ...p.assets, spare, f7: { ...p.assets.f7, name: 'seven' } }) };
    expect(new Set(ask(renamed, more))).toEqual(new Set([false]));
    expect(looks).toBeLessThan(200 * 2 * 8);
    // What is offline by now is seen, and what is gone.
    const clip = first(renamed);
    expect(lacksFile(renamed, clip, new Set(['f3']))).toBe(true);
    expect(lacksFile({ ...renamed, assets: { spare } }, clip, online)).toBe(true);
  });

  it('is no more for a sound that is missed, of which each clip that shows it is asked once', () => {
    const silent = Array.from({ length: 200 }, (): Shows => ['b', { type: 'audio', enabled: false }]);
    const p = build({
      [MAIN]: Array.from({ length: 100 }, (): Shows => ['a', { duration: 20_000 }]),
      a: silent,
      b: [],
    });
    const { project, looks } = counted(p);
    const ask = (q: Project): void => {
      for (const c of Object.values(q.clips)) expect(compoundFacts(q, c)?.unheard).toBe(false);
    };
    ask(project);
    const once = looks();
    // A few looks at each of the two hundred clips inside, not one for each clip that shows them.
    expect(once).toBeLessThan(200 * 25);
    ask(applyEdits(project, [{ op: 'updateTrack', id: 'v:main', patch: { height: 80 } }]));
    expect(looks()).toBe(once);
    ask(patch(project, 'main>7', { start: 90_000 }));
    expect(looks() - once).toBeLessThan(200 * 5);
  });

  it('is not multiplied by the levels: four of twenty-five clips each', () => {
    const level = (seq: ID): Shows[] => Array.from({ length: 25 }, (): Shows => [seq, { duration: 100 }]);
    const { project, looks } = counted(
      build({ [MAIN]: level('a'), a: level('b'), b: level('c'), c: level('d'), d: [] }),
    );
    for (const c of Object.values(project.clips)) expect(faultInside(project, c)).toBeNull();
    // 25 to the power of 4 ways down lead through 75 clips.
    expect(looks()).toBeLessThan(75 * 200);
    // And when each level is 25 sequences that all show the whole of the next.
    const wide: Record<ID, Shows[]> = { [MAIN]: [] };
    const row = (n: number): Shows[] =>
      Array.from({ length: 25 }, (_, i): Shows => [`s${n}-${i}`, { duration: 2500 / 25 }]);
    wide[MAIN] = row(0);
    for (let n = 0; n < 4; n++) for (let i = 0; i < 25; i++) wide[`s${n}-${i}`] = n < 3 ? row(n + 1) : [];
    const many = counted(build(wide));
    for (const c of Object.values(many.project.clips)) expect(faultInside(many.project, c)).toBeNull();
    expect(many.looks()).toBeLessThan(75 * 25 * 200);
  });

  it('has an end where every sequence shows every other one', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `s${i}`);
    // All of them switched off but for the ways on, so that no fault ends the search early.
    const p = build({
      [MAIN]: [['s0', { duration: 3000 }]],
      ...Object.fromEntries(ids.map((id) => [id, ids.map((x): Shows => [x, { enabled: x !== id }])])),
    });
    const began = performance.now();
    faultInside(p, first(p));
    expect(performance.now() - began).toBeLessThan(500);
  });
});

describe('a search inside that comes to its limit', () => {
  it('is given up, and takes nothing for well that it has not seen', () => {
    // Three levels of thirty that show all of the next, and each the outermost one, switched off: it
    // is on every way, so that what is found on one says nothing of another. 27,000 ways down.
    const row = (n: number): Shows[] => [
      ...Array.from({ length: 30 }, (_, i): Shows => [`s${n}-${i}`, { speed: 30 }]),
      ['top', { enabled: false, start: 3000 }],
    ];
    const holds: Record<ID, Shows[]> = {
      [MAIN]: [['top', { duration: 3100 }], ['other']],
      top: [...row(0).slice(0, 30), ['quiet', { start: 3000 }]],
      other: [['quiet']],
      quiet: [['nowhere']],
    };
    for (let n = 0; n < 3; n++)
      for (let i = 0; i < 30; i++) holds[`s${n}-${i}`] = n < 2 ? row(n + 1) : [['top', { enabled: false }]];
    const p = build(holds);
    let looks = 0;
    const sequences = Object.fromEntries(
      Object.entries(everySequence(p)).map(([id, s]) => {
        if (id === MAIN) return [id, s];
        const clips = Object.entries(s.clips).map(([cid, clip]) => [
          cid,
          new Proxy(clip, {
            get(target, key, receiver) {
              if (key === 'enabled') looks++;
              return Reflect.get(target, key, receiver);
            },
          }),
        ]);
        return [id, { ...s, clips: Object.fromEntries(clips) }];
      }),
    );
    const project = { ...p, sequences };
    expect(faultInside(project, first(project))).toBeNull();
    expect(looks).toBeGreaterThan(10_000);
    expect(looks).toBeLessThan(25_000);
    // What it came to last was not gone into, and by another way what is wrong there is found.
    expect(faultInside(project, project.clips['main>1'])).toMatchObject({ why: 'missing', within: 'quiet' });
  });
});

describe('a sound inside that is not heard', () => {
  /** “Scene” without its sound clip, which is what one looks like that got its sound afterwards. */
  const alone = () => {
    const { store, pic, snd, seq } = staged();
    store.commit([{ op: 'removeClip', id: snd }]);
    return { store, pic, seq, p: store.get() };
  };

  it('is said by the chip, the inspector and the words that are read out', () => {
    const { p, pic } = alone();
    const facts = compoundFacts(p, p.clips[pic])!;
    expect(facts).toMatchObject({ state: 'ok', unheard: true, silent: false });
    const chips = chipsOf(p.clips[pic], facts, well);
    expect(chips.map((chip) => chip.id)).toEqual(['unheard', 'linked']);
    expect(chips[0]).toMatchObject({
      texts: ['Sound inside not heard', 'Not heard', ''],
      tip: 'This clip has a picture only, so the sound inside is not heard; add its sound from its menu or the inspector.',
      warn: true,
    });
    expect(troubleInside(p, p.clips[pic]).unheard).toBe(
      'Sound inside not heard: this clip has a picture only.',
    );
    expect(describeClip(p.clips[pic], 'V1', p.settings, {}, facts)).toContain(
      'the sound inside is not heard',
    );
    expect(unheardSentence({ ...p.clips[pic], speed: 2 })).toBe(
      'This clip has a picture only, so the sound inside is not heard; set it to normal speed, then add its sound.',
    );
  });

  it('is said no more once its sound is added, and not of one that has it', () => {
    const { store, p, pic } = alone();
    const r = addCompoundSound(p, pic);
    if (isRefused(r)) throw new Error(r.refused);
    store.commit(r.edits);
    const q = store.get();
    expect(compoundFacts(q, q.clips[pic])?.unheard).toBe(false);
    expect(troubleInside(q, q.clips[pic])).toEqual({ part: null, unheard: null });
    const whole = staged();
    const w = whole.store.get();
    expect(compoundFacts(w, w.clips[whole.pic])?.unheard).toBe(false);
    expect(compoundFacts(w, w.clips[whole.snd])?.unheard).toBe(false);
  });

  it('comes and goes with what is inside, for a clip that is the same object all the while', () => {
    const { store, seq, pic } = alone();
    const [track] = Object.values(viewOf(store.get(), seq).tracks).filter((t) => t.kind === 'audio');
    const clip = store.get().clips[pic];
    const muted = applyEdits(store.get(), [{ op: 'updateTrack', id: track.id, patch: { muted: true } }]);
    expect(muted.clips[pic]).toBe(clip);
    expect(compoundFacts(store.get(), clip)?.unheard).toBe(true);
    expect(compoundFacts(muted, clip)?.unheard).toBe(false);
    expect(compoundFacts(store.get(), clip)?.unheard).toBe(true);
  });

  it('goes with the file of the sound inside, and comes back with it', () => {
    const { store, pic } = alone();
    const clip = store.get().clips[pic];
    expect(compoundFacts(store.get(), clip)?.unheard).toBe(true);
    store.commit([{ op: 'removeAsset', id: 'spare' }]);
    expect(compoundFacts(store.get(), clip)?.unheard).toBe(true);
    store.undoManager.stopCapturing();
    store.commit([{ op: 'removeAsset', id: 'inner' }]);
    expect(store.get().clips[pic]).toBe(clip);
    expect(compoundFacts(store.get(), clip)?.unheard).toBe(false);
    expect(troubleInside(store.get(), clip).unheard).toBeNull();
    store.undo();
    expect(compoundFacts(store.get(), store.get().clips[pic])?.unheard).toBe(true);
  });

  it('is told of the timeline it is asked for', () => {
    const { store, pic } = alone();
    const p = store.get();
    const clip = p.clips[pic];
    expect(heardInside(p, clip)).toBe(true);
    // On the timeline it shows itself it would lie in itself.
    expect(heardInside(viewOf(p, clip.seqId as ID), clip)).toBe(false);
    expect(heardInside(p, clip)).toBe(true);
  });
});

describe('which timeline is open, in words', () => {
  it('is its name, and nothing where a notice has said it', () => {
    const { store, seq } = staged();
    const p = store.root();
    expect(describePlace(viewOf(p, seq), [])).toBe('Inside “Scene”');
    expect(describePlace(p, [seq])).toBe('Main timeline');
    expect(describePlace(p, ['deleted'])).toBe('');
    // Whichever of those one was inside of it is: the one that was open may well be left.
    expect(describePlace(p, ['deleted', seq])).toBe('');
  });
});

describe('how far down its tracks each timeline is scrolled', () => {
  const level = (seq: ID): SeqLevel => ({ seq, via: null, frame: 0, range: null, scrollX: 0, ppf: 1 });
  const [a, b, c] = ['a', 'b', 'c'].map(level);

  it('is kept for every one on the way back, however many steps that is', () => {
    let tops: number[] = [];
    tops = keptTops(tops, [], [a], 300);
    expect(tops).toEqual([300, 0]);
    tops = keptTops(tops, [a], [a, b], 120);
    expect(tops).toEqual([300, 120, 0]);
    // One step, and then in again: the inside begins at the top once more.
    const out = keptTops(tops, [a, b], [a], 40);
    expect(out).toEqual([300, 120]);
    expect(keptTops(out, [a], [a, b], 130)).toEqual([300, 130, 0]);
    // All the way at once.
    expect(keptTops(tops, [a, b], [], 40)).toEqual([300]);
  });

  it('is the top for one that was not come from, and is not taken from tracks that are not on screen', () => {
    // Someone is followed from inside A to inside C.
    expect(keptTops([300, 0], [a], [c], 80)).toEqual([300, 0]);
    expect(keptTops([300, 0], [a], [c, b], 80)).toEqual([300, 0, 0]);
    // Two changes in one go: what is on screen still is the timeline from before the first.
    expect(keptTops([300, 0], [a], [a, b], null)).toEqual([300, 0, 0]);
    expect(keptTops([300, 120], [a], [a, b], null)).toEqual([300, 120, 0]);
    // The levels are written anew for another frame rate, and the way is the same.
    expect(keptTops([300, 0], [a], [{ ...a, frame: 9 }], 80)).toEqual([300, 80]);
  });

  it('gives way by as much as it takes for a clip to be seen', () => {
    const box = { top: 100, bottom: 300 };
    expect(topAfter(50, box, { top: 120, bottom: 170 })).toBe(50);
    expect(topAfter(50, box, { top: 280, bottom: 330 })).toBe(50);
    expect(topAfter(50, box, { top: 60, bottom: 90 })).toBe(10);
    expect(topAfter(50, box, { top: 310, bottom: 360 })).toBe(110);
  });
});
