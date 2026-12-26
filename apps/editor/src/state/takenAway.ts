/**
 * What somebody else takes away from under this person: a clip they have selected or are dragging,
 * a file they are looking at. The clip is deleted, or its track is, or it is put into a compound
 * clip or taken out of one. It would only be gone, and the inspector back to the project. So a
 * drag of it ends, and a notice says who did it and what.
 *
 * A change that only deletes carries no word of who made it. Whoever takes away what others have in
 * hand says so with their presence, ahead of the change itself (`PresenceNews`, `took`).
 */
import type * as Y from 'yjs';
import {
  calledIn,
  canEdit,
  findClip,
  isCompound,
  isRefused,
  MAIN,
  takeApart,
  type ID,
  type PresenceNews,
  type Project,
  type ProjectStore,
} from '@tandem/core';
import type { PeerList, RemotePeer } from '../session/presence';
import { toast } from '../ui/core';
import { lossIsTold } from '../ui/strayKeys';
import { timelineName, type SequenceHost } from './sequences';
import { showClips, type Notice } from './told';
import { useUI } from './ui';

export interface TakenHost extends SequenceHost {
  readonly doc: Y.Doc;
  readonly store: SequenceHost['store'] & Pick<ProjectStore, 'hiddenClips'>;
  readonly peers: Pick<PeerList, 'get' | 'subscribe'>;
  /** Who this person is: they can have the project open in another tab as well. */
  readonly self: { readonly id: string };
  /** Tell the others that something they have in hand was taken away by this person. */
  took(ids: ID[]): void;
}

/** How long the name of whoever did it is waited for, when the change arrives ahead of it. */
export const NAME_WAIT_MS = 600;
/** For how long after everything was replaced clips that are gone are gone because of that. */
const SWEEP_MS = 1500;

/** Something in this window that holds clips while a pointer is down, and can let go of them. */
interface Hold {
  ids: () => readonly ID[];
  letGo: () => void;
}
const holds = new Set<Hold>();

/** Have a drag end when what it holds is taken away. Returns what ends that. */
export function lettingGo(hold: Hold): () => void {
  holds.add(hold);
  return () => void holds.delete(hold);
}

/** Whoever is telling right now that they took `id`, by name; null when nobody is. */
export function takenBy(peers: readonly RemotePeer[], id: ID): RemotePeer | null {
  const took = (item: PresenceNews): boolean => item.kind === 'took' && item.ids.includes(id);
  return peers.find((peer) => canEdit(peer.role) && peer.news?.some(took)) ?? null;
}

type Fate =
  | { kind: 'removed' | 'track' | 'file' }
  /** A compound clip that was taken apart into `clips`. */
  | { kind: 'apart'; clips: ID[] }
  | { kind: 'inside' | 'out'; seq: ID };
interface Gone {
  id: ID;
  name: string;
  fate: Fate;
}

/** The clips a compound clip was taken apart into, or null when that is not what became of it. */
function partsOf(was: Project, now: Project, id: ID): ID[] | null {
  if (!isCompound(was.clips[id])) return null;
  // The clips that come out have the same ids whoever takes it apart.
  const apart = takeApart(was, id);
  if (isRefused(apart) || !apart.created.length) return null;
  return apart.created.every((made) => Object.hasOwn(now.clips, made)) ? apart.created : null;
}

/** What became of the clips `ids` of the open timeline of `was`: those of them that it no longer has. */
export function goneFrom(
  was: Project,
  now: Project,
  hidden: (id: ID) => boolean,
  ids: readonly ID[],
): Gone[] {
  return ids.flatMap((id): Gone[] => {
    if (!Object.hasOwn(was.clips, id)) return [];
    const found = findClip(now, id);
    if (found?.seq === was.seq) return [];
    const name = calledIn(was, was.clips[id]);
    if (!found) {
      const parts = partsOf(was, now, id);
      if (parts) return [{ id, name, fate: { kind: 'apart', clips: parts } }];
      const track = hidden(id) || !Object.hasOwn(now.tracks, was.clips[id].trackId);
      return [{ id, name, fate: { kind: track ? 'track' : 'removed' } }];
    }
    return [{ id, name, fate: { kind: found.seq === MAIN ? 'out' : 'inside', seq: found.seq } }];
  });
}

