/** What each level of access is called where people are invited and where they are listed. */
import type { Role } from '@tandem/core';

/** The access a link can give. */
export type LinkRole = Exclude<Role, 'owner'>;

/** `copied` goes on from "Whoever has it", when such a link has been copied. */
export const ROLE_COPY: Record<LinkRole, { label: string; text: string; copied: string }> = {
  editor: { label: 'Can edit', text: 'They can change everything.', copied: 'can edit' },
  commenter: {
    label: 'Can comment',
    text: 'They can watch and write comments. They cannot change the edit.',
    copied: 'can comment',
  },
  viewer: {
    label: 'Can view',
    text: 'They can only watch, and see every change as it is made.',
    copied: 'can only watch',
  },
};

/** What is said of a link once it is copied. */
export const linkCopied = (role: LinkRole, project?: string): string =>
  `Link${project === undefined ? '' : ` to “${project}”`} copied. Whoever has it ${ROLE_COPY[role].copied}.`;

/** What a person may do here, in the words the invitation used. */
export const roleLabel = (role: Role): string => (role === 'owner' ? 'Owner' : ROLE_COPY[role].label);
