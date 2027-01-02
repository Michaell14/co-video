/**
 * Recording the screen, a camera, a microphone and the sound of the computer, from the press on “Start”
 * until the files are in the project: what the dialog, the bar and the commands do. One at a time. How it
 * is taken and kept is `recording.ts`, and what is shown of it meanwhile is `recorderNow.ts`.
 */
import { canCapture, type CaptureAsk, type CaptureNow, type LeftBehind } from '@tandem/engine';
import { useSyncExternalStore } from 'react';
import type { Session, SessionMeta } from '../session/session';
import { isPhone } from '../features/share/device';
import { confirm } from '../ui/confirm';
import { toast } from '../ui/core';
import { handFocus } from '../ui/layers';
import { cmd, frame } from './commands';
import {
  begunIn,
  bringBack,
  openRecording,
  recordingsLeft,
  throwAway,
  type KeptRecording,
  type RecordingHere,
} from './recording';
import { recorderNow, setRecorder } from './recorderNow';
import { useUI } from './ui';
import { whyNoEdit } from './why';
import { work } from './working';

/** From how many it is counted down. */
const COUNT = 3;
/** The room that is left is said from so many seconds before its end. */
const ROOM_SAID = 10 * 60;
/** What is only so for a moment is said for so long, or nobody could read it. */
const SAID_MS = 8000;
/** A microphone that gave nothing in its first seconds is switched off, or it is the wrong one. */
const SILENT_AFTER = 4;
const SILENT = 0.002;

interface Run {
  s: Session;
  open: RecordingHere | null;
  begun: boolean;
  /** The project was left: whoever is somewhere else now is told where the recording is. */
  left: boolean;
  /** What went away while the rest is recorded on, said until the end: who records looks elsewhere. */
  gone: string[];
  /** For how many seconds the microphone has given nothing since the beginning. Null once it was heard. */
  silent: number | null;
  /** Until when it is said that the computer cannot keep up. */
  slowUntil: number;
}
let run: Run | null = null;

const current = (mine: Run): boolean => run === mine;

/** The bar goes, and with it what the keyboard was on. It goes on at the timeline, where the recording is. */
const keepKeyboard = (pressed: Element): void =>
  handFocus(pressed, () => {
    cmd.focusPanel(-1);
    return null;
  });

/** Why nothing can be recorded at all, or null. */
export function whyNoRecording(meta: SessionMeta): string | null {
  const step = recorderNow()?.step;
  if (step === 'keeping') return 'The last recording is still being saved.';
  if (step) return 'Something is being recorded already.';
  if (isPhone()) return 'This works on a computer. Here you can import what the camera of your phone took.';
  const can = Object.values(canCapture());
  if (can.every((said) => said !== null)) return can[0];
  return whyNoEdit(meta) ?? (useUI.getState().recording ? 'A voiceover is being recorded.' : null);
}

/** Ask what is to be recorded, or say why nothing can be. */
export function openRecordDialog(s: Session): void {
  const why = whyNoRecording(s.getMeta());
  if (why) return void toast(why, 'info', undefined, undefined, 'record');
  // Where the playhead is now, it says, and a film that plays on would have it somewhere else.
  s.hush();
  useUI.getState().set({ dialog: 'record' });
}

/**
 * Have the browser ask, and begin. To be called from the press itself, with nothing awaited before: a
 * browser shares a screen only right after one. Resolves with why nothing came of it, and otherwise with
 * null once the browser was answered.
 */
