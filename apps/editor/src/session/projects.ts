/**
 * Project lifecycle helpers that do not need the render engine. Kept separate from `session.ts` so
 * the home screen loads without pulling in the compositor, codecs and decoders.
 */
import * as Y from 'yjs';
import { newProjectId, ProjectStore, type DocKind, type Project, type ProjectSettings } from '@tandem/core';
import { forgetMarks } from '../state/marks';
import { forgetSeen } from '../features/collab/unread';
import { forgetLaneHeights } from '../state/ui';
import { toast } from '../ui/core';
import { listed } from '../ui/listed';
import { isHosted } from './api';
import { binFate, givenUpFor } from './bin';
import { deletions } from './deletions';
import { DocStorage } from './docStorage';
import { deleteProjectMedia, moveProjectMedia, projectMediaSize, stopSaving } from './mediaStore';
import { moves, oneAtATime, onceClosed, openElsewhere, whileOpen } from './moves';
import { publishPlace } from './place';
import { registry } from './registry';
import { whenFull } from './roomHere';
import { tellTabs } from './tabs';

export const idbName = (id: string, doc: string): string => `tandem:${id}:${doc}`;

// A list that is not kept takes the links of new projects with it when the tab closes, and an
// owner link is made only once. So it is said the moment it happens, wherever in the app that is.
registry.whenUnsaved(() =>
  toast(
    'This browser has no room left to save the project list. Delete projects you no longer need, and then for good under “Deleted projects”: until then, projects and links added in this tab are lost when it closes.',
    'error',
  ),
);

/** Why a project could not be stored, for whoever was about to have one more. */
export const NO_ROOM = 'This device could not store the project. Is there room left on it?';

/** Open the document this device has stored for a project. Throws when it cannot be read. */
async function openStored(projectId: string, kind: DocKind, doc: Y.Doc): Promise<DocStorage> {
  const storage = new DocStorage(idbName(projectId, kind), doc);
  if (await storage.whenRead()) return storage;
  void storage.close();
  throw new Error('This project could not be read from this device. Try again.');
}

/**
 * The document this device has stored for a project, as it is now. An empty one when there is none.
 * It throws when it cannot be read, which must not be taken for nothing being there.
 */
export async function storedDoc(projectId: string, kind: DocKind): Promise<Y.Doc> {
  const doc = new Y.Doc();
  await (await openStored(projectId, kind, doc)).close();
  return doc;
}

/**
 * Change the document this device has stored for a project, which may have none yet, and tell the
 * tabs that have it open. When this returns the change is on the device. When it finds no room there
 * this throws, and nothing was changed.
 */
export async function changeStored<T>(
  projectId: string,
  kind: DocKind,
  change: (doc: Y.Doc) => T,
): Promise<T> {
  const doc = new Y.Doc();
  const storage = await openStored(projectId, kind, doc);
  let isNew = false;
  doc.on('update', () => (isNew = true));
  try {
    const result = change(doc);
    if (!(await storage.settled())) throw new Error(NO_ROOM);
    if (isNew) tellTabs(projectId, kind);
    return result;
  } finally {
    // Nothing is under way any more, unless the browser does not answer, which is not waited for.
    void storage.close();
    doc.destroy();
  }
}

/** Merge a document into the one this device has stored for a project. As `changeStored`. */
export function mergeStored(projectId: string, kind: DocKind, doc: Y.Doc): Promise<void> {
  const update = Y.encodeStateAsUpdate(doc);
  return changeStored(projectId, kind, (stored) => Y.applyUpdate(stored, update));
}

/**
 * Create a brand-new project and return its id. Registers on the home server when that is reachable
 * and lets this browser make projects; the hosted editor has none, and a project made there is a
 * local one until it is shared. With `content` (a project file being opened) the new project starts
 * as a copy of it. `local` keeps it off any server.
 */
export async function createProject(
  settings: Partial<ProjectSettings>,
  content?: Project,
  local = isHosted(),
): Promise<string> {
  let id = newProjectId();
  let token: string | null = null;
  const place = local ? null : await publishPlace();
  if (place?.server && place.state === 'ready') {
    try {
      const res = await place.server.createProject(settings.name ?? 'Untitled project', place.key);
      id = res.id;
      token = res.token;
    } catch (err) {
      console.warn('[project] server project creation failed; staying local', err);
    }
  }
  const doc = new Y.Doc();
  const store = new ProjectStore(doc);
  store.initIfEmpty(settings);
  if (content) store.replaceAll(content);
  try {
    await mergeStored(id, 'project', doc);
  } catch (err) {
    // It would open as an empty project, and what a file brought into it would be lost.
    console.warn('[project] a new project could not be stored', err);
    if (token) void place?.server?.deleteProject(id, token).catch(() => {});
    void deleteLocalProject(id);
    throw new Error(NO_ROOM);
  }
  const s = store.get().settings;
  registry.upsert({
    id,
    name: s.name,
    token,
    // The server hands the creator an owner token.
    role: token ? 'owner' : undefined,
    width: s.width,
    height: s.height,
    fps: s.fpsNum / s.fpsDen,
  });
  store.destroy();
  doc.destroy();
  return id;
}

