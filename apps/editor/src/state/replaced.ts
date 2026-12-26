/**
 * The whole project was replaced by somebody else, and nobody has said so here. Whoever restores a
 * version or puts a project file in the project's place tells everybody (`News`), but somebody who
 * was not connected comes back after it was said, and taking the replacement back with an undo says
 * nothing. They would find another project in front of them, and what they made offline gone with
 * the clips it was made on. So they are told, and can save what they had.
 */
import type * as Y from 'yjs';
import type { ID, Project, ProjectStore } from '@tandem/core';
import type { PeerList } from '../session/presence';
import type { Live } from '../session/live';
import { toast } from '../ui/core';
import { useUI } from './ui';

export interface ReplacedHost {
  readonly doc: Y.Doc;
  readonly store: Pick<ProjectStore, 'root'>;
  readonly peers: Pick<PeerList, 'get' | 'subscribe'>;
  readonly self: { readonly id: string };
  /** Whether a change comes from another tab of this person, by way of this device. */
  isFromTab(origin: unknown): boolean;
  /** Whether the server has everything this person made. */
  readonly settled: Pick<Live<boolean>, 'get' | 'subscribe'>;
  /** `synced` is false from the loss of the connection until what was missed meanwhile is here. */
  getMeta(): { readonly synced: boolean };
}

/** How long whoever did it is given to say so themselves, and to be seen here. */
export const WORD_MS = 1200;

/**
 * Whether `tr` put another project in the place of the one there was. Only `ProjectStore.replaceAll`,
 * and taking it back, writes every setting and every track anew in one go.
 */
export function replacesAll(tr: Y.Transaction, doc: Y.Doc): boolean {
  return ['settings', 'tracks'].every((name) => {
    const map = doc.getMap(name);
    const written = [...tr.changed].find(([type]) => (type as unknown) === map)?.[1];
    return !!written && [...map.keys()].every((key) => written.has(key));
  });
}

/** The client most of the settings were written by: whoever replaced the project wrote them all. */
function writerOf(doc: Y.Doc): number | null {
  const wrote = new Map<number, number>();
  for (const { id } of doc.getMap('settings')._map.values())
    wrote.set(id.client, (wrote.get(id.client) ?? 0) + 1);
  return [...wrote].sort(([, a], [, b]) => b - a)[0]?.[0] ?? null;
}

/** Resolves as soon as somebody touches this window: until then nobody may be here to read a word. */
function touched(): Promise<void> {
  return new Promise((resolve) => {
    const types = ['pointermove', 'pointerdown', 'keydown'];
    const done = (): void => {
      for (const type of types) window.removeEventListener(type, done, true);
      resolve();
    };
    for (const type of types) window.addEventListener(type, done, true);
  });
}

/** Watch for the project being replaced by somebody else. Returns what ends the watch. */
export function watchReplaced(host: ReplacedHost): () => void {
  let was: Project | null = null;
  /** Something may have been made here that the server does not have. */
  let unsent = !host.settled.get();
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** News of a replacement that has been heard, and when the last of it was. */
  const heard = new Set<ID>();
  let saidAt = -Infinity;
  const listen = (): void => {
    for (const peer of host.peers.get())
      for (const { id, kind } of peer.news ?? [])
        if ((kind === 'restored' || kind === 'replaced') && !heard.has(id)) {
          heard.add(id);
          saidAt = performance.now();
        }
  };

  const ownDoing = 'You replaced the whole project in another tab.';
  const say = (had: Project, writer: number | null, away: boolean, lost: boolean): void => {
    const told = performance.now() - saidAt < 2 * WORD_MS;
    if (told && !lost) return;
    const by = host.peers.get().find(({ clientId }) => clientId === writer)?.user;
    const meanwhile = away ? ' while you were not connected' : '';
    const what = !by
      ? `The whole project was replaced${meanwhile}.`
      : by.id === host.self.id
        ? ownDoing
        : `${by.name} replaced the whole project${meanwhile}.`;
    if (!lost) {
      const run = (): void => useUI.getState().set({ dialog: 'versions' });
      return toast(what, 'info', { label: 'Versions', run });
    }
    const missing = 'Changes you made offline may be missing.';
    const run = (): void =>
      void import('./commands').then(({ cmd }) => cmd.saveProjectFile(had, `${had.settings.name} (my copy)`));
    toast(told ? missing : `${what} ${missing}`, 'info', { label: 'Save my copy', run }, touched());
  };

  const onBefore = (tr: Y.Transaction): void => {
    // A project that arrives for the first time takes the place of nothing.
    was = tr.local || !host.doc.getMap('settings').size ? null : host.store.root();
  };
  const onAfter = (tr: Y.Transaction): void => {
    const had = was;
    was = null;
    if (tr.local && tr.changed.size) unsent = true;
    if (!had || !replacesAll(tr, host.doc)) return;
    // A project that is not shared has no versions, and nobody else who could have done it.
    if (host.isFromTab(tr.origin)) {
      toast(ownDoing);
      return;
    }
    const away = !host.getMeta().synced;
    const lost = away && unsent;
    const writer = writerOf(host.doc);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => say(had, writer, away, lost), WORD_MS);
  };

  listen();
  const stops = [
    host.peers.subscribe(listen),
    host.settled.subscribe(() => {
      if (host.settled.get()) unsent = false;
    }),
  ];
  host.doc.on('beforeTransaction', onBefore);
  host.doc.on('afterTransaction', onAfter);
  return () => {
    host.doc.off('beforeTransaction', onBefore);
    host.doc.off('afterTransaction', onAfter);
    for (const stop of stops) stop();
    if (timer) clearTimeout(timer);
  };
}
