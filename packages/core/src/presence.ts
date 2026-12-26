/** Presence ("awareness") state every connected client shares with the room. */
import type { ID } from './types';

export interface PresenceUser {
  id: string;
  name: string;
  color: string;
}

export interface PresenceCursor {
  area: 'timeline' | 'viewer';
  /** Timeline: frame. Viewer: 0…1 across the picture. */
  x: number;
  /** Timeline: track id. Viewer: 0…1 down the picture. */
  y: number | string;
}

/**
 * Something this user just did to the project that everybody in it is told of, once: `id` tells one
 * piece of news from another. It is said for some seconds and then taken back.
 *
 *  - `restored`: the version `name` took the place of the project.
 *  - `replaced`: the project file `name` did.
 *  - `moved`: `ids` are clips that had landed on others and were moved to tracks that are free there.
 *  - `took`: `ids` are clips and media that others had in hand and that this user took away: removed,
 *    or put on another timeline. It is said ahead of the change, for the name of who did it.
 */
export type PresenceNews = { id: ID } & (
  { kind: 'restored' | 'replaced'; name: string } | { kind: 'moved' | 'took'; ids: ID[] }
);

export interface PresenceState {
  user: PresenceUser;
  role: Role;
  playhead: number;
  playing: boolean;
  selection: ID[];
  cursor: PresenceCursor | null;
  /** Clips this user is currently dragging / trimming, with their previewed positions. */
  dragging: { id: ID; start: number; duration: number; trackId: ID }[] | null;
  /** Workspace the user is in, e.g. edit / color. */
  page: string;
  /**
   * The compound clip this user has open, by the id of its sequence. Absent on the main timeline,
   * and from a client that knows no compound clips, which is on the main timeline too. `playhead`,
   * a timeline `cursor` and `dragging` count in the frames of this timeline.
   */
  seq?: ID;
  /** Absent when there is none, and from a client that tells none. */
  news?: PresenceNews[];
  /**
   * The media this user is sending to the server, and how far each file has got, 0…1. Absent when
   * nothing is on its way, and from a client that does not say.
   */
  uploads?: Record<ID, number>;
}

export type Role = 'owner' | 'editor' | 'commenter' | 'viewer';

export const canEdit = (r: Role): boolean => r === 'owner' || r === 'editor';
export const canComment = (r: Role): boolean => r !== 'viewer';

export const USER_COLORS = [
  '#ff5d5d',
  '#ff9f43',
  '#ffd43b',
  '#51cf66',
  '#22d3ee',
  '#4dabf7',
  '#9775fa',
  '#f783ac',
  '#20c997',
  '#fd7e14',
];

const ADJECTIVES = [
  'Swift',
  'Bright',
  'Bold',
  'Calm',
  'Clever',
  'Lucky',
  'Mellow',
  'Nimble',
  'Quiet',
  'Vivid',
  'Witty',
  'Golden',
];
const ANIMALS = [
  'Falcon',
  'Otter',
  'Lynx',
  'Heron',
  'Panda',
  'Fox',
  'Koala',
  'Orca',
  'Finch',
  'Gecko',
  'Ibex',
  'Wren',
];

export function randomUserName(): string {
  const a = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const b = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
  return `${a} ${b}`;
}

/** Whether a name is one that `randomUserName` makes up, and so not one a person has chosen. */
export const isRandomUserName = (name: string): boolean =>
  ADJECTIVES.some((a) => ANIMALS.some((b) => name === `${a} ${b}`));

export function colorForId(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return USER_COLORS[h % USER_COLORS.length];
}

/** Up to two letters to stand for a person. Whatever is not a name at all stands as `?`. */
export function initials(name: unknown): string {
  if (typeof name !== 'string') return '?';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