/**
 * How long the old copy of a published project stays at least, and the note of where it went. A tab
 * may be slow to hear of the move. And browsers take a few seconds to put the list with the new
 * project on the disk: if the computer stops before that, the old one is on it still.
 */
const SLOW_MS = 10_000;
/** How long a tab may take to hear that a project is back on the list, a busy one with room to spare. */
const HEARD_MS = 3000;
/** How long the tabs that were asleep at the time get to hear of it, where no lock tells that they have it open. */
const ASLEEP_MS = 60 * 60_000;

/**
 * A project goes on under another id and nobody has it open under the old one any more. Bring over
 * what is there still, and delete the rest: a tab that was closed before it had heard of the move
 * may have changed something after the project was copied, and the tab that was moving its files may
 * have been closed on the way. What cannot be brought over, for want of room, stays for another time.
 * Returns whether the old project is gone.
 */
async function finishMove(from: string, to: string): Promise<boolean> {
  // With the new project gone there is nothing to bring anything to: it was deleted since.
  if (registry.has(to)) {
    try {
      for (const kind of ['project', 'review'] as const) {
        const left = await storedDoc(from, kind);
        await mergeStored(to, kind, left);
        left.destroy();
      }
      if (!(await moveProjectMedia(from, to))) return false;
    } catch (err) {
      console.warn('[project] what is left of a published project stays for now', err);
      return false;
    }
  }
  // Nobody has it open, which is how this came to be called.
  letGoOf(from);
  await wipe(from);
  return true;
}

/**
 * A project was published: delete the copy under the id it had before, after a while and once no tab
 * has that open any more, and with it the note that sends them after it. When this tab is closed
 * first, the next start does it (`sweepMoved`).
 */
export async function deleteMoved(from: string, to: string): Promise<void> {
  await new Promise((r) => setTimeout(r, SLOW_MS));
  // As long as the list is not stored, the old project is the one that is there after a reload.
  if (!registry.saved()) return;
  const finish = async (): Promise<void> => {
    if (await finishMove(from, to)) moves.forget(from);
  };
  // Without locks nobody can tell whether a tab has it open. The note waits for the next start then.
  if ((await onceClosed(from, finish)) === null) await finishMove(from, to);
}

/** The look at what other tabs left behind, while it is under way: see `arrived`. */
let sweeping: Promise<void> = Promise.resolve();

/**
 * Finish what tabs were closed before they could: the move of published projects, and the deletion
 * of others. Called as the editor starts; what is still open somewhere is left for another time.
 */
export function sweepLeftovers(): Promise<void> {
  sweeping = Promise.all([sweepMoved(), sweepDeleted(), sweepBin()]).then(
    () => {},
    (err: unknown) => console.warn('[project] could not tidy up', err),
  );
  return sweeping;
}

async function sweepDeleted(): Promise<void> {
  for (const id of deletions.list()) await wipeUnlessKept(id, true);
}

async function sweepMoved(): Promise<void> {
  for (const { from, to, at } of moves.list()) {
    const age = Math.abs(Date.now() - at);
    if (!registry.has(to) && registry.has(from)) {
      // The list with the new project on it was never stored, and the old one is all there is. Or
      // it is just being stored, and this tab has not heard of it yet.
      if (age > SLOW_MS) moves.forget(from);
      continue;
    }
    let gone = false;
    const finish = async (): Promise<void> => {
      gone = await finishMove(from, to);
    };
    const closed = await onceClosed(from, finish, true);
    if (closed === null && age > ASLEEP_MS) await finish();
    if (gone && age > SLOW_MS) moves.forget(from);
  }
}

/**
 * Wait until what is being brought to a project from the id it had before is there, and until what is
 * being deleted of it is gone.
 */
export async function arrived(id: string): Promise<void> {
  if (deletions.has(id) || moves.list().some(({ to }) => to === id)) await sweeping;
}

/**
 * Remove a project, its media and the preferences kept for it from this device. It leaves the list
 * at once. Where another tab has it open, its files stay until that tab has left it: until then they
 * are in use, and the person may choose there to keep the project (`Session.keepOnDevice`).
 */
