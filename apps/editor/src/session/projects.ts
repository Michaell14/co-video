/**
 * Project lifecycle helpers that do not need the render engine. Kept separate from `session.ts` so
 * the home screen loads without pulling in the compositor, codecs and decoders.
 */
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { newProjectId, ProjectStore, type Project, type ProjectSettings } from '@tandem/core';
import { forgetLaneHeights } from '../state/ui';
import { toast } from '../ui/core';
import { isHosted } from './api';
import { deleteProjectMedia } from './mediaStore';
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

/** How long the tab that published a project gets to leave the old one, where no lock tells that it has. */
const LEAVING_MS = 1500;
/** And how long the tabs that were asleep at the time get to hear of it. */
const ASLEEP_MS = 60 * 60_000;
/** How long the note of a move outlives the old project, for a tab that is slow to hear of it. */
const SLOW_MS = 10_000;

/**
 * A project was published: delete the copy under the id it had before, once no tab has that open
 * any more. The note that sends them after it goes last.
 */
export async function deleteMoved(from: string): Promise<void> {
  // As long as the list is not stored, the old project is the one that is there after a reload.
  if (!registry.saved()) return;
  if ((await onceClosed(from, () => deleteLocalProject(from))) === null) {
    await new Promise((r) => setTimeout(r, LEAVING_MS));
    return deleteLocalProject(from);
  }
  await new Promise((r) => setTimeout(r, SLOW_MS));
  // Off the list once more: a tab that had not heard of the move may have written it back.
  registry.remove(from);
  moves.forget(from);
}

/**
 * Delete what published projects left behind when the tab that was to do it was closed first.
 * Called as the editor starts; what is still open somewhere is left for another time.
 */
export async function sweepMoved(): Promise<void> {
  for (const { from, to, at } of moves.list()) {
    // The list with the new project on it was never stored, and the old one is all there is.
    if (!registry.get(to) && registry.get(from)) {
      moves.forget(from);
      continue;
    }
    const age = Math.abs(Date.now() - at);
    const closed = await onceClosed(from, () => deleteLocalProject(from), true);
    if (closed === null && age > ASLEEP_MS) await deleteLocalProject(from);
    if (closed === null ? age > ASLEEP_MS : closed && age > SLOW_MS) moves.forget(from);
  }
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
