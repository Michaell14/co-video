/**
 * What a session has of its project on this device: the databases of its two documents, and the
 * line to the other tabs that have the project open and share them.
 */
import type { DocKind } from '@tandem/core';
import type * as Y from 'yjs';
import { DocStorage, type Kept } from './docStorage';
import { idbName } from './projects';
import { Tabs, type TabNews } from './tabs';

/** Whether what was done is on this device, for the person to see: see `Kept`. */
export interface KeptState {
  kept: Kept;
  /** With `failed`: it is because the device is full. */
  noRoom: boolean;
}

export class DeviceCopy {
  /** Something about `state` or `isRead` has changed. */
  onChange: () => void = () => {};
  /** Another tab has said something of the project's media. */
  onMediaNews: (news: TabNews, from: number) => void = () => {};
  readonly tabs: Tabs;
  private readonly storages: Record<DocKind, DocStorage>;

  constructor(
    readonly projectId: string,
    private readonly docs: Record<DocKind, Y.Doc>,
  ) {
    // Listening comes before reading, so that nothing another tab stores falls in between.
    this.tabs = new Tabs(projectId, docs.project.clientID);
    this.storages = { project: this.open('project'), review: this.open('review') };
    this.tabs.onNews = (news, from) => {
      if (news.what === 'stored') this.storages[news.kind].readNew();
      else if (news.what === 'changed') this.storages[news.kind].readNew(true);
      else this.onMediaNews(news, from);
    };
  }

  private open(kind: DocKind): DocStorage {
    const storage = new DocStorage(idbName(this.projectId, kind), this.docs[kind]);
    storage.onStored = () => this.tabs.say({ what: 'stored', kind });
    storage.subscribe(() => this.onChange());
    return storage;
  }

  get state(): KeptState {
    const all = Object.values(this.storages);
    const failed = all.filter((storage) => storage.kept === 'failed');
    return {
      kept: failed.length ? 'failed' : all.some((s) => s.kept === 'saving') ? 'saving' : 'saved',
      noRoom: failed.some((storage) => storage.isFull),
    };
  }

  /** Everything that was stored of the project is in its documents. */
  get isRead(): boolean {
    return Object.values(this.storages).every((storage) => storage.isRead);
  }

  /** Wait until it is, but not for ever. Returns whether it is. */
  async whenRead(): Promise<boolean> {
    const read = await Promise.all(Object.values(this.storages).map((storage) => storage.whenRead()));
    return read.every(Boolean);
  }

  /** Whether the documents take what other tabs store: see `DocStorage.follow`. */
  follow(on: boolean): void {
    for (const storage of Object.values(this.storages)) storage.follow(on);
  }

  /** Whether a change of a document came out of its database, from there or from another tab. */
  isFrom(origin: unknown): boolean {
    return Object.values(this.storages).some((storage) => storage === origin);
  }

  /** Wait for the last changes of the documents to be stored: see `DocStorage.finish`. */
  async finish(): Promise<boolean> {
    const stored = await Promise.all(Object.values(this.storages).map((storage) => storage.finish()));
    return stored.every(Boolean);
  }

  /** Write no more. Resolves when what is under way has ended. */
  async rest(): Promise<void> {
    await Promise.all(Object.values(this.storages).map((storage) => storage.close()));
  }

  /** Say goodbye to the other tabs. */
  leave(): void {
    this.tabs.close();
  }

  /** Delete what is stored of a document. Nothing is written to it any more. */
  async clear(kind: DocKind): Promise<void> {
    await this.storages[kind].close();
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(this.storages[kind].name);
      request.onsuccess = request.onerror = () => resolve();
    });
  }
}
