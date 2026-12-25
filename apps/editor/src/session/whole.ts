/**
 * A whole project taken out of one place to be put in another: a saved version that is brought
 * back, a project that is copied. Whole means every timeline of it, seen from the main one,
 * whichever of them was open where it comes from.
 */
import * as Y from 'yjs';
import { ProjectStore, rootOf, type Project } from '@tandem/core';

/**
 * The project a saved version holds: `data` is the state of the project's document as the server
 * kept it. A version from before there were compound clips holds a main timeline and nothing else.
 */
export function projectOfVersion(data: Uint8Array): Project {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, data);
  const store = new ProjectStore(doc);
  try {
    return store.root();
  } finally {
    store.destroy();
    doc.destroy();
  }
}

/** A new project is its own: nothing of it is on the server yet, whatever its source says. */
export function notUploaded(project: Project): Project {
  const assets = Object.values(project.assets).map((a) => [a.id, { ...a, uploaded: false }]);
  return { ...project, assets: Object.fromEntries(assets) };
}

/** A copy of a project to make a new one of, under a name that tells the two apart. */
export function copyOfProject(source: Project, rename = (name: string) => `${name} copy`): Project {
  const whole = rootOf(source);
  const name = rename(whole.settings.name);
  return notUploaded({ ...whole, settings: { ...whole.settings, name } });
}
