/** Keys that somebody has in the fingers from Premiere, Resolve or CapCut. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyEdits, emptyProject, makeClip, makeTrack, type Edit } from '@tandem/core';
import { setCurrentSession } from '../src/session/hooks';
import { cmd } from '../src/state/commands';
import { COMMANDS, handleKey } from '../src/state/shortcuts';
import { useUI } from '../src/state/ui';
import { storeOf } from './compound-stage';
import { open } from './session-stage';

const ui = () => useUI.getState();

/** A shot of a file and a colour, a second in. */
function stage() {
  const clips = [
    makeClip('video', 'v1', { id: 'shot', assetId: 'f', start: 30, duration: 60 }),
    makeClip('solid', 'v1', { id: 'colour', start: 200, duration: 60 }),
  ];
  const store = storeOf(
    applyEdits(emptyProject(), [
      { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v1' } },
      ...clips.map((clip): Edit => ({ op: 'addClip', clip })),
    ]),
  );
  open(store);
  return store;
}

function press(key: string, held: Partial<KeyboardEvent> = {}) {
  const event = { key, code: '', target: null, preventDefault: vi.fn(), ...held };
  const taken = handleKey(event as unknown as KeyboardEvent);
  expect(event.preventDefault).toHaveBeenCalledTimes(taken ? 1 : 0);
  return taken;
}

afterEach(() => {
  setCurrentSession(null);
  ui().set({ selection: [], dialog: null, revealRow: null });
  vi.restoreAllMocks();
});

describe('keys known from other editors', () => {
  it('fit the timeline with a backslash and open the export with Ctrl+M', () => {
    stage();
    const fit = vi.spyOn(cmd, 'zoomFit').mockImplementation(() => {});
    expect(press('\\')).toBe(true);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(press('m', { ctrlKey: true })).toBe(true);
    expect(ui().dialog).toBe('export');
  });

  it('fade the sounds of a cut into each other with Ctrl+Shift+D', () => {
    stage();
    const fade = vi.spyOn(cmd, 'addCrossfade').mockImplementation(() => {});
    expect(press('D', { ctrlKey: true, shiftKey: true })).toBe(true);
    expect(fade).toHaveBeenCalledTimes(1);
  });

  it('move the selection with Alt and an arrow, which would leave the project for the page before it', () => {
    const store = stage();
    const alt = { altKey: true };
    ui().select(['shot']);
    expect(press('ArrowRight', alt)).toBe(true);
    expect(store.get().clips.shot.start).toBe(31);
    press('ArrowLeft', { ...alt, shiftKey: true });
    expect(store.get().clips.shot.start).toBe(21);
    // The browser does not get it where there is nothing to move either.
    ui().clearSelection();
    expect(press('ArrowLeft', alt)).toBe(true);
    expect(store.get().clips.shot.start).toBe(21);
  });

  it('go to the speed of a clip with Ctrl+R, and load the page again where no clip has one', () => {
    stage();
    const row = vi.spyOn(cmd, 'showRow').mockImplementation(() => {});
    const again = () => press('r', { ctrlKey: true });
    expect(again()).toBe(false);
    ui().select(['colour']);
    expect(again()).toBe(false);
    expect(row).not.toHaveBeenCalled();
    ui().select(['colour', 'shot']);
    expect(again()).toBe(true);
    expect(row).toHaveBeenCalledWith('speed');
    // Asked for by name it is there at any time, and says itself what to select.
    ui().clearSelection();
    COMMANDS.find((c) => c.id === 'edit-speed')!.run();
    expect(row).toHaveBeenCalledTimes(2);
  });
});
