/** What the export dialog says about the marked range, so that nobody sends a part for the whole. */
import { formatClock, framesToSeconds, type Fps, type MarkedRange } from '@tandem/core';

/**
 * `range` in words, next to how long the whole film is. `marked` is the stretch it stands for on a
 * timeline that ends at `end` (`closedRange`), null when it lies behind that end.
 */
export function describeRange(
  range: MarkedRange,
  marked: { in: number; out: number } | null,
  end: number,
  at: Fps,
): string {
  if (!marked) return 'What is marked lies after the end of the timeline.';
  const [part, whole] = [marked.out - marked.in, end].map((frames) => framesToSeconds(frames, at));
  // A tenth that is one is not to be cut off for the last digit of a fraction.
  const exact = part + 1e-6;
  // Of a short stretch the tenths are said when there are any: three seconds are not nearly four.
  const tenths = whole < 10 || (part < 60 && exact % 1 >= 0.1);
  const clock = (seconds: number): string => formatClock(seconds + 1e-6, tenths);
  const what =
    range.in === null ? 'From the start to out' : range.out === null ? 'From in to the end' : 'In to out';
  return `${what}: ${clock(part)} of ${clock(whole)}`;
}
