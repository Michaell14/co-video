/** Files that are read off a disk which does not give all of it back, or not at once. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesOf, PartUnread, streamOf } from '../src/session/steady';
import { BadDisk } from './folders';

const all = (size: number): Uint8Array<ArrayBuffer> => Uint8Array.from({ length: size }, (_, i) => i % 251);
const live = (): AbortSignal => new AbortController().signal;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** What a reading comes to, however long it waits in between. */
async function comesTo<T>(reading: Promise<T>): Promise<T | string> {
  const end = reading.catch((err: Error) => (err instanceof PartUnread ? 'part' : err.name));
  await vi.runAllTimersAsync();
  return end;
}
const whole = (file: File, signal = live()): Promise<ArrayBuffer> =>
  new Response(streamOf(file, signal)).arrayBuffer();

describe.each([
  ['in a stream', whole],
  ['a piece at a time', (file: File, signal = live()) => bytesOf(file, 0, file.size, signal)],
])('a file that is read %s', (_, read) => {
  it('is whole where everything can be read', async () => {
    const file = new BadDisk(all(1000));
    expect(new Uint8Array((await comesTo(read(file))) as ArrayBuffer)).toEqual(all(1000));
    expect(file.asked).toBe(0);
  });

  it('is whole when a place can be read at the second or the third time', async () => {
    for (const fails of [1, 2]) {
      const file = new BadDisk(all(1000), { at: 700, fails });
      expect(new Uint8Array((await comesTo(read(file))) as ArrayBuffer)).toEqual(all(1000));
      expect(file.asked).toBe(fails);
    }
  });

  it('is given up at the third time at the same place', async () => {
    const file = new BadDisk(all(1000), { at: 700 });
    expect(await comesTo(read(file))).toBe('part');
    expect(file.asked).toBe(3);
  });

  it('is told from one that has gone, which is not asked for again', async () => {
    const file = new BadDisk(all(1000), { at: 0 });
    expect(await comesTo(read(file))).toBe('NotReadableError');
    expect(file.asked).toBe(2);
  });

  it('is not waited for any more when nobody wants it', async () => {
    const stop = new AbortController();
    const file = new BadDisk(all(1000), { at: 700 });
    const end = read(file, stop.signal).catch((err: Error) => err.name);
    await vi.advanceTimersByTimeAsync(500);
    stop.abort();
    expect(await end).toBe('AbortError');
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('counts the failures of each place by themselves', async () => {
  const file = new BadDisk(all(1000), { at: 300, fails: 2 }, { at: 700, fails: 2 });
  expect(new Uint8Array((await comesTo(whole(file))) as ArrayBuffer)).toEqual(all(1000));
  expect(file.asked).toBe(4);
});

it('is not read any further once nobody takes it, as when the device is full', async () => {
  const file = new BadDisk(all(1000), { at: 150, fails: 1 }, { at: 700 });
  const reader = streamOf(file, live()).getReader();
  await reader.read();
  // The copy is given up while the next piece is waited for.
  const next = reader.read();
  await vi.advanceTimersByTimeAsync(100);
  await reader.cancel();
  await next;
  await vi.advanceTimersByTimeAsync(60_000);
  expect([file.asked, vi.getTimerCount()]).toEqual([1, 0]);
});
