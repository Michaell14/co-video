/**
 * What the tabs that have the same project open tell each other. They share its databases and its
 * media files, and the browser says nothing to one of them when another writes there. So each says
 * what it has stored, and the others look.
 *
 * A project that is on a server is kept in step there, its files too, and its tabs go by that.
 */
import type { DocKind } from '@tandem/core';
import { holdTab, onceTabGone } from './moves';

export type TabNews =
  /** A tab that has the project open has stored something in a document. */
  | { what: 'stored'; kind: DocKind }
  /** Something that has not got the project open has: the home screen, or a project on its way here. */
  | { what: 'changed'; kind: DocKind }
  /** A media file is on the device now, or another one than before, or a proxy of it. */
  | { what: 'media'; assetId: string }
  /**
   * An imported file that is still being written there, or that `failed` to be. It can be used from
   * memory for as long as the tab that has it is open.
   */
  | { what: 'lent'; assetId: string; file: File; failed?: boolean }
  /** A tab has opened the project, and whoever has something to say of what is only in memory does. */
  | { what: 'hello' }
  /** A tab has it open, and the changes of this client are its own. */
  | { what: 'here' }
  /** A tab has left the project, or is gone without a word. */
  | { what: 'bye' };

interface Letter {
  /** The client the tab writes the documents as; 0 for one that has not got the project open. */
  from: number;
  news: TabNews;
}

const channelOf = (projectId: string): string => `tandem.project.${projectId}`;

/** One tab's end of the line. In a browser that has no such thing nothing is said, and nothing heard. */
export class Tabs {
  /** What another tab says, and which client of the documents it is. */
  onNews: (news: TabNews, from: number) => void = () => {};
  /** The other tabs that have the project open, by the client they write the documents as. */
  readonly others = new Set<number>();
  private line: BroadcastChannel | null = null;
  private letGo = (): void => {};
  private readonly closing = new AbortController();
  private readonly goodbye = (): void => this.say({ what: 'bye' });
  private readonly hello = (e: PageTransitionEvent): void => {
    if (e.persisted) this.say({ what: 'hello' });
  };

  constructor(
    projectId: string,
    private readonly me: number,
  ) {
    if (typeof BroadcastChannel === 'undefined') return;
    this.line = new BroadcastChannel(channelOf(projectId));
    this.line.onmessage = (e: MessageEvent<Letter>) => {
      const { from, news } = e.data;
      if (news.what === 'hello') this.say({ what: 'here' });
      if (news.what === 'bye') this.others.delete(from);
      else if (from) this.meet(from);
      this.onNews(news, from);
    };
    // Before the first word to the others, who look for it when they hear one.
    this.letGo = holdTab(me);
    this.say({ what: 'hello' });
    // A page that is left says so, and one that the browser brings back as it was is there again.
    window.addEventListener('pagehide', this.goodbye);
    window.addEventListener('pageshow', this.hello);
  }

  /** Note a tab that has said something. When it crashes nobody says goodbye for it but this. */
  private meet(from: number): void {
    if (this.others.has(from)) return;
    this.others.add(from);
    const gone = (): void => {
      if (this.others.delete(from)) this.onNews({ what: 'bye' }, from);
    };
    onceTabGone(from, gone, this.closing.signal);
  }

  say(news: TabNews): void {
    try {
      this.line?.postMessage({ from: this.me, news } satisfies Letter);
    } catch (err) {
      // Whatever this tab was doing goes on. The others hear of it when it is on the device.
      console.warn('[tabs] nothing could be said to the other tabs', err);
    }
  }

  close(): void {
    if (!this.line) return;
    this.goodbye();
    window.removeEventListener('pagehide', this.goodbye);
    window.removeEventListener('pageshow', this.hello);
    this.line.close();
    this.line = null;
    this.closing.abort();
    this.letGo();
  }
}

/** Tell the tabs that have a project open that its stored document was changed without them. */
export function tellTabs(projectId: string, kind: DocKind): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const line = new BroadcastChannel(channelOf(projectId));
  line.postMessage({ from: 0, news: { what: 'changed', kind } } satisfies Letter);
  line.close();
}
