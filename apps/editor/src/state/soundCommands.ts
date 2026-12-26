/**
 * The commands for sound that work on more than one clip: crossfades. They are part of `cmd`
 * (`commands.ts`), which hands each on by name; whoever wants one calls it there.
 */
import { framesToSeconds, type ID } from '@tandem/core';
import { toast } from '../ui/core';
import { editing, frame, LOCKED_TRACK } from './commands';
import {
  crossfadeEdits,
  crossfadeFrames,
  crossfadeOf,
  crossfadeTargets,
  NO_CUT_TO_FADE,
  NOTHING_BEYOND,
  transitionPartners,
  withoutTransition,
} from './crossfades';
import { unlocked } from './edits';
import { useUI } from './ui';

const ui = () => useUI.getState();

/**
 * Put a crossfade on the cut before `clipId`, else on the cuts of the selected sounds, else on the
 * cut between two sounds nearest the playhead (see `crossfadeTargets`). It is as long as the last one
 * whose length was set by hand. A cut that has one keeps it as it is.
 */
export function addCrossfade(clipId?: ID): void {
  editing((s, p) => {
    const asked = (clipId ? [clipId] : ui().selection).filter((id) => p.clips[id]);
    if (asked.length && !unlocked(p, asked).length) {
      toast(LOCKED_TRACK, 'info');
      return;
    }
    const targets = crossfadeTargets(p, asked, frame());
    if (!targets.length) {
      const empty = !Object.keys(p.clips).length;
      toast(empty ? 'Add a clip first, then drop a transition on a cut.' : NO_CUT_TO_FADE, 'info');
      return;
    }
    const fresh = targets.filter((id) => !p.clips[id].transIn);
    if (!fresh.length && targets.length > 1) {
      toast('There is a crossfade on each of these cuts already.', 'info');
      return;
    }
    const edits = crossfadeEdits(p, fresh, crossfadeFrames(ui().crossfadeSeconds, p.settings));
    if (edits.length) s.store.commit(edits);
    const now = s.store.get();
    const bare = fresh.filter((id) => crossfadeOf(now, id)?.state === 'bare').length;
    // One is selected, ready to be adjusted, also when it was there. Several leave their clips selected.
    if (targets.length === 1) {
      ui().set({ selectedTransition: { clipId: targets[0], side: 'in' }, selection: [] });
      if (bare) toast(NOTHING_BEYOND, 'info');
      return;
    }
    const said = `Crossfade added to ${fresh.length} cut${fresh.length === 1 ? '' : 's'}`;
    if (!bare) toast(said, 'success');
    else {
      const some = bare === fresh.length ? 'There is' : `At ${bare} of them there is`;
      toast(`${said}. ${some} no sound beyond the cut, so it only softens it.`, 'info');
    }
  });
}

/** Take the crossfades off the heads of `ids`: those only, whatever is linked to them. */
export function removeCrossfades(ids: readonly ID[]): void {
  editing((s, p) => {
    const free = unlocked(p, ids).filter((id) => p.clips[id].type === 'audio' && p.clips[id].transIn);
    if (!free.length) {
      if (ids.some((id) => p.clips[id])) toast(LOCKED_TRACK, 'info');
      return;
    }
    s.store.commit(free.flatMap((id) => withoutTransition(p, id, 'in', false)));
    const held = ui().selectedTransition;
    if (held && free.includes(held.clipId)) ui().set({ selectedTransition: null });
  });
}

/**
 * Take the transition off one side of a clip, and with linked selection on what goes with it: the
 * crossfade of the sound with the transition of its picture, or the other way round. False when it
 * could not be taken.
 */
export function removeTransition(clipId: ID, side: 'in' | 'out'): boolean {
  let done = false;
  editing((s, p) => {
    if (p.clips[clipId] && !unlocked(p, [clipId]).length) {
      toast(LOCKED_TRACK, 'info');
      return;
    }
    s.store.commit(withoutTransition(p, clipId, side, ui().linkedSelection));
    ui().set({ selectedTransition: null });
    done = true;
  });
  return done;
}

/**
 * Keep the length somebody has given a crossfade for the next one that is made. The length of one
 * that goes with the transition of a picture is that transition's, and is not kept.
 */
export function rememberCrossfade(clipId: ID): void {
  editing((s, p) => {
    const clip = p.clips[clipId];
    if (clip?.type !== 'audio' || !clip.transIn) return;
    if (ui().linkedSelection && transitionPartners(p, clipId, 'in').length) return;
    ui().set({ crossfadeSeconds: framesToSeconds(clip.transIn.duration, s.store.get().settings) });
  });
}
