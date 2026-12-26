/**
 * News of what one person did to the project, told once to everybody who is in it: a version was
 * brought back, a clip had to give way. It travels with presence, so it reaches the people who are
 * here and leaves nothing behind in the project.
 */
import { canEdit, newId, type ID, type PresenceNews } from '@tandem/core';
import { MAX_NEWS, type PeerList } from './presence';

/** How long news is said. Somebody whose connection stumbles meanwhile still hears of it. */
export const NEWS_MS = 10_000;

/** What is told, before it is given an id. */
export type Item = PresenceNews extends infer N ? (N extends PresenceNews ? Omit<N, 'id'> : never) : never;

export class News {
  private own: PresenceNews[] = [];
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
    for (const peer of this.peers.get()) {
      if (!peer.news) continue;
      for (const item of peer.news) {
        if (this.heard.has(item.id)) continue;
        this.heard.add(item.id);
        // Only somebody who may change the project can have changed it, whatever they say.
        if (canEdit(peer.role)) this.hear(peer.user.name, item);
      }
    }
  };
}