export async function startRecording(s: Session, ask: CaptureAsk): Promise<string | null> {
  if (run) return 'Something is being recorded already.';
  const mine: Run = { s, open: null, begun: false, left: false, gone: [], silent: 0, slowUntil: 0 };
  run = mine;
  setRecorder({ now: { step: 'asking' } });
  const open = await openRecording(s, ask, {
    onNow: (now) => current(mine) && show(mine, now),
    onGone: (_kind, said) => mine.gone.push(said),
    onOver: () => current(mine) && setRecorder({ now: { step: 'keeping' }, camera: null }),
  });
  if (!current(mine)) {
    // Given up while the browser asked.
    if ('recording' in open) void open.cancel();
    return null;
  }
  if ('said' in open) {
    rest();
    return open.said;
  }
  mine.open = open;
  void open.kept.then((kept) => ended(mine, kept));
  setRecorder({
    camera: open.recording.picture('camera'),
    screen: !!ask.screen,
    stop: (pressed) => void stopRecording(pressed),
    throwAway: (pressed) => void askToThrowAway(mine, pressed),
  });
  const { missing } = open.recording;
  if (missing.length) setRecorder({ now: { step: 'without', missing: missing.map(({ said }) => said) } });
  else void countDown(mine);
  return null;
}

/** Go on without what cannot be had. */
export function recordWithout(): void {
  if (run && recorderNow()?.step === 'without') void countDown(run);
}

async function countDown(mine: Run): Promise<void> {
  const { recording } = mine.open!;
  const known = recording.missing.length;
  for (let left = COUNT; left > 0; left--) {
    setRecorder({ now: { step: 'counting', left, kinds: recording.kinds } });
    await new Promise((r) => setTimeout(r, 1000));
    if (!current(mine) || recorderNow()?.step !== 'counting') return;
  }
  mine.begun = true;
  // Pulled out while it was counted.
  mine.gone.push(...recording.missing.slice(known).map(({ said }) => said));
  setRecorder({ now: { step: 'running', seconds: 0, level: sound(mine) ? 0 : null, note: null } });
  mine.open!.begin({ frame: frame() });
}

const sound = ({ open }: Run): boolean =>
  open!.recording.kinds.some((kind) => kind === 'microphone' || kind === 'computerSound');

/** The one line under the bar: what matters most now, or null. */
function noteOf(mine: Run, { left, slow, levels, seconds }: CaptureNow): string | null {
  // One that is still there and gives nothing, not even silence, is not heard either.
  const there = mine.open!.recording.kinds.includes('microphone');
  if (!there || (levels.microphone ?? 0) > SILENT) mine.silent = null;
  else if (mine.silent !== null) mine.silent = seconds;
  if (slow) mine.slowUntil = performance.now() + SAID_MS;
  if (left !== null && left < ROOM_SAID)
    return `This device has room for about ${left < 90 ? 'a minute' : `${Math.round(left / 60)} minutes`} more.`;
  if (mine.gone.length) return mine.gone.join(' ');
  if (performance.now() < mine.slowUntil)
    return 'This computer cannot keep up. Close other programs, or record a smaller window.';
  return mine.silent !== null && mine.silent > SILENT_AFTER
    ? 'Nothing is heard from the microphone. Is it switched on?'
    : null;
}

function show(mine: Run, now: CaptureNow): void {
  if (recorderNow()?.step !== 'running') return;
  const { microphone, computerSound } = now.levels;
  setRecorder({
    now: {
      step: 'running',
      seconds: Math.floor(now.seconds),
      level: microphone ?? computerSound ?? (sound(mine) ? 0 : null),
      note: noteOf(mine, now),
    },
  });
}

/** Nothing is recorded any more, and nothing is shown of it. */
function rest(): void {
  run = null;
  setRecorder(null);
}

/** It is over, however that came about: by “Stop”, by the button of the browser, or by itself. */
function ended(mine: Run, kept: KeptRecording | null): void {
  if (current(mine)) rest();
  if (!kept) return;
  if (kept.stays) void lookForRecordings();
  if (mine.left && kept.done) {
    toast(`The recording is in “${mine.s.store.root().settings.name}”.`, 'success');
    return;
  }
  toast(kept.said, kept.done && !kept.stays ? 'success' : 'info');
  if (kept.ids.length) useUI.getState().select(kept.ids);
}

