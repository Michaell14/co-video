/**
 * What would be lost if this page were left now. Whoever has something under way says so here, and
 * the one handler that a page has for it makes the browser ask before it goes. The browser words
 * that question itself, and asks it only on a page the person has done something on.
 */

/**
 * Something that a page takes with it: a change that is on its way to the device (`saving`) or that
 * the device did not take (`unsaved`), an imported file that is not on the device, a voiceover that
 * is being recorded, an export that is being written, or an upload that others are waiting for.
 */
export type Stake = 'saving' | 'unsaved' | 'import' | 'recording' | 'export' | 'upload';

const checks = new Set<() => Stake | null>();

/** Have `check` asked what is at stake, until the function that comes back is called. */
export function guardLeaving(check: () => Stake | null): () => void {
  checks.add(check);
  return () => checks.delete(check);
}

/** What would be lost now, each kind once. */
export function atStake(): Stake[] {
  const all = Array.from(checks, (check) => check());
  return Array.from(new Set(all.filter((stake) => stake !== null)));
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (atStake().length) e.preventDefault();
  });
}
