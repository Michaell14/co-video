/**
 * What would be lost if this page were left now. Whoever has something under way says so here, and
 * the one handler that a page has for it makes the browser ask before it goes. The browser words
 * that question itself, and asks it only on a page the person has done something on.
 */

/**
 * Something that a page takes with it: a change that is on its way to the device (`saving`) or that
 * the device did not take (`unsaved`, and `comments` as well where it can only be those), an
 * imported file that is not on the device, a voiceover that is being recorded, an export that is
 * being written, or an upload that others are waiting for.
 */
export type Stake = 'saving' | 'unsaved' | 'comments' | 'import' | 'recording' | 'export' | 'upload';

const checks = new Map<() => Stake | null, (() => Promise<void>) | undefined>();

/**
 * Have `check` asked what is at stake, until the function that comes back is called. `soon` is for
 * what may be over in a moment by itself: it resolves when that is so, or when it is not to be.
 */
export function guardLeaving(check: () => Stake | null, soon?: () => Promise<void>): () => void {
  checks.set(check, soon);
  return () => checks.delete(check);
}

/** What would be lost now, each kind once. */
export function atStake(): Stake[] {
  const all = Array.from(checks.keys(), (check) => check());
  return Array.from(new Set(all.filter((stake) => stake !== null)));
}

/** Wait for what is at stake now and may be over in a moment. */
export async function overSoon(): Promise<void> {
  await Promise.all(Array.from(checks, ([check, soon]) => (soon && check() !== null ? soon() : null)));
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (atStake().length) e.preventDefault();
  });
}
