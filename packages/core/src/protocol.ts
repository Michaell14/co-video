/**
 * Wire contract between the editor and the collaboration server.
 *
 * HTTP (JSON unless noted). `Authorization: Bearer <token>` or `?t=<token>`.
 *   GET    /api/health                              → { ok, name, version }
 *   POST   /api/projects        { name? }           → { id, token }          (owner token)
 *   GET    /api/projects/:id                        → ProjectInfo
 *   DELETE /api/projects/:id                        → 204                    (owner)
 *   POST   /api/projects/:id/invites { role }       → { token }              (owner / editor)
 *   GET    /api/projects/:id/versions               → VersionInfo[]
 *   POST   /api/projects/:id/versions { name }      → VersionInfo            (editor+)
 *   GET    /api/projects/:id/versions/:vid          → binary Yjs update
 *   DELETE /api/projects/:id/versions/:vid          → 204                    (owner / editor)
 *   HEAD   /api/projects/:id/media/:assetId         → Upload-Offset, Upload-Complete headers
 *   PUT    /api/projects/:id/media/:assetId         body = bytes; headers Upload-Offset, Upload-Length
 *   GET    /api/projects/:id/media/:assetId         → bytes, honours Range
 *
 * A project its owner deleted is gone for good. From then on every request and every WebSocket
 * upgrade that comes with a genuine link to it is answered 410 and `{ error: PROJECT_DELETED }`,
 * whatever it asks for; only the owner's own DELETE, asked again, still gets its 204.
 *
 * WebSocket: /ws/:projectId/:doc?t=<token>&schema=<n>  where doc ∈ { project, review }.
 * Messages are y-protocols frames: varUint type (0 = sync, 1 = awareness) followed by the payload.
 * The server drops document updates from connections whose role may not write that doc.
 *
 * `schema` is the newest layout of the project document the client reads (`SCHEMA_VERSION` of the
 * build it runs). A build from before the parameter existed sends none, and reads layout 1. The
 * server never hands the project document to a client that reads less than the document is written
 * in (`meta.schema` in the document, and never more than the server itself knows): a build that
 * does not know what a compound clip is would show the project wrongly, and a version it restored
 * would write the project back without them. Such a connection is told `error` with the code
 * `SCHEMA_TOO_NEW` and closed with 4426 before anything of the document is sent to it, and one that
 * is open when the document moves on is told the same and closed without being sent the change
 * that moved it. A connection that names no schema at all is refused the upgrade itself instead
 * (status 426): the builds that send none take 4426 for a dropped line and would knock again
 * every half second, where a socket that does not open has them wait longer each time. The review
 * document and presence are the same in every layout and are not held back from anyone.
 *
 * Type 2 is the server's own: a JSON `ControlMessage`. `hello` greets a connection with its role and
 * `readonly` says that an edit was dropped. `error` comes in two kinds. Followed by a close it is
 * the reason for the close. Without one it is a notice, and the connection goes on: its message
 * then begins with `PRESENCE_IGNORED` and says why a presence update was not relayed.
 *
 * Close codes the server uses (apps/server/README.md, "HTTP details", has them with the upgrade
 * refusals): 1001 shutting down, 1007 malformed message, 1009 the document is full, the server
 * has no memory to spare for it, or the message is larger than the role may send (only the last
 * comes without an `error` first), 1012 the room is restarting, 1013 a full room gave this place to
 * someone whose role ranks higher: try again later, 4410 the project was deleted by its owner (an
 * `error` with `PROJECT_DELETED` comes first): there is nothing to come back to, 4426 the project
 * document is written in a layout newer than the client reads (an `error` with the code
 * `SCHEMA_TOO_NEW` comes first): nothing changes until the page is loaded again with a newer build.
 */
import type { Role } from './presence';

export const WS_MSG_SYNC = 0;
export const WS_MSG_AWARENESS = 1;
/** Server → client: JSON control message (role, errors). */
export const WS_MSG_CONTROL = 2;

