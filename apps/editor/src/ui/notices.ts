/**
 * Which of the notices on the screen stay when another one comes. Whoever goes on quickly was left with
 * four of them on top of each other, over the very clips they were at.
 */
import type { Toast } from './core';

/** A notice on the screen, and when it began to say what it says. */
export type Standing = Toast & { at: number };

/**
 * An offer that is made again takes the place of the earlier one: two buttons with the same words would
 * leave a person guessing which of them is about now.
 */
const outdated = (other: Toast, t: Toast): boolean =>
  (!!t.about && other.about === t.about) || (!!other.action && !!t.action && other.text === t.text);

/**
 * The ones that stay beside `next`. Somebody who has pressed something since a notice came, which was at
 * `pressed`, has read it or does not want to, and the next one takes its place. Of those that offer
 * something the last one stays, for its button may be what the pointer is on its way to. What went wrong is
 * said for as long as it takes, and so is what is still going on.
 */
export function staying<T extends Standing>(list: readonly T[], next: Toast, pressed: number): T[] {
  const others = list.filter((other) => !outdated(other, next));
  const offer = others.findLast((other) => other.action);
  return others.filter((t) => t === offer || t.at >= pressed || t.kind === 'error' || t.until).slice(-3);
}