/** “Stop”: from now on nothing more is recorded, and what there is goes into the project. */
export async function stopRecording(pressed?: Element): Promise<void> {
  const mine = run;
  if (!mine?.begun || recorderNow()?.step !== 'running') return;
  if (pressed) keepKeyboard(pressed);
  setRecorder({ now: { step: 'keeping' }, camera: null });
  await mine.open!.stop();
}

/** Give it up. Before it was begun there is nothing to ask about. */
export function cancelRecording(): void {
  const mine = run;
  if (!mine || recorderNow()?.step === 'keeping') return;
  rest();
  void mine.open?.cancel();
}

async function askToThrowAway(mine: Run, pressed: Element): Promise<void> {
  const over = new AbortController();
  void mine.open!.kept.then(() => over.abort());
  const sure = await confirm({
    title: 'Throw the recording away?',
    message: 'It goes on while you are asked. What was recorded until now is deleted for good.',
    confirmLabel: 'Throw away',
    cancelLabel: 'Go on recording',
    danger: true,
    signal: over.signal,
  });
  if (!sure || !current(mine)) return;
  keepKeyboard(pressed);
  cancelRecording();
}

/**
 * The project is being left, or goes to another place: what is recorded ends here, a voiceover as well,
 * and goes to where it would have gone. Null when there is nothing, and otherwise done once the project
 * has it.
 */
export function endTakes(): Promise<void> | null {
  const takes: Promise<unknown>[] = [];
  const voiceover = cmd.keepVoiceover();
  if (voiceover) takes.push(voiceover);
  const mine = run;
  if (mine && !mine.begun) cancelRecording();
  else if (mine) {
    mine.left = true;
    void stopRecording();
    takes.push(mine.open!.kept);
  }
  return takes.length ? Promise.allSettled(takes).then(() => {}) : null;
}

// ──────────────────────────────────────────────────── what was left behind ──

/** The recordings that are on this device and in no project, and those that somebody put off in this visit. */
let left: readonly LeftBehind[] = [];
const putOff = new Set<string>();
const listeners = new Set<() => void>();

export async function lookForRecordings(): Promise<void> {
  const found = (await recordingsLeft()).filter(({ id }) => !putOff.has(id));
  if (!found.length && !left.length) return;
  left = found;
  for (const listener of [...listeners]) listener();
}

/** The one to be asked about, the newest first. */
export const useLeftRecording = (): LeftBehind | null =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => left[0] ?? null,
  );

/** Not now: it is asked about again when the editor is opened the next time. */
export function putOffRecording(id: string): void {
  putOff.add(id);
  void lookForRecordings();
}

/**
 * Take one of them into the open project. In the one it was begun in it goes to where it would have gone.
 * In another it is only put into the library, unless there is nothing on the timeline that it could lie on.
 */
export async function takeInRecording(s: Session, recording: LeftBehind): Promise<void> {
  const { id } = recording;
  const begun = begunIn(recording);
  const isEmpty = !Object.keys(s.store.get().clips).length;
  const at = begun?.project === s.id ? begun : isEmpty ? { frame: 0 } : null;
  const kept = await work(s, 'Taking the recording in…', (signal, tell) =>
    bringBack(s, id, at, { signal, onProgress: (share) => tell(share) }),
  );
  if (kept) {
    toast(kept.said, kept.done && !kept.stays ? 'success' : 'info');
    if (kept.ids.length) useUI.getState().select(kept.ids);
  }
  await lookForRecordings();
}

/** Asks first. `sure` is called once it is certain, before it is gone from the screen. */
export async function throwAwayLeft(id: string, sure: () => void): Promise<void> {
  const yes = await confirm({
    title: 'Throw the recording away?',
    message: 'It is in no project. This cannot be undone.',
    confirmLabel: 'Throw away',
    danger: true,
  });
  if (!yes) return;
  sure();
  await throwAway(id);
  await lookForRecordings();
}
