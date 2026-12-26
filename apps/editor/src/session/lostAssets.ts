/**
 * A file that somebody takes out of the project while somebody else puts it on the timeline. Neither
 * of them can know of the other, and what comes of the two is a clip whose file is not in the project.
 * It would play nothing, and could not be relinked, as there is nothing in the media pool to relink.
 * So a file that a clip shows comes back, from what this session remembers of it.
 */
import { everyClip, type Asset, type ID, type ProjectStore } from '@tandem/core';
import { assetsUsedBy } from '../features/library/pool';

export class LostAssets {
  private readonly seen = new Map<ID, Asset>();
  private last: Readonly<Record<ID, Asset>> | null = null;

  constructor(private readonly store: Pick<ProjectStore, 'root' | 'commit'>) {
    this.note();
  }

  /** The project has changed: remember the files it has now, as they are now. */
  note(): void {
    const { assets } = this.store.root();
    if (assets === this.last) return;
    this.last = assets;
    for (const asset of Object.values(assets)) this.seen.set(asset.id, asset);
  }

  /**
   * Put every file back that a clip of any timeline shows and the project no longer lists, and return
   * them. Clips that no track shows do not count: someone who deletes the file does not see them. It
   * is nobody's step to undo. Two sessions that do it at once come to the same.
   */
  bringBack(): Asset[] {
    const p = this.store.root();
    const back = Array.from(assetsUsedBy(everyClip(p)))
      .filter((id) => !p.assets[id])
      .flatMap((id) => this.seen.get(id) ?? []);
    if (back.length)
      this.store.commit(
        back.map((asset) => ({ op: 'addAsset', asset })),
        { undoable: false },
      );
    return back;
  }
}

/** What is said of files that came back. */
export const broughtBack = (assets: readonly Asset[]): string =>
  assets.length === 1
    ? `“${assets[0].name}” was deleted while a clip used it, so it is back in the media pool.`
    : `${assets.length} files that were deleted while clips used them are back in the media pool.`;
