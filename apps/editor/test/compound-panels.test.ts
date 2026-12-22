import { describe, expect, it, vi } from 'vitest';
import {
  MAIN,
  MAX_NEST,
  SOUND_AT_NORMAL_SPEED,
  applyEdits,
  instanceState,
  linkedIds,
  sequenceSpan,
  speedRefusal,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import type { ExportWarning } from '@tandem/engine';
import { inside, openedBy, timelineOf } from '../src/features/collab/place';
import { compoundAt, groupProblems } from '../src/features/export/plan';
import { TROUBLE_SAID, compoundTrouble, speedGates } from '../src/features/inspector/compound';
import { usesText } from '../src/features/library/compounds';
import { onlyCompound, usesOf } from '../src/state/sequences';
import { rampGroups } from '../src/state/timing';
import { compound, plain, staged, storeOf } from './compound-stage';

// The real one, counted: what a project without compound clips is asked.
vi.mock('@tandem/core', async (original) => {
  const core = await original<typeof import('@tandem/core')>();
  return { ...core, speedRefusal: vi.fn(core.speedRefusal) };
});

const patch = (p: Project, id: ID, patch: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch }]);

describe('what is the matter with a compound clip', () => {
  it('is nothing for one that shows and sounds as made, whichever half is asked about', () => {
    const { store, pic, snd } = staged();
    const p = store.get();
    expect(compoundTrouble(p, p.clips[pic])).toBeNull();
    expect(compoundTrouble(p, p.clips[snd])).toBeNull();
    // Nor for a clip that is no compound clip.
    expect(compoundTrouble(p, p.clips.a)).toBeNull();
  });

  it('is told by the picture for its sound: no sound at any speed but the normal one', () => {
    const { store, pic, snd } = staged();
    const p = store.get();
    const off: Partial<Clip>[] = [
      { speed: 2 },
      { reverse: true },
      { freeze: true },
      {
        ramp: [
          { m: 0, v: 1 },
          { m: 2, v: 2 },
        ],
      },
    ];
    for (const change of off) {
      const q = patch(p, snd, change);
      expect(compoundTrouble(q, q.clips[pic])).toBe('silent');
      expect(compoundTrouble(q, q.clips[snd])).toBe('silent');
    }
    // The picture alone at another speed is still seen, and its sound is heard as it is.
    const q = patch(p, pic, { speed: 2 });
    expect(compoundTrouble(q, q.clips[pic])).toBeNull();
    // Once the sound goes its own way, the picture has nothing to say about it.
    const apart = patch(patch(p, snd, { speed: 2, linkId: null }), pic, { linkId: null });
    expect(compoundTrouble(apart, apart.clips[pic])).toBeNull();
    expect(compoundTrouble(apart, apart.clips[snd])).toBe('silent');
  });

  it('is first of all what keeps it from showing anything', () => {
    const { store, seq, pic, snd } = staged();
    const p = store.get();
    const gone = patch(patch(p, pic, { seqId: 'nowhere' }), snd, { seqId: 'nowhere', speed: 2 });
    expect(compoundTrouble(gone, gone.clips[pic])).toBe('missing');
    expect(compoundTrouble(gone, gone.clips[snd])).toBe('missing');

    // Seen from inside, a clip that shows what it lies in.
    store.look(seq);
    const inside = store.get();
    const [any] = Object.values(inside.clips).filter((c) => c.type === 'video');
    expect(compoundTrouble(inside, { ...any, assetId: null, seqId: seq })).toBe('loop');
    store.commit(Object.keys(inside.clips).map((id) => ({ op: 'removeClip' as const, id })));
    store.look('main');
    const bare = store.get();
    expect(compoundTrouble(bare, bare.clips[pic])).toBe('empty');
  });

  it('is said in a sentence that begins with the words the timeline marks the clip with', () => {
    const chips = {
      missing: 'Missing',
      loop: 'Loop',
      deep: 'Too deep',
      empty: 'Empty',
      silent: 'No sound at this speed',
    };
    expect(Object.keys(TROUBLE_SAID).sort()).toEqual(Object.keys(chips).sort());
    for (const [trouble, words] of Object.entries(chips)) {
      const said = TROUBLE_SAID[trouble as keyof typeof TROUBLE_SAID];
      expect(said.startsWith(`${words}: `)).toBe(true);
      expect(said.endsWith('.')).toBe(true);
    }
    expect(TROUBLE_SAID.deep).toContain(`${MAX_NEST} deep`);
  });

  it('agrees with what is drawn', () => {
    const { store, pic } = staged();
    const p = store.get();
    for (const seqId of ['nowhere', p.clips[pic].seqId as ID]) {
      const q = patch(p, pic, { seqId });
      const state = instanceState(q, q.clips[pic]);
      expect(compoundTrouble(q, q.clips[pic])).toBe(state === 'ok' ? null : state);
    }
  });

  it('comes with how often it is used, in the words the library has for it', () => {
    expect([0, 1, 2, 12].map(usesText)).toEqual(['Unused', 'Used once', 'Used 2 times', 'Used 12 times']);
  });
});

