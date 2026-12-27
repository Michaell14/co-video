import { describe, expect, it } from 'vitest';
import { inTurn, type Outcome } from '../src/session/inTurn';

/** Work that ends when the test says so. */
function bench() {
  const under = new Map<string, { done: (r: string) => void; fail: (err: unknown) => void }>();
  const begun: string[] = [];
  let most = 0;
  const work = (item: string): Promise<string> => {
    begun.push(item);
    return new Promise<string>((done, fail) => {
      under.set(item, { done, fail });
      most = Math.max(most, under.size);
    }).finally(() => under.delete(item));
  };
  const took: [string, Outcome<string>, number][] = [];
  const end = async (item: string, failed?: unknown): Promise<void> => {
    if (failed) under.get(item)!.fail(failed);
    else under.get(item)!.done(item.toUpperCase());
    await new Promise((r) => setTimeout(r));
  };
  return { work, begun, took, end, most: () => most };
}

describe('work in turn', () => {
  it('is handed over in the order of the items, whichever is ready first', async () => {
    const { work, begun, took, end, most } = bench();
    const all = inTurn(['a', 'b', 'c', 'd', 'e'], 3, work, (...of) => took.push(of) > 0);
    expect(begun).toEqual(['a', 'b', 'c']);
    await end('b');
    await end('c');
    expect([took, begun]).toEqual([[], ['a', 'b', 'c']]);
    await end('a');
    expect(took.map(([item]) => item)).toEqual(['a', 'b', 'c']);
    expect(begun).toEqual(['a', 'b', 'c', 'd', 'e']);
    await end('e');
    await end('d');
    await all;
    expect(took).toEqual(['a', 'b', 'c', 'd', 'e'].map((item, i) => [item, { ok: item.toUpperCase() }, i]));
    expect(most()).toBe(3);
  });

  it('goes on after one that fails, which is handed over in its place', async () => {
    const { work, took, end } = bench();
    const all = inTurn(['a', 'b', 'c'], 2, work, (...of) => took.push(of) > 0);
    const why = new Error('no');
    await end('b', why);
    await end('a');
    await end('c');
    await all;
    expect(took).toEqual([
      ['a', { ok: 'A' }, 0],
      ['b', { failed: why }, 1],
      ['c', { ok: 'C' }, 2],
    ]);
  });

  it('begins and hands over nothing more once it is told to stop', async () => {
    const { work, begun, took, end } = bench();
    const all = inTurn(['a', 'b', 'c', 'd'], 2, work, (...of) => took.push(of) < 2);
    await end('a');
    await end('b');
    await all;
    expect(took.map(([item]) => item)).toEqual(['a', 'b']);
    // The third was under way by then. Nobody hears of it any more, not even that it failed.
    expect(begun).toEqual(['a', 'b', 'c']);
    await end('c', new Error('no'));
    expect(took).toHaveLength(2);
  });

  it('is over at once with nothing to do', async () => {
    const { work, begun } = bench();
    await inTurn([], 3, work, () => true);
    expect(begun).toEqual([]);
  });
});
