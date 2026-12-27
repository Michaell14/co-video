/**
 * Wire contract between the editor and the collaboration server.
 *
 * HTTP (JSON unless noted). `Authorization: Bearer <token>` or `?t=<token>`.
 *   GET    /api/health                              → ServerHealth
 *   POST   /api/identity        IdentityRequest     → IdentityAnswer         (no token)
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
 * Who may make projects is up to the server, and `create` in its health says which it is: `open`
 * for anyone, `closed` for nobody (403), `key` for whoever holds the server's create key. That key
 * goes into `Authorization: Bearer <key>` of `POST /api/projects` and nowhere else, never into an
 * address: without one the answer is 401, with a wrong one 403.
 *
 * `POST /api/identity` lets a client make sure, before it hands over a token or a create key, that
 * the server at an address is the one it means. The client sends the address it dialled and a word
 * it has just made up (`newNonce`); the server signs both with a key of its own that it keeps for
 * good, and `checkIdentity` says which server that was. A server signs only for the addresses it
 * knows to be its own: its public address, and `http://localhost:<its port>` for a request that
 * comes straight from the same computer. For any other it answers 421 `{ error }`, so a server in
 * the middle that passes the question on gets no answer that fits the address the client dialled.
 * 400 is a malformed request, 429 more than 600 of them a minute from one client address.
 *
 * The share command (apps/server/src/share) hands the create key to an editor in the hash of an
 * address, the part a browser sends to nobody. An editor hosted elsewhere is opened at
 * `#/connect?l=<port>&s=<public address>&k=<create key>&v=<server id>` (`l` is the port on
 * localhost; `s` is left out while there is no public address), the editor a server serves itself
 * at `#/connect?k=<create key>`.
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
 * then begins with `PRESENCE_IGNORED` and says why a presence update was not relayed. `coming` goes
 * ahead of a large message and says how large it is: a browser tells a page of a message only when
 * all of it has arrived, and a client that waits for a sign of life on a slow line has to know that
 * one is under way. A server from before it sends none, and a client from before it passes over it.
 *
 * A client can ask with a sync step 1 at any time whether the server is there and has what it was
 * sent: messages keep their order, and every step 1 is answered with a step 2, for every role.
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

/** Who may make projects on a server: anyone, whoever holds its create key, or nobody. */
export type CreatePolicy = 'open' | 'key' | 'closed';

/** What `GET /api/health` answers. Read it with `readServerHealth`, which knows older servers. */
export interface ServerHealth {
  ok: true;
  name: string;
  version: string;
  /** The origin at which other people reach the server, or `null` when it has none or knows of none. */
  publicUrl: string | null;
  create: CreatePolicy;
}

/** What a client sends to `POST /api/identity`. */
export interface IdentityRequest {
  /** The origin the client dialled, as `new URL(…).origin` writes it. */
  address: string;
  /** 22 to 86 characters of base64url that the client has just made up: see `newNonce`. */
  nonce: string;
}

/** What the server answers: judge it with `checkIdentity`. */
export interface IdentityAnswer {
  /** The server's public key: P-256, SPKI, base64url. */
  server: string;
  /** ECDSA with SHA-256 over `identityText(address, nonce)`: IEEE P1363 (64 bytes), base64url. */
  signature: string;
}

