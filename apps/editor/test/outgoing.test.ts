import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Outgoing, STUMBLE_MS } from '../src/session/outgoing';
import { MAX_UPLOADS } from '../src/session/presence';

describe('what the others are told of the files somebody sends', () => {
  const status = new Map<string, ReturnType<ConstructorParameters<typeof Outgoing>[0]['status']>>();
  const there = new Set<string>();
  const say = vi.fn<(uploads: Record<string, number> | undefined) => void>();
  let outgoing: Outgoing;
  const last = () => say.mock.calls.at(-1)?.[0];
  /** The upload of `id` stands there now, or broke off. */
  const stands = (
    id: string,
    uploading: number | null,
    transferError: string | null = null,
    partUnread = false,
  ): void => {
    status.set(id, { uploading, transferError, partUnread });
    outgoing.look();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    outgoing = new Outgoing({
      status: (id) => status.get(id) ?? { uploading: null, transferError: null, partUnread: false },
      there: (id) => there.has(id),
      say,
    });
  });
  afterEach(() => {
    outgoing.destroy();
    expect(vi.getTimerCount()).toBe(0);
    status.clear();
    there.clear();
    say.mockClear();
    vi.useRealTimers();
  });

  it('is each file from the moment it is brought, and nothing once all of them are there', () => {
    outgoing.bring('dusk');
    expect(last()).toEqual({ dusk: 0 });
    outgoing.want(['dusk', 'dawn']);
    stands('dusk', 0.254);
    expect(last()).toEqual({ dusk: 0.25, dawn: 0 });
    // What makes no difference in whole percent is not said.
    stands('dusk', 0.2541);
    expect(say).toHaveBeenCalledTimes(3);
    there.add('dusk');
    there.add('dawn');
    outgoing.look();
    expect(last()).toBeUndefined();
    outgoing.want([]);
    expect(say).toHaveBeenCalledTimes(4);
  });

  it('passes over a stumble: the upload is tried again by itself', () => {
    outgoing.want(['dusk']);
    stands('dusk', 0.35);
    say.mockClear();
    stands('dusk', null, 'Upload interrupted');
    vi.advanceTimersByTime(2000);
    // It asks the server first, and goes on from where it was.
    stands('dusk', 0);
    stands('dusk', 0.35);
    vi.advanceTimersByTime(STUMBLE_MS);
    expect(say).not.toHaveBeenCalled();
    stands('dusk', 0.6);
    expect(last()).toEqual({ dusk: 0.6 });
  });

  it('is not said of a file that stops at a part which cannot be read, until it is tried again', () => {
    outgoing.want(['dusk', 'dawn']);
    stands('dusk', 0.35);
    stands('dusk', null, 'Part of this file can’t be read', true);
    expect(last()).toEqual({ dawn: 0 });
    stands('dusk', 0.35);
    expect(last()).toEqual({ dusk: 0.35, dawn: 0 });
  });

  it('is no longer said of a file whose upload stays broken, until it goes on', () => {
    outgoing.want(['dusk']);
    stands('dusk', 0.35);
    stands('dusk', null, 'Upload interrupted');
    // Attempts that fail are no sign of life, however many there are.
    vi.advanceTimersByTime(2000);
    stands('dusk', 0);
    stands('dusk', null, 'Upload interrupted');
    vi.advanceTimersByTime(STUMBLE_MS - 2001);
    expect(last()).toEqual({ dusk: 0.35 });
    vi.advanceTimersByTime(1);
    expect(last()).toBeUndefined();
    stands('dusk', 0);
    expect(last()).toBeUndefined();
    stands('dusk', 0.4);
    expect(last()).toEqual({ dusk: 0.4 });
  });

  it('is cut where a reader stops reading', () => {
    outgoing.want(Array.from({ length: MAX_UPLOADS + 20 }, (_, i) => `f${i}`));
    expect(Object.keys(last()!)).toHaveLength(MAX_UPLOADS);
  });
});
