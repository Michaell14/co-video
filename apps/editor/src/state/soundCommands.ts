/**
 * The commands for sound that go beyond one clip: crossfades, music that goes down while somebody
 * speaks, and how loud the video is. They are part of `cmd` (`commands.ts`), which hands each on by
 * name; whoever wants one calls it there.
 */
import {
  faderFor,
  formatClock,
  fpsOf,
  framesToSeconds,
  loudestMoment,
  loudnessTarget,
  loudnessVerdict,
  secondsToFrame,
  soundTracks,
  speechFiles,
  talkFiles,
  withoutTrackKey,
  type ID,
  type OpenStep,
  type Project,
  type ProjectSettings,
} from '@tandem/core';
import { currentSession } from '../session/hooks';
import type { Session } from '../session/session';
import { toast } from '../ui/core';
import { mayEdit, refuseEdit } from './access';
import { cmd, editing, frame, LOCKED_TRACK } from './commands';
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
import {
  duckInstead,
  ducks,
  duckSwitch,
  duckThis,
  markSpeech,
  musicMeant,
  nobodyFound,
  soundTracksOf,
  speaksItself,
  takenForVoice,
} from './ducking';
import { unlocked } from './edits';
import { crackles, decibels, hasSound, isFresh, loudnessOf, lufsText, type Measured } from './loudness';
import { sayDone } from './sayDone';
import { transitionThere } from './selected';
import { leaveSequence } from './sequences';
import { pointAt, pointBeside, volumeAt, withPoint } from './trackPoints';
import { useUI, type MixerDrawer } from './ui';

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
      if (bare) sayDone(s, NOTHING_BEYOND, 'info');
      return;
    }
    const said = `Crossfade added to ${fresh.length} cut${fresh.length === 1 ? '' : 's'}`;
    if (!bare) sayDone(s, said);
    else {
      const some = bare === fresh.length ? 'There is' : `At ${bare} of them there is`;
      sayDone(s, `${said}. ${some} no sound beyond the cut, so it only softens it.`, 'info');
    }
  });
}

