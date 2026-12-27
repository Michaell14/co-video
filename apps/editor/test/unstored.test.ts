/** What is said of imported files that the device did not take: once for all of them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Unstored, unstoredNotice } from '../src/session/unstored';

const file = (name: string) => ({ id: name, name });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function collector() {
  const state = { busy: true, gone: new Set<string>() };
  const say = vi.fn<(text: string) => void>();
  const unstored = new Unstored({
    busy: () => state.busy,
    holds: (id) => !state.gone.has(id),
    say,
    shared: () => false,
  });
  return { state, unstored, said: () => say.mock.calls.map(([text]) => text) };
}

describe('files that the device did not take', () => {
  it('have one notice as they begin, and one for the rest once no more come in', () => {
    const { state, unstored, said } = collector();
    unstored.add(file('a.mp4'), 'no-space');
    vi.advanceTimersByTime(100);
    unstored.add(file('b.mp4'), 'no-space');
    vi.advanceTimersByTime(500);
    expect(said()).toEqual([
      'There is no room on this device to keep “a.mp4” and 1 more file. Keep this page open: they stay usable here, and saving them is tried again.',
    ]);
    for (let i = 0; i < 20; i++) {
      unstored.add(file(`c${i}.mp4`), 'no-space');
      vi.advanceTimersByTime(900);
    }
    expect(said()).toHaveLength(1);
    state.busy = false;
    vi.advanceTimersByTime(500);
    expect(said().slice(1)).toEqual([
      'There is no room on this device to keep “c0.mp4” and 19 more files. Keep this page open: they stay usable here, and saving them is tried again.',
    ]);
    vi.advanceTimersByTime(60_000);
    expect(said()).toHaveLength(2);

    // The next import begins anew.
    state.busy = true;
    unstored.add(file('d.mp4'), 'no-space');
    vi.advanceTimersByTime(500);
    expect(said()).toHaveLength(3);
  });

  it('are left out where they are safe by the time it is said', () => {
    const { state, unstored, said } = collector();
    unstored.add(file('a.mp4'), 'failed');
    unstored.add(file('b.mp4'), 'failed');
    unstored.add(file('c.mp4'), 'unreadable');
    state.gone = new Set(['a.mp4', 'c.mp4']);
    vi.advanceTimersByTime(500);
    expect(said()).toEqual([
      '“b.mp4” could not be saved on this device. Keep this page open: it stays usable here, and saving it is tried again.',
    ]);
  });

  it('are told of by what is the matter with them, and what can be done', () => {
    const two = [file('a.mp4'), file('b.mp4')];
    expect(unstoredNotice([two[0]], 'changed')).toBe(
      '“a.mp4” was changed while it was being imported, so its copy may be damaged. Choose “Replace media…” from its menu in the media pool.',
    );
    expect(unstoredNotice(two, 'changed')).toBe(
      '“a.mp4” and 1 more file were changed while they were being imported, so their copies may be damaged. Choose “Replace media…” from the menu of each in the media pool.',
    );
    expect(unstoredNotice([two[0]], 'unreadable')).toBe(
      '“a.mp4” was changed or moved while it was being imported, so there is no copy of it. Choose “Relink media…” from its menu in the media pool.',
    );
    expect(unstoredNotice(two, 'unreadable')).toBe(
      '“a.mp4” and 1 more file were changed or moved while they were being imported, so there is no copy of them. Choose “Relink media…” from the menu of each in the media pool.',
    );
  });

  it('are told of by what that means, where a part of them cannot be read', () => {
    const two = [file('a.mp4'), file('b.mp4')];
    expect(unstoredNotice([two[0]], 'part', true)).toBe(
      'Part of “a.mp4” can’t be read from this computer’s disk, so the others can’t get it. Import another copy of it.',
    );
    expect(unstoredNotice(two, 'part', true)).toBe(
      'Part of “a.mp4” and 1 more file can’t be read from this computer’s disk, so the others can’t get them. Import another copy of them.',
    );
    expect(unstoredNotice([two[0]], 'part')).toBe(
      'Part of “a.mp4” can’t be read from this computer’s disk, so it can’t be kept: it is gone when you leave. Import another copy of it.',
    );
    expect(unstoredNotice(two, 'part')).toBe(
      'Part of “a.mp4” and 1 more file can’t be read from this computer’s disk, so they can’t be kept: they are gone when you leave. Import another copy of them.',
    );
  });
});
