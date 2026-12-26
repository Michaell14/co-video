/**
 * Why a shared project is not reaching the server, in words for the person at the editor.
 *
 * The server says it in two places. A connection it ends over what was sent to it (close code
 * 1009) gets the reason as an `error` first; a connection it will not open at all is refused
 * without a word a browser could read, and `GET /api/projects/:id` says what stands in the way.
 */
import {
  NO_DOC_MEMORY,
  docFullMessage,
  type DocAvailability,
  type DocKind,
  type ProjectInfo,
} from '@tandem/core';
import { atStart, type ServerName } from './serverName';

/** What does not get there, for each document. */
const MADE: Record<DocKind, string> = {
  project: 'Changes made here',
  review: 'Comments made here',
};

const FULL: Record<DocKind, string> = {
  project: 'This project has reached the size',
  review: 'The comments of this project have reached the size',
};

const DOCUMENT: Record<DocKind, string> = {
  project: 'this project',
  review: 'the comments of this project',
};

const ONE_MESSAGE: Record<DocKind, string> = {
  project: 'A change made here is',
  review: 'A comment made here is',
};

/** The limit whoever runs the server would raise, by document. */
const LIMIT_SETTING: Record<DocKind, string> = {
  project: 'MAX_PROJECT_DOC_BYTES',
  review: 'MAX_REVIEW_DOC_BYTES',
};

/**
 * The notice for a connection the server ended over what this client sent. `said` is the reason
 * it gave in its own words, or `null`: a message over the size it reads is cut off without one.
 * `isKept` says whether this device keeps what is made here.
 */
export function turnedAwayNotice(
  kind: DocKind,
  said: string | null,
  { short: server }: ServerName,
  isKept = true,
): string {
  let what: string;
  if (said === null) what = `${ONE_MESSAGE[kind]} larger than ${server} takes in one piece.`;
  else if (said === docFullMessage(kind)) what = `${FULL[kind]} ${server} allows.`;
  else if (said === NO_DOC_MEMORY)
    what = `${atStart(server)} has no memory to spare for ${DOCUMENT[kind]} right now.`;
  else what = `${atStart(server)} did not take what was sent to it: ${said}.`;
  return `${what} ${MADE[kind]} are ${isKept ? 'kept on this device but are ' : ''}not being saved to ${server}.`;
}

/**
 * The notice for a document the server holds more of than it loads. Somebody's computer has nobody
 * who runs a server on it, only the person who shares from it.
 */
export function tooLargeNotice(kind: DocKind, { full, short }: ServerName): string {
  const what = kind === 'project' ? 'This project is' : 'The comments of this project are';
  return full === short
    ? `${what} larger than the program on ${full} loads. It can be started with a higher ${LIMIT_SETTING[kind]}.`
    : `${what} larger than this server loads. Whoever runs the server can raise ${LIMIT_SETTING[kind]}.`;
}

/**
 * What the server's answer about a project says of a document it refuses connections to. A server
 * from before the answer had the field says nothing, which reads as `ok`: the link is good and
 * there is no place right now.
 */
export const availabilityOf = (info: ProjectInfo, kind: DocKind): DocAvailability =>
  info.docs?.[kind] ?? 'ok';
