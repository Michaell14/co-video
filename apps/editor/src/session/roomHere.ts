/**
 * Room on this device for copies of files that a server has. A copy makes playing smoother and is
 * no more than that: without one the file is streamed. All the projects of this browser share the
 * room the browser gives the site, though, and in the end their own edits need it. So the copies
 * leave some of it alone, and a project from somebody else's computer, whose link anybody can have
 * sent, gets a part of it and not all.
 */
import type { Asset } from '@tandem/core';

const GIB = 1024 ** 3;

/** Whoever has the project states how large its files are. Without a word on it, this is the most. */
export const COPY_MAX = 4 * GIB;
/** What the files of one project from somebody else's computer may come to here. */
export const COPIES_OF_OTHERS_MAX = 10 * GIB;
/** How often it is looked again while a file arrives: others come in at the same time. */
export const LOOK_EVERY_BYTES = 32 * 1024 ** 2;

/** What stays free of a browser's `quota`. */
const keptFree = (quota: number): number => Math.min(2 * GIB, quota / 10);

/** Whether `bytes` more would leave enough. A browser that does not say how much there is lets us try. */
export async function hasRoomFor(bytes: number): Promise<boolean> {
  const { quota, usage } = (await navigator.storage.estimate?.().catch(() => null)) ?? {};
  if (quota === undefined || usage === undefined) return true;
  return quota - usage - bytes >= keptFree(quota);
}

/** What is given up when this device is full: the projects in the bin, see `projects.ts`. */
let giveUp: (missing: number) => Promise<boolean> = () => Promise.resolve(false);

export function whenFull(fn: (missing: number) => Promise<boolean>): void {
  giveUp = fn;
}

/**
 * Something that is only here found no room: have something given up for it. `missing` is how many bytes
 * it lacked, as far as that is known. Returns whether anything was given up, and it is worth trying
 * again. Not to be asked for copies of what a server has: those are not worth a project.
 */
export const makeRoom = (missing = 0): Promise<boolean> =>
  giveUp(Math.max(0, missing)).catch((err: unknown) => {
    console.warn('[storage] could not make room', err);
    return false;
  });

/**
 * Which of the files that are `wanted` here, the most urgent first, are to be copied so that those
 * of the project come to no more than `most`. `isHere` says which of them are here or on their way.
 */
export function withinRoom(
  wanted: readonly string[],
  assets: Record<string, Asset>,
  isHere: (assetId: string) => boolean,
  most: number,
): Set<string> {
  const sizeOf = (asset: Asset): number => (asset.size > 0 ? asset.size : COPY_MAX);
  let left = most;
  for (const asset of Object.values(assets)) if (isHere(asset.id)) left -= sizeOf(asset);
  const chosen = new Set<string>();
  for (const id of wanted) {
    const asset = assets[id];
    if (!asset || isHere(id)) continue;
    // One that is too large does not keep a smaller one behind it from being copied.
    if (sizeOf(asset) > left) continue;
    left -= sizeOf(asset);
    chosen.add(id);
  }
  return chosen;
}
