/**
 * News of what one person did to the project, told once to everybody who is in it: a version was
 * brought back, a clip had to give way. It travels with presence, so it reaches the people who are
 * here and leaves nothing behind in the project.
 */
import { canEdit, newId, type ID, type PresenceNews } from '@tandem/core';
import { MAX_NEWS, type PeerList, type RemotePeer } from './presence';

/** How long news is said. Somebody whose connection stumbles meanwhile still hears of it. */
export const NEWS_MS = 10_000;

/** What is told, before it is given an id. */
export type Item = PresenceNews extends infer N ? (N extends PresenceNews ? Omit<N, 'id'> : never) : never;

/** Whoever is telling right now that they took `id` away; null when nobody is. */
export function takenBy<P extends Partial<Pick<RemotePeer, 'role' | 'news'>>>(
  peers: readonly P[],
  id: ID,
): P | null {
  const took = (item: PresenceNews): boolean => item.kind === 'took' && item.ids.includes(id);
  return peers.find((peer) => peer.role && canEdit(peer.role) && peer.news?.some(took)) ?? null;
}

export class News {
  private own: PresenceNews[] = [];
  /** Somebody has been seen here. What the first of them tell was before this person came. */
  private met = false;
  private readonly heard = new Set<ID>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly stop: () => void;

  constructor(
    private readonly peers: Pick<PeerList, 'get' | 'subscribe'>,
    /** Say with presence what there is to tell, or nothing when there is nothing any more. */
    private readonly publish: (news: PresenceNews[] | undefined) => void,
    /** Somebody else, of this name, has told of something. */
    private readonly hear: (who: string, item: PresenceNews) => void,
  ) {
    this.stop = peers.subscribe(this.listen);
  }

  tell(item: Item): PresenceNews {
    const said = { ...item, id: newId() } as PresenceNews;
    this.say([...this.own, said]);
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.say(this.own.filter((other) => other !== said));
    }, NEWS_MS);
    this.timers.add(timer);
    return said;
  }

  destroy(): void {
    this.stop();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  private say(news: PresenceNews[]): void {
    // Of more than the others read, what is newest is what they have not heard yet.
    this.own = news.slice(-MAX_NEWS);
    this.publish(this.own.length ? this.own : undefined);
  }

  private readonly listen = (): void => {
    const peers = this.peers.get();
    const newcomer = !this.met;
    this.met ||= peers.length > 0;
    for (const peer of peers) {
      if (!peer.news) continue;
      for (const item of peer.news) {
        if (this.heard.has(item.id)) continue;
        this.heard.add(item.id);
        // Only somebody who may change the project can have changed it, whatever they say.
        if (canEdit(peer.role) && !newcomer) this.hear(peer.user.name, item);
      }
    }
  };
}
