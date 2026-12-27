/** What a press on the tile of a look is about: which clips it is put on, and what the tiles show. */
import { lookOf, pictureFrame, type ID, type Project } from '@tandem/core';
import { clipsAtFrame } from '../../state/edits';
import { lookTargets, sharedLook } from '../../state/looks';

export interface Concerned {
  /** The clips a look goes on. */
  readonly clips: readonly ID[];
  /** The look they have in common, null for none of them having one, undefined when they differ. */
  readonly look: string | null | undefined;
  /** Each of them has one, so its strength can be set. */
  readonly dressed: boolean;
  /** One of them is in the frame under the playhead. */
  readonly seen: boolean;
  /** The clips whose look is left out of the picture on the tiles; null when no clip is in the frame. */
  readonly bare: readonly ID[] | null;
}

/** The part of it that is the same wherever the playhead stands, for as long as these clips are meant. */
type Meant = Pick<Concerned, 'clips' | 'look' | 'dressed'> & { ids: ReadonlySet<ID> };

function meantBy(p: Project, clips: readonly ID[]): Meant {
  const shared = sharedLook(p, clips);
  return {
    clips,
    ids: new Set(clips),
    look: !shared ? undefined : shared.on ? shared.look : shared.look === null ? null : undefined,
    dressed: clips.length > 0 && clips.every((id) => lookOf(p.clips[id])),
  };
}

const sameIds = (a: readonly ID[] | null, b: readonly ID[] | null): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((id, i) => id === b[i]));

const same = (a: Concerned, b: Concerned): boolean =>
  a.look === b.look &&
  a.dressed === b.dressed &&
  a.seen === b.seen &&
  sameIds(a.clips, b.clips) &&
  sameIds(a.bare, b.bare);

/**
 * A function that says what is meant with the playhead at `frame`. It is asked for every frame that is
 * played: the selection, which can be hundreds of clips, is gone through when it or the project has
 * changed, and the answer is the same object until it is another one.
 */
export function concerning(): (p: Project, selection: readonly ID[], frame: number) => Concerned {
  let chosen: { p: Project; selection: readonly ID[]; meant: Meant | null } | null = null;
  let last: Concerned | null = null;
  return (p, selection, frame) => {
    if (chosen?.p !== p || chosen.selection !== selection) {
      const { clips, found } = lookTargets(p, selection, frame);
      // One that was found under the playhead is another one a moment later.
      chosen = { p, selection, meant: found ? null : meantBy(p, clips) };
    }
    const inFrame = clipsAtFrame(p, pictureFrame(p, frame)).filter(
      (c) => c.type !== 'audio' && c.enabled && !p.tracks[c.trackId]?.hidden,
    );
    // Selected clips may be anywhere on the timeline. The tiles show what is under the playhead, and
    // it is that picture which has to be without its look then.
    const under = (): ID[] => lookTargets(p, [], frame).clips;
    const { ids, ...meant } = chosen.meant ?? meantBy(p, under());
    const seen = inFrame.some((c) => ids.has(c.id));
    const now = { ...meant, seen, bare: !inFrame.length ? null : seen ? meant.clips : under() };
    if (!last || !same(last, now)) last = now;
    return last;
  };
}
