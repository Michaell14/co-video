/** Long arithmetic on the page: in pieces, between which it draws and answers, and with "Stop". */
import { afterEach, expect, it, vi } from 'vitest';
import type { Steps } from '@tandem/core';
import type { Session } from '../src/session/session';
import { soon } from '../src/state/pieces';
import { work, workNow } from '../src/state/working';
import { toast } from '../src/ui/core';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const session = { closing: new AbortController() } as unknown as Session;

/** Arithmetic that takes `ms` milliseconds in `count` steps. */
function* takes(ms: number, count = ms): Steps<string> {
  for (let i = 0; i < count; i++) {
    const until = performance.now() + ms / count;
    while (performance.now() < until);
    yield (i + 1) / count;
  }
  return 'done';
}

/** The longest time the page had no turn, until it is ended. */
function heldUp(): () => number {
  let [last, most] = [performance.now(), 0];
  const turn = setInterval(() => {
    most = Math.max(most, performance.now() - last);
    last = performance.now();
  }, 1);
  return () => {
    clearInterval(turn);
    return Math.max(most, performance.now() - last);
  };
}

afterEach(() => expect(workNow()).toBeNull());

it('is done at once when it is quickly done, and nothing is shown of it', async () => {
  const answer = soon(session, 'Lining up…', takes(20));
  expect(workNow()).toBeNull();
  expect(await answer).toBe('done');
});

it('is shown as work when it takes longer, and the page has its turns in between', async () => {
  const answer = soon(session, 'Lining up…', takes(700));
  expect(workNow()).toMatchObject({ name: 'Lining up…' });
  const longest = heldUp();
  await vi.waitFor(() => expect(workNow()?.part).toBeGreaterThan(0.3), { timeout: 5000, interval: 5 });
  expect(await answer).toBe('done');
  // A piece takes ten milliseconds. The rest is for a computer that has other things to do.
  expect(longest()).toBeLessThan(200);
});

it('can be stopped, and waits for no other work', async () => {
  const steps = takes(60_000);
  const answer = soon(session, 'Lining up…', steps);
  workNow()!.stop();
  expect(await answer).toBeNull();

  let end = (): void => {};
  const other = work(session, 'Listening…', () => new Promise<void>((resolve) => void (end = resolve)));
  expect(await soon(session, 'Lining up…', takes(400))).toBeNull();
  expect(vi.mocked(toast).mock.lastCall?.[0]).toBe('“Listening” has to end first.');
  end();
  await other;
});
