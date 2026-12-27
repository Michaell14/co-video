/**
 * The files this person is sending to the server, as the others are told of them (`Arriving` is
 * what they make of it): which, and how much of each is there.
 */
import type { ID } from '@tandem/core';
import type { MediaStatus } from './mediaStore';
import { MAX_UPLOADS } from './presence';

/**
 * How long a file whose upload broke off is still said to be on its way. It is tried again after
 * two seconds and twice more in this time, and a clip that turned red and back for the others each
 * time the network stumbles would be one alarm after the other.
 */
export const STUMBLE_MS = 15_000;

interface Host {
  status: (id: ID) => Pick<MediaStatus, 'uploading' | 'transferError' | 'partUnread'>;
  /** Whether the server has the file, as far as the project knows. */
  there: (id: ID) => boolean;
  /** Tell the others: all of it at once, or undefined when nothing is on its way. */
  say: (uploads: Record<ID, number> | undefined) => void;
}

export class Outgoing {
  /** Those that are being sent and those that wait for their turn, soonest first. */
  private files: ID[] = [];
  /** How much of a file was last known to be there, and since when it has not gone on. */
  private readonly known = new Map<ID, { part: number; brokenAt: number | null }>();
  private said = '{}';
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: Host) {}

  /** These are the files that are to go up now. */
  want(files: ID[]): void {
    this.files = files;
    for (const id of this.known.keys()) if (!files.includes(id)) this.known.delete(id);
    this.look();
  }

  /** One more, which is not in the project yet. */
  bring(id: ID): void {
    this.want([id, ...this.files]);
  }

  /** Something about the files or the project has changed. */
  readonly look = (): void => {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const now = Date.now();
    let due = Infinity;
    const uploads: Record<ID, number> = {};
    for (const id of this.files.slice(0, MAX_UPLOADS)) {
      if (this.host.there(id)) continue;
      const { uploading, transferError, partUnread } = this.host.status(id);
      // It does not get there by being tried again, and the project says so.
      if (partUnread) continue;
      const was = this.known.get(id);
      const brokenAt = transferError ? (was?.brokenAt ?? now) : uploading ? null : (was?.brokenAt ?? null);
      // Each attempt begins with a question to the server. Until it is answered what was there is.
      const part = uploading ? Math.round(uploading * 100) / 100 : (was?.part ?? 0);
      this.known.set(id, { part, brokenAt });
      if (brokenAt !== null) {
        // The clock of the device may have been put back.
        const left = STUMBLE_MS - Math.max(0, now - brokenAt);
        if (left <= 0) continue;
        due = Math.min(due, left);
      }
      uploads[id] = part;
    }
    if (due !== Infinity) this.timer = setTimeout(this.look, due);
    const said = JSON.stringify(uploads);
    if (said === this.said) return;
    this.said = said;
    this.host.say(said === '{}' ? undefined : uploads);
  };

  destroy(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
