/**
 * The JSON API under `/api` (see `packages/core/src/protocol.ts` for the contract).
 *
 * Every project route is checked in the same order, so responses never reveal more than the
 * caller is entitled to know:
 *   400  an id in the path is malformed
 *   401  no token, a bad signature, or a token issued for a different project
 *   410  the token is genuine and its project was deleted by its owner
 *   404  the token is genuine but the project (or the resource in it) does not exist
 *   403  the token's role does not allow the operation
 */
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { canEdit, isNonce, PROJECT_DELETED, WS_CLOSE_PROJECT_DELETED } from '@tandem/core';
import type { CreatePolicy, ProjectInfo, Role, ServerHealth } from '@tandem/core';
import { bearerToken, extractToken, invitableRoles, isRole, sameSecret } from './auth';
import type { TokenAuthority } from './auth';
import {
  HttpError,
  applyCorsHeaders,
  assertMethod,
  clientIp,
  isDirectLocal,
  localAddress,
  readJsonBody,
  sendEmpty,
  sendJson,
  sendThrown,
  streamFile,
} from './http';
import type { ServerIdentity } from './identity';
import type { MediaStore } from './media';
import type { ProjectMeta, ProjectStore } from './projects';
import type { RateLimiter } from './rateLimit';
import type { RoomManager } from './rooms';
import { isFull } from './space';
import type { DiskSpace } from './space';
import { checkedLength } from './sum';
import type { VersionStore } from './versions';
import { isNotFound, isValidId } from './util';

const MAX_NAME_LENGTH = 200;
const MAX_AUTHOR_LENGTH = 100;
const DEFAULT_PROJECT_NAME = 'Untitled project';
const DEFAULT_VERSION_NAME = 'Untitled version';

export interface ApiContext {
  auth: TokenAuthority;
  projects: ProjectStore;
  rooms: RoomManager;
  versions: VersionStore;
  media: MediaStore;
  space: DiskSpace;
  identity: ServerIdentity;
  /** Reported by `/api/health`. */
  version: string;
  /** Where the server is at the moment. The public address changes while it runs. */
  address(): { publicUrl: string | null; port: number };
  /** The server is shutting down, and answers what was asked before that. */
  stopping(): boolean;
  /** `null`: no CORS headers, so only pages of this server's own origin read its answers. */
  corsOrigin: string | null;
  openCreate: boolean;
  /** What `POST /api/projects` has to come with. `null`: nothing. */
  createKey: string | null;
  trustProxy: boolean;
  createLimiter: RateLimiter;
  inviteLimiter: RateLimiter;
  identityLimiter: RateLimiter;
  /** Named versions, by project. The owner's are counted apart, so that nobody can use them up. */
  versionLimiter: RateLimiter;
  /** Deletions of projects and of versions, counted together per client address. */
  deleteLimiter: RateLimiter;
}

interface Caller {
  role: Role;
  meta: ProjectMeta;
}

/** Optional free-text field: absent → `fallback`; present → must be a string, trimmed and bounded. */
function textField(
  body: Record<string, unknown>,
  field: string,
  maxLength: number,
  fallback: string,
): string {
  const value = body[field];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') throw new HttpError(400, `"${field}" must be a string`);
  const text = value.trim();
  if (text.length > maxLength) throw new HttpError(400, `"${field}" must be at most ${maxLength} characters`);
  return text === '' ? fallback : text;
}

/** Every API path also answers OPTIONS (the CORS preflight, handled before routing). */
function allowMethods(req: IncomingMessage, methods: readonly string[]): void {
  assertMethod(req, [...methods, 'OPTIONS']);
}

function enforceRateLimit(limiter: RateLimiter, key: string): void {
  const retryAfter = limiter.consume(key);
  if (retryAfter > 0) {
    throw new HttpError(429, 'too many requests, slow down', { 'Retry-After': String(retryAfter) });
  }
}

/** Whether `value` is an origin as `new URL(…).origin` writes it, which is the form that is signed. */
function isOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 300 || !/^https?:/.test(value)) return false;
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}