/** Take the crossfades off the heads of `ids`: those only, whatever is linked to them. */
export function removeCrossfades(ids: readonly ID[]): void {
  editing((s, p) => {
    const free = unlocked(p, ids).filter((id) => p.clips[id].type === 'audio' && p.clips[id].transIn);
    if (!free.length) {
      // Where somebody else has just taken the crossfade off, it is gone as was asked.
      const here = ids.filter((id) => p.clips[id]);
      if (here.length && !unlocked(p, here).length) toast(LOCKED_TRACK, 'info');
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

/** Bring the mixer into view, with one of its drawers open. */
export function showMixer(drawer: MixerDrawer): void {
  ui().set({ workspace: 'audio', mixerDrawer: drawer });
  cmd.showPanel('main');
}

/**
 * Lower the music while somebody speaks, or let it be at its level again: on the audio tracks `ids`,
 * else on those of the selected sounds or the selected crossfade, else on the one that can only be
 * meant (see `duckSwitch`).
 */
export function toggleDucking(ids?: readonly ID[]): void {
  editing((s, p) => {
    // A crossfade that was just made is selected in place of its clips.
    const { selection, selectedTransition } = ui();
    const crossed =
      selectedTransition && transitionThere(p, selectedTransition) ? [selectedTransition.clipId] : [];
    const picked = selection.length ? selection : crossed;
    const pointed = (ids ?? soundTracksOf(p, picked)).filter((id) => p.tracks[id]?.kind === 'audio');
    const meant = pointed.length ? pointed : musicMeant(p, s.speech);
    if (!meant.length) {
      const any = soundTracks(p).length > 0;
      toast(any ? 'Select the music on the timeline first.' : 'There is no sound on the timeline yet.');
      return;
    }
    const step = duckSwitch(p, meant, s.speech);
    if ('refused' in step) {
      if (step.refused === 'nobody') showDucking(step.trackId, true);
      toast(step.said);
      return;
    }
    const undo = s.store.openStep();
    s.store.commit(step.edits, { into: undo });
    if (step.down.length) {
      const taken = takenForVoice(p, step.voices, picked);
      // Who was marked before has been said to speak, and is not put right.
      const guessed = step.voices.filter((id) => !p.tracks[id].speech);
      sayGoesDown(s, taken ? { ...step, said: `${taken} ${step.said}` } : step, { guessed, undo });
    } else sayDone(s, step.said);
  });
}

interface GoesDown {
  said: string;
  down: ID[];
  voices: ID[];
}

/** The tracks that were only taken for those somebody speaks on, and the step they were marked in. */
interface Guess {
  guessed: readonly ID[];
  undo: OpenStep;
}

/** Say which tracks go down for whom from now on, with the way to where that is set. */
function sayGoesDown(s: Session, step: GoesDown, guess?: Guess): void {
  const [first] = step.down;
  sayDone(s, step.said, 'success', {
    label: 'Change',
    run: () => showDucking(first),
    // Taken back, or switched off some other way, there is nothing left to change.
    watch: (end) =>
      s.store.subscribe(() => {
        if (!ducks(s.store.get().tracks[first])) end();
      }),
  });
  void sayIfNobodySpeaks(s, step, guess);
}

/** Open the drawer in which it is set how far, how fast and for whom the track goes down. */
export const showDucking = (trackId: ID, asks = false): void =>
  showMixer({ kind: 'track', id: trackId, at: 'ducking', ...(asks && { asks }) });

/**
 * Wait until the voices have been listened to. Where there is nobody in them and it was only guessed that
 * there is, the other tracks are listened to, and the music goes down for the one somebody is heard on: in the
 * step of the press. Else it is said that there is nobody.
 */
async function sayIfNobodySpeaks(s: Session, { down, voices }: GoesDown, guess?: Guess): Promise<void> {
  await s.speech.ready(speechFiles(s.store.get()));
  if (currentSession() !== s) return;
  const said = nobodyFound(s.store.get(), down, voices, s.speech);
  if (!said) return;
  if (guess?.guessed.length) {
    await s.speech.ready(filesOnOthers(s.store.get(), down));
    if (currentSession() !== s) return;
    const instead = duckInstead(s.store.get(), down, guess.guessed, s.speech);
    if (instead && mayEdit(s.getMeta())) {
      if (s.store.takenBack(guess.undo)) return;
      s.store.commit(instead.edits, { into: guess.undo });
      sayGoesDown(s, instead);
      return;
    }
  }
  toast(said);
}

/** The files that are heard on the tracks that do not go down. */
const filesOnOthers = (p: Project, down: readonly ID[]): ID[] =>
  talkFiles(p, {
    tracks: soundTracks(p)
      .map((t) => t.id)
      .filter((id) => !down.includes(id)),
  });

/** The switch for it in the drawer of a track. */
export function setDucking(trackId: ID, on: boolean): void {
  editing((s, p) => {
    if (!p.tracks[trackId]) return;
    const edits = duckThis(p, trackId, on, s.speech);
    if (edits) {
      s.store.commit(edits);
      return;
    }
    showDucking(trackId, true);
    toast('Tick the tracks somebody speaks on.');
  });
}

/**
 * Tick a track as one somebody speaks on, or take the tick away, in the drawer of `owner`. Where
 * that was asked after the press, `owner` goes down from then on, in the same step. Where the answer
 * is `owner` itself, the press was made on the voice: the others go down for it.
 */
export function setSpeaking(trackId: ID, speaks: boolean, owner: ID): void {
  editing((s, p) => {
    if (!p.tracks[trackId]) return;
    const drawer = ui().mixerDrawer;
    const asked = drawer?.kind === 'track' && drawer.id === owner && !!drawer.asks;
    const others = asked && speaks && trackId === owner ? speaksItself(p, owner) : null;
    if (others) {
      s.store.commit(others.edits);
      showDucking(others.down[0]);
      sayGoesDown(s, others);
      return;
    }
    s.store.commit(markSpeech(p, trackId, speaks, asked && trackId !== owner ? owner : null));
    if (asked && speaks) ui().set({ mixerDrawer: { kind: 'track', id: owner } });
  });
}

const NO_SOUND = 'There is no sound to measure.';

/** Why a measurement is not all of the truth, where it is not: as a sentence after another one. */
function aside(s: Session, m: Measured): string {
  // It was measured twice by then, and somebody went on with the sound all the while.
  const changed = isFresh(m, s.store.get())
    ? ''
    : ' The sound was changed while it was measured, so this is not exact.';
  const { size } = m.missing;
  if (!size) return changed;
  return `${changed} Measured without ${size === 1 ? '1 file that is not here' : `${size} files that are not here`}.`;
}

/**
 * How loud the video is, as last measured or measured now. Null where there is nothing to say of it:
 * it was given up, the project was closed, or it did not work out, which is said here.
 */
async function measured(s: Session): Promise<Measured | null> {
  const known = s.loudness.get().measured;
  if (known && isFresh(known, s.store.get())) return known;
  if (!hasSound(s.store.get())) {
    toast(NO_SOUND);
    return null;
  }
  try {
    let now = await s.loudness.measure();
    // Whoever cuts along, or this person, can have changed the sound while it was played through, and
    // files can have come: it is played once more then. Where that happens again, what was measured is
    // still the best there is (see `aside`): to begin anew each time could go on for ever.
    if (now && currentSession() === s && !isFresh(now, s.store.get())) now = await s.loudness.measure();
    return currentSession() === s ? now : null;
  } catch (e) {
    console.error(e);
    if (currentSession() === s)
      toast('The sound could not be measured. Play the video to hear whether a file is broken.', 'error');
    return null;
  }
}

/** Measure how loud the whole video is and say it. Anybody can: nothing in the project changes. */
export async function measureLoudness(): Promise<void> {
  const s = currentSession();
  if (!s) return;
  showMixer({ kind: 'master' });
  const m = await measured(s);
  if (!m) return;
  const { settings } = s.store.get();
  const lufs = loudnessOf(m, settings);
  if (!Number.isFinite(lufs)) {
    toast(NO_SOUND + aside(s, m));
    return;
  }
  const verdict = loudnessVerdict(lufs, loudnessTarget(settings.loudnessTarget));
  const over = crackles(m, settings);
  const off = over ? ` The limiter is off: ${over}` : '';
  toast(
    `The whole video plays at ${lufsText(lufs)}. ${verdict}${off}${aside(s, m)}`,
    over ? 'info' : 'success',
  );
}

/** Take the playhead to the loudest moment of the video, on the main timeline. */
function showLoudest(s: Session, m: Measured): void {
  if (currentSession() !== s) return;
  const { seqPath } = ui();
  if (seqPath.length) leaveSequence(s, seqPath.length);
  cmd.seek(secondsToFrame(loudestMoment(m.profile), s.store.get().settings));
}

/**
 * Move the master's fader to where the video is as loud as the place it is for wants it, as one
 * step to undo. The limiter goes on where the peaks would go over without it. It is worked out from
 * the whole video, which is measured first where that is not known.
 */
export async function matchLoudness(): Promise<void> {
  const s = currentSession();
  if (!s) return;
  if (!s.canEdit) {
    refuseEdit(s.getMeta(), 'error');
    return;
  }
  const m = await measured(s);
  // It can have taken a while: the person may be somebody who only looks by now.
  if (!m || !s.canEdit) return;
  const { settings } = s.store.get();
  const place = faderFor(m.profile, loudnessTarget(settings.loudnessTarget), settings.ceiling);
  if (!place) {
    toast(NO_SOUND + aside(s, m));
    return;
  }
  const patch: Partial<ProjectSettings> = {};
  if (place.volume !== settings.masterVolume) patch.masterVolume = place.volume;
  if (place.ceiling !== settings.ceiling) patch.ceiling = place.ceiling;
  const switchedOn = !settings.limiter && place.reduction > 0;
  if (switchedOn) patch.limiter = true;
  const moved = Object.keys(patch).length > 0;
  if (moved) s.store.commit([{ op: 'settings', patch }]);
  const loud = lufsText(place.lufs);
  if (place.held === 'limiter') {
    const at = formatClock(loudestMoment(m.profile));
    sayDone(
      s,
      `It now plays at ${loud}${switchedOn ? ', with the limiter on' : ''}. Louder would squash the loudest moments. Turn those clips down, or use the compressor (FX) of their track, then try again. The loudest moment is at ${at}.${aside(s, m)}`,
      'info',
      { label: 'Show', run: () => showLoudest(s, m) },
    );
  } else if (place.held === 'fader')
    sayDone(
      s,
      `The sound is very quiet: it now plays at ${loud}. Turn the tracks up first, then try again.${aside(s, m)}`,
      'info',
    );
  else if (!moved) toast(`The video plays at ${loud} already.${aside(s, m)}`, 'success');
  else {
    const limiter = switchedOn ? ' The limiter is on, so nothing crackles.' : '';
    cmd.sayWithUndo(
      `The video now plays at ${loud}. The master fader is at ${decibels(place.volume)}.${limiter}${aside(s, m)}`,
      'success',
    );
  }
}

// ──────────────────────────────────────────────────── volume points of a track ──

/** Show the volume line of a track over the sounds on it, or take it away: for this person alone. */
export function showTrackLine(trackId: ID, on: boolean): void {
  const { [trackId]: _, ...others } = ui().trackLines;
  ui().set({ trackLines: on ? { ...others, [trackId]: true } : others });
}

/**
 * Put a volume point on a track at the playhead, with the level the track has there, or take away the
 * one that is there. Whoever makes one is shown the line it is on.
 */
export function toggleVolumePoint(trackId: ID): void {
  editing((s, p) => {
    const track = p.tracks[trackId];
    if (!track) return;
    const fps = fpsOf(p.settings);
    const at = frame();
    const there = pointAt(track, at, fps);
    const patch = there
      ? withoutTrackKey(track, there)
      : { volumeKeys: withPoint(track, at, volumeAt(track, at, fps), fps) };
    s.store.commit([{ op: 'updateTrack', id: trackId, patch }]);
    if (!there) showTrackLine(trackId, true);
  });
}

/** Take the volume point at second `t` off a track. The volume stays as it is when it was the last. */
export function removeVolumePoint(trackId: ID, t: number): void {
  editing((s, p) => {
    const track = p.tracks[trackId];
    const key = track?.volumeKeys?.find((k) => k.t === t);
    if (!key) return;
    s.store.commit([{ op: 'updateTrack', id: trackId, patch: withoutTrackKey(track, key) }]);
    ui().set({ selectedPoint: null });
  });
}

/** Take all volume points off a track, which has the volume again that it had before the first of them. */
export function clearVolumePoints(trackId: ID): void {
  editing((s, p) => {
    if (!p.tracks[trackId]?.volumeKeys?.length) return;
    s.store.commit([{ op: 'updateTrack', id: trackId, patch: { volumeKeys: null } }]);
    ui().set({ selectedPoint: null });
  });
}

/** Take the playhead to the volume point of a track before or after it. */
export function stepVolumePoint(trackId: ID, dir: -1 | 1): void {
  const p = currentSession()?.store.get();
  const track = p?.tracks[trackId];
  if (!track) return;
  const to = pointBeside(track, frame(), dir, fpsOf(p.settings));
  if (to !== null) cmd.seek(to);
}
