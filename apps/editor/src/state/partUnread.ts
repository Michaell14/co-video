/** What is said of files a part of which cannot be read, and what can be done about them. */
import type { Asset } from '@tandem/core';
import type { Session } from '../session/session';
import { toast } from '../ui/core';
import { cmd } from './commands';

/**
 * Say `text` about `files`, for as long as it is so of any of them. There is one file to choose in the
 * place of one; of several each has it in its own menu.
 */
export function sayPartUnread(s: Session, text: string, files: readonly Pick<Asset, 'id'>[]): void {
  const again = {
    label: 'Try again',
    run: () => files.forEach(({ id }) => s.retryTransfer(id)),
  };
  const isOver = (): boolean =>
    files.every(({ id }) => !s.store.root().assets[id] || !s.media.get(id).partUnread);
  const watch = (end: () => void): (() => void) => {
    const look = (): void => {
      if (isOver()) end();
    };
    const offs = [s.store.subscribe(look), s.media.subscribe(look)];
    return () => offs.forEach((off) => off());
  };
  const [file, ...more] = files;
  toast(
    text,
    'error',
    more.length ? again : { label: 'Replace file', run: () => void cmd.replaceMedia(file.id), or: again },
    undefined,
    undefined,
    watch,
  );
}
