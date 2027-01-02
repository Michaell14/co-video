/**
 * The commands that listen to what is said: Clear voice, taking pauses out and lining clips up by what
 * is heard in them. They are part of `cmd` (`commands.ts`), which hands each on by name; whoever wants
 * one calls it there. What they do is in `clearVoice.ts`, `pauses.ts` and `lineUpSound.ts`.
 */
import { create } from 'zustand';
import {
  clipsOnTrack,
  DEFAULT_CLEAR_VOICE,
  everyClip,
  fpsOf,
  soundTracks,
  withLinked,
  type Clip,
  type ID,
  type PausePlace,
  type Project,
} from '@tandem/core';
import { currentSession } from '../session/hooks';
import type { Session } from '../session/session';
import { toast, type ToastAction } from '../ui/core';
import { clearVoiceAt, hearNoise, setClearVoiceIn } from './clearVoice';
import { cmd, editing, frame, LOCKED_TRACK } from './commands';
import {
  canLineUp,
  guesses,
  hearLineUp,
  lineUpIn,
  type LineUpHeard,
  type LineUpRequest,
} from './lineUpSound';
import { noPause, removePausesIn, some, whyNoPlan } from './pauses';
import { closePauses, listenForPauses, openPauses, pausePlan, pausesAsked, usePauses } from './pausesPanel';
import { sayDone } from './sayDone';
import { useUI } from './ui';
import { NO_SOUND, SOUND_FIRST } from './why';
import { whyNoWork, work, workNow } from './working';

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
    if (done) void listenToNoise(s, ids ?? ui().selection);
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
    if (done) void listenToNoise(s, asked);
  });
}

/** The files whose noise is being listened to, for the panel that shows how far it is. */
export const useNoiseWork = create<{ files: readonly ID[] }>(() => ({ files: [] }));

/**
 * Have the noise in these clips listened to where Clear voice is on for them and it is not known, if nothing
 * else is being done. It ends when Clear voice is off for the last clip with such a file. Stopped, it begins
 * again when somebody asks for it (`again`), and what plays such a clip does not begin it either.
 */
export async function listenToNoise(s: Session, ids: readonly ID[], again = false): Promise<void> {
  const p = s.store.get();
  const { clips, unknown, left } = clearVoiceAt(s, ids);
  const on = clips.filter((id) => p.clips[id].clearVoice > 0);
  if (!on.length || !unknown.length || (left && !again) || workNow()) return;
  const files = new Set(unknown);
  const ended = new AbortController();
  const off = s.store.subscribe(() => {
    const isOn = (c: Clip): boolean => c.clearVoice > 0 && !!c.assetId && files.has(c.assetId);
    if (!everyClip(s.store.get()).some(isOn)) ended.abort();
  });
  useNoiseWork.setState({ files: unknown });
  try {
    await work(s, 'Listening to the noise…', async (signal, tell) => {
      try {
        await hearNoise(s, on, { signal: AbortSignal.any([signal, ended.signal]), onProgress: tell });
      } catch (err) {
        // Before the work is over: the panel would have it begun again by then.
        s.speech.leave(unknown, !ended.signal.aborted);
        throw err;
      }
    });
  } catch (err) {
    if (!ended.signal.aborted) console.error(err);
  } finally {
    off();
    useNoiseWork.setState({ files: [] });
  }
}

// ───────────────────────────────────────────────────────────── pauses ──

/** The sound clips among `ids`, and those that belong to the pictures among them. */
export const soundsOf = (p: Project, ids: readonly ID[]): ID[] =>
  withLinked(p, ids).filter((id) => p.clips[id].type === 'audio');

/** Why nothing can be taken out of these clips: all there is to hear in them lies on locked tracks. */
export function whyNoPauses(p: Project, ids: readonly ID[]): string | null {
  const sounds = soundsOf(p, ids);
  if (!sounds.length) return SOUND_FIRST;
  return sounds.every((id) => p.tracks[p.clips[id].trackId]?.locked) ? LOCKED_TRACK : null;
}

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
  toast(whyNoPlan(s, plan) ?? (found ? `${some(found, 'pause', 'pauses')} found.` : noPause(plan)), 'info', {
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

// ─────────────────────────────────────────────────────────── lining up ──

/** The clips a line-up would be about, picked by themselves: what is linked to a picture is one with it. */
const together = (p: Project, ids: readonly ID[]): number =>
  new Set(ids.filter((id) => p.clips[id]).map((id) => p.clips[id].linkId ?? id)).size;

/** Whether several things are selected that could belong together, so that a menu offers to line them up. */
export const mayLineUp = (p: Project, ids: readonly ID[]): boolean => together(p, ids) > 1;

/** Why they cannot be lined up now, for the entry of a menu. */
export const whyNoLineUp = (s: Session, ids: readonly ID[]): string | null =>
  canLineUp(s, ids) ?? whyNoWork();

/** What was said the last time it was tried goes when it is tried again. */
const LINED = 'line-up';

/**
 * Listen to `ids`, else to the selected clips, and move them to where they are heard together. What came
 * of it is a notice with one button: the clocks of the devices put right where they run apart, else the
 * places taken that are only likely, else Undo.
 */
export async function lineUp(ids?: readonly ID[]): Promise<void> {
  const s = currentSession();
  if (!s) return;
  const clips = [...(ids ?? ui().selection)];
  const why = canLineUp(s, clips);
  if (why) {
    toast(why, 'info', undefined, undefined, LINED);
    return;
  }
  let heard: LineUpHeard | null;
  try {
    heard = await work(s, 'Listening…', (signal, tell) =>
      hearLineUp(s, clips, {
        signal,
        onProgress: (part, doing) => tell(part, doing === 'listening' ? 'Listening…' : 'Comparing…'),
      }),
    );
  } catch (err) {
    console.error(err);
    toast('The clips could not be listened to. Nothing has moved.', 'error', undefined, undefined, LINED);
    return;
  }
  if (heard && currentSession() === s) putInLine(s, { clips, heard });
}

function putInLine(s: Session, request: LineUpRequest): void {
  const { done, said, drift } = lineUpIn(s, request);
  const maybe = request.accept ? [] : guesses(request.heard);
  const again = (label: string, more: Partial<LineUpRequest>): ToastAction => ({
    label,
    run: () => {
      if (currentSession() === s) putInLine(s, { ...request, ...more });
    },
  });
  const next =
    drift > 0 && !request.speeds
      ? again('Match their speed', { speeds: true })
      : maybe.length > 0
        ? again(`Put ${maybe.length === 1 ? 'it' : 'them'} at the likeliest place`, { accept: maybe })
        : null;
  if (!done) toast(said, 'info', next ?? undefined, undefined, LINED);
  else if (next) sayDone(s, said, 'success', next, LINED);
  else cmd.sayWithUndo(said, 'success', LINED);
}