export async function deleteLocalProject(id: string): Promise<void> {
  letGoOf(id);
  deletions.note(id);
  // A copy this tab is still making of an imported file is one it has the project open for.
  await stopSaving(id);
  if (!(await wipeUnlessKept(id, true))) void wipeUnlessKept(id);
}

/** Forget what is kept by a project's id beside its files. */
function letGoOf(id: string): void {
  registry.remove(id);
  // Deleting a project is the person letting go of it, a link the server refused included.
  registry.dropLinkAside(id);
  forgetLaneHeights(id);
  forgetSeen(id);
  forgetMarks(id);
}

/**
 * Delete the files of a project that was deleted, unless it is on the list again by then. With
 * `now` that is given up when a tab has it open. Returns whether it is done with.
 */
async function wipeUnlessKept(id: string, now = false): Promise<boolean> {
  const finish = async (): Promise<void> => {
    if (!registry.has(id)) await wipe(id);
    deletions.forget(id);
  };
  const done = await onceClosed(id, finish, now);
  // Nobody can tell in this browser whether a tab has it open.
  if (done === null) await finish();
  return done !== false;
}

// ─────────────────────────────────────────────────────────────── the bin ──

/**
 * Bring a project back from the bin. Everything of it is where it was. Returns false when it is not
 * there any more: another tab has deleted it for good.
 */
export function bringBack(id: string): Promise<boolean> {
  return new Promise((resolve) => {
    void whileOpen(id, async () => {
      const there = registry.binned(id) !== undefined;
      registry.takeOutOfBin(id);
      resolve(there || registry.has(id));
      // It is held for as long as another tab may take to hear of it, or that one could still take it
      // for one that is in the bin, and delete it.
      if (there) await new Promise((r) => setTimeout(r, HEARD_MS));
    });
  });
}

/** Delete a project of the bin for good, unless somebody has it open or is just bringing it back. */
async function deleteBinned(id: string): Promise<boolean> {
  let gone = false;
  const finish = async (): Promise<void> => {
    if (!registry.binned(id)) return;
    letGoOf(id);
    deletions.note(id);
    await wipe(id);
    deletions.forget(id);
    gone = true;
  };
  // Nobody can tell in this browser whether a tab has it open.
  if ((await onceClosed(id, finish, true)) === null) await finish();
  return gone;
}

/** Delete for good what has been in the bin for its time. */
async function sweepBin(): Promise<void> {
  const now = Date.now();
  for (const p of registry.bin()) {
    const fate = binFate(p, now);
    if (fate === 'goes') await deleteBinned(p.id);
    // Noted anew where it was noted by a clock that was ahead.
    else if (fate === 'stays' || p.dueAt === undefined || p.dueAt > now)
      registry.noteDue(p.id, fate === 'stays' ? undefined : now);
  }
}

/** When something was last given up for want of room. */
let givenUpAt = -Infinity;

/**
 * This device is full, and what somebody is doing now has to be stored: the projects in the bin go, the
 * oldest first, and no more of them than it takes. The person is told which.
 */
whenFull(async (missing) => {
  if (!registry.bin().length) return false;
  const asked = performance.now();
  return oneAtATime('room', async () => {
    // Several things find no room at once, and what was given up for the first may do for all.
    if (givenUpAt > asked) return true;
    const open = await openElsewhere();
    const binned = await Promise.all(
      registry
        .bin()
        .filter(({ id }) => !open.includes(id))
        .map(async ({ id, name, binnedAt = 0 }) => ({
          id,
          name,
          at: binnedAt,
          size: await projectMediaSize(id),
        })),
    );
    const names: string[] = [];
    for (const id of givenUpFor(binned, missing))
      if (await deleteBinned(id)) names.push(`“${binned.find((p) => p.id === id)!.name}”`);
    if (!names.length) return false;
    givenUpAt = performance.now();
    toast(
      `There was no room left on this device, so ${
        names.length > 3
          ? `${names.length} projects were`
          : `${listed(names)} ${names.length > 1 ? 'were' : 'was'}`
      } deleted for good from “Deleted projects”.`,
    );
    return true;
  });
});

/** How long a browser gets to delete a database before what waits for that goes on. */
const WIPE_MS = 4000;

async function wipe(id: string): Promise<void> {
  await deleteProjectMedia(id);
  for (const name of ['project', 'review']) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, WIPE_MS);
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const req = indexedDB.deleteDatabase(idbName(id, name));
      req.onsuccess = req.onerror = req.onblocked = done;
    });
  }
}
