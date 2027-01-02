/**
 * Recording the screen, a camera, a microphone and the sound of the computer into the open project: what
 * the screens call for it. How it is taken and written is `media/capture.ts` of packages/engine.
 *
 *     const open = await openRecording(s, { screen: true, microphone: true });  // from the click itself
 *     if ('said' in open) say(open.said);
 *     else { open.begin(); … const { said } = await open.stop(); say(said); }
 *
 * Until its files are in a project and on the device there, a recording stays where it was written. What a
 * crash, a full device or a project that nobody may write to leaves behind is in `recordingsLeft`, and
 * `bringBack` takes it in.
 */
import { placeRecording, type Asset, type ID, type OpenStep, type RecordedAsset } from '@tandem/core';
import {
  CaptureRefused,
  forgetRecording,
  leftBehind,
  Recording,
  rescueRecording,
  withRecording,
  writeBeside,
  type CaptureAsk,
  type CaptureKind,
  type CaptureNow,
  type LeftBehind,
  type Recorded,
} from '@tandem/engine';
import { guardLeaving } from '../session/leaving';
import { moves } from '../session/moves';
import { makeRoom } from '../session/roomHere';
import { mayNot, not, sentences, type Worked, type WorkHost } from './works';

/** What is needed of the open project. A `Session` is one. */
export interface RecordingHost extends WorkHost {
  /** The id of the project. */
  readonly id?: ID;
  /** The project was left, and takes nothing any more. */
  readonly left?: boolean;
  importFiles(files: File[], options: { step: OpenStep }): Promise<Asset[]>;
  media: {
    savesSettled(): Promise<void>;
    get(assetId: ID): { unsaved: 'saving' | 'failed' | null };
  };
}

export const NAMES: Record<CaptureKind, string> = {
  screen: 'Screen',
  camera: 'Camera',
  microphone: 'Microphone',
  computerSound: 'Computer sound',
};

const STAYS = 'The recording stays on this device.';

/** What came of a recording. */
export interface KeptRecording extends Worked {
  /** Its files in the library, whether they were placed or not. */
  assets: Asset[];
  /** It is still on the device beside the project, and `recordingsLeft` lists it. */
  stays: boolean;
}

/** The files with the names they get in the library: all with the same number, the first that is free for all. */
function named(s: WorkHost, { files }: Recorded): File[] {
  const taken = new Set(Object.values(s.store.root().assets).map((a) => a.name));
  const name = ({ kind, file }: Recorded['files'][number], n: number): string =>
    `${NAMES[kind]} ${n}${file.name.slice(file.name.lastIndexOf('.'))}`;
  let n = 1;
  while (files.some((f) => taken.has(name(f, n)))) n++;
  return files.map((f) => {
    const type = f.file.name.endsWith('.wav')
      ? 'audio/wav'
      : f.file.name.endsWith('.webm')
        ? 'video/webm'
        : 'video/x-matroska';
    return new File([f.file], name(f, n), { type });
  });
}

/**
 * Take a recording into the project, its files over one another at `at.frame` when the timeline it was
 * begun on is still open. One step to undo. Its files are taken off the place where they were written only
 * when the project has them on the device, and until then no other tab offers it as one that was left behind.
 */
export function keepRecording(
  s: RecordingHost,
  recorded: Recorded,
  at: { seq: ID; frame: number } | null,
): Promise<KeptRecording> {
  return withRecording(recorded.id, () => taken(s, recorded, at));
}

async function taken(
  s: RecordingHost,
  recorded: Recorded,
  at: { seq: ID; frame: number } | null,
): Promise<KeptRecording> {
  const stays = (said: string): KeptRecording => ({ ...not(said), assets: [], stays: true });
  if (!recorded.files.length) {
    await forgetRecording(recorded.id);
    return { ...not(sentences(...recorded.said)), assets: [], stays: false };
  }
  const no = mayNot(s);
  // Whoever may only watch is not asked about it here, but in the next project that they may edit.
  if (no) return stays(sentences(...recorded.said, no, STAYS, 'A project you may edit offers it to you.'));
  if (s.left) return stays(sentences(...recorded.said, STAYS));
  const step = s.store.openStep();
  const files = named(s, recorded);
  const assets = await s.importFiles(files, { step });
  // Left while its files were read: what the project was given since then is not kept.
  if (s.left) return stays(sentences(...recorded.said, STAYS));
  const parts = recorded.files.flatMap(({ kind }, i): RecordedAsset[] => {
    const asset = assets.find((a) => a.name === files[i].name);
    return asset ? [{ kind, asset }] : [];
  });
  if (!parts.length)
    return stays(
      sentences(...recorded.said, 'The recording was not taken into the project. It stays on this device.'),
    );

  const here = at !== null && s.store.looking() === at.seq;
  const placed = here ? placeRecording(s.store.get(), parts, at.frame) : null;
  if (placed) s.store.commit(placed.edits, { into: step, last: true });
  const ids = placed?.created.filter((id) => s.store.get().clips[id]) ?? [];

  await s.media.savesSettled();
  // That a file is on the device is noted a moment after it is, once it was read back from there.
  const saving = (): boolean => parts.some((x) => s.media.get(x.asset.id).unsaved === 'saving');
  for (let n = 0; n < 200 && saving(); n++) await new Promise((r) => setTimeout(r, 50));
  // What is not on the device yet, because there is no room for a second copy, is read from the first one.
  const whole = parts.length === files.length && parts.every((p) => s.media.get(p.asset.id).unsaved === null);
  if (whole) await forgetRecording(recorded.id);
  return {
    done: true,
    ids,
    assets,
    stays: !whole,
    said: sentences(
      ...recorded.said,
      ids.length
        ? 'The recording is on the timeline.'
        : at
          ? 'The recording is in the library. Another timeline is open than the one it was begun on, so it was not placed.'
          : 'The recording is in the library.',
      !whole &&
        'This device has no room for its copy in the project. It stays where it was written: make room, then take it in again.',
    ),
  };
}

