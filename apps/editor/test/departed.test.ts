import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Departed, DEPARTED_MS } from '../src/session/departed';
import type { RemotePeer } from '../src/session/presence';

const person = (id: string, clientId: number): RemotePeer => ({
  clientId,
  user: { id, name: id, color: '#4dabf7' },
  role: 'editor',
  playhead: 0,
  playing: false,
  selection: [],
  cursor: null,
  dragging: null,
  page: 'edit',
});

describe('who was here a moment ago', () => {
  let list: RemotePeer[] = [];
  let changed: () => void = () => {};
  const stopped = vi.fn();
  let departed: Departed;
  const told = vi.fn();
  const now = (...people: RemotePeer[]): void => {
    list = people;
    changed();
  };
  const names = (): string[] => departed.get().map((p) => p.user.name);

  beforeEach(() => {
    vi.useFakeTimers();
    list = [person('ada', 1), person('bo', 2)];
    departed = new Departed({ get: () => list, subscribe: (fn) => ((changed = fn), stopped) });
    departed.subscribe(told);
  });
  afterEach(() => {
    departed.destroy();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('remembers somebody for fifteen seconds after they have gone', () => {
    expect(DEPARTED_MS).toBe(15_000);
    expect(names()).toEqual([]);
    const bo = list[1];
    now(list[0]);
    // As they were last seen, and the same list until something changes.
    expect(departed.get()).toEqual([bo]);
    const held = departed.get();
    now({ ...list[0], playhead: 30 });
    expect(departed.get()).toBe(held);
    expect(told).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(DEPARTED_MS - 1);
    expect(names()).toEqual(['bo']);
    vi.advanceTimersByTime(1);
    expect(names()).toEqual([]);
    expect(told).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not take somebody for gone who goes by another id on the same connection', () => {
    now(list[0], person('someone else', 2));
    expect(names()).toEqual([]);
    now(list[0]);
    expect(names()).toEqual(['someone else']);
  });

  it('forgets it when they are back, also with a new connection', () => {
    const [ada, bo] = list;
    now(ada);
    now(ada, person('bo', 77));
    expect(names()).toEqual([]);
    // The connection that is left of two is no departure.
    now(ada, bo, person('bo', 77));
    now(ada, bo);
    expect(names()).toEqual([]);
  });

  it('has everybody go when the own connection does, each for their own fifteen seconds', () => {
    const [ada] = list;
    now(ada);
    vi.advanceTimersByTime(5000);
    now();
    expect(names()).toEqual(['bo', 'ada']);
    vi.advanceTimersByTime(DEPARTED_MS - 5000);
    expect(names()).toEqual(['ada']);
    vi.advanceTimersByTime(5000);
    expect(names()).toEqual([]);
  });

  it('lets go of the list of people and of its timer', () => {
    now();
    departed.destroy();
    expect(stopped).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
