/**
 * The commands that listen to what is said: Clear voice, taking pauses out and lining clips up by what
 * is heard in them. They are part of `cmd` (`commands.ts`), which hands each on by name; whoever wants
 * one calls it there. What they do is in `clearVoice.ts`, `pauses.ts` and `lineUpSound.ts`.
 */
import {
  clipsOnTrack,
  DEFAULT_CLEAR_VOICE,
  fpsOf,
  soundTracks,
  withLinked,
  type ID,
  type PausePlace,
  type Project,
} from '@tandem/core';
import { currentSession } from '../session/hooks';
import type { Session } from '../session/session';
import { toast } from '../ui/core';
import { clearVoiceAt, setClearVoiceIn } from './clearVoice';
import { cmd, editing, frame, LOCKED_TRACK } from './commands';
import { removePausesIn, some } from './pauses';
import { closePauses, listenForPauses, openPauses, pausePlan, pausesAsked, usePauses } from './pausesPanel';
import { useUI } from './ui';
import { NO_SOUND } from './why';

const ui = () => useUI.getState();

/**
 * Set Clear voice on `ids`, else on the selected clips, and on what is linked to them: 0 to 100, one
 * step to undo. The inspector shows what comes of it, so only a refusal is said.
 */
export function setClearVoice(strength: number, ids?: readonly ID[], pieces = false): void {
  editing((s) => {
    const { done, said } = setClearVoiceIn(s, ids ?? ui().selection, strength, { pieces });
    if (!done) toast(said);
    else if (pieces) cmd.sayWithUndo(said, 'success');
  });
}

/** Clear voice on, as strong as it begins, or off where all of these clips have it. For the menu and the palette. */
export function toggleClearVoice(ids?: readonly ID[]): void {
  editing((s, p) => {
    const asked = ids ?? ui().selection;
    const { clips } = clearVoiceAt(s, asked);
    const on = clips.length > 0 && clips.every((id) => p.clips[id].clearVoice > 0);
    const { done, said } = setClearVoiceIn(s, asked, on ? 0 : DEFAULT_CLEAR_VOICE);
    if (done) cmd.sayWithUndo(said, 'success');
    else toast(said);
  });
}

// ───────────────────────────────────────────────────────────── pauses ──

/** The sound clips among `ids`, and those that belong to the pictures among them. */
export const soundsOf = (p: Project, ids: readonly ID[]): ID[] =>
  withLinked(p, ids).filter((id) => p.clips[id].type === 'audio');

/** Why nothing can be taken out of these clips: all there is to hear in them lies on locked tracks. */
export const whyNoPauses = (p: Project, ids: readonly ID[]): string | null =>
  soundsOf(p, ids).every((id) => p.tracks[p.clips[id].trackId]?.locked) ? LOCKED_TRACK : null;

export const whyNoPausesOn = (p: Project, trackId: ID): string | null => {
  const clips = clipsOnTrack(p, trackId).filter((c) => c.type === 'audio');
  return clips.length ? whyNoPauses(p, [clips[0].id]) : 'There is no sound on this track.';
};

/**
 * Open the panel in which pauses are looked through and taken out: for the tracks `place` names, else for
 * the selected clips, else for all there is to hear. What is asked by track counts what somebody else
 * puts there meanwhile.
 */
export function removePauses(place?: PausePlace): void {
  editing((s, p) => {
    const picked = soundsOf(p, ui().selection);
    const tracks = soundTracks(p).map((t) => t.id);
    if (!place && !tracks.length) {
      toast(NO_SOUND);
      return;
    }
    if (ui().workspace !== 'edit') ui().set({ workspace: 'edit' });
    // The timeline is what one wants to see and hear beside it.
    cmd.closeSource();
    openPauses(s, place ?? (picked.length ? { clips: picked } : { tracks }));
    cmd.showPanel('main');
    void listen(s);
  });
}

/** Have the voices listened to for the panel, and say so at the end where it is not on the screen any more. */
export async function listen(s: Session): Promise<void> {
  if (!(await listenForPauses(s)) || document.querySelector('.pauses')) return;
  const plan = pausePlan(s);
  if (!plan) return;
  const found = plan.pauses.length;
  toast(plan.refused ?? (found ? `${some(found, 'pause', 'pauses')} found.` : 'No pauses found.'), 'info', {
    label: 'Show',
    run: () => {
      if (currentSession() !== s || !usePauses.getState().place) return;
      ui().set({ workspace: 'edit' });
      cmd.showPanel('main');
    },
  });
}

/** Seconds that are heard before a pause and after it: enough to know what is said there. */
const BESIDE_PAUSE = 1;

/** Play a pause with what is said around it. Pressed while it is heard, it is silent. */
export function hearPause(id: string): void {
  const s = currentSession();
  const player = s?.player;
  const pause = s && pausePlan(s)?.pauses.find((one) => one.id === id);
  if (!s || !player || !pause) return;
  if (ui().recording) {
    toast('Stop the voiceover first.', 'info');
    return;
  }
  cmd.closeSource();
  const again = usePauses.getState().at === id && player.getState().within === 'around';
  usePauses.setState({ at: id });
  if (again) {
    player.pause();
    return;
  }
  const middle = Math.floor((pause.from + pause.to) / 2);
  cmd.seek(middle);
  player.playAround((pause.to - pause.from) / 2 / fpsOf(s.store.get().settings) + BESIDE_PAUSE);
}

/** Have a pause stay, or go with the others again. */
export function keepPause(id: string): void {
  const keep = new Set(usePauses.getState().keep);
  if (!keep.delete(id)) keep.add(id);
  usePauses.setState({ keep, at: id });
}

/** Take the pauses out as the panel shows them, and close it. */
export function takePausesOut(): void {
  const s = currentSession();
  const asked = pausesAsked();
  if (!s || !asked) return;
  const at = frame();
  const { done, said, went } = removePausesIn(s, asked);
  if (!done) {
    toast(said);
    return;
  }
  closePauses();
  cmd.seek(went(at));
  cmd.sayWithUndo(said, 'success');
}
