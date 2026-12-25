/**
 * Project lifecycle helpers that do not need the render engine. Kept separate from `session.ts` so
 * the home screen loads without pulling in the compositor, codecs and decoders.
 */
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { newProjectId, ProjectStore, type DocKind, type Project, type ProjectSettings } from '@tandem/core';
import { forgetLaneHeights } from '../state/ui';
import { toast } from '../ui/core';
import { isHosted } from './api';
import { deleteProjectMedia, moveProjectMedia } from './mediaStore';
import { moves, onceClosed } from './moves';
import { publishPlace } from './place';
import { registry } from './registry';

export const idbName = (id: string, doc: string): string => `tandem:${id}:${doc}`;

// A list that is not kept takes the links of new projects with it when the tab closes, and an
// owner link is made only once. So it is said the moment it happens, wherever in the app that is.
registry.whenUnsaved(() =>
  toast(
    'This browser has no room left to save the project list. Delete a project you no longer need: until then, projects and links added in this tab are lost when it closes.',
    'error',
  ),
);

export function whenSynced(p: IndexeddbPersistence, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, timeoutMs);
    void p.whenSynced.then(() => {
      clearTimeout(t);
      resolve();
    });
  });
}

/**
 * The document this device has stored for a project, as it is now. An empty one when there is none.
 * It throws when it cannot be read, which must not be taken for nothing being there.
 */
export async function storedDoc(projectId: string, kind: DocKind): Promise<Y.Doc> {
  const doc = new Y.Doc();
  const idb = new IndexeddbPersistence(idbName(projectId, kind), doc);
  await whenSynced(idb);
  const read = idb.synced;
  void idb.destroy().catch(() => {});
  if (!read) throw new Error('What is stored of the project cannot be read.');
  return doc;
}

/**
 * Merge a document into the one this device has stored for a project, which may have none yet. It
 * is read back afterwards, because a database that has no room left says nothing of it: when this
 * returns the document is there, and when it is not this throws.
 */
export async function mergeStored(projectId: string, kind: DocKind, doc: Y.Doc): Promise<void> {
  const update = Y.encodeStateAsUpdate(doc);
  // What is there already changes nothing when it is applied again.
  const isThere = async (): Promise<boolean> => {
    const stored = await storedDoc(projectId, kind);
    let more = false;
    stored.on('update', () => (more = true));
    Y.applyUpdate(stored, update);
    stored.destroy();
    return !more;
  };
  if (await isThere()) return;
  const there = new Y.Doc();
  const idb = new IndexeddbPersistence(idbName(projectId, kind), there);
  await whenSynced(idb);
  Y.applyUpdate(there, update);
  // Written the moment it changes, and closed once that is under way.
  await new Promise((r) => setTimeout(r, 80));
  await idb.destroy();
  there.destroy();
  if (!(await isThere())) throw new Error('There is no room left on this device to store the project.');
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
  const idb = new IndexeddbPersistence(idbName(id, 'project'), doc);
  await whenSynced(idb);
  // y-indexeddb writes asynchronously; give the initial state a beat to land before navigating.
  await new Promise((r) => setTimeout(r, 60));
  await idb.destroy();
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
  // With the new project off the list there is nothing to bring anything to: it was deleted since.
  if (registry.get(to)) {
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
  await deleteLocalProject(from);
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

/** The look at what published projects left behind, while it is under way: see `arrived`. */
let sweeping: Promise<void> = Promise.resolve();

/**
 * Finish the move of published projects whose tab was closed before it could. Called as the editor
 * starts; what is still open somewhere is left for another time.
 */
export function sweepMoved(): Promise<void> {
  sweeping = sweep().catch((err: unknown) => console.warn('[project] could not tidy up', err));
  return sweeping;
}

async function sweep(): Promise<void> {
  for (const { from, to, at } of moves.list()) {
    const age = Math.abs(Date.now() - at);
    if (!registry.get(to) && registry.get(from)) {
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

/** Wait until what is being brought to a project from the id it had before is there. */
export async function arrived(id: string): Promise<void> {
  if (moves.list().some(({ to }) => to === id)) await sweeping;
}

/** Remove a project, its media and the preferences kept for it from this device. */
export async function deleteLocalProject(id: string): Promise<void> {
  registry.remove(id);
  // Deleting a project is the person letting go of it, a link the server refused included.
  registry.dropLinkAside(id);
  forgetLaneHeights(id);
  await deleteProjectMedia(id);
  for (const name of ['project', 'review']) {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(idbName(id, name));
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  }
}
