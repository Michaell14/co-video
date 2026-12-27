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
  /**
   * When they came, in milliseconds by their own clock: whoever was here first keeps their colour
   * (`colorAmong`). Absent from a client that does not say, and never changes its colour either.
   */
  since?: number;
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

/** Ten that can be told apart beside each other (`isAlike`). */
export const USER_COLORS = [
  '#ff5d5d',
  '#ff9f43',
  '#ffd43b',
  '#51cf66',
  '#22d3ee',
  '#4dabf7',
  '#9775fa',
  '#f783ac',
  '#c08552',
  '#e64ce6',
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

const colorIndex = (id: string): number => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % USER_COLORS.length;
};

export const colorForId = (id: string): string => USER_COLORS[colorIndex(id)];

/** Where a hex colour lies in Oklab, a space in which what looks alike lies close together. */
function oklab(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0514 * b);
  const m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b);
  const s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b);
  return [
    0.2105 * l + 0.7936 * m - 0.0041 * s,
    1.978 * l - 2.4286 * m + 0.4506 * s,
    0.0259 * l + 0.7828 * m - 0.8087 * s,
  ];
}

/** Whether two people in these colours would be taken for one. */
export function isAlike(a: string, b: string): boolean {
  const [p, q] = [oklab(a), oklab(b)];
  return Math.hypot(...p.map((v, i) => v - q[i])) < 0.08;
}

/** What somebody in the project says of themselves that decides about colours. */
export interface ColorClaim extends Pick<PresenceUser, 'id' | 'color'> {
  since: number;
}

/**
 * The colour `own` is to have among the `others` in the project. Everybody asks this for themselves and
 * says what comes of it, and is drawn by all in the colour they say: so all see the same, and nobody
 * has to ask anybody. Whoever came first keeps theirs. Who comes to somebody with a colour like
 * their own takes one that is free, and two who came at once do so by their ids. With more people than
 * colours the last ones share. A person has one colour in all their tabs, that of the first.
 */
export function colorAmong(own: ColorClaim, others: readonly ColorClaim[]): string {
  const first = (a: ColorClaim, b: ColorClaim): boolean =>
    a.since < b.since || (a.since === b.since && a.id < b.id);
  const mine = others.filter((o) => o.id === own.id && o.since < own.since);
  if (mine.length) return mine.reduce((a, b) => (b.since < a.since ? b : a)).color;
  const rest = others.filter((o) => o.id !== own.id);
  if (!rest.some((o) => first(o, own) && isAlike(o.color, own.color))) return own.color;
  // Not the same one for all who are looking for another at the same moment.
  const from = colorIndex(own.id);
  const colors = [...USER_COLORS.slice(from), ...USER_COLORS.slice(0, from)];
  return colors.find((color) => !rest.some((o) => isAlike(o.color, color))) ?? own.color;
}

/** Up to two letters to stand for a person. Whatever is not a name at all stands as `?`. */
export function initials(name: unknown): string {
  if (typeof name !== 'string') return '?';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  // By whole characters: an emoji is two units, and half of one is drawn as a box.
  const [first, second = ''] = parts[0];
  if (parts.length === 1) return (first + second).toUpperCase();
  const [last] = parts[parts.length - 1];
  return (first + last).toUpperCase();
}