describe('controls of speed that would be refused', () => {
  const gates = (p: Project, ids: ID[]) => speedGates(p, ids, rampGroups(p, ids));
  const shut = { speed: SOUND_AT_NORMAL_SPEED, reverse: SOUND_AT_NORMAL_SPEED, ramp: SOUND_AT_NORMAL_SPEED };
  const open = { speed: null, reverse: null, ramp: null };

  it('are the ones for a selection with the sound of a compound clip', () => {
    const { store, pic, snd } = staged();
    const p = store.get();
    expect(gates(p, [pic, snd])).toEqual(shut);
    expect(gates(p, [snd])).toEqual(shut);
    // With an ordinary clip selected as well, the change would be refused as a whole.
    expect(gates(p, ['a', pic, snd])).toEqual(shut);
  });

  it('are the ones of a ramp for the picture alone, which takes the sound linked to it along', () => {
    const { store, pic } = staged();
    expect(gates(store.get(), [pic])).toEqual({ ...open, ramp: SOUND_AT_NORMAL_SPEED });
  });

  it('are none for a picture without its sound, and for ordinary clips beside a compound clip', () => {
    const { store, pic, snd } = staged();
    const p = store.get();
    expect(gates(applyEdits(p, [{ op: 'removeClip', id: snd }]), [pic])).toEqual(open);
    expect(gates(patch(patch(p, snd, { linkId: null }), pic, { linkId: null }), [pic])).toEqual(open);
    expect(gates(p, ['a'])).toEqual(open);
    expect(gates(p, [])).toEqual(open);
  });

  it('say what the operations would say, whatever is selected', () => {
    const { store, pic, snd } = staged();
    const p = store.get();
    const two = [
      { m: 0, v: 1 },
      { m: 1, v: 2 },
    ];
    for (const ids of [[pic], [snd], [pic, snd], ['a'], ['a', snd], ['a', pic]]) {
      const said = gates(p, ids);
      expect(said.speed).toBe(speedRefusal(p, ids, { speed: 0.5 }));
      expect(said.reverse).toBe(speedRefusal(p, ids, { reverse: true }));
      const ramps = Object.fromEntries(ids.map((id) => [id, two]));
      expect(said.ramp).toBe(speedRefusal(p, ids, { ramps }));
    }
  });

  it('are not looked for in a project without compound clips', () => {
    const p = plain();
    vi.mocked(speedRefusal).mockClear();
    expect(speedGates(p, ['a', 's'], rampGroups(p, ['a', 's']))).toEqual(open);
    expect(speedRefusal).not.toHaveBeenCalled();
  });
});

