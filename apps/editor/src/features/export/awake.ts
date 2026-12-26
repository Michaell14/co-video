/**
 * Keeps the screen on, and with it the computer awake, while a film is being made. A laptop that is
 * left alone with a long export goes to sleep in the middle of it, and the export stands still until
 * somebody comes back.
 */

/** What is needed of the browser: `navigator.wakeLock` where it has one, and the page. */
export interface Waker {
  request(type: 'screen'): Promise<{
    release(): Promise<void>;
    addEventListener(type: 'release', then: () => void): void;
  }>;
}
type Page = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;

/**
 * Hold the screen awake until the function that comes back is called. `told` hears whether it is held,
 * with every change: a browser can refuse (a battery that runs low, a page without the right), and some
 * cannot do it at all. The browser takes it away whenever the page is hidden, so it is asked for again
 * each time the page is back.
 */
export function keepAwake(
  told: (held: boolean) => void,
  waker: Waker | undefined = navigator.wakeLock,
  page: Page = document,
): () => void {
  let over = false;
  let asking = false;
  let held: Awaited<ReturnType<Waker['request']>> | null = null;
  const ask = async (): Promise<void> => {
    if (over || asking || held || page.visibilityState !== 'visible') return;
    if (!waker) {
      told(false);
      return;
    }
    asking = true;
    try {
      const got = await waker.request('screen');
      if (over) {
        await got.release();
        return;
      }
      held = got;
      got.addEventListener('release', () => {
        if (held !== got) return;
        held = null;
        told(false);
      });
      told(true);
    } catch {
      if (!over) told(false);
    } finally {
      asking = false;
    }
  };
  const back = () => void ask();
  page.addEventListener('visibilitychange', back);
  void ask();
  return () => {
    over = true;
    page.removeEventListener('visibilitychange', back);
    const last = held;
    held = null;
    last?.release().catch(() => {});
  };
}
