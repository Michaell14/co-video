/** Work that takes a while: one at a time, given up by "Stop" and with the project. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../src/session/session';
import { whyNoWork, work, workNow, type Tell } from '../src/state/working';
import { toast } from '../src/ui/core';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const closing = new AbortController();
const session = { closing } as unknown as Session;

/** Work that goes on until it is told how to end. */
function begun(s = session, name = 'Listening…') {
  let signal!: AbortSignal;
  let tell!: Tell;
  let end!: (answer: string) => void;
  let fail!: (err: unknown) => void;
  const answer = work(
    s,
    name,
    (given, told) =>
      new Promise<string>((resolve, reject) => {
        [signal, tell, end, fail] = [given, told, resolve, reject];
      }),
  );
  return { answer, signal, tell, end, fail };
}

beforeEach(() => void vi.mocked(toast).mockClear());
afterEach(() => expect(workNow()).toBeNull());

describe('work that takes a while', () => {
  it('is there with its name and in steps of a hundredth, and gone with its answer', async () => {
    const one = begun();
    expect(workNow()).toMatchObject({ name: 'Listening…', part: null, stopping: false });
    one.tell(0.4);
    const at = workNow();
    expect(at).toMatchObject({ name: 'Listening…', part: 0.4 });
    // Nothing to draw anew.
    one.tell(0.404);
    expect(workNow()).toBe(at);
    one.tell(7, 'Comparing…');
    expect(workNow()).toMatchObject({ name: 'Comparing…', part: 1 });
    one.end('done');
    expect(await one.answer).toBe('done');
    expect(workNow()).toBeNull();
    one.tell(0.5);
  });

  it('is alone: another one is not begun, and why is said', async () => {
    expect(whyNoWork()).toBeNull();
    const one = begun();
    const run = vi.fn();
    expect(await work(session, 'Following…', run)).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(vi.mocked(toast).mock.calls.map(([text]) => text)).toEqual(['“Listening” has to end first.']);
    expect(workNow()?.name).toBe('Listening…');
    one.end('');
    await one.answer;
  });

  it('is told to give up by "Stop", and goes when it has', async () => {
    const one = begun();
    workNow()!.stop();
    expect(one.signal.aborted).toBe(true);
    expect(workNow()).toMatchObject({ stopping: true });
    one.end('Stopped. Nothing was changed.');
    expect(await one.answer).toBe('Stopped. Nothing was changed.');
    // Work that ends by throwing has nothing more to say either.
    const two = begun();
    workNow()!.stop();
    two.fail(new DOMException('', 'AbortError'));
    expect(await two.answer).toBeNull();
  });

  it('that fails by itself says so to whoever asked, and does not stay in the way', async () => {
    const one = begun();
    one.fail(new Error('no room'));
    await expect(one.answer).rejects.toThrow('no room');
    expect(whyNoWork()).toBeNull();
  });

  it('is given up when its project is left, and a late word of it is not heard', async () => {
    const here = new AbortController();
    const one = begun({ closing: here } as unknown as Session);
    here.abort();
    expect(one.signal.aborted).toBe(true);
    one.fail(new Error('Input has been disposed'));
    expect(await one.answer).toBeNull();
    const two = begun(session, 'Looking how the camera moved…');
    one.tell(0.9, 'Listening…');
    expect(workNow()).toMatchObject({ name: 'Looking how the camera moved…', part: null });
    two.end('');
    await two.answer;
  });
});
