/** One of several linked clips, taken without the others. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEdits, emptyProject, makeClip, makeTrack, type Edit } from '@tandem/core';
import { cmd, effectiveSelection } from '../src/state/commands';
import { takesPartners, useUI } from '../src/state/ui';
import { storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();

/** Two cameras and a recorder that were lined up by their sound, and are linked ever since. */
function stage() {
  const clips = [
    makeClip('solid', 'v1', { id: 'camA', duration: 900, linkId: 'l' }),
    makeClip('solid', 'v2', { id: 'camB', duration: 900, linkId: 'l' }),
    makeClip('audio', 'a1', { id: 'voice', assetId: 'f', duration: 900, linkId: 'l' }),
  ];
  const store = storeOf(
    applyEdits(emptyProject(), [
      ...(['v1', 'v2', 'a1'] as const).map((id, i): Edit => ({
        op: 'addTrack',
        track: { ...makeTrack(id[0] === 'v' ? 'video' : 'audio', i % 2), id },
      })),
      ...clips.map((clip): Edit => ({ op: 'addClip', clip })),
    ]),
  );
  open(store);
  return { store, clips: () => store.get().clips };
}

beforeEach(() => ui().set({ selection: [], linkedSelection: true, seqPath: [] }));

describe('a clip that was taken without what is linked to it', () => {
  it('is cut, moved and deleted alone, and stays linked', () => {
    const { store, clips } = stage();
    ui().selectAlone(['camB']);
    cmd.seek(300);
    cmd.split();
    cmd.seek(600);
    cmd.split();
    const onB = Object.values(clips()).filter((c) => c.trackId === 'v2');
    expect(onB.map((c) => [c.start, c.duration])).toEqual([
      [0, 300],
      [300, 300],
      [600, 300],
    ]);
    expect([clips().camA.duration, clips().voice.duration]).toEqual([900, 900]);

    ui().selectAlone([onB[1].id]);
    cmd.delete();
    expect(Object.keys(clips())).toHaveLength(4);
    // A plain click takes them all again: nothing was unlinked.
    ui().select(['camA']);
    expect(new Set(effectiveSelection(store.get()))).toEqual(
      new Set(
        ['camA', 'voice', 'camB', onB[2].id].filter((id) => clips()[id].linkId === clips().camA.linkId),
      ),
    );
  });

  it('is alone for what is done to it, and another that is taken hold of meanwhile is not', () => {
    const { store } = stage();
    ui().selectAlone(['camB']);
    const p = store.get();
    expect(effectiveSelection(p)).toEqual(['camB']);
    expect(effectiveSelection(p, ['camB'])).toEqual(['camB']);
    expect(new Set(effectiveSelection(p, ['camA']))).toEqual(new Set(['camA', 'camB', 'voice']));
  });

  it('is so until something is selected again, also the same one', () => {
    const { store } = stage();
    ui().selectAlone(['camB']);
    expect(takesPartners()).toBe(false);
    ui().select(['camB']);
    expect(takesPartners()).toBe(true);
    expect(effectiveSelection(store.get())).toHaveLength(3);
    ui().selectAlone(['camB']);
    ui().clearSelection();
    expect(takesPartners()).toBe(true);
  });
});
