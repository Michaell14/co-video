/** How the other people in a project are named in a sentence. */
import type { RemotePeer } from '../../session/presence';

/** Names beyond this many are counted, not listed: a sentence is no register. */
const NAMED = 3;

/** "Bo", "Bo and Cleo", "Bo, Cleo and Dan", "Bo, Cleo and 3 others". */
export function namesIn(names: readonly string[]): string {
  const said =
    names.length > NAMED ? [...names.slice(0, NAMED - 1), `${names.length - NAMED + 1} others`] : names;
  return said.length < 2 ? (said[0] ?? '') : `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}`;
}

/**
 * The people behind `peers` by name, each once however many tabs they have open, without this
 * person's own.
 */
export function othersHere(peers: readonly RemotePeer[], self: string): string[] {
  const names = new Map<string, string>();
  for (const { user } of peers) if (user.id !== self && !names.has(user.id)) names.set(user.id, user.name);
  return Array.from(names.values()).sort((a, b) => a.localeCompare(b));
}
