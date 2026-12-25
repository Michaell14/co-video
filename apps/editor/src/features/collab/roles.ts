/** What each level of access is called where people are invited and where they are listed. */
import type { Role } from '@tandem/core';

/** The access a link can give. */
export type LinkRole = Exclude<Role, 'owner'>;

export const ROLE_COPY: Record<LinkRole, { label: string; text: string }> = {
  editor: { label: 'Can edit', text: 'Full access to the timeline, media and settings.' },
  commenter: {
    label: 'Can comment',
    text: 'Can watch, scrub and leave time-coded comments. Cannot change the edit.',
  },
  viewer: { label: 'Can view', text: 'Read-only. Sees edits live, cannot change or comment.' },
};

/** What a person may do here, in the words the invitation used. */
export const roleLabel = (role: Role): string => (role === 'owner' ? 'Owner' : ROLE_COPY[role].label);