/** Where a recording was begun: written down beside it, for whoever finds it after a crash. */
export interface BegunIn {
  project: ID;
  /** What the project was called then. */
  name: string;
  seq: ID;
  frame: number;
}

/** Where a recording that was left behind was begun, as far as that is known. A project that was shared since has another id. */
export function begunIn({ beside }: Pick<LeftBehind, 'beside'>): BegunIn | null {
  const { project, name, seq, frame } = (beside ?? {}) as Partial<Record<keyof BegunIn, unknown>>;
  return typeof project === 'string' &&
    typeof name === 'string' &&
    typeof seq === 'string' &&
    Number.isInteger(frame) &&
    (frame as number) >= 0
    ? { project: moves.to(project) ?? project, name, seq, frame: frame as number }
    : null;
}

/** So many seconds before the device is full something else on it is given up for the recording. */
const ROOM_SOON = 90;
/** And so many after that the next thing, should that not have been enough. */
const ROOM_AGAIN = 5;

/** A recording into the open project. */
export interface RecordingHere {
  /** What runs: its pictures to be shown, what is recorded and what is `missing`. */
  readonly recording: Recording;
  /** From now on it is kept. It will lie where the playhead was at this moment. */
  begin(at: { frame: number }): void;
  /** End it. Done when it is in the project. */
  stop(): Promise<KeptRecording>;
  cancel(): Promise<void>;
  /** Done when it is in the project, however it ended. Null when it was given up. */
  readonly kept: Promise<KeptRecording | null>;
}

export interface RecordingTold {
  onNow?: (now: CaptureNow) => void;
  /** Something went away while the rest is recorded on. `said` is to be shown. */
  onGone?: (kind: CaptureKind, said: string) => void;
  /** It ended by itself, and its files are on their way into the project. */
  onOver?: () => void;
}

/**
 * Have the browser ask for what is to be recorded. To be called from the click itself: a browser shares a
 * screen only right after one. `said` is why there is none.
 */
export async function openRecording(
  s: RecordingHost,
  ask: CaptureAsk,
  told: RecordingTold = {},
): Promise<RecordingHere | { said: string }> {
  const no = mayNot(s);
  if (no) return { said: no };
  let recording: Recording;
  try {
    recording = await Recording.open({ ...ask, makeRoom });
  } catch (err) {
    if (err instanceof CaptureRefused) return { said: err.message };
    console.warn('Recording:', err);
    return { said: 'The recording could not be begun. Try again.' };
  }
  let at: { seq: ID; frame: number } | null = null;
  let done!: (kept: KeptRecording | null) => void;
  const kept = new Promise<KeptRecording | null>((r) => (done = r));
  // Leaving the page would end it, and what is not in the project yet stays behind.
  let leave = (): void => {};
  let ending: Promise<KeptRecording> | null = null;
  const keep = (recorded: Recorded): Promise<KeptRecording> =>
    (ending ??= keepRecording(s, recorded, at)
      .finally(leave)
      .then((k) => {
        done(k);
        return k;
      }));
  let madeRoomAt = -Infinity;
  recording.onNow = (now) => {
    told.onNow?.(now);
    if (now.left === null || now.left > ROOM_SOON || now.seconds - madeRoomAt < ROOM_AGAIN) return;
    madeRoomAt = now.seconds;
    void makeRoom().then((made) => made && recording.roomMade());
  };
  recording.onGone = told.onGone ?? null;
  recording.onEnd = (recorded) => {
    told.onOver?.();
    void keep(recorded);
  };
  return {
    recording,
    kept,
    begin({ frame }) {
      // It can be over already: the sharing was stopped during a countdown.
      if (ending) return;
      at = { seq: s.store.looking(), frame };
      leave = guardLeaving(() => 'recording');
      recording.begin();
      const { name } = s.store.root().settings;
      if (s.id)
        void writeBeside(recording.id, { project: s.id, name, ...at } satisfies BegunIn).catch(
          (err: unknown) => console.warn('Recording:', err),
        );
    },
    stop: async () => ending ?? keep(await recording.stop()),
    async cancel() {
      // It is over already and on its way into the project: its files are not to go from under that.
      if (ending) return void (await ending);
      leave();
      done(null);
      await recording.cancel();
    },
  };
}

/** The recordings that are on this device and in no project, the newest first. */
export const recordingsLeft = (): Promise<LeftBehind[]> => leftBehind().catch(() => []);

/** Take one of them into the project, at `at` or only into the library. `seq` is a timeline other than the open one. */
export async function bringBack(
  s: RecordingHost,
  id: string,
  at: { frame: number; seq?: ID } | null,
  options: { signal?: AbortSignal; onProgress?: (share: number) => void } = {},
): Promise<KeptRecording> {
  const seq = s.store.looking();
  const nothing = (said: string): KeptRecording => ({ ...not(said), assets: [], stays: true });
  const no = mayNot(s);
  if (no) return nothing(no);
  let recorded: Recorded;
  try {
    recorded = await rescueRecording(id, options);
  } catch (err) {
    return nothing(
      options.signal?.aborted
        ? 'Stopped. The recording stays on this device.'
        : err instanceof CaptureRefused
          ? err.message
          : 'The recording could not be read. Try again.',
    );
  }
  return keepRecording(s, recorded, at && { seq, ...at });
}

/** Throw one of them away for good. */
export const throwAway = (id: string): Promise<void> => forgetRecording(id);
