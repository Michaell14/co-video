/**
 * Long arithmetic that is done in steps, so that the page can draw and listen in between. After each step
 * it tells how much of it is done, 0 to 1, and the answer comes with the last one.
 *
 * It is a generator and not a promise, because most of what is worked out is so short that it is best done
 * at once, and because who does it decides how long the page may be held up.
 */
export type Steps<T> = Generator<number, T, void>;

/** Do all the steps in one go. */
export function atOnce<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Steps that are the part from `from` to `to` of something longer. */
export function* partOf<T>(steps: Steps<T>, from: number, to: number): Steps<T> {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    yield from + (to - from) * step.value;
  }
}
