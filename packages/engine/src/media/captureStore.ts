/**
 * Where a recording lies on the device while it is made, and until it is in a project: a folder of its own
 * beside those of the projects, with one file for each thing that is recorded and a note of what they are.
 *
 * Whatever is found there and is not being recorded was left behind: by a browser that crashed, a computer
 * that went dark, or a project that could not take it in.
 */

/** What can be recorded. */
export type CaptureKind = 'screen' | 'camera' | 'microphone' | 'computerSound';

/** The note beside the files of a recording. */
export interface CaptureNote {
  v: 1;
  /** When it was begun, in milliseconds as `Date.now` counts them. */
  begun: number;
  parts: { kind: CaptureKind; file: string }[];
}

const ALL = 'tandem-recordings';
const NOTE = 'about.json';

/** While somebody holds the lock of this name, the recording is being made or mended. */
export const captureLock = (id: string): string => `tandem-recording-${id}`;

async function all(create = false): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(ALL, { create });
  } catch (err) {
    if (create) throw err;
    return null;
  }
}

/** The folder of a recording. Null when there is none, unless it is to be made. */
export async function captureFolder(id: string): Promise<FileSystemDirectoryHandle | null>;
export async function captureFolder(id: string, create: true): Promise<FileSystemDirectoryHandle>;
export async function captureFolder(id: string, create = false): Promise<FileSystemDirectoryHandle | null> {
  return (await all(create))?.getDirectoryHandle(id, { create }).catch(() => null) ?? null;
}

export async function readNote(folder: FileSystemDirectoryHandle): Promise<CaptureNote | null> {
  try {
    const note = JSON.parse(await (await (await folder.getFileHandle(NOTE)).getFile()).text()) as CaptureNote;
    return note.v === 1 && Array.isArray(note.parts) && Number.isFinite(note.begun) ? note : null;
  } catch {
    return null;
  }
}

export async function writeNote(folder: FileSystemDirectoryHandle, note: CaptureNote): Promise<void> {
  const out = await (await folder.getFileHandle(NOTE, { create: true })).createWritable();
  await out.write(JSON.stringify(note));
  await out.close();
}

export async function fileIn(folder: FileSystemDirectoryHandle, name: string): Promise<File | null> {
  return folder.getFileHandle(name).then(
    (handle) => handle.getFile(),
    () => null,
  );
}

/** A recording that is still on the device and in no project. */
export interface LeftBehind {
  id: string;
  /** When it was begun, as `Date.now` counts it. */
  begun: number;
  kinds: CaptureKind[];
  /** How many bytes it has. */
  size: number;
}

/** Does `work` with a recording unless somebody is making or mending it. */
async function unlessHeld(id: string, work: () => Promise<void>): Promise<void> {
  if (!navigator.locks) return work();
  await navigator.locks.request(captureLock(id), { ifAvailable: true }, (lock) =>
    lock ? work() : undefined,
  );
}

/** The recordings that were left behind, the newest first. Those that another tab is making are not among them. */
export async function leftBehind(): Promise<LeftBehind[]> {
  const folder = await all();
  if (!folder) return [];
  const { held = [] } = (await navigator.locks?.query().catch(() => null)) ?? {};
  const out: LeftBehind[] = [];
  for await (const [id, handle] of folder.entries()) {
    if (handle.kind !== 'directory' || held.some(({ name }) => name === captureLock(id))) continue;
    const note = await readNote(handle as FileSystemDirectoryHandle);
    const there: CaptureKind[] = [];
    let size = 0;
    for (const { kind, file } of note?.parts ?? []) {
      const bytes = (await fileIn(handle as FileSystemDirectoryHandle, file))?.size ?? 0;
      if (bytes) there.push(kind);
      size += bytes;
    }
    if (there.length) out.push({ id, begun: note!.begun, kinds: there, size });
    // Nothing in it that anybody could want, unless another tab has begun it since the locks were asked for.
    else await unlessHeld(id, () => folder.removeEntry(id, { recursive: true }).catch(() => {}));
  }
  return out.sort((a, b) => b.begun - a.begun);
}

/** Does `work` with a recording, and until it is done no other tab takes that one for left behind. */
export async function withRecording<T>(id: string, work: () => Promise<T>): Promise<T> {
  if (!globalThis.navigator?.locks) return work();
  return (await navigator.locks.request(captureLock(id), work)) as T;
}

/** Take a recording off the device: it is in a project now, or nobody wants it. */
export async function forgetRecording(id: string): Promise<void> {
  await (await all())?.removeEntry(id, { recursive: true }).catch(() => {});
}
