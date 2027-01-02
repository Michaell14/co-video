/**
 * What was followed in this window stays on it when somebody else has changed the clip without knowing of that.
 *
 * The keyframes of a hidden area or of a mask are right for the clip as it stood when they were made. Whoever
 * turns it round, retimes or slips it afterwards takes them along. But two people can do the two things in the
 * same moment, or one of them without a connection: each then gets what the other has made, and the area lies
 * beside the face it is to hide. This window knows for which clip it has made the keyframes. So it is the one
 * that takes them along when the other change comes in, and it does so once.
 */
import {
  deepEqual,
  findClip,
  fpsOf,
  isHiding,
  isOfMask,
  onPicture,
  type Clip,
  type Edit,
  type ID,
  type ProjectStore,
} from '@tandem/core';
import { mayNot, type WorkHost } from './works';

/** A clip as it was when its keyframes were right, at which frame rate, and the other clips of its file by then. */
interface Kept {
  clip: Clip;
  rate: number;
  others: ReadonlySet<ID>;
}

const keeps = new WeakMap<ProjectStore, Map<ID, Kept>>();

/** The keyframes of a clip that say where its mask or a hidden area lies. */
function ways(c: Clip): string[] {
  const hidden = new Set(c.effects.filter(isHiding).map((e) => e.id));
  return Object.keys(c.keyframes).filter(
    (path) => isOfMask(path) || (path.startsWith('fx:') && hidden.has(path.split(':')[1])),
  );
}

/** From now on the ways in these clips go along with whatever others do to them unawares. */
export function keepOn(s: WorkHost, ids: readonly ID[]): void {
  const { store } = s;
  let kept = keeps.get(store);
  if (!kept) {
    const mine = new Map<ID, Kept>();
    keeps.set(store, (kept = mine));
    // For as long as the project is open: with it the document is gone, and this with the document.
    store.doc.on('afterTransaction', (tr: { local: boolean }) => look(s, mine, !tr.local));
  }
  for (const id of ids) note(store, kept, id);
}

function note(store: ProjectStore, kept: Map<ID, Kept>, id: ID): void {
  const p = store.root();
  const clip = findClip(p, id)?.clip;
  if (clip)
    kept.set(id, { clip, rate: fpsOf(p.settings), others: new Set(ofFile(store, clip).map((c) => c.id)) });
}

const ofFile = (store: ProjectStore, { id, assetId }: Clip): Clip[] => {
  const p = store.root();
  const seq = findClip(p, id)?.seq;
  const clips = seq === undefined || seq === p.seq ? p.clips : p.sequences[seq].clips;
  return Object.values(clips).filter((c) => c.assetId === assetId && c.id !== id);
};

function look(s: WorkHost, kept: Map<ID, Kept>, foreign: boolean): void {
  const { store } = s;
  const edits: Edit[] = [];
  const p = store.root();
  for (const [id, { clip: was, rate, others }] of [...kept]) {
    const now = findClip(p, id)?.clip;
    if (!now || now === was) continue;
    note(store, kept, id);
    // What is done here takes them along itself, and a new frame rate comes with all keyframes.
    if (!foreign || now.assetId !== was.assetId || rate !== fpsOf(p.settings)) continue;
    // Whoever knew of them has taken them along.
    if (ways(was).some((path) => !deepEqual(was.keyframes[path], now.keyframes[path]))) continue;
    const keyframes = onPicture(p, was, now);
    if (!deepEqual(keyframes, now.keyframes)) edits.push({ op: 'updateClip', id, patch: { keyframes } });
    // A piece that was cut off it has the hidden area, and nothing yet that would move it.
    const hides = new Set(was.effects.filter(isHiding).map((e) => e.id));
    for (const piece of ofFile(store, now)) {
      if (others.has(piece.id) || ways(piece).length || !piece.effects.some((e) => hides.has(e.id))) continue;
      edits.push({ op: 'updateClip', id: piece.id, patch: { keyframes: onPicture(p, was, piece) } });
      note(store, kept, piece.id);
    }
  }
  // No step of its own: nobody here has done anything that could be taken back.
  if (edits.length && !mayNot(s)) store.commit(edits, { undoable: false });
}
