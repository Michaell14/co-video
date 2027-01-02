/**
 * What a project's server is called in a sentence. People who share from their own computer know of
 * no server: for them a project is on a computer, theirs or somebody else's. Only an editor that
 * belongs to a server speaks of one. Every sentence a person can see gets the name from here.
 */
import { NO_ROOM_ON_DISK } from '@tandem/core';
import { ApiError, homeServer } from './api';
import type { Whereabouts } from './place';

export interface ServerName {
  /** Where it is named for the first time: "the collaboration server". */
  full: string;
  /** Where it is clear which one is meant: "the server". A computer is called the same again. */
  short: string;
  /** There is none yet: the project is on this device only, and this is where it would be shared from. */
  none?: boolean;
}

/** `null` stands for the server a project of this browser would be shared from. */
export function nameServer(where: Whereabouts | null): ServerName {
  const whose = where?.whose ?? (homeServer() ? 'home' : 'mine');
  if (whose === 'home') return { full: 'the collaboration server', short: 'the server' };
  const name =
    whose === 'mine' ? 'your computer' : where?.by ? `${where.by}’s computer` : 'the host’s computer';
  return { full: name, short: name, ...(!where && { none: true }) };
}

/** Where a file of the project can be: "this device or the server", or this device alone. */
export const placesOfFiles = ({ short, none }: ServerName): string =>
  none ? 'this device' : `this device or ${short}`;

/** A name as the first word of a sentence. */
export const atStart = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

/** Said of a server that gives no answer, whoever's it is. */
export const cannotReach = ({ full }: ServerName): string => `${atStart(full)} cannot be reached right now.`;

/** Said of a server whose disk is full. */
export const noRoomOn = ({ short }: ServerName): string => `There is no room left on ${short}.`;

/** What a server says of itself as a sentence: it says it as it stands in its log. */
const sentence = (words: string): string => atStart(words) + (/[.!?]$/.test(words) ? '' : '.');

/**
 * Why a request to the server came to nothing, as a sentence. The server's own words are passed on.
 * What a browser says of a request that got no answer ("Failed to fetch") tells nobody anything, and
 * neither does the number of an answer that has no words.
 */
export function whyFailed(err: unknown, server: ServerName, otherwise: string): string {
  if (err instanceof TypeError || (err instanceof DOMException && err.name === 'TimeoutError'))
    return cannotReach(server);
  if (err instanceof Error && err.message === NO_ROOM_ON_DISK) return noRoomOn(server);
  if (err instanceof ApiError) {
    const { status, answered, message } = err;
    if (status === 429)
      return `${atStart(server.short)} has too much to do at once. Wait a minute, then try again.`;
    return answered
      ? sentence(message)
      : `${atStart(server.short)} could not do this just now. Try again in a moment.`;
  }
  return err instanceof Error ? err.message : otherwise;
}
