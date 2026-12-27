/**
 * Lets the page have a turn in the middle of long work: what it was asked to do in the meantime is done,
 * a frame is drawn if one is due, and then the work goes on.
 *
 * A timer of no length would do the same while the tab is seen. In one that is hidden browsers hold
 * timers back, to one a second and after a few minutes to one a minute, and an export that waits for
 * a timer every few frames stands still. Messages are not held back.
 */
export function pageTurn(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise((resolve) => setTimeout(resolve, 0));
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
