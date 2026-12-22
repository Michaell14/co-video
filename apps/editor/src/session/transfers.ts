/**
 * Scheduling of media uploads and downloads.
 *
 * Every transfer is a long request to the same origin the preview streams from and the API lives
 * on, and a browser opens only six connections to one host. So only a few transfers run at a time,
 * most urgent first, which always leaves connections free for range requests and API calls.
 * Transfers that fail are tried again by themselves, at growing intervals.
 *
 * A `check` is the question that comes before a transfer nobody knows to be possible: does the
 * server hold a file that the project says was never uploaded? It is one short request, and it is
 * scheduled and tried again like the rest.
 */
import {
  clipEnd,
  everyClip,
  instanceState,
  secondsToFrame,
  sequenceOf,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import type { TransferResult } from './mediaStore';

export type TransferKind = 'upload' | 'download' | 'check';

export interface Transfer {
  kind: TransferKind;
  assetId: string;
}

/**
 * Transfers running at once, per kind. Uploads and downloads together leave two of six connections
 * free; checks go one at a time and are over at once.
 */
export const TRANSFER_SLOTS: Record<TransferKind, number> = { upload: 2, download: 2, check: 1 };

const FIRST_RETRY_MS = 2000;
const MAX_RETRY_MS = 60_000;

interface Failure {
  attempts: number;
  /** When to try again (`performance.now()` time); `Infinity` until someone asks for it. */
  retryAt: number;
}

const keyOf = (t: Transfer): string => `${t.kind}:${t.assetId}`;

export class TransferQueue {
  private wanted: Transfer[] = [];
  private readonly running = new Map<string, TransferKind>();
  private readonly failures = new Map<string, Failure>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(
    private readonly run: (transfer: Transfer) => Promise<TransferResult>,
    private readonly slots: Record<TransferKind, number> = TRANSFER_SLOTS,
  ) {}

  /**
   * Say what should be transferred, most urgent first. This replaces the previous list: something
   * left out is no longer started (a transfer already under way is for its owner to stop).
   */
  want(transfers: Transfer[]): void {
    this.wanted = transfers;
    const keys = new Set(transfers.map(keyOf));
    for (const key of this.failures.keys()) if (!keys.has(key)) this.failures.delete(key);
    this.pump();
  }

  /**
   * Stop waiting and try failed transfers again now: all of them (the connection is back), or the
   * ones of a single asset (the user asked).
   */
  retryNow(assetId?: string): void {
    for (const [key, failure] of this.failures) {
      if (assetId === undefined || key.endsWith(`:${assetId}`)) failure.retryAt = 0;
    }
    this.pump();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private pump(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const now = performance.now();
    const busy: Record<TransferKind, number> = { upload: 0, download: 0, check: 0 };
    for (const kind of this.running.values()) busy[kind]++;
    let wake = Infinity;
    for (const transfer of this.wanted) {
      const key = keyOf(transfer);
      if (this.running.has(key)) continue;
      const retryAt = this.failures.get(key)?.retryAt ?? 0;
      if (retryAt > now) {
        wake = Math.min(wake, retryAt);
        continue;
      }
      if (busy[transfer.kind] >= this.slots[transfer.kind]) continue;
      busy[transfer.kind]++;
      this.start(transfer, key);
    }
    if (wake !== Infinity) this.timer = setTimeout(() => this.pump(), wake - now);
  }

  private start(transfer: Transfer, key: string): void {
    this.running.set(key, transfer.kind);
    void this.run(transfer)
      .catch((): TransferResult => 'retry')
      .then((result) => {
        this.running.delete(key);
        if (result === 'done') {
          this.failures.delete(key);
          // The list is only as fresh as the last `want`; without this it would start over at once.
          this.wanted = this.wanted.filter((t) => keyOf(t) !== key);
        } else {
          const attempts = (this.failures.get(key)?.attempts ?? 0) + 1;
          const wait = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** (attempts - 1));
          this.failures.set(key, {
            attempts,
            retryAt: result === 'retry' ? performance.now() + wait : Infinity,
          });
        }
        this.pump();
      });
  }
}

/** How far a file is from the playhead when the project uses it, but not on the timeline that is open. */
const ELSEWHERE = Number.MAX_VALUE;

/** Where the clips of a timeline come to lie on the open one. */
interface Showing {
  /** The sequences gone into on the way here, the open one first. */
  path: readonly ID[];
  /** The frames of the open timeline through which they show. */
  from: number;
  to: number;
  /** What to add to a frame of theirs for the frame of the open timeline that shows it. */
  shift: number;
  /**
   * A compound clip on the way does not play frame for frame (another speed, a ramp, backwards, a
   * still): its contents then count as lying wherever that clip lies.
   */
  spread: boolean;
}

/**
 * How many clips inside compound clips are looked at to tell how near their files are. A compound
 * clip cut into hundreds of pieces shows its contents through every one of them, and what is
 * inside those as well: gone through to the end, that is more than any page could do.
 */
export const LOOKS_INSIDE = 20_000;

/**
 * Orders assets by how soon the person editing will miss them: what is under the playhead first,
 * then what is nearest to it on the timeline, then what the project uses somewhere else, and last
 * what is only in the pool. `p` is the project as the open timeline shows it and `playhead` a frame
 * of that timeline. What is inside a compound clip lies on the timeline where the compound clip
 * shows it. The compound clips nearest to the playhead are looked into first, for as many clips as
 * `LOOKS_INSIDE` says; what that does not get to counts as used somewhere else.
 */
export function byUrgency(p: Project, playhead: number): (a: Asset, b: Asset) => number {
  const distance = new Map<string, number>();
  const note = (c: Clip, d: number): void => {
    for (const id of [c.assetId, c.grade?.lutId]) {
      if (id) distance.set(id, Math.min(distance.get(id) ?? Infinity, d));
    }
  };
  let looks = 0;
  const visit = (clips: Project['clips'], at: Showing): void => {
    const further: { near: number; clips: Project['clips']; at: Showing }[] = [];
    for (const c of Object.values(clips)) {
      if (at.path.length > 1 && ++looks > LOOKS_INSIDE) return;
      const from = at.spread ? at.from : Math.max(at.from, c.start + at.shift);
      const to = at.spread ? at.to : Math.min(at.to, clipEnd(c) + at.shift);
      // Beyond what a compound clip shows of its contents: not on this timeline through it.
      if (at.path.length > 1 && to <= from) continue;
      const near = Math.max(0, from - playhead, playhead - (to - 1));
      note(c, near);
      if (c.seqId == null || instanceState(p, c, at.path) !== 'ok') continue;
      const inside = sequenceOf(p, c.seqId);
      if (!inside) continue;
      const exact = !at.spread && c.speed === 1 && !c.ramp && !c.reverse && !c.freeze;
      further.push({
        near,
        clips: inside.clips,
        at: {
          path: [...at.path, c.seqId],
          from,
          to,
          shift: at.shift + c.start - secondsToFrame(c.sourceIn, p.settings),
          spread: !exact,
        },
      });
    }
    further.sort((a, b) => a.near - b.near);
    for (const next of further) {
      if (looks >= LOOKS_INSIDE) return;
      visit(next.clips, next.at);
    }
  };
  visit(p.clips, { path: [p.seq], from: -Infinity, to: Infinity, shift: 0, spread: false });
  // A file that only another timeline uses is still part of the edit, and wanted before one that
  // nothing uses.
  if (Object.keys(p.sequences).length > 1) {
    for (const c of everyClip(p)) note(c, ELSEWHERE);
  }
  const of = (a: Asset): number => distance.get(a.id) ?? Infinity;
  // Infinity - Infinity is NaN, so equal distances are settled before subtracting.
  return (a, b) => (of(a) === of(b) ? a.createdAt - b.createdAt : of(a) < of(b) ? -1 : 1);
}

/**
 * `wanted`, one transfer for a file, with the one that is missed soonest first (`byUrgency`).
 * Nothing is looked through for fewer than two of them, which is how it stands almost always: this
 * is asked again after every change to the project.
 */
export function soonestFirst(wanted: Transfer[], p: Project, playhead: number): Transfer[] {
  if (wanted.length < 2) return wanted;
  const sooner = byUrgency(p, playhead);
  return wanted
    .flatMap((transfer) => {
      const asset = p.assets[transfer.assetId];
      return asset ? [{ transfer, asset }] : [];
    })
    .sort((a, b) => sooner(a.asset, b.asset))
    .map(({ transfer }) => transfer);
}

/**
 * The edits that point every clip of the project at the file `to` where it shows the file `from`,
 * as its media or as the LUT of its grade: the clips of every timeline, whichever one `p` shows.
 */
export function repointEdits(p: Project, from: ID, to: ID): Edit[] {
  const edits: Edit[] = [];
  for (const c of everyClip(p)) {
    if (c.assetId === from) edits.push({ op: 'updateClip', id: c.id, patch: { assetId: to } });
    else if (c.grade?.lutId === from)
      edits.push({ op: 'updateClip', id: c.id, patch: { grade: { ...c.grade, lutId: to } } });
  }
  return edits;
}

/**
 * `next`, about to take the open project's place, with what is known about uploads carried over.
 * A snapshot says what was uploaded when it was taken; a file that reached the server since is
 * still there. Everyone without a copy of their own goes by this flag, so one that fell back to
 * "not uploaded" would put the media out of their reach.
 */
export function keepUploads(next: Project, open: Project): Project {
  const assets = Object.values(next.assets).map((a) => [
    a.id,
    { ...a, uploaded: a.uploaded || !!open.assets[a.id]?.uploaded },
  ]);
  return { ...next, assets: Object.fromEntries(assets) };
}