export type DocKind = 'project' | 'review';

export interface TokenPayload {
  /** Project id. */
  p: string;
  /** Role. */
  r: Role;
  /** Issued at (seconds). */
  iat: number;
}

/**
 * Whether the server would open a document for a connection right now, as far as it can tell
 * without loading it: `busy` when the documents it has in memory leave no room for this one at
 * the moment, `too-large` when what is stored is more than it loads at all. The first passes; the
 * second lasts until whoever runs the server raises the limit.
 */
export type DocAvailability = 'ok' | 'busy' | 'too-large';

export interface ProjectInfo {
  id: string;
  role: Role;
  createdAt: number;
  updatedAt: number;
  /** Not in the answer of a server from before it could tell. */
  docs?: Record<DocKind, DocAvailability>;
}

export interface VersionInfo {
  id: string;
  name: string;
  createdAt: number;
  author: string;
  auto: boolean;
}

export interface ControlMessage {
  type: 'hello' | 'error' | 'readonly';
  role?: Role;
  message?: string;
  /** On an `error` that a client is meant to act on by itself: which one it is. */
  code?: typeof SCHEMA_TOO_NEW;
}

/** How the message of an `error` that is only a notice begins: a presence update was not relayed. */
export const PRESENCE_IGNORED = 'presence update ignored: ';
/**
 * The reason given, after `PRESENCE_IGNORED`, for an update that came in faster than the server
 * relays them. The state it carried is not shown to anyone until the sender says it again.
 */
export const PRESENCE_TOO_FAST = 'updates are arriving faster than they are relayed';

/** A close code a WebSocket uses for "too big": see the list of close codes above. */
export const WS_CLOSE_TOO_BIG = 1009;
/** The `error` before a close with `WS_CLOSE_TOO_BIG` when the document takes no more changes. */
export const docFullMessage = (doc: DocKind): string =>
  `the ${doc} document has reached the size this server allows`;
/** The same when the document has room, but the server holds as much document data as it may. */
export const NO_DOC_MEMORY = 'the server has no memory to spare for more document data';
/** "Try again later": a full room gave the connection's place to someone who outranks it. */
export const WS_CLOSE_TRY_AGAIN_LATER = 1013;
/**
 * The code the connections to a project are closed with when its owner deletes it. One of the
 * codes a protocol may define for itself (4000 to 4999), after the HTTP status that says the same.
 */
export const WS_CLOSE_PROJECT_DELETED = 4410;
/**
 * What a request for a deleted project is told (status 410), and the `error` its open connections
 * get before they are closed with `WS_CLOSE_PROJECT_DELETED`.
 */
export const PROJECT_DELETED = 'this project was deleted by its owner';

/**
 * The query parameter of a WebSocket URL in which a client names the newest layout of the project
 * document it reads. Left out, it reads layout 1: every build from before the parameter existed.
 */
export const WS_SCHEMA_PARAM = 'schema';
/**
 * The code a connection to the project document is closed with when the document is written in a
 * layout newer than the client reads. One of the codes a protocol may define for itself, after the
 * HTTP status "Upgrade Required", which is also what the upgrade of a client that names no schema
 * is refused with.
 */
export const WS_CLOSE_SCHEMA_TOO_NEW = 4426;
/** The `code` of the `error` that comes before a close with `WS_CLOSE_SCHEMA_TOO_NEW`. */
export const SCHEMA_TOO_NEW = 'SCHEMA_TOO_NEW';
/** The message of that `error`, and what a refused upgrade is told with status 426. */
export const SCHEMA_TOO_NEW_MESSAGE = 'this project needs a newer version of Tandem: reload the page';

/** Which roles may write which document. */
export function canWriteDoc(role: Role, doc: DocKind): boolean {
  if (doc === 'project') return role === 'owner' || role === 'editor';
  return role !== 'viewer';
}
