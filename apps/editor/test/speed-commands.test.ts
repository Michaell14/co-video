/**
 * The commands that change the speed of clips, one after another as somebody gives them who tries things
 * out: what the clips hold is remembered from one to the next (`stretches.ts`), and what is in the
 * way is said.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  ProjectStore,
  ReviewStore,
  applyEdits,
  changeFrameRate,
  emptyProject,
  trimClips,
  type Clip,
  type ID,
  type Project,
  type RampShape,
} from '@tandem/core';
import { currentSession, setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { mayEdit } from '../src/state/access';
import { cmd } from '../src/state/commands';
import { keepStretches, stretchesOf } from '../src/state/stretches';
import {
  speedEdits,
  speedGesture,
  speedGestureCutShort,
  speedStepped,
  type SpeedGesture,
} from '../src/state/timing';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { deck, plain, storeOf } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
/** Presses the button of the last notice. */
const press = (): void => vi.mocked(toast).mock.lastCall![2]!.run();

/** A store that holds `p`, open in the editor. */
function open(p: Project): ProjectStore {
  const store = storeOf(p);
  const meta = { role: 'owner' as const, newer: false, shared: false };
  setCurrentSession({
    store,
    review: new ReviewStore(),
    player: deck(),
    getMeta: () => meta,
    get canEdit() {
      return mayEdit(meta);
    },
  } as unknown as Session);
  return store;
}

/** A take of so many frames, picture `v` and sound `a`, alone on the stage but for `more`. */
let takes = 0;
function take(duration: number, init: Partial<Clip> = {}, more: Clip[] = []) {
  const from = plain();
  const n = ++takes;
  const ids: [ID, ID] = [`v${n}-`, `a${n}-`];
  const linkId = `take${n}`;
  const clips = [
    { ...from.clips.a, id: ids[0], start: 100, duration, sourceIn: 5, linkId, ...init },
    { ...from.clips.s, id: ids[1], assetId: 'outer', start: 100, duration, sourceIn: 5, linkId, ...init },
    ...more,
  ];
  const tidy = applyEdits(
    from,
    Object.keys(from.clips).map((id) => ({ op: 'removeClip' as const, id })),
  );
  const store = open(
    applyEdits(
      tidy,
      clips.map((clip) => ({ op: 'addClip' as const, clip })),
    ),
  );
  ui().select(ids);
  const now = (): Clip[] => ids.map((id) => store.get().clips[id]);
  return { store, ids, now, length: () => now().map((c) => c.duration) };
}

const SHAPES: RampShape[] = ['hero', 'bullet', 'montage', 'rampUp', 'rampDown'];

beforeEach(() => {
  ui().set({ seqPath: [], selection: [], rippleMode: false, linkedSelection: true });
});
afterEach(() => {
  vi.mocked(toast).mockClear();
  expect(currentSession()).not.toBeNull();
  setCurrentSession(null);
  ui().set({ seqPath: [], selection: [], rippleMode: false, linkedSelection: true });
});

