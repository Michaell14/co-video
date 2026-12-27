/**
 * Tandem collaboration + media server.
 *
 * One Node process, one data directory, no database:
 *   HTTP  /api/…                 projects, invites, versions, media   (api.ts, media.ts)
 *   WS    /ws/:projectId/:doc    Yjs sync + awareness                 (rooms.ts)
 *   HTTP  everything else        the built site and editor, if present (static.ts)
 */
import { mkdir } from 'node:fs/promises';
import { STATUS_CODES, createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { createServer as createSocketServer } from 'node:net';
import type { AddressInfo, Server as SocketServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { PROJECT_DELETED, isCreateKey, serverOrigin } from '@tandem/core';
import packageJson from '../package.json' with { type: 'json' };
import { createApiHandler } from './api';
import { TokenAuthority, extractToken, loadOrCreateSecret } from './auth';
import { ClockWatch } from './clock';
import { HttpError, applySecurityHeaders, clientIp, parseRequestUrl, sendError } from './http';
import { loadOrCreateIdentity } from './identity';
import {
  DEFAULT_MAX_INCOMING_BYTES,
  DEFAULT_MAX_PRESENCE_BYTES,
  DEFAULT_MAX_PROJECT_DOC_BYTES,
  DEFAULT_MAX_REVIEW_DOC_BYTES,
  DEFAULT_MAX_SYNC_BACKLOG_BYTES,
  defaultMaxOpenDocBytes,
  docLimit,
} from './limits';
import { MediaStore } from './media';
import { OpenOnce } from './openOnce';
import { ProjectStore } from './projects';
import { ConcurrencyLimiter, RateLimiter } from './rateLimit';
import {
  DEFAULT_HEARTBEAT_MS,
  DEFAULT_MAX_CONNECTIONS_PER_ROOM,
  DEFAULT_ROOM_IDLE_MS,
  RoomManager,
  isDocKind,
} from './rooms';
import { clientSchema } from './schema';
import { DiskSpace } from './space';
import { createStaticHandler } from './static';
import { sweepUnusedMedia } from './sweep';
import { delay, errorCode, isValidId, removeUnfinished } from './util';
import { AUTO_VERSION_NAME, VersionStore } from './versions';

export const SERVER_VERSION: string = packageJson.version;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const DEFAULT_MAX_UPLOAD_BYTES = 20 * 1024 ** 3;
/** How long the bytes of an upload that was never finished are kept for someone to resume it. */
export const DEFAULT_UPLOAD_EXPIRY_DAYS = 7;
/**
 * How long a media file is kept once nothing refers to it any more. Long enough for whoever took
 * it out of a project to think again: an undo brings the asset back, and has to find its file.
 */
export const DEFAULT_UNUSED_MEDIA_EXPIRY_HOURS = 24;
/** How often the media of every project is gone through for files nothing refers to. */
const UNUSED_MEDIA_SWEEP_MS = HOUR_MS;
const DEFAULT_AUTO_SNAPSHOT_MS = 10 * 60 * 1000;
/** Projects one client address may create per hour. */
export const DEFAULT_CREATES_PER_HOUR = 30;
const INVITES_PER_HOUR = 120;
/**
 * Projects and versions one client address may delete per hour, taken together. Room for clearing
 * out a long version history by hand; a script that deletes whatever it is given runs into it.
 */
export const DELETES_PER_HOUR = 600;
/** Named versions of one project per hour, those of its owner counted apart. */
export const VERSIONS_PER_HOUR = 120;
/** Generous, as an editor asks each server again whenever it has lost contact with it. */
export const IDENTITIES_PER_MINUTE = 600;
/**
 * Open WebSockets per client address. A backstop against one client exhausting memory, not a
 * quota: an office behind one NAT shares an address, and each editor tab holds two sockets.
 */
export const DEFAULT_MAX_CONNECTIONS_PER_IP = 200;
/** Sockets that neither send nor receive anything for this long are closed (stalled transfers, idle keep-alive). */
const SOCKET_IDLE_MS = 120_000;
/** On shutdown, how long requests that are already running get to finish before their sockets are closed. */
const SHUTDOWN_GRACE_MS = 2000;

/** `apps/server`, whether this runs from `src/` (tsx, vitest) or from the bundle in `dist/`. */
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export interface TandemServerOptions {
  /** Where everything is stored: the token secret and one directory per project. */
  dataDir: string;
  /** TCP port; `0` (the default) lets the OS pick a free one. */
  port?: number;
  /**
   * The addresses to listen on, one or more, all at the same port. Defaults to loopback; pass
   * `0.0.0.0` to accept remote connections. That this computer has no IPv6 is no reason not to
   * start: `::1` after another address is left out then.
   */
  hosts?: readonly string[];
  /** One address to listen on, for when there is only one. `hosts` goes first. */
  host?: string;
  /**
   * The origin at which other people reach this server: `https://…`, or `http://localhost:<port>`.
   * It is what the server says about itself in its health and what it signs for.
   */
  publicUrl?: string | null;
  /**
   * With a key, `POST /api/projects` needs `Authorization: Bearer <key>`. 32 to 200 characters of
   * base64url. Default: none, so `openCreate` alone decides.
   */
  createKey?: string | null;
  /** Value of `Access-Control-Allow-Origin` on API responses. Default `*`; `null` sends no CORS headers. */
  corsOrigin?: string | null;
  /**
   * Built editor, served at `/app/`. Default `../editor/dist` next to the server package. `null`
   * serves none and looks nowhere: next to a copy of the bundle in somebody's home directory there
   * may be a folder of that name that is none of ours.
   */
  editorDist?: string | null;
  /** Built site, served at `/`. Default `../site/dist` next to the server package. `null` as above. */
  siteDist?: string | null;
  /**
   * An editor that is hosted elsewhere. While this server serves none of its own, `/app/` leads
   * there, and so does `/` unless there is a site.
   */
  editorUrl?: string | null;
  /** Largest asset that may be uploaded. Default 20 GiB. */
  maxUploadBytes?: number;
  /**
   * Bytes of the disk to keep free: media and named versions that would use them are refused.
   * Default: 2 GiB, or 5 % of a disk under 40 GiB. `0` lets them fill the disk.
   */
  keepFreeBytes?: number;
  /** Days after which the stored part of an unfinished upload is deleted. Default 7; `0` keeps them. */
  uploadExpiryDays?: number;
  /**
   * Hours after which a media file that neither the project nor any of its versions refers to
   * any more is deleted. Default 24; `0` keeps such files for good.
   */
  unusedMediaExpiryHours?: number;
  /** Interval of automatic versions while a project changes. Default 10 minutes; `0` disables them. */
  autoSnapshotMs?: number;
  /** Whether `POST /api/projects` is open to anyone. Default true. */
  openCreate?: boolean;
  /** Projects one client address may create per hour. Default 30. */
  createsPerHour?: number;
  /** Tell clients apart by the address a reverse proxy reports in `X-Forwarded-For`. Default false. */
  trustProxy?: boolean;
  /** WebSockets one client address may hold open at a time. Default 200. */
  maxConnectionsPerIp?: number;
  /** WebSockets one room (a document of a project) holds at a time. Default 100. */
  maxConnectionsPerRoom?: number;
  /** Encoded size a project document may reach before it takes no more changes. Default 32 MiB. */
  maxProjectDocBytes?: number;
  /** The same for a review document. Default 2 MiB. */
  maxReviewDocBytes?: number;
  /**
   * Encoded size of all documents held in memory at the same time; no single document can be
   * larger than half of it. Default: a hundredth of the V8 heap limit.
   */
  maxOpenDocBytes?: number;
  /**
   * Largest presence update that is relayed, which is also the most the connections made with one
   * link may show in a room between them. Default 256 KiB.
   */
  maxPresenceBytes?: number;
  /** Document copies that may be queued for clients which have not read them yet. Default 128 MiB. */
  maxSyncBacklogBytes?: number;
  /** What may be held of messages that have not arrived completely, in all. Default 128 MiB. */
  maxIncomingBytes?: number;
  /** How long a room without connections stays in memory. Default 30 s. */
  roomIdleMs?: number;
  /**
   * How often every WebSocket is asked for a sign of life. One that gives none from one time to
   * the next is closed; for one that is in the middle of being sent something, the sign is that
   * it took some of it. Default 30 s.
   */
  heartbeatMs?: number;
  /**
   * Told each time a document could not be written to the disk, for whoever has somebody to tell.
   * It stays in memory and is tried again, so this may come many times for one full disk. Told as
   * well when the folder of the projects is found to be gone.
   */
  onSaveFailed?: (err: unknown) => void;
  /** Told each time a file or a version was turned away because the disk has no room for it. */
  onNoRoom?: () => void;
}

export interface TandemServer {
  /** The port actually bound (useful with `port: 0`). */
  port: number;
  /** A URL the server can be reached at from this machine. */
  url: string;
  /** The server id clients know this server by, see `serverIdOf` in `@tandem/core`. */
  id: string;
  /** Change the public address while the server runs, or take it away. Throws on one it cannot have. */
  setPublicUrl(url: string | null): void;
  /**
   * An address on this computer that leads to `location` once, within two minutes: see
   * openOnce.ts.
   */
  openOnce(location: string): string;
  /**
   * Go through the media of every project for files that nothing refers to any more, as the
   * server does by itself when it starts and once an hour: files found so for the first time are
   * noted, and those noted `unusedMediaExpiryHours` before `now` are deleted. Resolves to how
   * many were deleted. `now` is the time the sweep takes it to be.
   */
  sweepUnusedMedia(now?: number): Promise<number>;
  /** Stop accepting work, disconnect clients, write every document to disk. Idempotent. */
  close(): Promise<void>;
  /** Asked after `close`: how many documents could not be written to the disk in the end. */
  unsavedCount(): number;
}

/** Answer a WebSocket upgrade request with a plain HTTP error and close the socket. */
function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  if (socket.destroyed) return;
  const body = JSON.stringify({ error: message });
  // Do not wait for the peer to close its half: once our answer is flushed, drop the socket.
  socket.once('finish', () => socket.destroy());
  socket.end(
    [
      `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? 'Error'}`,
      'Connection: close',
      'Content-Type: application/json; charset=utf-8',
      `Content-Length: ${Buffer.byteLength(body)}`,
      'X-Content-Type-Options: nosniff',
      'Referrer-Policy: no-referrer',
      '',
      body,
    ].join('\r\n'),
  );
}

/** The public address in the one form it is signed and compared in. */
function checkedPublicUrl(url: string | null): string | null {
  if (url === null) return null;
  const origin = serverOrigin(url);
  if (origin === null) {
    throw new Error(
      `the public address (PUBLIC_URL) must be https:// and a host with nothing after it, ` +
        `such as https://tandem.example.com, or http://localhost:<port>; got "${url}"`,
    );
  }
  return origin;
}

function checkedCreateKey(key: string | null): string | null {
  if (key === null || isCreateKey(key)) return key;
  // Not repeated in the message, which ends up in logs.
  throw new Error(
    'the create key (TANDEM_CREATE_KEY) must be 32 to 200 characters of A-Z, a-z, 0-9, "_" and "-". ' +
      `Make one with: node -p "crypto.randomBytes(32).toString('base64url')"`,
  );
}

/** The address of the hosted editor without a hash, as a hash is added to it. */
function checkedEditorUrl(address: string | null): string | null {
  if (address === null) return null;
  const url = URL.canParse(address) ? new URL(address) : null;
  if (url?.protocol !== 'https:' && url?.protocol !== 'http:') {
    throw new Error(`the address of the editor (EDITOR_URL) must begin with https://, got "${address}"`);
  }
  url.hash = '';
  return url.href;
}

/** Listen on one address. Resolves once it does, rejects with the reason why it cannot. */
function listen(server: SocketServer, port: number, host: string): Promise<void> {
  return new Promise((resolveListening, rejectListening) => {
    server.once('error', rejectListening);
    server.listen(port, host, () => {
      server.off('error', rejectListening);
      resolveListening();
    });
  });
}

export async function createTandemServer(options: TandemServerOptions): Promise<TandemServer> {
  const dataDir = resolve(options.dataDir);
  const [host = '127.0.0.1', ...otherHosts] = options.hosts ?? [options.host ?? '127.0.0.1'];
  let publicUrl = checkedPublicUrl(options.publicUrl ?? null);
  const createKey = checkedCreateKey(options.createKey ?? null);
  const editorUrl = checkedEditorUrl(options.editorUrl ?? null);
  const autoSnapshotMs = Math.max(0, options.autoSnapshotMs ?? DEFAULT_AUTO_SNAPSHOT_MS);
  const trustProxy = options.trustProxy ?? false;

  // Films, texts and the names of people are in there: nobody else on this computer has business with
  // them. The rights of a folder that is there already are the choice of whoever made it.
  await mkdir(resolve(dataDir, 'projects'), { recursive: true, mode: 0o700 });
  // Here already, as a disk that is full by the time something is deleted may take no new folder.
  // One that is full now takes none either, which is no reason not to start.
  await mkdir(resolve(dataDir, 'deleted'), { recursive: true, mode: 0o700 }).catch(() => undefined);
  const auth = new TokenAuthority(await loadOrCreateSecret(dataDir));
  const identity = await loadOrCreateIdentity(dataDir);
  const projects = new ProjectStore(dataDir, () => {
    const gone = `the folder ${projects.root} is not there any more`;
    rooms.complain(
      'data folder',
      `${gone}: it was moved, or the disk it is on is gone. No project can be opened or made until it is back`,
    );
    options.onSaveFailed?.(new Error(`${gone.replace('the', 'The')}. Put it back.`));
  });
  await projects.open();
  const space = new DiskSpace(dataDir, options.keepFreeBytes, () => options.onNoRoom?.());
  const versions = new VersionStore(projects, space);
  const media = new MediaStore(projects, options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES, space);
  const maxOpenDocBytes = options.maxOpenDocBytes ?? defaultMaxOpenDocBytes();
  const rooms = new RoomManager({
    autoSnapshotMs,
    roomIdleMs: options.roomIdleMs ?? DEFAULT_ROOM_IDLE_MS,
    heartbeatMs: options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS,
    limits: {
      maxConnectionsPerRoom: options.maxConnectionsPerRoom ?? DEFAULT_MAX_CONNECTIONS_PER_ROOM,
      maxDocBytes: {
        project: docLimit(options.maxProjectDocBytes ?? DEFAULT_MAX_PROJECT_DOC_BYTES, maxOpenDocBytes),
        review: docLimit(options.maxReviewDocBytes ?? DEFAULT_MAX_REVIEW_DOC_BYTES, maxOpenDocBytes),
      },
      maxOpenDocBytes,
      maxPresenceBytes: options.maxPresenceBytes ?? DEFAULT_MAX_PRESENCE_BYTES,
      maxSyncBacklogBytes: options.maxSyncBacklogBytes ?? DEFAULT_MAX_SYNC_BACKLOG_BYTES,
      maxIncomingBytes: options.maxIncomingBytes ?? DEFAULT_MAX_INCOMING_BYTES,
    },
    projectDir: (projectId) => projects.dir(projectId),
    onDocChanged: (projectId) => projects.touch(projectId),
    onAssetsTouched: (projectId, assetIds) => {
      try {
        media.forgetUnreferenced(projectId, assetIds);
      } catch (err) {
        // The document has taken the change either way, and an error thrown from the middle of it
        // would land on whoever sent it. Of a project that is being deleted there is nothing left
        // to forget.
        if (!projects.isDeleted(projectId)) {
          console.error(`[tandem] could not update the notes on unused media of project ${projectId}:`, err);
        }
      }
    },
    saveAutoVersion: async (projectId, version) => {
      try {
        await versions.create(projectId, { name: AUTO_VERSION_NAME, author: '', auto: true }, version);
      } catch (err) {
        // A version of a project that was deleted meanwhile has nowhere to go, and need not.
        if (!projects.isDeleted(projectId)) throw err;
      }
    },
    onSaveFailed: (err) => options.onSaveFailed?.(err),
  });

  /** The port that was bound. Nothing is answered before it is known. */
  let port = 0;

  /** Set as soon as the server begins to shut down. */
  let closing: Promise<void> | undefined;
  const handleApi = createApiHandler({
    auth,
    projects,
    rooms,
    versions,
    media,
    space,
    identity,
    stopping: () => closing !== undefined,
    version: SERVER_VERSION,
    address: () => ({ publicUrl, port }),
    corsOrigin: options.corsOrigin === undefined ? '*' : options.corsOrigin,
    openCreate: options.openCreate ?? true,
    createKey,
    trustProxy,
    createLimiter: new RateLimiter(options.createsPerHour ?? DEFAULT_CREATES_PER_HOUR, HOUR_MS),
    inviteLimiter: new RateLimiter(INVITES_PER_HOUR, HOUR_MS),
    deleteLimiter: new RateLimiter(DELETES_PER_HOUR, HOUR_MS),
    identityLimiter: new RateLimiter(IDENTITIES_PER_MINUTE, MINUTE_MS),
    versionLimiter: new RateLimiter(VERSIONS_PER_HOUR, HOUR_MS),
  });
  const beside = (dist: string | null | undefined, usual: string): string | null =>
    dist === undefined ? resolve(PACKAGE_DIR, usual) : dist;
  const handleStatic = createStaticHandler({
    siteDist: beside(options.siteDist, '../site/dist'),
    editorDist: beside(options.editorDist, '../editor/dist'),
    editorUrl,
  });
  const openings = new OpenOnce();

  /**
   * Unfinished uploads are the one thing a client can leave behind that nothing refers to and
   * nobody can get at, so they go by their age alone. A finished file may be wanted again (a
   * removed asset by an undo, or by a version): those go by what refers to them, see sweep.ts.
   */
  const uploadExpiryMs = (options.uploadExpiryDays ?? DEFAULT_UPLOAD_EXPIRY_DAYS) * DAY_MS;
  const clock = new ClockWatch();
  let stopped = false;
  const sweepUploads = async (): Promise<void> => {
    const before = Date.now() - uploadExpiryMs;
    if (clock.trustedSince() > before) return;
    try {
      // One project at a time: there is no hurry, and requests come first.
      for (const projectId of await projects.list()) {
        if (stopped) return;
        // A project deleted since the list was made has nothing left to look through.
        if (projects.isDeleted(projectId)) continue;
        const removed = await media.sweepAbandonedUploads(projectId, before);
        if (removed > 0) {
          console.log(`[tandem] deleted ${removed} abandoned upload(s) of project ${projectId}`);
        }
      }
    } catch (err) {
      console.error('[tandem] could not clear out abandoned uploads:', err);
    }
  };
  /** What a server was writing when it was killed. A server that is starting beside us writes now. */
  const sweepUnfinished = async (): Promise<void> => {
    const before = Date.now() - HOUR_MS;
    let removed = await removeUnfinished(dataDir, before, true);
    for (const projectId of await projects.list()) {
      if (stopped) break;
      if (projects.isDeleted(projectId)) continue;
      const dir = projects.dir(projectId);
      for (const inside of ['', 'versions', 'media']) {
        removed += await removeUnfinished(resolve(dir, inside), before);
      }
    }
    if (removed > 0) console.log(`[tandem] deleted ${removed} file(s) that were never finished`);
  };
  const unusedMediaExpiryMs = (options.unusedMediaExpiryHours ?? DEFAULT_UNUSED_MEDIA_EXPIRY_HOURS) * HOUR_MS;
  const sweepMedia = async (now: number): Promise<number> => {
    let removed = 0;
    if (unusedMediaExpiryMs <= 0) return removed;
    const trustedSince = clock.trustedSince();
    for (const projectId of await projects.list()) {
      if (stopped) break;
      try {
        const gone = await sweepUnusedMedia(
          { versions, rooms, media },
          projectId,
          now,
          unusedMediaExpiryMs,
          trustedSince,
        );
        if (gone > 0) {
          console.log(
            `[tandem] deleted ${gone} media file(s) of project ${projectId} that nothing refers to any more`,
          );
        }
        removed += gone;
      } catch (err) {
        // A project whose document cannot be had just now (no memory to spare, more stored than
        // is loaded, deleted this moment) keeps its media as it is: the answer the request for
        // it would get says why, and there is a next time.
        if (!(err instanceof HttpError)) {
          console.error(`[tandem] could not clear out the unused media of project ${projectId}:`, err);
        }
      }
    }
    return removed;
  };

  // One sweep at a time, of either kind: there is no hurry, and requests come first.
  let sweeping: Promise<unknown> = Promise.resolve();
  const sweepTimers: NodeJS.Timeout[] = [];
  const sweepRegularly = (sweep: () => Promise<unknown>, everyMs: number, atOnce = true): void => {
    const run = (): void => {
      sweeping = sweeping
        .then(sweep)
        .catch((err: unknown) => console.error('[tandem] a sweep of the data directory failed:', err));
    };
    if (atOnce) run();
    const timer = setInterval(run, everyMs);
    timer.unref();
    sweepTimers.push(timer);
  };
  // Tried a moment ago, when the projects were opened.
  sweepRegularly(() => projects.removeLeftovers(), HOUR_MS, false);
  sweepRegularly(sweepUnfinished, DAY_MS);
  if (uploadExpiryMs > 0) sweepRegularly(sweepUploads, DAY_MS);
  if (unusedMediaExpiryMs > 0) sweepRegularly(() => sweepMedia(Date.now()), UNUSED_MEDIA_SWEEP_MS);
  const stopSweeping = (): void => {
    stopped = true;
    for (const timer of sweepTimers) clearInterval(timer);
  };

  /** Requests whose response has not finished yet; shutdown gives them a moment. */
  let activeRequests = 0;

  const server = createServer((req, res) => {
    activeRequests++;
    res.once('close', () => activeRequests--);
    applySecurityHeaders(res);

    const { pathname, search, query } = parseRequestUrl(req.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      void handleApi(req, res, pathname, query);
    } else if (pathname.startsWith('/ws/')) {
      // A plain request to the WebSocket endpoint (upgrades never reach this handler).
      sendError(res, 426, 'this endpoint only speaks WebSocket', {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
      });
    } else if (openings.handle(req, res, pathname, port)) {
      // Answered: one of the addresses that lead somewhere once.
    } else if (handleStatic) {
      void handleStatic(req, res, pathname, search);
    } else {
      sendError(res, 404, 'not found');
    }
  });

  // Node's default limits the *whole* request to five minutes, which a large upload over a slow
  // link exceeds. Stalled connections are caught by the idle timeout instead, slow headers by
  // the (default) headers timeout, and slow JSON bodies by readJsonBody's own deadline.
  server.requestTimeout = 0;
  server.setTimeout(SOCKET_IDLE_MS);

  /** Authenticate a WebSocket upgrade exactly like an API request, then hand it to the room. */
  async function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const { pathname, query } = parseRequestUrl(req.url);
    const match = /^\/ws\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (!match || !isValidId(match[1]) || !isDocKind(match[2])) {
      rejectUpgrade(socket, 404, 'not found');
      return;
    }
    const [, projectId, kind] = match;
    const token = extractToken(req, query);
    const payload = auth.verify(token, projectId);
    if (!token || !payload) {
      rejectUpgrade(socket, 401, 'missing or invalid token for this project');
      return;
    }
    const exists = await projects.exists(projectId);
    // Asked once the project has been looked for, as for an API request: see `authenticate`.
    if (projects.isDeleted(projectId)) {
      rejectUpgrade(socket, 410, PROJECT_DELETED);
      return;
    }
    if (!exists) {
      rejectUpgrade(socket, 404, 'project not found');
      return;
    }
    await rooms.accept(req, socket, head, projectId, kind, payload.r, token, clientSchema(query));
  }

  const socketsPerAddress = new ConcurrencyLimiter(
    options.maxConnectionsPerIp ?? DEFAULT_MAX_CONNECTIONS_PER_IP,
  );

  server.on('upgrade', (req, socket, head) => {
    // Until `ws` takes over, an error on the raw socket (client reset) would otherwise be unhandled.
    socket.on('error', () => socket.destroy());
    // Counted per TCP connection, from before the handshake until the connection is gone, so an
    // upgrade that is still authenticating or loading its room already holds its place.
    const address = clientIp(req, trustProxy);
    if (!socketsPerAddress.acquire(address)) {
      rejectUpgrade(socket, 429, 'too many connections from this address');
      return;
    }
    socket.once('close', () => socketsPerAddress.release(address));
    handleUpgrade(req, socket, head).catch((err: unknown) => {
      if (err instanceof HttpError) {
        rejectUpgrade(socket, err.status, err.message);
        return;
      }
      console.error('[tandem] WebSocket upgrade failed:', err);
      rejectUpgrade(socket, 500, 'internal server error');
    });
  });

  /**
   * Listeners for the addresses after the first. An HTTP server listens on one address only, so
   * these take the connections and hand them to it: everything that is counted, limited or closed
   * there covers them as well. The options are those Node makes an HTTP server's sockets with.
   */
  const otherListeners: SocketServer[] = [];
  try {
    await listen(server, options.port ?? 0, host);
    port = (server.address() as AddressInfo).port;
    for (const other of otherHosts) {
      const listener = createSocketServer({ allowHalfOpen: true, noDelay: true }, (socket) => {
        server.emit('connection', socket);
      });
      try {
        await listen(listener, port, other);
        otherListeners.push(listener);
      } catch (err) {
        const without = ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(errorCode(err) ?? '');
        if (other !== '::1' || !without) throw err;
      }
    }
  } catch (err) {
    // E.g. the port is taken: leave nothing behind that listens or ticks.
    server.close();
    for (const listener of otherListeners) listener.close();
    server.closeAllConnections();
    await rooms.close();
    stopSweeping();
    await sweeping;
    throw err;
  }

  const { family } = server.address() as AddressInfo;
  // A wildcard address is not something a client can connect to; advertise loopback instead.
  let reachableHost = host;
  if (host === '0.0.0.0' || host === '::' || host === '') reachableHost = 'localhost';
  else if (family === 'IPv6') reachableHost = `[${host}]`;
  const url = `http://${reachableHost}:${port}`;

  const close = (): Promise<void> => {
    closing ??= (async () => {
      // 1. No new connections; idle keep-alive connections are closed right away.
      const httpClosed = Promise.all(
        [server, ...otherListeners].map((one) => new Promise<void>((done) => one.close(() => done()))),
      );
      stopSweeping();
      // 2. Disconnect collaborators and write every loaded document (and pending auto version).
      await rooms.close();
      // 3. Let short requests that are mid-flight finish, then cut whatever is left — long
      //    transfers are resumable (uploads) or repeatable (downloads) by design.
      const deadline = performance.now() + SHUTDOWN_GRACE_MS;
      while (activeRequests > 0 && performance.now() < deadline) await delay(20);
      server.closeAllConnections();
      await media.drain();
      await sweeping;
      await projects.flush();
      await httpClosed;
    })();
    return closing;
  };

  const sweepNow = (now = Date.now()): Promise<number> => {
    const sweep = sweeping.then(() => sweepMedia(now));
    sweeping = sweep.catch(() => undefined);
    return sweep;
  };

  return {
    port,
    url,
    id: identity.id,
    setPublicUrl: (next) => {
      publicUrl = checkedPublicUrl(next);
    },
    openOnce: (location) => openings.offer(location, port),
    close,
    unsavedCount: () => rooms.unsavedCount,
    sweepUnusedMedia: sweepNow,
  };
}
