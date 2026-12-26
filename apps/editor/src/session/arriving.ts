/**
 * The files that others are sending to the server at this moment, by asset: who sends each, and how
 * much of it is there. A file somebody has just imported is on their device alone until then, and
 * everybody else would take it for lost.
 */
import { canEdit, type ID } from '@tandem/core';
import type { PeerList } from './presence';

export interface Arrival {
  /** The name of whoever sends it. */
  who: string;
  /** In whole percent. It is a hundred only once the file is there, and then it is no longer sent. */
  percent: number;
}

const NONE: ReadonlyMap<ID, Arrival> = new Map();

export class Arriving {
  private files = NONE;
  private readonly listeners = new Set<() => void>();
  private readonly stop: () => void;

  constructor(private readonly peers: Pick<PeerList, 'get' | 'subscribe'>) {
    this.stop = peers.subscribe(this.look);
    this.look();
  }

  /** The same map, with the same entries in it, for as long as they say the same. */
  get = (): ReadonlyMap<ID, Arrival> => this.files;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  destroy(): void {
    this.stop();
    this.listeners.clear();
  }

  private readonly look = (): void => {
    const now = new Map<ID, Arrival>();
    for (const peer of this.peers.get()) {
      // Only somebody who edits brings files into a project, whatever anybody says.
      if (!peer.uploads || !canEdit(peer.role)) continue;
      for (const [id, part] of Object.entries(peer.uploads)) {
        const percent = Math.min(99, Math.round(part * 100));
        // Two people can have the same file. It is there when the first of them is through.
        if (percent <= (now.get(id)?.percent ?? -1)) continue;
        const was = this.files.get(id);
        const same = was?.who === peer.user.name && was.percent === percent;
        now.set(id, same ? was : { who: peer.user.name, percent });
      }
    }
    if (now.size === this.files.size && [...now].every(([id, file]) => this.files.get(id) === file)) return;
    this.files = now.size ? now : NONE;
    for (const fn of Array.from(this.listeners)) fn();
  };
}