describe('what the panel reads of a compound clip in a large project', () => {
  /** `p` with its clips behind a counter of how often all of them are gone through. */
  const counted = (p: Project): { p: Project; walks: () => number } => {
    let walks = 0;
    const clips = new Proxy(p.clips, {
      ownKeys: (all) => {
        walks++;
        return Reflect.ownKeys(all);
      },
    });
    return { p: { ...p, clips }, walks: () => walks };
  };

  it('goes through the clips no more than twice for each state of the project, however often it is asked', () => {
    const { a } = plain().clips;
    const far = Array.from({ length: 5000 }, (_, i): Edit => {
      const id = `far${i}`;
      return { op: 'addClip', clip: { ...a, id, start: 1000 + i * 60 } };
    });
    const store = storeOf(applyEdits(plain(), far));
    const { seq, created } = compound(store, ['b', 'c', 't', 's'], 'Scene');
    const all = counted(store.get());
    const read = () => {
      const q = all.p;
      const one = onlyCompound(q, created) as Clip;
      return [
        one.id,
        usesOf(q, seq),
        sequenceSpan(q, seq),
        compoundTrouble(q, one),
        speedGates(q, created, rampGroups(q, created)),
      ];
    };
    const first = read();
    expect(first.slice(1, 4)).toEqual([1, { start: 200, end: 320 }, null]);
    expect(all.walks()).toBeLessThanOrEqual(2);
    const after = all.walks();
    expect(read()).toEqual(first);
    expect(all.walks()).toBe(after);
  });
});

describe('where someone else is', () => {
  it('is the compound clip they have open, by the name it has now', () => {
    const { store, seq } = staged();
    expect(timelineOf(store.get(), { seq })).toBe(seq);
    expect(openedBy(store.get(), { seq })).toBe('Scene');
    store.commit([{ op: 'updateSequence', id: seq, patch: { name: 'Opening' } }]);
    expect(inside(openedBy(store.get(), { seq }))).toBe(' in “Opening”');
    // The same from inside it.
    store.look(seq);
    expect(timelineOf(store.get(), { seq })).toBe(seq);
    expect(openedBy(store.get(), { seq })).toBe('Opening');
  });

  it('is the main timeline for who says nothing, and for a compound clip that is not in this project', () => {
    const { store, seq } = staged();
    for (const who of [{}, { seq: MAIN }, { seq: 'gone' }, { seq: 'constructor' }, { seq: '' }]) {
      expect(timelineOf(store.get(), who)).toBe(MAIN);
      expect(inside(openedBy(store.get(), who))).toBe('');
    }
    store.commit([{ op: 'removeSequence', id: seq }]);
    expect(timelineOf(store.get(), { seq })).toBe(MAIN);
  });
});

describe('an export problem with a file inside a compound clip', () => {
  const missing = (clipId: ID, frame: number): ExportWarning =>
    ({
      clipId,
      assetId: 'inner',
      name: 'inner.mp4',
      frame,
      reason: 'missing',
      message: '“inner.mp4” is not on this device or the server, so it is missing from the export.',
    }) as unknown as ExportWarning;

  it('is placed by the name of the compound clip on the main timeline', () => {
    const { store, seq, pic } = staged();
    expect(compoundAt(store.root(), pic)).toBe('Scene');
    // It is the name of what the clip shows, whatever the clip itself is called.
    store.commit([{ op: 'updateClip', id: pic, patch: { name: 'Opening' } }]);
    expect(compoundAt(store.root(), pic)).toBe('Scene');
    // Inside another, it is the outer one that lies on the main timeline.
    const outer = compound(store, [pic, ...linkedIds(store.get(), pic).filter((id) => id !== pic)], 'Act');
    expect(compoundAt(store.root(), outer.created[0])).toBe('Act');
    expect(outer.seq).not.toBe(seq);
  });

  it('is an ordinary place for any other clip, and for one that is gone', () => {
    const { store } = staged();
    expect(compoundAt(store.root(), 'a')).toBeNull();
    expect(compoundAt(store.root(), 'nowhere')).toBeNull();
    expect(compoundAt(storeOf(plain()).root(), 'b')).toBeNull();
  });

  it('keeps one line for the file, with a place for each clip it is missing from', () => {
    const { store, pic } = staged();
    const [group, ...rest] = groupProblems([missing(pic, 200), missing('b2', 40)]);
    expect(rest).toEqual([]);
    expect(group.places.map((at) => compoundAt(store.root(), at.clipId))).toEqual([null, 'Scene']);
  });
});
