import { useEffect } from 'react';
import { isPhone } from '../share/device';

/**
 * A phone turns its screen off when nobody has touched it for a while, and whoever watches a film does
 * not touch it. While `playing` the screen stays on. The phone takes that back by itself when the page
 * is out of sight, so it is asked again when the page is seen. A phone that refuses, or cannot, says so
 * to nobody: the film goes on.
 */
export function useAwake(playing: boolean): void {
  useEffect(() => {
    if (!playing || !isPhone() || !('wakeLock' in navigator)) return;
    let over = false;
    let held: WakeLockSentinel | null = null;
    const ask = (): void => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(
        (lock) => {
          // Paused, or asked again, before the answer came.
          if (over || (held && !held.released)) void lock.release();
          else held = lock;
        },
        () => {},
      );
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      over = true;
      document.removeEventListener('visibilitychange', ask);
      void held?.release();
    };
  }, [playing]);
}
