/** What became of one piece of work: what it gave, or why it failed. */
export type Outcome<R> = { ok: R } | { failed: unknown };

/**
 * Work on `items`, up to `atOnce` of them at the same time, and hand over what became of each in the
 * order of the items. `take` says whether to go on: with false, nothing further is begun or handed over.
 */
export async function inTurn<T, R>(
  items: readonly T[],
  atOnce: number,
  work: (item: T) => Promise<R>,
  take: (item: T, outcome: Outcome<R>, i: number) => boolean,
): Promise<void> {
  const under: Promise<Outcome<R>>[] = [];
  for (let i = 0, begun = 0; i < items.length; i++) {
    for (; begun < items.length && begun < i + atOnce; begun++)
      under.push(
        work(items[begun]).then(
          (ok) => ({ ok }),
          (failed: unknown) => ({ failed }),
        ),
      );
    if (!take(items[i], await under.shift()!, i)) return;
  }
}
