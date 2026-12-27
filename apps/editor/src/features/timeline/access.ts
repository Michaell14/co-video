/** What is offered to someone depends on whether they may change the project. */
import { useSyncExternalStore } from 'react';
import { useSession, useSessionMeta } from '../../session/hooks';
import { whyNoEdit } from '../../state/why';
import type { MenuEntry, MenuItemEntry } from '../../ui/core';

/**
 * Whether the person may change the project. Their access can change while the project is open,
 * and whatever reads it here is drawn again when it does.
 */
export function useCanEdit(): boolean {
  const session = useSession();
  return useSyncExternalStore(session.subscribe, () => session.canEdit);
}

/** Why the person may change nothing in the project, or null where they may; see `useCanEdit`. */
export const useWhyNoEdit = (): string | null => whyNoEdit(useSessionMeta());

/**
 * Marks the menu entries that change the project. Someone who may not edit still finds them in
 * the menu, to read what there is, and cannot choose them: they say `why`, which is null for
 * everybody else.
 */
export const editEntry =
  (why: string | null) =>
  (entry: MenuItemEntry | false | null | undefined): MenuEntry =>
    entry && why ? { ...entry, off: why } : entry;
