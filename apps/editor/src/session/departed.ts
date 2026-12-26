/**
 * Who was in the project a moment ago. A page that is loaded again and a network that stumbles take
 * a person away and bring them back within seconds. They are remembered for a while, so that a face
 * does not blink out and somebody who is followed is waited for.
 */
import type { PeerList, RemotePeer } from './presence';

/** How long somebody who has gone is remembered. */
export const DEPARTED_MS = 15_000;

export class Departed {
  /** The people of whom something was seen at the last look, by who they are and not by connection. */
  private here = new Map<string, RemotePeer>();
  private gone = new Map<string, { peer: RemotePeer; until: number }>();
  private list: RemotePeer[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly stop: () => void;

  constructor(private readonly peers: Pick<PeerList, 'get' | 'subscribe'>) {
    this.stop = peers.subscribe(this.look);
    this.look();
  }

  /** The people who have gone within the last while and are not back, as they were last seen. */
  get = (): RemotePeer[] => this.list;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  destroy(): void {
    this.stop();
    if (this.timer) clearTimeout(this.timer);
    this.listeners.clear();
  }

  private readonly look = (): void => {
    const now = Date.now();
    const here = new Map<string, RemotePeer>();
    for (const peer of this.peers.get()) if (!here.has(peer.user.id)) here.set(peer.user.id, peer);
    // Nobody has left through a connection that is still there and says it is somebody else now.
    const open = new Set(Array.from(this.peers.get(), (peer) => peer.clientId));
    for (const [id, peer] of this.here)
      if (!here.has(id)) this.gone.set(id, { peer, until: now + DEPARTED_MS });
    for (const [id, { peer, until }] of this.gone)
      if (here.has(id) || open.has(peer.clientId) || until <= now) this.gone.delete(id);
    this.here = here;

    if (this.timer) clearTimeout(this.timer);
    const next = Math.min(...Array.from(this.gone.values(), ({ until }) => until));
    this.timer = this.gone.size ? setTimeout(this.look, next - now) : null;

    const list = Array.from(this.gone.values(), ({ peer }) => peer);
    if (list.length === this.list.length && list.every((peer, i) => peer === this.list[i])) return;
    this.list = list;
    for (const fn of Array.from(this.listeners)) fn();
  };
}