export function createApiHandler(ctx: ApiContext) {
  const createPolicy: CreatePolicy = !ctx.openCreate ? 'closed' : ctx.createKey === null ? 'open' : 'key';

  function sendHealth(res: ServerResponse): void {
    const health: ServerHealth = {
      ok: true,
      name: 'tandem',
      version: ctx.version,
      publicUrl: ctx.address().publicUrl,
      create: createPolicy,
    };
    sendJson(res, 200, health, { 'Cache-Control': 'no-store' });
  }

  /** Sign that this is the server at the address the client dialled, if that is one of its own. */
  async function sendIdentity(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Before the question is counted. A page of any website can have a visitor's browser send
    // requests here, but with this type only if it is let in (CORS).
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
      throw new HttpError(415, 'the body must be sent as application/json');
    }
    const direct = isDirectLocal(req, ctx.address().port);
    // The person at this computer is counted apart. Behind a proxy that adds no addresses all
    // visitors come from here as well, and one of them could use up what the host's editor needs.
    enforceRateLimit(ctx.identityLimiter, direct ? 'this computer' : clientIp(req, ctx.trustProxy));
    const { address, nonce } = await readJsonBody(req);
    if (!isOrigin(address)) {
      throw new HttpError(400, '"address" must be the origin this server was dialled at');
    }
    if (!isNonce(nonce)) throw new HttpError(400, '"nonce" must be 22 to 86 characters of base64url');
    const { publicUrl, port } = ctx.address();
    // The public address is signed whatever `Host` says, because proxies rewrite that. The local
    // one is asked about first: should somebody call it public, it still is not the same for all.
    const own = address === localAddress(port) ? direct : address === publicUrl;
    if (!own) throw new HttpError(421, 'this server does not know that it is reached at this address');
    // Whoever hears who this is sends links and keys to the address for a while. In a moment the
    // address is free, and they would go to whatever program takes it.
    if (ctx.stopping()) throw new HttpError(503, 'this server is stopping');
    sendJson(res, 200, ctx.identity.answer(address, nonce), { 'Cache-Control': 'no-store' });
  }

  /** The role a request has on a project by its token, or 401. Says nothing about the project. */
  function roleOf(req: IncomingMessage, query: URLSearchParams, projectId: string): Role {
    const payload = ctx.auth.verify(extractToken(req, query), projectId);
    if (!payload) {
      throw new HttpError(401, 'missing or invalid token for this project', { 'WWW-Authenticate': 'Bearer' });
    }
    return payload.r;
  }

  /** Token → 401, then a deleted project → 410 and existence → 404. Role checks are left to the route. */
  async function authenticate(
    req: IncomingMessage,
    query: URLSearchParams,
    projectId: string,
  ): Promise<Caller> {
    const role = roleOf(req, query, projectId);
    const meta = await ctx.projects.get(projectId);
    // Asked once the project has been looked for: it may have been deleted meanwhile, and then
    // that is the answer, not "not found".
    if (ctx.projects.isDeleted(projectId)) throw new HttpError(410, PROJECT_DELETED);
    if (!meta) throw new HttpError(404, 'project not found');
    return { role, meta };
  }

  /** Deletions under way, by project: a second request for the same one waits for the first. */
  const deletions = new Map<string, Promise<void>>();

  /**
   * Delete everything the server holds of a project. The record that it is deleted comes first.
   * From then on every request and connection for the project is refused, so what is still
   * running can be counted and waited for: the rooms are closed unsaved, with the reason, uploads
   * and downloads are cut off, a version on its way to the disk lands. Then the directory goes.
   * Each step can be repeated, and what a crash leaves undone is finished at the next start.
   */
  function removeProject(projectId: string): Promise<void> {
    let removal = deletions.get(projectId);
    if (!removal) {
      removal = (async () => {
        await ctx.projects.markDeleted(projectId);
        await ctx.rooms.discard(projectId, WS_CLOSE_PROJECT_DELETED, PROJECT_DELETED);
        await ctx.media.drop(projectId);
        await ctx.versions.settle(projectId);
        // The project is gone for everyone by now, and stays so. A file that cannot be removed at
        // the moment changes nothing about that, and is tried again (`removeLeftovers`).
        await ctx.projects.remove(projectId).catch((err: unknown) => {
          console.error(`[tandem] could not remove all files of project ${projectId}, still trying:`, err);
        });
      })().finally(() => deletions.delete(projectId));
      deletions.set(projectId, removal);
    }
    return removal;
  }

  async function deleteProject(
    req: IncomingMessage,
    res: ServerResponse,
    projectId: string,
    query: URLSearchParams,
  ): Promise<void> {
    const role = roleOf(req, query, projectId);
    const exists = await ctx.projects.exists(projectId);
    // Asked again, the owner gets the answer the first request got (or should have got, had it
    // gone through): the project is gone. Everyone else is told so as by any other route.
    const deleted = ctx.projects.isDeleted(projectId);
    if (deleted && role !== 'owner') throw new HttpError(410, PROJECT_DELETED);
    if (!deleted && !exists) throw new HttpError(404, 'project not found');
    if (role !== 'owner') throw new HttpError(403, `role "${role}" cannot delete the project`);
    enforceRateLimit(ctx.deleteLimiter, clientIp(req, ctx.trustProxy));
    await removeProject(projectId);
    sendEmpty(res, 204);
  }

  async function deleteVersion(
    req: IncomingMessage,
    res: ServerResponse,
    projectId: string,
    versionId: string,
    caller: Caller,
  ): Promise<void> {
    if (!canEdit(caller.role)) throw new HttpError(403, `role "${caller.role}" cannot delete versions`);
    enforceRateLimit(ctx.deleteLimiter, clientIp(req, ctx.trustProxy));
    // A version that is not there is as deleted as one that was: the answer is the same.
    if (await ctx.versions.remove(projectId, versionId)) ctx.projects.touch(projectId);
    sendEmpty(res, 204);
  }

  async function createProject(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!ctx.openCreate) throw new HttpError(403, 'project creation is disabled on this server');
    // Before the request is counted, so that a stranger without the key does not use up what the
    // person with it may do: behind some tunnels everybody comes from the same address.
    if (ctx.createKey !== null) {
      const key = bearerToken(req);
      if (key === null) {
        throw new HttpError(401, 'only its owner can store projects on this server', {
          'WWW-Authenticate': 'Bearer',
        });
      }
      if (!sameSecret(key, ctx.createKey)) throw new HttpError(403, 'this is not the key of this server');
    }
    enforceRateLimit(ctx.createLimiter, clientIp(req, ctx.trustProxy));
    const body = await readJsonBody(req);
    const name = textField(body, 'name', MAX_NAME_LENGTH, DEFAULT_PROJECT_NAME);
    const { id } = await ctx.projects.create(name);
    sendJson(res, 200, { id, token: ctx.auth.mint(id, 'owner') });
  }

  async function createInvite(
    req: IncomingMessage,
    res: ServerResponse,
    projectId: string,
    caller: Caller,
  ): Promise<void> {
    const allowed = invitableRoles(caller.role);
    if (allowed.length === 0) throw new HttpError(403, `role "${caller.role}" cannot create invites`);
    enforceRateLimit(ctx.inviteLimiter, clientIp(req, ctx.trustProxy));
    const { role } = await readJsonBody(req);
    if (!isRole(role)) throw new HttpError(400, '"role" must be one of editor, commenter, viewer');
    if (!allowed.includes(role)) throw new HttpError(403, `invites for role "${role}" cannot be created`);
    sendJson(res, 200, { token: ctx.auth.mint(projectId, role) });
  }

  async function createVersion(
    req: IncomingMessage,
    res: ServerResponse,
    projectId: string,
    caller: Caller,
  ): Promise<void> {
    if (!canEdit(caller.role)) throw new HttpError(403, `role "${caller.role}" cannot create versions`);
    const body = await readJsonBody(req);
    const name = textField(body, 'name', MAX_NAME_LENGTH, DEFAULT_VERSION_NAME);
    const author = textField(body, 'author', MAX_AUTHOR_LENGTH, '');
    enforceRateLimit(ctx.versionLimiter, `${projectId} ${caller.role === 'owner' ? 'owner' : 'others'}`);
    // Through the room, so the version reflects edits that have not reached the disk yet. The room
    // is held until the version is written, which may have to wait for others.
    const room = await ctx.rooms.acquire(projectId, 'project');
    try {
      const info = await ctx.versions.save(projectId, { name, author }, () => room.snapshotForVersion());
      ctx.projects.touch(projectId);
      sendJson(res, 200, info);
    } finally {
      room.release();
    }
  }

  async function sendVersion(res: ServerResponse, projectId: string, versionId: string): Promise<void> {
    const path = ctx.versions.binPath(projectId, versionId);
    let handle: FileHandle;
    try {
      handle = await open(path, 'r');
    } catch (err) {
      if (isNotFound(err)) throw new HttpError(404, 'version not found');
      throw err;
    }
    let streaming = false;
    try {
      const length = await checkedLength(handle);
      if (!length) {
        // Restored, it would be a project that nobody made, in the place of the one there is.
        console.error(`[tandem] ${path} is damaged: what it holds does not fit its checksum`);
        throw new HttpError(500, 'this version is damaged and cannot be restored');
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': length,
        // A version never changes once written.
        'Cache-Control': 'private, max-age=31536000, immutable',
      });
      streaming = true; // streamFile closes the handle
      await streamFile(res, handle, { start: 0, end: length - 1 });
    } finally {
      if (!streaming) await handle.close();
    }
  }

  async function route(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    query: URLSearchParams,
  ): Promise<void> {
    // ['', 'api', ...segments]; a single trailing slash is tolerated.
    const segments = pathname.split('/').slice(2);
    if (segments.length > 1 && segments[segments.length - 1] === '') segments.pop();
    const [collection, projectId, resource, resourceId] = segments;

    if (segments.length === 1 && collection === 'health') {
      allowMethods(req, ['GET', 'HEAD']);
      sendHealth(res);
      return;
    }
    if (segments.length === 1 && collection === 'identity') {
      allowMethods(req, ['POST']);
      await sendIdentity(req, res);
      return;
    }
    if (collection !== 'projects' || segments.length > 4) throw new HttpError(404, 'not found');

    if (segments.length === 1) {
      allowMethods(req, ['POST']);
      await createProject(req, res);
      return;
    }

    if (!isValidId(projectId)) throw new HttpError(400, 'invalid project id');

    if (segments.length === 2) {
      allowMethods(req, ['GET', 'DELETE']);
      if (req.method === 'DELETE') {
        await deleteProject(req, res, projectId, query);
        return;
      }
      const { role, meta } = await authenticate(req, query, projectId);
      // A refused WebSocket upgrade tells a browser nothing, so what would be refused is said here.
      const [project, review] = await Promise.all([
        ctx.rooms.availability(projectId, 'project'),
        ctx.rooms.availability(projectId, 'review'),
      ]);
      const info: ProjectInfo & { name: string } = {
        id: projectId,
        role,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        name: meta.name,
        docs: { project, review },
      };
      sendJson(res, 200, info, { 'Cache-Control': 'no-store' });
      return;
    }

    if (resource === 'invites' && segments.length === 3) {
      allowMethods(req, ['POST']);
      await createInvite(req, res, projectId, await authenticate(req, query, projectId));
      return;
    }

    if (resource === 'versions' && segments.length === 3) {
      allowMethods(req, ['GET', 'POST']);
      const caller = await authenticate(req, query, projectId);
      if (req.method === 'POST') await createVersion(req, res, projectId, caller);
      else sendJson(res, 200, await ctx.versions.list(projectId), { 'Cache-Control': 'no-store' });
      return;
    }

    if (resource === 'versions' && segments.length === 4) {
      if (!isValidId(resourceId)) throw new HttpError(400, 'invalid version id');
      allowMethods(req, ['GET', 'DELETE']);
      const caller = await authenticate(req, query, projectId);
      if (req.method === 'DELETE') await deleteVersion(req, res, projectId, resourceId, caller);
      else await sendVersion(res, projectId, resourceId);
      return;
    }

    if (resource === 'media' && segments.length === 4) {
      if (!isValidId(resourceId)) throw new HttpError(400, 'invalid asset id');
      allowMethods(req, ['GET', 'HEAD', 'PUT', 'DELETE']);
      const { role } = await authenticate(req, query, projectId);
      await ctx.media.handle(req, res, projectId, resourceId, role);
      return;
    }

    throw new HttpError(404, 'not found');
  }

  /** Entry point for every request whose path is `/api` or starts with `/api/`. Never rejects. */
  return async function handleApi(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    query: URLSearchParams,
  ): Promise<void> {
    applyCorsHeaders(res, ctx.corsOrigin);
    try {
      if (req.method === 'OPTIONS') {
        // CORS preflight. It carries no credentials, so it is answered for any path.
        sendEmpty(res, 204);
        return;
      }
      await route(req, res, pathname, query);
    } catch (err) {
      sendThrown(res, isFull(err) ? ctx.space.noRoom() : err);
    }
  };
}
