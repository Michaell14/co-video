/**
 * The switch "All 124 captions": while it is on, what is set for one caption is set for every caption
 * of its track. It is on until somebody turns it off, because captions that differ in their letters
 * are hardly ever meant, and it is kept for the visit.
 */
import { create } from 'zustand';
import { animated, baseValue, type Clip, type ID, type Project } from '@tandem/core';
import type { Session } from '../session/session';
import { localFrameOf, patchClips, writeProps } from './props';
import { sayDone } from './sayDone';
import { captionsWith } from './spokenWords';

export const useAllCaptions = create<{
  on: boolean;
  /** Somebody has been told that a drag in the picture takes the other captions along. */
  told: boolean;
}>(() => ({ on: true, told: false }));

/**
 * The captions that the switch is about while the clip `id` alone is selected: those of its track,
 * itself first. None where it is no caption, or the only one, and there is nothing to switch.
 */
export function captionsBeside(p: Project, id: ID): ID[] {
  const all = captionsWith(p, id);
  return all.length > 1 ? [id, ...all.filter((other) => other !== id)] : [];
}

type Values = Record<string, number>;
/** What a drag in the picture sets, and what each is while a clip says nothing of it. */
const PLACE: Values = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 };

const placeOf = (clip: Clip): Values =>
  Object.fromEntries(
    Object.entries(PLACE).map(([path, usual]) => [
      path,
      animated(clip, path, localFrameOf(clip), baseValue(clip, path) ?? usual),
    ]),
  );

/** `was` changed as the dragged one has been, from `from` to `to`: a size by its share, all else by the way. */
function alike(path: string, was: number, from: number, to: number): number {
  if (was === from) return to;
  if (path.startsWith('scale')) return from ? (was * to) / from : was;
  return was + to - from;
}

export interface PictureDrag {
  /** Set these values of the dragged clip, and move the others that go along as much. */
  set(values: Values): void;
  /** It has been let go of. */
  end(): void;
}

/**
 * A drag of the clip `id` in the picture, begun now. The other captions go along while the switch is on
 * and that one alone is selected: each keeps the place of its own that it may have been given.
 */
export function pictureDrag(s: Session, id: ID, selection: readonly ID[]): PictureDrag {
  const p = s.store.get();
  const along = useAllCaptions.getState().on && selection.every((one) => one === id);
  const beside = along ? captionsBeside(p, id) : [];
  const ids = beside.length ? beside : [id];
  const began = new Map<ID, Values>();
  for (const one of ids) if (p.clips[one]) began.set(one, placeOf(p.clips[one]));
  const from = began.get(id);
  /** What it has changed so far, and to what. */
  const now: Values = {};
  const write = (to: readonly ID[], value: (path: string, was: Values) => number, merge: boolean): void =>
    patchClips(
      to,
      (c) => {
        const was = began.get(c.id);
        const own = was && Object.keys(now).map((path) => [path, value(path, was)] as const);
        return own ? writeProps(c, Object.fromEntries(own), localFrameOf(c)) : {};
      },
      merge,
    );
  return {
    set(values) {
      if (!from) return;
      Object.assign(now, values);
      write(ids, (path, was) => alike(path, was[path], from[path], now[path]), true);
    },
    end() {
      if (!Object.keys(now).length || ids.length < 2 || useAllCaptions.getState().told) return;
      useAllCaptions.setState({ told: true });
      sayDone(s, `All ${ids.length} captions went along.`, 'info', {
        label: 'Only this one',
        run: () => {
          useAllCaptions.setState({ on: false });
          write(ids.slice(1), (path, was) => was[path], false);
        },
      });
    },
  };
}