/** What is said of it: `who` did it to `gone`, on the timeline that `was` shows. */
export function goneNotice(host: SequenceHost, who: string, was: Project, gone: readonly Gone[]): Notice {
  const [{ fate }] = gone;
  // Several can have gone in different ways. What is said is what became of most, and first.
  const alike = gone.filter((g) => g.fate.kind === fate.kind);
  // The picture and the sound of one shot go by one name, and are one thing to whoever had it.
  const names = new Set(alike.map((g) => g.name));
  const what = names.size > 1 ? `${alike.length} clips you had selected` : `“${alike[0].name}”`;
  const show = (ids: ID[]) => ({ label: 'Show', run: () => void showClips(host, ids) });
  const there = alike.map((g) => g.id);
  switch (fate.kind) {
    case 'removed':
      return { text: `${who} removed ${what}.` };
    case 'track':
      return { text: `${who} removed the track of ${what}.` };
    case 'file':
      return { text: `${who} removed ${what} from the project.` };
    case 'inside':
      return {
        text: `${who} put ${what} inside “${timelineName(host.store.get(), fate.seq)}”.`,
        action: show(there),
      };
    case 'out':
      return { text: `${who} took ${what} out of “${timelineName(was, was.seq)}”.`, action: show(there) };
    case 'apart':
      return { text: `${who} took ${what} apart.`, action: show(fate.clips) };
  }
}

/**
 * Watch for what others take away from this person, and tell the others of what this person takes
 * away from them. Returns what ends the watch.
 */
export function watchTaken(host: TakenHost): () => void {
  let before: { project: Project; held: ID[] } | null = null;
  const waiting = new Set<() => void>();
  /** News that everything was replaced, and when it was last heard for the first time. */
  const replaced = new Set<ID>();
  let sweptAt = -Infinity;
  const listen = (): void => {
    for (const peer of host.peers.get())
      for (const item of peer.news ?? [])
        if ((item.kind === 'restored' || item.kind === 'replaced') && !replaced.has(item.id)) {
          replaced.add(item.id);
          sweptAt = performance.now();
        }
  };
  /** Whether that was just now: it is told by itself, and not clip by clip. */
  const swept = (): boolean => performance.now() - sweptAt < SWEEP_MS;

  const say = (was: Project, gone: Gone[]): void => {
    const stop = (): void => {
      clearTimeout(timer);
      off();
      waiting.delete(stop);
    };
    const look = (last: boolean): void => {
      const by = takenBy(host.peers.get(), gone[0].id);
      if (!swept() && !by && !last) return;
      stop();
      if (swept()) return;
      const own = by?.user.id === host.self.id;
      const { text, action } = goneNotice(host, own ? 'You' : (by?.user.name ?? 'Somebody'), was, gone);
      toast(own ? text.replace(/\.$/, ' in another tab.') : text, 'info', action);
    };
    const timer = setTimeout(() => look(true), NAME_WAIT_MS);
    const off = host.peers.subscribe(() => look(false));
    waiting.add(stop);
    look(false);
  };

  const onBefore = (tr: Y.Transaction): void => {
    const project = host.store.get();
    if (tr.local) {
      // What the others have in hand, on whichever timeline it lies.
      const held = host.peers.get().flatMap((p) => [...p.selection, ...(p.dragging ?? []).map((d) => d.id)]);
      before = { project, held };
      return;
    }
    const ui = useUI.getState();
    before = { project, held: [...ui.selection, ...[...holds].flatMap((hold) => hold.ids())] };
  };

  const onAfter = (tr: Y.Transaction): void => {
    if (!before) return;
    const { project: was, held } = before;
    before = null;
    const now = host.store.get();
    if (now === was) return;
    if (tr.local) {
      const taken = Array.from(new Set(held)).filter((id) => {
        const place = findClip(was, id);
        return place !== null && findClip(now, id)?.seq !== place.seq;
      });
      const files = Object.keys(was.assets).filter((id) => !Object.hasOwn(now.assets, id));
      if (host.peers.get().length && taken.length + files.length) host.took([...taken, ...files]);
      return;
    }
    // Where the whole timeline that was open has gone, that is what is said (`followSequences`).
    const away = was.seq !== MAIN && !Object.hasOwn(now.sequences, was.seq);
    const trackless = (id: ID): boolean => host.store.hiddenClips().some((c) => c.id === id);
    const gone = away ? [] : goneFrom(was, now, trackless, Array.from(new Set(held)));
    const ids = new Set(gone.map((g) => g.id));
    for (const hold of holds) if (hold.ids().some((id) => ids.has(id))) hold.letGo();

    const { sourceAsset, poolSelection } = useUI.getState();
    if (!gone.length)
      for (const id of new Set([...(sourceAsset ? [sourceAsset] : []), ...poolSelection]))
        if (Object.hasOwn(was.assets, id) && !Object.hasOwn(now.assets, id))
          gone.push({ id, name: was.assets[id].name, fate: { kind: 'file' } });
    // Whoever was typing into the title is told where they typed, with what their keys do now.
    if (gone.length && !(gone.length === 1 && lossIsTold(document.activeElement))) say(was, gone);
  };

  listen();
  const deaf = host.peers.subscribe(listen);
  host.doc.on('beforeTransaction', onBefore);
  host.doc.on('afterTransaction', onAfter);
  return () => {
    host.doc.off('beforeTransaction', onBefore);
    host.doc.off('afterTransaction', onAfter);
    deaf();
    for (const stop of waiting) stop();
  };
}
