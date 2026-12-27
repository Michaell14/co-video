/** Letting the page have a turn: it does not wait for a timer, which a hidden tab holds back. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageTurn } from '../src/turn';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a turn for the page', () => {
  it('comes back without a timer', async () => {
    vi.useFakeTimers();
    let back = false;
    await Promise.all([pageTurn(), pageTurn()]).then(() => (back = true));
    expect(back).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets go of what is under way: whoever asked first goes on first, and nothing goes on at once', async () => {
    const order: string[] = [];
    const [a, b] = [pageTurn().then(() => order.push('a')), pageTurn().then(() => order.push('b'))];
    await Promise.resolve();
    order.push('page');
    await Promise.all([a, b]);
    expect(order).toEqual(['page', 'a', 'b']);
  });

  it('waits for a timer where there are no messages', async () => {
    vi.stubGlobal('MessageChannel', undefined);
    vi.useFakeTimers();
    const turn = pageTurn();
    expect(vi.getTimerCount()).toBe(1);
    vi.runAllTimers();
    await turn;
  });
});
