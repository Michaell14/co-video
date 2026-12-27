import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { handleKeyUp, releaseKeys } from '../src/state/held';
import { COMMANDS, handleKey } from '../src/state/shortcuts';
import { useUI } from '../src/state/ui';

/** What the player is told, in order: `0` for K, `1` and `-1` for L and J, and `creep` with its direction. */
let told: (number | string)[] = [];

const event = (key: string, init: object = {}) =>
  ({
    key,
    code: `Key${key.toUpperCase()}`,
    target: null,
    repeat: false,
    preventDefault: vi.fn(),
    ...init,
  }) as unknown as KeyboardEvent;
const down = (key: string, init?: object): boolean => handleKey(event(key, init));
const up = (key: string, init?: object): void => handleKeyUp(event(key, init));

beforeEach(() => {
  told = [];
  const player = {
    shuttle: (dir: number) => told.push(dir),
    creep: (dir: number) => told.push(`creep ${dir}`),
    getFrame: () => 0,
  };
  setCurrentSession({
    store: { isEmpty: () => false },
    player,
    players: () => [player],
    hush: () => told.push(0),
  } as unknown as Session);
});
afterEach(() => {
  releaseKeys();
  setCurrentSession(null);
  useUI.getState().set({ dialog: null });
});

describe('K held with J or L', () => {
  it('creeps until either is let go of, in whatever order', () => {
    for (const [order, let1, let2] of [
      ['l first', 'l', 'k'],
      ['k first', 'k', 'l'],
    ]) {
      told = [];
      down('k');
      down('l');
      expect(told, order).toEqual([0, 'creep 1']);
      up(let1);
      expect(told, order).toEqual([0, 'creep 1', 'creep 0']);
      up(let2);
      expect(told, order).toEqual([0, 'creep 1', 'creep 0']);
    }
    told = [];
    down('k');
    for (const key of ['j', 'l']) {
      down(key);
      up(key);
    }
    expect(told).toEqual([0, 'creep -1', 'creep 0', 'creep 1', 'creep 0']);
  });

  it('goes by the first press, not by its repeats', () => {
    down('k');
    down('k', { repeat: true });
    down('l');
    const repeat = event('l', { repeat: true });
    expect(handleKey(repeat)).toBe(true);
    expect(repeat.preventDefault).toHaveBeenCalled();
    expect(told).toEqual([0, 'creep 1']);
    // K is let go of and L is not: that does not begin to play.
    up('k');
    down('l', { repeat: true });
    expect(told).toEqual([0, 'creep 1', 'creep 0']);
  });

  it('leaves L and J alone to themselves', () => {
    down('l');
    up('l');
    down('j');
    up('j');
    expect(told).toEqual([1, -1]);
    // K that was let go of is not held any more.
    down('k');
    up('k');
    down('l');
    expect(told).toEqual([1, -1, 0, 1]);
  });

  it('is let go of with the window, and with Shift pressed in between', () => {
    down('k');
    down('l');
    releaseKeys();
    releaseKeys();
    expect(told).toEqual([0, 'creep 1', 'creep 0']);
    down('l');
    expect(told.at(-1)).toBe(1);
    told = [];
    down('k');
    down('j');
    up('J', { shiftKey: true });
    expect(told).toEqual([0, 'creep -1', 'creep 0']);
  });

  it('is let go of once with K, and J that comes up after it does nothing more', () => {
    down('k');
    down('j');
    up('k');
    up('j');
    expect(told).toEqual([0, 'creep -1', 'creep 0']);
  });

  it('is let go of with ⌘, while which a Mac says of no other key that it came up', () => {
    down('k');
    down('l');
    handleKeyUp({ ...event('Meta'), key: 'Meta', code: 'MetaLeft' });
    expect(told).toEqual([0, 'creep 1', 'creep 0']);
    down('l');
    expect(told.at(-1)).toBe(1);
  });

  it('is let go of also when a dialog has opened meanwhile, and does not begin under one', () => {
    down('k');
    down('l');
    useUI.getState().set({ dialog: 'export' });
    up('l');
    expect(told).toEqual([0, 'creep 1', 'creep 0']);
    down('l');
    expect(told).toHaveLength(3);
  });
});

describe('the switch for the sound of steps', () => {
  it('is in the palette, and says which way it is', () => {
    const { run, title } = COMMANDS.find((c) => c.id === 'step-sound')!;
    expect(title).toBe('Toggle sound while stepping and dragging');
    expect(useUI.getState().stepSound).toBe(true);
    run();
    expect(useUI.getState().stepSound).toBe(false);
    run();
    expect(useUI.getState().stepSound).toBe(true);
  });
});
