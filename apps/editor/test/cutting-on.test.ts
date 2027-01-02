/** Cutting on along a take with one key, while the piece before is still the one selected. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  clipsOnTrack,
  emptyProject,
  makeClip,
  makeTrack,
  type Edit,
  type ID,
} from '@tandem/core';
import { cmd } from '../src/state/commands';
import { useUI } from '../src/state/ui';
import { storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();

/** A take with its sound, a title over its end, and music under all of it. */
function stage() {
  const clips = [
    makeClip('solid', 'v1', { id: 'take', duration: 900, linkId: 'l' }),
    makeClip('audio', 'a1', { id: 'voice', assetId: 'f', duration: 900, linkId: 'l' }),
    makeClip('audio', 'a2', { id: 'music', assetId: 'm', duration: 900 }),
    makeClip('solid', 'v2', { id: 'title', start: 600, duration: 200 }),
  ];
  const store = storeOf(
    applyEdits(emptyProject(), [
      ...(['v1', 'v2', 'a1', 'a2'] as const).map((id, i): Edit => ({
        op: 'addTrack',
        track: { ...makeTrack(id[0] === 'v' ? 'video' : 'audio', i % 2), id },
      })),
      ...clips.map((clip): Edit => ({ op: 'addClip', clip })),
    ]),
  );
  open(store);
  const cutAt = (frame: number): void => {
    cmd.seek(frame);
    cmd.split();
  };
  const pieces = (): Record<ID, number> =>
    Object.fromEntries(['v1', 'v2', 'a1', 'a2'].map((id) => [id, clipsOnTrack(store.get(), id).length]));
  return { cutAt, pieces };
}

beforeEach(() => ui().set({ selection: [], linkedSelection: true, seqPath: [] }));

describe('the key that cuts, pressed again further on', () => {
  it('cuts the take and its sound again, and leaves the music whole', () => {
    const { cutAt, pieces } = stage();
    ui().select(['take']);
    for (const frame of [100, 200, 300]) cutAt(frame);
    // The first piece is the one that is still selected.
    expect(ui().selection).toEqual(['take']);
    expect(pieces()).toEqual({ v1: 4, v2: 1, a1: 4, a2: 1 });
  });

  it('cuts the picture alone where linked selection is off', () => {
    const { cutAt, pieces } = stage();
    ui().set({ linkedSelection: false });
    ui().select(['take']);
    for (const frame of [100, 200]) cutAt(frame);
    expect(pieces()).toEqual({ v1: 3, v2: 1, a1: 1, a2: 1 });
  });

  it('goes through every track where nothing is selected, or nothing lies there on the track of it', () => {
    const { cutAt, pieces } = stage();
    cutAt(100);
    expect(pieces()).toEqual({ v1: 2, v2: 1, a1: 2, a2: 2 });
    ui().select(['title']);
    cutAt(200);
    expect(pieces()).toEqual({ v1: 3, v2: 1, a1: 3, a2: 3 });
  });
});