describe('trying speeds and shapes', () => {
  it('gives a clip back exactly as long as it was, without ripple editing and with it', () => {
    for (const rippleMode of [false, true]) {
      for (const duration of [75, 97, 120]) {
        for (const reverse of [false, true]) {
          const t = take(duration, { reverse });
          ui().set({ rippleMode });
          const before = t.now();
          for (const shape of SHAPES) cmd.setRamp(shape);
          cmd.setRamp('none');
          expect(t.length()).toEqual([duration, duration]);
          for (const speed of [4, 1, 8, 1, 3, 1, 0.3, 'hero' as const, 2, 1])
            if (typeof speed === 'number') cmd.setSpeed(speed);
            else cmd.setRamp(speed);
          expect(t.now().map((c) => ({ ...c, keepPitch: null }))).toEqual(before);
          setCurrentSession(null);
        }
      }
    }
    open(emptyProject());
  });

  it('lays a shape over the same stretch whatever the clip was on before', () => {
    const t = take(120);
    cmd.setRamp('hero');
    const hero = t.now().map((c) => [c.duration, c.ramp]);
    for (const shape of ['bullet', 'montage'] as const) cmd.setRamp(shape);
    cmd.setSpeed(8);
    cmd.setRamp('hero');
    expect(t.now().map((c) => [c.duration, c.ramp])).toEqual(hero);
  });

  it('goes on from where Undo has taken the clip', () => {
    const t = take(97);
    cmd.setSpeed(8);
    cmd.setSpeed(0.3);
    cmd.setSpeed(3);
    t.store.undo();
    t.store.undo();
    expect(t.now()[0].speed).toBe(8);
    cmd.setSpeed(1);
    expect(t.length()).toEqual([97, 97]);
  });

  it('gives it back to a drag of the slider as well, and to the room made after one', () => {
    for (const ripple of [false, true]) {
      const next = { ...plain().clips.a, id: 'next', start: 197, duration: 60 };
      const t = take(97, {}, [next]);
      ui().set({ rippleMode: true });
      cmd.setSpeed(8);
      ui().set({ rippleMode: ripple });
      /** A drag through these speeds, as the inspector makes one. */
      const drag = (...speeds: number[]): void => {
        const held = stretchesOf(t.store.get(), t.ids);
        let g: SpeedGesture | null = null;
        for (const speed of speeds) {
          const p = t.store.get();
          g = speedGesture(g, p, t.ids, { ripple, held });
          t.store.commit(speedEdits(g, p, { speed }), { merge: true });
          g = speedStepped(g, t.store.get(), { speed });
        }
        keepStretches(t.store.get(), held);
        cmd.offerSpeedRoom(speedGestureCutShort(g!, t.store.get()), held);
      };
      drag(6, 3.3, 1);
      if (!ripple) {
        // What came up behind the fast clip is in the way.
        expect(t.length()).toEqual([12, 97]);
        press();
      }
      expect(t.length()).toEqual([97, 97]);
      expect(t.store.get().clips.next.start).toBe(197);
      drag(0.5, 9);
      cmd.setSpeed(1);
      if (!ripple) press();
      expect(t.length()).toEqual([97, 97]);
    }
  });

  it('keeps the stretch of a clip that is turned round', () => {
    const t = take(97);
    cmd.setSpeed(8);
    cmd.setReverse(true);
    cmd.setSpeed(1);
    expect(t.length()).toEqual([97, 97]);
    expect(t.now().map((c) => c.sourceIn)).toEqual([5, 5]);
  });
});

describe('a clip on a locked track', () => {
  const LOCKED = 'That track is locked. Unlock it to change its clips.';
  const said = (): string | undefined => vi.mocked(toast).mock.lastCall?.[0];
  const lock = (store: ProjectStore, id: ID, locked = true): void =>
    store.commit([{ op: 'updateTrack', id: store.get().clips[id].trackId, patch: { locked } }]);

  it('is not left behind by the clip it is linked to, and the track to unlock is named', () => {
    const t = take(97);
    const [picture, sound] = t.ids;
    lock(t.store, sound);
    ui().select([picture]);
    const before = t.now();
    for (const rippleMode of [false, true]) {
      ui().set({ rippleMode });
      vi.mocked(toast).mockClear();
      cmd.setSpeed(2);
      expect(said()).toBe("Unlock A1 to change this clip's speed: what is linked to it has to follow.");
      cmd.setReverse(true);
      expect(said()).toBe('Unlock A1 to turn this clip round: what is linked to it has to follow.');
      expect(toast).toHaveBeenCalledTimes(2);
      expect(t.now()).toEqual(before);
    }
    // With linked selection off the clip is what is asked for, and nothing else.
    ui().set({ rippleMode: false, linkedSelection: false });
    vi.mocked(toast).mockClear();
    cmd.setSpeed(2);
    cmd.setReverse(true);
    expect(toast).not.toHaveBeenCalled();
    expect(t.now()[0]).toMatchObject({ speed: 2, reverse: true });
    expect(t.now()[1]).toEqual(before[1]);
    // Back again they are in step, and that needs no lock taken off.
    ui().set({ linkedSelection: true });
    cmd.setReverse(false);
    cmd.setSpeed(1);
    expect(toast).not.toHaveBeenCalled();
    expect(t.now()).toEqual(before);
  });

  it('is said to be on one by every command of its speed, not to be missing', () => {
    const t = take(97);
    const commands: [string, () => unknown][] = [
      ['speed', () => cmd.setSpeed(2)],
      ['reverse', () => cmd.setReverse(true)],
      ['shape', () => cmd.setRamp('hero')],
      ['points', () => cmd.setRampPoints(null)],
      ['point', () => cmd.addRampPoint()],
      ['pitch', () => cmd.setKeepPitch(true)],
    ];
    ui().set({ linkedSelection: false });
    lock(t.store, t.ids[1]);
    ui().select([t.ids[1]]);
    const before = t.now();
    for (const [name, run] of commands) {
      vi.mocked(toast).mockClear();
      run();
      expect(said(), name).toBe(LOCKED);
    }
    expect(t.now()).toEqual(before);
    // With no clip selected they ask for one.
    ui().select([]);
    for (const [name, run] of commands) {
      vi.mocked(toast).mockClear();
      run();
      expect(said(), name).toMatch(/^Select a (video or )?sound clip to /);
    }
  });
});

