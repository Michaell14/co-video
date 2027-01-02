/** Telling a person that the access they have does not allow what they just tried. */
import { canEdit, type Role } from '@tandem/core';
import { toast } from '../ui/core';

/** What the access of each role is called in a sentence. */
export const ACCESS_NAME: Record<Role, string> = {
  owner: 'owner',
  editor: 'edit',
  commenter: 'comment-only',
  viewer: 'view-only',
};

/**
 * The same as a badge in the head of a panel. A project that a newer version has changed can only be
 * looked at in this one, whatever access a person has.
 */
const ACCESS_BADGE: Record<Role, string> = {
  owner: 'View only',
  editor: 'View only',
  commenter: 'Comment only',
  viewer: 'View only',
};
export const accessBadge = (who: Editing): string => ACCESS_BADGE[who.newer ? 'viewer' : who.role];

/** The sentence that says which access a person has: a commenter is not told they can only view. */
export const accessNotice = (role: Role): string => `You have ${ACCESS_NAME[role]} access to this project.`;

/**
 * What is said of a project that a newer version of Tandem has changed (`ProjectStore.newer`).
 * This version shows what it reads of it and writes nothing to it, whoever is asking.
 */
export const NEWER_NOTICE = 'This project was changed by a newer version of Tandem. Reload to edit it.';

/** Who is asking for an edit, as the session knows them: `Session.getMeta()` is one. */
export interface Editing {
  role: Role;
  /** The project is of a layout this version does not write. */
  newer?: boolean;
  /** Who this is, where it is known. */
  user?: { name: string };
}

/** Whether an edit asked for by `who` is made: see `Session.canEdit`, which goes by the same. */
export const mayEdit = (who: Editing): boolean => canEdit(who.role) && !who.newer;

/**
 * Why an edit asked for by `who` did nothing. Someone whose access allows edits is kept from them
 * only by the project being a newer one; anyone else is told of their access, which a reload
 * would not change.
 */
export const refusalNotice = (who: Editing): string =>
  who.newer && canEdit(who.role) ? NEWER_NOTICE : accessNotice(who.role);

/** Say why an edit did nothing. */
export function refuseEdit(who: Editing, kind: 'info' | 'error' = 'info'): void {
  toast(refusalNotice(who), kind);
}
