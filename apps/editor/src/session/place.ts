/**
 * Where projects of this browser are shared: the place a project would be published to, and
 * whose server one that is shared is on.
 */
import { serverOrigin } from '@tandem/core';
import { homeServer, type Server } from './api';
import { ownServer, serverOfOwn } from './ownServer';

/**
 * What stands between a local project and being shared.
 *
 *  - `ready`: nothing. The server answers and lets this browser make projects.
 *  - `none`: there is no server to share from: the hosted editor, and no own server connected.
 *  - `away`: there is one, and it does not answer.
 *  - `ask`: it is on this computer, and the browser would put a question to the person before the
 *    editor may ask whether it is there. That takes a press.
 *  - `refused`: it is on this computer, and the browser has been told not to let this page reach it.
 *  - `key`: the server is there, and lets only whoever holds its key share from it.
 *  - `closed`: the server is there, and makes no projects for anyone.
 */
export type PlaceState = 'ready' | 'none' | 'away' | 'ask' | 'refused' | 'key' | 'closed';

export interface PublishPlace {
  state: PlaceState;
  server: Server | null;
  /** The create key to make a project with, where the server wants one. */
  key: string | null;
  /** The address other people reach the server at, as it says now. */
  publicUrl: string | null;
}

/** Whether a server is there at all, whatever it lets this browser do. */
export const answers = (state: PlaceState): boolean =>
  state === 'ready' || state === 'key' || state === 'closed';

/**
 * Where a project would be published to from here, and whether it could be now: the own server in the
 * hosted editor, and the home server in any other. `force` asks the home server again.
 */
export async function publishPlace(force = false): Promise<PublishPlace> {
  const home = homeServer();
  const own = ownServer.get();
  const server = home ?? (own && serverOfOwn(own));
  if (!server) return { state: 'none', server, key: null, publicUrl: null };
  const nothing = { server, key: null, publicUrl: null };
  if (!home && (await server.identify()) !== 'same') {
    const { trouble } = server;
    return { ...nothing, state: trouble === 'ask' || trouble === 'refused' ? trouble : 'away' };
  }
  const health = await server.health(force || !home);
  if (!health) return { ...nothing, state: 'away' };
  const { create, publicUrl } = health;
  // A server that lets anyone in is not told a key it has no use for, though one is at hand.
  if (create === 'open') return { state: 'ready', server, key: null, publicUrl };
  if (create === 'closed') return { state: 'closed', server, key: null, publicUrl };
  return { state: own ? 'ready' : 'key', server, key: own?.key ?? null, publicUrl };
}

/** Whose server a shared project is on, for whoever has to put it into a sentence. */
export interface Whereabouts {
  /** `home`: the server this editor belongs to. `mine`: this person's own. `theirs`: somebody else's. */
  whose: 'home' | 'mine' | 'theirs';
  /** Whoever shared the project, by the name in their link. A claim, to be shown as text only. */
  by: string | null;
  /** The host name in the server's address, or `null` for the origin of this page. */
  host: string | null;
}

/** Whose server a project is on, by its entry in the project list. `null` when it is not shared. */
export function whereabouts(entry: {
  token: string | null;
  server?: string;
  serverId?: string;
  by?: string;
}): Whereabouts | null {
  if (!entry.token) return null;
  const by = entry.by ?? null;
  const home = homeServer();
  if (home) return { whose: 'home', by, host: home.base ? new URL(home.base).host : null };
  const own = ownServer.get();
  const base = serverOrigin(entry.server);
  return {
    whose: own !== null && own.serverId === entry.serverId ? 'mine' : 'theirs',
    by,
    host: base && new URL(base).host,
  };
}
