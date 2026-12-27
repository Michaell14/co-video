/**
 * What a screen reader is told of what is otherwise only to be seen, such as a mark that was set by a
 * key. It is one line, which `Said` puts into the page; nothing is drawn again for it.
 */
let line: HTMLElement | null = null;

/** The element that is read out, for React's `ref`. */
export const saidIn = (el: HTMLElement | null): void => {
  line = el;
};

/** Have `text` read out, after what is being read at the moment. The same again is read again. */
export function say(text: string): void {
  if (!line) return;
  // A line that does not change is not read: two that look alike are not the same.
  line.textContent = line.textContent === text ? `${text}\u00a0` : text;
}