export interface ControlMessage {
  type: 'hello' | 'error' | 'readonly' | 'coming' | 'stored';
  role?: Role;
  message?: string;
  /** With `coming`: how large the message behind it is. */
  bytes?: number;
  /**
   * With `stored`: whether the server can write the document to its disk. Said when it has not been
   * able to for a moment, to whoever connects meanwhile, and when it can again.
   */
  ok?: boolean;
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
/** What a request gets, with a 507, when the server has no room on its disk for what it brings. */
export const NO_ROOM_ON_DISK = 'the server is out of disk space';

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

/** The first line of what a server signs, so that its signature means this and nothing else. */
export const IDENTITY_LABEL = 'tandem-server-v1';

/**
 * The text a server signs. None of the three parts can hold a line break (the label is fixed, the
 * address is an origin, the nonce is base64url), so no two pairs give the same text.
 */
export const identityText = (address: string, nonce: string): string =>
  `${IDENTITY_LABEL}\n${address}\n${nonce}`;

const NONCE_RE = /^[A-Za-z0-9_-]{22,86}$/;
const SERVER_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const CREATE_KEY_RE = /^[A-Za-z0-9_-]{32,200}$/;

export const isNonce = (value: unknown): value is string => typeof value === 'string' && NONCE_RE.test(value);

/** Whether `value` has the shape of a server id: see `serverIdOf`. */
export const isServerId = (value: unknown): value is string =>
  typeof value === 'string' && SERVER_ID_RE.test(value);

/** Whether `value` has the shape of a create key: 32 to 200 characters of base64url. */
export const isCreateKey = (value: unknown): value is string =>
  typeof value === 'string' && CREATE_KEY_RE.test(value);

/**
 * The origin of an address at which a server may be named in a link, in a list of projects or as a
 * public address, or `null` for any other. Let in are `https://` origins and `http://localhost`
 * with any port. `127.0.0.1` and `[::1]` are not: the content policy of the hosted editor cannot
 * name them all, so one of them would be a link that only works for some.
 *
 * A path, a query, a user name or a hash make it another thing than an origin, and that is refused
 * rather than cut off. A single slash at the end is how browsers write an origin, and is taken.
 */
export function serverOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 300) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.href !== `${url.origin}/`) return null;
  const allowed = url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
  return allowed ? url.origin : null;
}

/**
 * The health answer of a server as its client should see it, or `null` when `body` is not one.
 * A server from before `create` and `publicUrl` existed names neither: it lets anyone make
 * projects, and knows of no public address.
 */
export function readServerHealth(body: unknown): ServerHealth | null {
  if (typeof body !== 'object' || body === null) return null;
  const { ok, name, version, publicUrl, create } = body as Record<string, unknown>;
  if (ok !== true) return null;
  return {
    ok,
    name: typeof name === 'string' ? name : '',
    version: typeof version === 'string' ? version : '',
    publicUrl: serverOrigin(publicUrl),
    create: create === 'key' || create === 'closed' ? create : 'open',
  };
}

/** Bytes as base64url without padding. `btoa` is there in every browser and in Node. */
function toBase64Url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** The bytes of a base64url text without padding, or `null` when it is not written that way. */
function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** A word for one identity request: 32 random bytes. An answer fits the request it was made for. */
export const newNonce = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

/**
 * The server id of a public key (SPKI, base64url, as in `IdentityAnswer.server`): 22 characters,
 * the first 16 bytes of its SHA-256 as base64url. It names a server for good, whatever its address.
 * `null` when the text is no base64url. Needs `crypto.subtle`, see `checkIdentity`.
 */
export async function serverIdOf(publicKey: string): Promise<string | null> {
  const spki = fromBase64Url(publicKey);
  if (!spki) return null;
  const digest = await crypto.subtle.digest('SHA-256', spki);
  return toBase64Url(new Uint8Array(digest, 0, 16));
}

/**
 * Which server gave this answer to a request for `address` and `nonce`: its server id, or `null`
 * when the answer is not one or its signature does not hold. What `address` must be is the address
 * the client dialled, not one the answer names.
 *
 * It throws where there is no `crypto.subtle`, that is on a page that came over plain HTTP from
 * another computer. There nothing can be said about a server, which is not the same as `null`.
 */
export async function checkIdentity(answer: unknown, address: string, nonce: string): Promise<string | null> {
  if (!crypto.subtle) throw new Error('a server can only be recognised on a page that came over HTTPS');
  if (typeof answer !== 'object' || answer === null) return null;
  const { server, signature } = answer as Record<string, unknown>;
  // A P-256 key takes 122 characters and a signature 86. Longer texts are not worth decoding.
  if (typeof server !== 'string' || server.length > 200) return null;
  if (typeof signature !== 'string' || signature.length > 200) return null;
  const spki = fromBase64Url(server);
  const signed = fromBase64Url(signature);
  if (!spki || !signed) return null;
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  try {
    const key = await crypto.subtle.importKey('spki', spki, algorithm, false, ['verify']);
    const text = new TextEncoder().encode(identityText(address, nonce));
    const holds = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signed, text);
    return holds ? await serverIdOf(server) : null;
  } catch {
    // Not a public key of this kind.
    return null;
  }
}