describe('a change of speed that somebody else has worked on since', () => {
  it('is passed over, and the clip it was made on is left for another press of Undo', () => {
    const t = take(120);
    cmd.seek(160);
    cmd.split();
    const half = Object.values(t.store.get().clips).find((c) => c.start === 160)!;
    ui().select([...t.ids]);
    cmd.setSpeed(2);
    const other = new ProjectStore();
    Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(t.store.doc));
    other.commit(trimClips(other.get(), t.ids, 'end', -10));
    Y.applyUpdate(t.store.doc, Y.encodeStateAsUpdate(other.doc));
    const theirs = t.store.get().clips;
    vi.mocked(toast).mockClear();

    cmd.undo();
    expect(t.store.get().clips).toEqual(theirs);
    expect(vi.mocked(toast).mock.calls.map(([text]) => text)).toEqual([
      '1 earlier step could not be undone: someone else has changed the same things since.',
    ]);
    cmd.undo();
    expect(t.store.get().clips[half.id]).toBeUndefined();
    expect(vi.mocked(toast)).toHaveBeenCalledTimes(1);
  });
});

describe('what a clip held is forgotten', () => {
  /** Whether the clips go by what they play and by nothing else. */
  const plays = (store: ProjectStore, ids: ID[]): boolean => {
    const p = store.get();
    const now = stretchesOf(p, ids);
    // Copies with other ids have no past.
    const clips = Object.fromEntries(
      ids.map((id) => [`copy of ${id}`, { ...p.clips[id], id: `copy of ${id}` }]),
    );
    const fresh = stretchesOf({ ...p, clips }, Object.keys(clips));
    return ids.every((id) => JSON.stringify(now[id]) === JSON.stringify(fresh[`copy of ${id}`]));
  };

  it('once its end is trimmed, and is known again when the trim is taken back', () => {
    const t = take(97);
    cmd.setSpeed(8);
    expect(plays(t.store, t.ids)).toBe(false);
    t.store.commit(trimClips(t.store.get(), t.ids, 'end', -2));
    expect(plays(t.store, t.ids)).toBe(true);
    cmd.setSpeed(1);
    // Ten frames at 800% are eighty.
    expect(t.length()).toEqual([80, 80]);
    t.store.undo();
    t.store.undo();
    cmd.setSpeed(1);
    expect(t.length()).toEqual([97, 97]);
  });

  it('once somebody else has changed how it runs', () => {
    for (const patch of [{ sourceIn: 5.5 }, { duration: 11 }, { speed: 7.9 }, { reverse: true }]) {
      const t = take(97);
      cmd.setSpeed(8);
      t.store.commit(
        t.ids.map((id) => ({ op: 'updateClip' as const, id, patch })),
        { undoable: false },
      );
      expect(plays(t.store, t.ids), JSON.stringify(patch)).toBe(true);
    }
  });

  it('for the picture as well when it is only the sound that was trimmed', () => {
    const t = take(97);
    cmd.setSpeed(8);
    t.store.commit(trimClips(t.store.get(), [t.ids[1]], 'end', -2));
    expect(plays(t.store, t.ids)).toBe(true);
  });

  it('at another frame rate', () => {
    const t = take(97);
    cmd.setSpeed(8);
    t.store.commit(changeFrameRate(t.store.get(), 24, 1));
    expect(plays(t.store, t.ids)).toBe(true);
  });

  it('but not when it is moved or made quieter', () => {
    const t = take(97);
    cmd.setSpeed(8);
    t.store.commit(t.ids.map((id) => ({ op: 'updateClip', id, patch: { start: 300, volume: -6 } })));
    cmd.setSpeed(1);
    expect(t.length()).toEqual([97, 97]);
  });

  it('where the next clip has cut it short, and is known again once there is room', () => {
    const next = { ...plain().clips.a, id: 'next', start: 197, duration: 60 };
    const cut = take(97, {}, [next]);
    cmd.setSpeed(0.5);
    // The sound has nothing in its way.
    expect(cut.length()).toEqual([97, 194]);
    cmd.setSpeed(1);
    // What was cut off is not back by itself: the picture plays half of what it played.
    expect(cut.length()[0]).toBe(49);

    const room = take(97, {}, [next]);
    cmd.setSpeed(0.3);
    press();
    expect(room.length()).toEqual([323, 323]);
    cmd.setSpeed(1);
    expect(room.length()).toEqual([97, 97]);
  });
});
