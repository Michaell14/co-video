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
  findClip,
  isCompound,
  isRefused,
  MAIN,
  takeApart,
  type ID,
  type Project,
  type ProjectStore,
} from '@tandem/core';
import { takenBy } from '../session/news';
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

/** What goes within this long of what went before it is told of with it, in one notice… */
export const TOGETHER_MS = 250;
/** …and nothing waits longer than this for more to go. */
export const TOGETHER_MOST_MS = 1000;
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
/** Something that is gone and has not been told of yet: from which project, and by whom. */
interface Loss extends Gone {
  was: Project;
  by: RemotePeer | null;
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
  // Several can have gone in different ways. What is said is what became of most, or of the first.
  const count = (kind: Fate['kind']): number => gone.filter((g) => g.fate.kind === kind).length;
  const { fate } = gone.reduce((a, b) => (count(b.fate.kind) > count(a.fate.kind) ? b : a));
  const alike = gone.filter((g) => g.fate.kind === fate.kind);
  // The picture and the sound of one shot go by one name, and are one thing to whoever had it.
  const names = new Set(alike.map((g) => g.name));
  const one = names.size === 1;
  const what = one ? `“${alike[0].name}”` : `${alike.length} clips you had selected`;
  const show = (ids: ID[]) => ({ label: 'Show', run: () => void showClips(host, ids) });
  const there = alike.map((g) => g.id);
  switch (fate.kind) {
    case 'removed':
      return { text: `${who} removed ${what}.` };
    case 'track':
      return { text: `${who} removed the track of ${what}.` };
    case 'file':
      return { text: `${who} removed ${one ? what : `${alike.length} files`} from the project.` };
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

  /** What is still to be told of, and when the first and the last of it went. */
  let losses: Loss[] = [];
  let firstAt = 0;
  let lastAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  /** Tell of what has gone once nothing more goes with it, and it is known who did it. */
  const look = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (swept()) losses = [];
    if (!losses.length) return;
    const peers = host.peers.get();
    for (const loss of losses) loss.by ??= takenBy(peers, loss.id);
    const settled = Math.min(lastAt + TOGETHER_MS, firstAt + TOGETHER_MOST_MS);
    const due = losses.some((loss) => !loss.by) ? Math.max(settled, firstAt + NAME_WAIT_MS) : settled;
    const now = performance.now();
    if (now < due) {
      timer = setTimeout(look, due - now);
      return;
    }
    const project = host.store.get();
    // Whoever took it may have given it back by now.
    const gone = losses.filter(({ id, was, fate }) =>
      fate.kind === 'file' ? !Object.hasOwn(project.assets, id) : findClip(project, id)?.seq !== was.seq,
    );
    losses = [];
    for (const who of new Set(gone.map(({ by }) => by?.user.id))) {
      const theirs = gone.filter(({ by }) => by?.user.id === who);
      const own = who === host.self.id;
      const name = own ? 'You' : (theirs[0].by?.user.name ?? 'Somebody');
      const { text, action } = goneNotice(host, name, theirs[0].was, theirs);
      toast(own ? text.replace(/\.$/, ' in another tab.') : text, 'info', action);
    }
  };
  const note = (was: Project, gone: readonly Gone[]): void => {
    lastAt = performance.now();
    if (!losses.length) firstAt = lastAt;
    const peers = host.peers.get();
    // The name is asked for now: news is said for some seconds, and only so much of it.
    losses.push(...gone.map((g) => ({ ...g, was, by: takenBy(peers, g.id) })));
    look();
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
      // And what they may have open: a file, or the inside of a compound clip.
      const gone = (of: object, left: object): ID[] =>
        of === left ? [] : Object.keys(of).filter((id) => !Object.hasOwn(left, id));
      taken.push(...gone(was.assets, now.assets), ...gone(was.sequences, now.sequences));
      if (host.peers.get().length && taken.length) host.took(taken);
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
    if (gone.length && !(gone.length === 1 && lossIsTold(document.activeElement))) note(was, gone);
  };

  listen();
  const deaf = host.peers.subscribe(() => {
    listen();
    look();
  });
  host.doc.on('beforeTransaction', onBefore);
  host.doc.on('afterTransaction', onAfter);
  return () => {
    host.doc.off('beforeTransaction', onBefore);
    host.doc.off('afterTransaction', onAfter);
    deaf();
    if (timer) clearTimeout(timer);
  };
}
