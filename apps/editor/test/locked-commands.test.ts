/** What the commands about the selected clips do and say when those lie on a locked track. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  makeClip,
  makeTrack,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { cmd, LOCKED_TRACK } from '../src/state/commands';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

/** A picture `a` on V1 and a sound `s` on A1, not linked, with `b` on V2; `locked` are the locked tracks. */
const film = (locked: ID[]): Project =>
  applyEdits(emptyProject(), [
    ...(['v1', 'v2', 'a1'] as const).map((id, order): Edit => ({
      op: 'addTrack',
      track: { ...makeTrack(id === 'a1' ? 'audio' : 'video', order), id, locked: locked.includes(id) },
    })),
    {
      op: 'addAsset',
      asset: {
        ...ASSET_DEFAULTS,
        ...{ id: 'f', name: 'f.mp4', kind: 'video', duration: 9, hasVideo: true, hasAudio: true },
      },
    },
    ...(
      [
        ['video', 'v1', 'a'],
        ['video', 'v2', 'b'],
        ['audio', 'a1', 's'],
      ] as const
    ).map(([type, track, id]): Edit => ({
      op: 'addClip',
      clip: makeClip(type, track, { id, assetId: 'f', start: 0, duration: 60 }),
    })),
  ]);

const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => text);

/** Run `command` with `selection` in a film whose `locked` tracks are locked: what is said, and whether anything changed. */
function ran(command: () => unknown, selection: ID[], locked: ID[], range: [number, number] | null = null) {
  const store = storeOf(film(locked));
  const player = open(store, 30);
  if (range) player.range = { in: range[0], out: range[1] };
  useUI.getState().set({ selection, selectedTransition: null, clipboard: [], attributes: null });
  vi.mocked(toast).mockClear();
  const before = store.root();
  command();
  return { said: said(), changed: store.root() !== before, store };
}

beforeEach(() => vi.mocked(toast).mockClear());

describe('commands about clips on a locked track', () => {
  const both: [string, () => unknown][] = [
    ['a speed', () => cmd.setSpeed(2)],
    ['the other way round', () => cmd.setReverse(true)],
    ['a ramp', () => cmd.setRamp('bullet')],
    ['no ramp', () => cmd.setRamp('none')],
    ['points of a ramp', () => cmd.setRampPoints(null)],
    ['a point at the playhead', () => cmd.addRampPoint()],
    ['a length', () => cmd.setDuration(20)],
    ['a place', () => cmd.moveTo(50)],
    ['an edge', () => cmd.trimEdge(1)],
    ['a frame to the right', () => cmd.nudge(1)],
    ['a copy beside it', () => cmd.duplicate()],
    ['off', () => cmd.toggleEnabled()],
    ['linked', () => cmd.link()],
    ['unlinked', () => cmd.unlink()],
    ['deleted', () => cmd.delete(false)],
    ['deleted with the gap', () => cmd.delete(true)],
    ['cut out', () => cmd.cut()],
  ];
  it.each(both)('name the lock and change nothing: %s', (_, command) => {
    for (const [id, track] of [
      ['a', 'v1'],
      ['s', 'a1'],
    ]) {
      expect(ran(command, [id], [track])).toMatchObject({ said: [LOCKED_TRACK], changed: false });
    }
  });

  it('name the lock where the clip is named by the menu that was opened on it', () => {
    expect(ran(() => cmd.addRampPoint('a'), [], ['v1'])).toMatchObject({
      said: [LOCKED_TRACK],
      changed: false,
    });
  });

  it('name the lock for Keep pitch and for loudness when it is a sound, and else what to select', () => {
    expect(ran(() => cmd.setKeepPitch(true), ['s'], ['a1'])).toMatchObject({
      said: [LOCKED_TRACK],
      changed: false,
    });
    expect(ran(() => cmd.setKeepPitch(true), ['a'], ['v1']).said).toEqual([
      'Select a sound clip to keep its pitch.',
    ]);
    expect(ran(() => void cmd.normalizeLoudness(), ['s'], ['a1']).said).toEqual([LOCKED_TRACK]);
    expect(ran(() => void cmd.normalizeLoudness(), ['a'], ['v1']).said).toEqual([
      'Select one or more audio clips to normalise.',
    ]);
  });

  it('ask for a selection as before when there is none', () => {
    expect(ran(() => cmd.setRamp('bullet'), [], ['v1']).said).toEqual([
      'Select a video or sound clip to ramp its speed.',
    ]);
    expect(ran(() => cmd.trimEdge(1), [], ['v1']).said).toEqual(['Select a clip to trim its nearest edge.']);
  });

  it('go on with the clips that are free when only some are locked', () => {
    const { said, store } = ran(() => cmd.setSpeed(2), ['a', 'b'], ['v1']);
    expect(said).toEqual([]);
    expect([store.get().clips.a.speed, store.get().clips.b.speed]).toEqual([1, 2]);
  });

  it('do not take the marked stretch out of the other tracks in place of the clip that is locked', () => {
    // Without a selection Delete is about the marks.
    expect(ran(() => cmd.delete(false), [], ['v1'], [10, 20]).changed).toBe(true);
    expect(ran(() => cmd.delete(false), ['a'], ['v1'], [10, 20])).toMatchObject({
      said: [LOCKED_TRACK],
      changed: false,
    });
  });

  it('cut nothing else at the playhead in place of the selected clip that is locked there', () => {
    for (const command of [() => cmd.split(), () => cmd.trimToPlayhead('end')]) {
      expect(ran(command, [], ['v1']).changed).toBe(true);
      expect(ran(command, ['a'], ['v1'])).toMatchObject({ said: [LOCKED_TRACK], changed: false });
      // And with everything under the playhead locked, that is why nothing is cut.
      expect(ran(command, [], ['v1', 'v2', 'a1'])).toMatchObject({ said: [LOCKED_TRACK], changed: false });
    }
  });

  it('copy it all the same, and paste it onto a free track', () => {
    const { store, said } = ran(() => cmd.copy(), ['a'], ['v1']);
    expect(said).toEqual(['Copied 1 clip']);
    expect(useUI.getState().clipboard.map((c) => c.id)).toEqual(['a']);
    cmd.paste();
    const clips = Object.values(store.get().clips);
    expect(clips).toHaveLength(4);
    expect(clips.filter((c) => c.trackId === 'v1')).toHaveLength(1);
    expect(ran(() => cmd.copyAttributes(), ['a'], ['v1']).said).toEqual(['Attributes copied']);
  });
});
