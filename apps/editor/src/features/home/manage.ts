/**
 * What the home screen does to a project without opening it in the editor: rename it, copy it,
 * make one from a project file, or delete it from the server for everyone. All but the last work
 * on the copy this device keeps, so they need neither the render engine nor a connection.
 */
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { parseProjectFile, ProjectStore, whyNotRead, type Project } from '@tandem/core';
import { NotReached, serverOf } from '../../session/api';
import { copyProjectMedia } from '../../session/mediaStore';
import { createProject, deleteLocalProject, idbName, whenSynced } from '../../session/projects';
import { whereabouts } from '../../session/place';
import { registry, type ProjectEntry } from '../../session/registry';
import { nameServer } from '../../session/serverName';
import { copyOfProject, notUploaded } from '../../session/whole';
import { NEWER_NOTICE } from '../../state/access';
import { whyNotDeleted } from './deletion';

/** Run `fn` on the stored copy of a project. Whatever it commits is on the device when this resolves. */
async function withStored<T>(id: string, fn: (store: ProjectStore) => T): Promise<T> {
  const doc = new Y.Doc();
  const store = new ProjectStore(doc);
  const idb = new IndexeddbPersistence(idbName(id, 'project'), doc);
  await whenSynced(idb);
  try {
    return fn(store);
  } finally {
    // Closing the database waits for the writes already under way.
    await idb.destroy();
    store.destroy();
    doc.destroy();
  }
}

const NEVER_OPENED = 'Open this project once on this device first: nothing of it is stored here yet.';

/**
 * Rename a project on this device. In a shared project the new name reaches the others the next
 * time it is opened, like any other edit made offline.
 */
export async function renameProject(entry: ProjectEntry, name: string): Promise<void> {
  const next = name.trim();
  if (!next || next === entry.name) return;
  const renamed = await withStored(entry.id, (store) => {
    if (store.isEmpty()) return false;
    // Nothing is written to a project of a newer layout, its name included.
    if (store.newer) throw new Error(NEWER_NOTICE);
    store.commit([{ op: 'settings', patch: { name: next } }], { undoable: false });
    return true;
  });
  if (!renamed) throw new Error(NEVER_OPENED);
  registry.upsert({ id: entry.id, name: next, updatedAt: Date.now() });
}

/**
 * Copy a project, with the media this device holds for it, into a new project of its own. Returns
 * the copy's id.
 */
export async function duplicateProject(entry: ProjectEntry): Promise<string> {
  // All of it: the main timeline and the inside of every compound clip.
  const source = await withStored(entry.id, (store) => (store.isEmpty() ? null : store.root()));
  if (!source) throw new Error(NEVER_OPENED);
  const copy = copyOfProject(source);
  const id = await createProject(copy.settings, copy);
  const media = Object.keys(copy.assets);
  if (media.length) await copyProjectMedia(entry.id, id, media);
  registry.upsert({ id, thumb: entry.thumb, duration: entry.duration });
  return id;
}

/** Make a project from a `.tandem` file. Why one cannot be read is thrown as a sentence for the person. */
export async function projectFromFile(file: File): Promise<{ id: string; project: Project }> {
  const text = await file.text();
  const parsed = parseProjectFile(text);
  if (!parsed) throw new Error(whyNotRead(text));
  const project = notUploaded(parsed);
  return { id: await createProject(project.settings, project), project };
}

/** How long the server gets to delete a project before the request counts as unanswered. */
const DELETE_TIMEOUT_MS = 20_000;

/**
 * Delete a shared project from the collaboration server, for everyone, with the owner's link.
 * Resolves once the server has said that the project is gone, and not before: until then nothing
 * on this device has changed. What stands in the way is thrown as a sentence for the person. To
 * keep this device's copy there has to be one, which is found out first.
 */
export async function deleteFromServer(entry: ProjectEntry, keepCopy: boolean): Promise<void> {
  if (!entry.token) throw new Error('This project is not shared: nothing of it is on a server.');
  if (keepCopy && !(await withStored(entry.id, (store) => !store.isEmpty()))) {
    throw new Error(
      'Nothing of this project is stored on this device, so there is no copy to keep. Open it once first, or delete it without keeping a copy.',
    );
  }
  try {
    // The server the project is on, and no other: it is shown the owner's link.
    const server = serverOf(entry);
    if (!server) throw new NotReached();
    await server.deleteProject(entry.id, entry.token, AbortSignal.timeout(DELETE_TIMEOUT_MS));
  } catch (err) {
    throw new Error(whyNotDeleted(err, nameServer(whereabouts(entry))));
  }
}

/**
 * What becomes of this device's copy of a project its owner has just deleted from the server:
 * kept, it is a local project like any other from now on; otherwise it goes too. The link goes
 * either way: there is nothing it leads to.
 */
export async function afterDeletedFromServer(entry: ProjectEntry, keepCopy: boolean): Promise<void> {
  if (!keepCopy) return deleteLocalProject(entry.id);
  registry.dropLinkAside(entry.id);
  registry.unlink(entry.id);
}
