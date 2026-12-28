/**
 * The collaboration servers and what the editor says to them over HTTP (see @tandem/core
 * protocol.ts). Every address of a server is made here and nowhere else.
 *
 * An editor belongs to a server, its home, or it belongs to none and works with whichever server
 * a project names. The first is the one it was loaded from or was built for (`VITE_SERVER_URL`),
 * and is trusted as the page itself is. The second is the hosted editor (`VITE_SERVER_URL=none`).
 * The servers it meets are other people's computers, named by an address in a link, and that
 * address may belong to somebody else tomorrow. So each comes with the id it is known by for good,
 * and a link or a key of ours goes out only after the server there has shown that it has that id,
 * and only for as long as contact with it holds.
 */
import {
  checkIdentity,
  newNonce,
  isServerId,
  readServerHealth,
  serverOrigin,
  type DocKind,
  type ProjectInfo,
  type Role,
  type ServerHealth,
  type VersionInfo,
} from '@tandem/core';
import { isRole } from './access';
import { ANSWER_MS, heldBack } from './localNetwork';

/** The most a stranger's answer can be. The lists and documents of a large project stay far below. */
const JSON_MAX = 64 * 1024;
const VERSIONS_MAX = 1024 * 1024;
const VERSION_MAX = 64 * 1024 * 1024;
/** An error is shown as a line of text, whoever wrote it. */
const ERROR_MAX = 200;
/** How long the home server has to say that it is there. */
const HEALTH_MS = 2500;
/** How long a server that is not our own gets for an answer, and for the bytes of a saved version. */
const REQUEST_MS = 20_000;
const VERSION_MS = 120_000;
/**
 * Contact holds while a connection to the server is open. Without one it is taken to hold for this
 * long after the server showed who it is, which covers a few things being done one after another.
 */
const CONTACT_MS = 10_000;
/** A server that has just failed to show who it is is not asked again by the next in line. */
const FAILED_MS = 1000;

/** What a server is called where nobody has said whose it is. `serverName.ts` knows more. */
export const placeOf = ({ explicit }: { explicit: boolean }): string =>
  explicit ? 'the computer this project is on' : 'the server';

/** The server answered, and the answer was no. (A network failure is a plain `TypeError`.) */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /**
     * The answer was in the collaboration server's own words (`{ "error": … }`). An error page
     * that a proxy or a gateway in between made up carries the same kind of status, and says
     * nothing about what the server thinks of a link.
     */
    readonly answered: boolean,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Said of an answer that has no words of the server's own. Its number would tell nobody anything. */
const noAnswer = ({ explicit }: { explicit: boolean }): string =>
  `The ${explicit ? 'computer this project is on' : 'server'} could not do this just now. Try again in a moment.`;

/**
 * The server a project is on did not answer, or what answers there is not that server. A
 * `TypeError`, which is what a request without a connection ends in anyway.
 */
export class NotReached extends TypeError {
  /** Whoever knows whose server it is says it in their own words: see `serverName.ts`. */
  constructor(said = 'The computer this project is on cannot be reached right now.') {
    super(said);
    this.name = 'NotReached';
  }
}

/**
 * A response that will be the same however often the request is repeated: the server understood
 * and said no. Timeouts and rate limits are not that, and neither is anything it failed at itself.
 */
export const isRefusal = (status: number): boolean =>
  status >= 400 && status < 500 && status !== 408 && status !== 429;

/**
 * The server's answer to a project that its owner deleted, to whoever still holds a link to it.
 * Unlike any other refusal this one is for good: the project does not come back under its id.
 */
export const isDeleted = (err: unknown): boolean =>
  err instanceof ApiError && err.answered && err.status === 410;

/**
 * What asking a server who it is comes to. `other`: something that is a Tandem server, and not the
 * one that was meant. `unknown`: no answer to go by. Neither says anything about a link.
 */
export type Identity = 'same' | 'other' | 'unknown';

/**
 * Why a server could not be reached, or was not the one that was meant.
 *
 *  - `silent`: nothing answered.
 *  - `odd`: something answered, and not in the words of a Tandem server that is well.
 *  - `other`: another Tandem server is there.
 *  - `unaddressed`: a Tandem server is there that does not know it is reached at this address, and
 *    so does not say who it is.
 *  - `ask`: it is on this computer, and the browser would put a question to the person first.
 *  - `refused`: it is on this computer, and the browser has been told not to let this page there.
 *  - `insecure`: this page came over plain HTTP, where a server cannot be recognised.
 */
export type Trouble = 'silent' | 'odd' | 'other' | 'unaddressed' | 'ask' | 'refused' | 'insecure';

/** Whether this page can tell one server from another. It cannot when it came over plain HTTP. */
export const canRecogniseServers = (): boolean => !!globalThis.crypto?.subtle;

const errorOf = (body: unknown): string | null => {
  const said = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : null;
  return typeof said === 'string' ? said : null;
};

/** The body of an answer, if it is no longer than `most` bytes. A longer one is not read to its end. */
async function readAtMost(res: Response, most: number): Promise<Uint8Array | null> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const pieces: Uint8Array[] = [];
  let size = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > most) {
      void reader.cancel().catch(() => {});
      return null;
    }
    pieces.push(next.value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.byteLength;
  }
  return whole;
}

/** The JSON of a stranger's answer, or `undefined` when it is none, or more than it can be. */
async function readJson(res: Response, most: number): Promise<unknown> {
  const bytes = await readAtMost(res, most);
  if (!bytes) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return undefined;
  }
}

/** What the server says is wrong, in its own words, or `null` when the answer is not one of its own. */
export async function errorIn(res: Response): Promise<string | null> {
  return errorOf(await readJson(res, JSON_MAX).catch(() => null));
}

/**
 * Ask whoever answers at `address` which server it is. Nothing secret goes out with the question:
 * a word made up for it, which only the server that holds the key can sign.
 */
export async function whoAnswers(
  address: string,
  limit: AbortSignal = AbortSignal.timeout(ANSWER_MS),
): Promise<{ id: string } | { trouble: Trouble }> {
  if (!canRecogniseServers()) return { trouble: 'insecure' };
  const nonce = newNonce();
  let status: number;
  let body: unknown;
  try {
    const res = await fetch(`${address}/api/identity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address, nonce }),
      redirect: 'error',
      credentials: 'omit',
      signal: limit,
    });
    status = res.status;
    body = await readJson(res, JSON_MAX);
  } catch {
    return { trouble: 'silent' };
  }
  if (status === 200) {
    const { server, signature } = (body ?? {}) as Record<string, unknown>;
    if (typeof server !== 'string' || typeof signature !== 'string') return { trouble: 'odd' };
    // An answer that is one and does not hold comes from someone who is not who they say.
    const id = await checkIdentity(body, address, nonce);
    return id === null ? { trouble: 'other' } : { id };
  }
  if (errorOf(body) === null) return { trouble: 'odd' };
  if (status === 421) return { trouble: 'unaddressed' };
  // Our own server understands the question. One from before there was one is not one we know.
  return { trouble: status === 400 || status === 404 ? 'other' : 'odd' };
}

/** One collaboration server: whether it is there, and everything that is asked of it. */
export class Server {
  /** Why it could not be reached the last time it was asked who it is; `null` when it could. */
  trouble: Trouble | null = null;

  private known: Promise<ServerHealth | null> | null = null;
  /** The server has shown who it is, and nothing has gone wrong since. */
  private shown = false;
  private shownAt = -Infinity;
  private failedAt = -Infinity;
  /** Counts the times contact was lost, for an answer that was on its way when it was. */
  private era = 0;
  /** Connections to it that are open. */
  private rooms = 0;
  private asking: Promise<Identity> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    /** Its address, without a slash at the end. `''` is the origin this page came from. */
    readonly base: string,
    /** The id it must have; `null` for the home server, which needs none. */
    readonly serverId: string | null,
  ) {}

  /** It is one of those that have to show who they are. */
  get explicit(): boolean {
    return this.serverId !== null;
  }

  // ──────────────────────────────────────────────────────── who it is ──

  /** Hear when contact with it is lost, and when it holds again. The home server says nothing. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Contact holds: as far as this page can know, what is sent there reaches the server that is meant.
   *
   * What that promises: nothing secret goes to an address before the server there has shown who it
   * is, and nothing from the moment on that the page hears of anything gone wrong with it. That is a
   * connection that closed or did not come about, and a request that got no proper answer.
   *
   * What it does not: that the server is there at this very moment. A page hears a little late that a
   * connection has closed, and that one has died without a word only when nothing has come through
   * it for some 25 seconds (`Pulse`). Without a connection the last answer is believed for
   * `CONTACT_MS`. A request made in that time goes to whoever has the address by then, link and all.
   * Asking before each one would make that time shorter and not end it: the answer and the request
   * after it are two trips over the network.
   */
  get inContact(): boolean {
    if (!this.explicit) return true;
    return this.shown && (this.rooms > 0 || Math.abs(Date.now() - this.shownAt) < CONTACT_MS);
  }

  /**
   * Make sure that the server is the one that is meant. It is asked unless contact holds. With
   * `limit`, somebody has pressed for it: the browser may then put its question about programs on
   * this computer, and the time is what the limit says. By itself the editor never raises it.
   */
  identify(limit?: AbortSignal): Promise<Identity> {
    if (this.inContact) return Promise.resolve('same');
    if (limit) return this.ask(limit);
    if (this.trouble && Math.abs(Date.now() - this.failedAt) < FAILED_MS)
      return Promise.resolve(this.trouble === 'other' ? 'other' : 'unknown');
    this.asking ??= this.ask().finally(() => (this.asking = null));
    return this.asking;
  }

  private async ask(limit?: AbortSignal): Promise<Identity> {
    const held = limit ? null : await heldBack(this.base);
    if (held) return this.failed(held);
    // An answer that was on its way while contact was lost may be from before that. A connection
    // that comes and goes faster than it can be asked about is no contact.
    for (let tries = 0; tries < 3; tries++) {
      const { era } = this;
      const answer = await whoAnswers(this.base, limit);
      if ('trouble' in answer || answer.id !== this.serverId) {
        // What is still on its way to an earlier question is about somebody who has gone since.
        this.era++;
        return this.failed('trouble' in answer ? answer.trouble : 'other');
      }
      if (era !== this.era) continue;
      this.trouble = null;
      this.shown = true;
      this.shownAt = Date.now();
      this.tell();
      return 'same';
    }
    return this.failed('silent');
  }

  private failed(trouble: Trouble): Identity {
    this.trouble = trouble;
    this.failedAt = Date.now();
    this.shown = false;
    this.tell();
    return trouble === 'other' ? 'other' : 'unknown';
  }

  /** It has shown who it is, and nothing has gone wrong since, however long ago that was. */
  get sure(): boolean {
    return !this.explicit || this.shown;
  }

  /** Something went wrong with it: whoever is there next has to show who they are first. */
  lose(): void {
    if (!this.explicit) return;
    this.era++;
    if (!this.shown) return;
    this.shown = false;
    this.tell();
  }

  private tell(): void {
    for (const fn of Array.from(this.listeners)) fn();
  }

  /** A connection to it has opened: contact holds for as long as that does. */
  roomOpened(): void {
    this.rooms++;
  }

  /**
   * An attempt at a connection came to nothing. The server may have no place for it, or may be gone
   * since it showed who it is, and a page is not told which. So whoever is there shows it once more
   * before anything else secret goes out, unless another connection is open.
   */
  roomFailed(): void {
    this.shownAt = -Infinity;
  }

  /** A connection to it has closed, whoever closed it. */
  roomClosed(): void {
    this.rooms--;
    this.lose();
  }

  // ───────────────────────────────────────────────────────── requests ──

  /**
   * One request. `secret` says that it carries a link or the create key. The home server is asked as
   * the page's own origin always was; any other is followed nowhere else, gets no cookies, and
   * is sent a secret only after it has shown who it is.
   */
  private async dial(url: string, init: RequestInit, secret: boolean): Promise<Response> {
    if (!this.explicit) return fetch(url, init);
    // Looked at in the same breath as the request goes out: contact may have been lost again while
    // the answer to who is there was on its way through the page.
    while (secret && !this.inContact) if ((await this.identify()) !== 'same') throw new NotReached();
    init.signal?.throwIfAborted();
    let res: Response;
    try {
      res = await fetch(url, { ...init, redirect: 'error', credentials: 'omit' });
    } catch (err) {
      throw this.interrupted(err, init.signal);
    }
    // The server says no in JSON. An error page is somebody else's, in its place or in front of it.
    if (!res.ok && !/^application\/json\b/i.test(res.headers.get('Content-Type') ?? '')) this.lose();
    return res;
  }

  /** What a request that brought nothing is thrown as. One that was given up on here says nothing. */
  private interrupted(err: unknown, signal: AbortSignal | null | undefined): unknown {
    const late = (signal?.reason as { name?: unknown } | undefined)?.name === 'TimeoutError';
    if (signal?.aborted && !late) return err;
    this.lose();
    return late ? err : new NotReached();
  }

  /** What an answer that is not one of ours is thrown as. */
  private nonsense(): NotReached {
    this.lose();
    return new NotReached();
  }

  private limited(signal: AbortSignal | undefined, ms: number): AbortSignal | undefined {
    if (!this.explicit) return signal;
    const limit = AbortSignal.timeout(ms);
    return signal ? AbortSignal.any([signal, limit]) : limit;
  }

  /** Ask the server; an answer that is not a yes is thrown as an `ApiError`. */
  private async send(path: string, token: string | null, init: RequestInit = {}): Promise<Response> {
    const signal = this.limited(init.signal ?? undefined, REQUEST_MS);
    const res = await this.dial(
      `${this.base}${path}`,
      {
        ...init,
        ...(signal && { signal }),
        headers: {
          ...(init.body ? { 'Content-Type': 'application/json' } : null),
          ...(token ? { Authorization: `Bearer ${token}` } : null),
          ...init.headers,
        },
      },
      token !== null,
    );
    if (!res.ok) {
      const body = await (this.explicit ? readJson(res, JSON_MAX) : res.json()).catch(() => null);
      const said = errorOf(body);
      if (said === null) this.lose();
      const text = said ?? noAnswer(this);
      throw new ApiError(this.explicit ? text.slice(0, ERROR_MAX) : text, res.status, said !== null);
    }
    return res;
  }

  /** The same for an answer in JSON. A stranger's is let in only when `fits` finds in it what was asked. */
  private async call<T>(
    path: string,
    token: string | null,
    init: RequestInit,
    fits: (body: Partial<T>) => boolean,
    most = JSON_MAX,
  ): Promise<T> {
    const res = await this.send(path, token, init);
    if (!this.explicit) return (await res.json()) as T;
    const body = await readJson(res, most).catch((err: unknown) => {
      throw this.interrupted(err, init.signal);
    });
    if (typeof body !== 'object' || body === null || !fits(body as Partial<T>)) throw this.nonsense();
    return body as T;
  }

  // ─────────────────────────────────────────────────────────── server ──

  /** What the server says of itself, or `null` when none is reachable. Cached; `force` asks again. */
  health(force = false): Promise<ServerHealth | null> {
    if (!this.known || force) this.known = this.askHealth();
    return this.known;
  }

  private async askHealth(): Promise<ServerHealth | null> {
    try {
      // The address it names goes into links, so it is not taken from just anybody who answers.
      if ((await this.identify()) !== 'same') return null;
      const signal = AbortSignal.timeout(this.explicit ? ANSWER_MS : HEALTH_MS);
      const res = await this.dial(`${this.base}/api/health`, { signal }, false);
      if (!res.ok) return null;
      const health = readServerHealth(
        await (this.explicit ? readJson(res, JSON_MAX) : res.json().catch(() => null)),
      );
      if (!health) this.lose();
      return health;
    } catch {
      return null;
    }
  }

  /**
   * Whether the server takes this create key. There is no question for that alone, so a project is
   * asked for that no server makes, its name being a number: a server that finds fault with
   * the name has let the key pass, and nothing was made. `null` when it did not say.
   */
  async takesKey(key: string): Promise<boolean | null> {
    try {
      await this.send('/api/projects', key, { method: 'POST', body: JSON.stringify({ name: 0 }) });
      return true;
    } catch (err) {
      if (!(err instanceof ApiError) || !err.answered) return null;
      if (err.status === 401 || err.status === 403) return false;
      return err.status === 400 ? true : null;
    }
  }

  // ───────────────────────────────────────────────────────── projects ──

  /** `key` is the create key, for a server that makes projects only for whoever holds it. */
  createProject(name: string, key: string | null = null): Promise<{ id: string; token: string }> {
    return this.call(
      '/api/projects',
      key,
      { method: 'POST', body: JSON.stringify({ name }) },
      (made) => isProjectId(made.id) && isToken(made.token),
    );
  }

  projectInfo(id: string, token: string, signal?: AbortSignal): Promise<ProjectInfo> {
    return this.call(`/api/projects/${id}`, token, { signal }, (info) => isRole(info.role));
  }

  /**
   * Delete a project from the server, for everyone: the owner's link is the only one that may.
   * Asked a second time, the server answers as it did the first.
   */
  async deleteProject(id: string, token: string, signal?: AbortSignal): Promise<void> {
    await this.send(`/api/projects/${id}`, token, { method: 'DELETE', signal });
  }

  invite(id: string, token: string, role: Role): Promise<{ token: string }> {
    return this.call(
      `/api/projects/${id}/invites`,
      token,
      { method: 'POST', body: JSON.stringify({ role }) },
      (invite) => isToken(invite.token),
    );
  }

  // ───────────────────────────────────────────────────────── versions ──

  versions(id: string, token: string): Promise<VersionInfo[]> {
    return this.call<VersionInfo[]>(
      `/api/projects/${id}/versions`,
      token,
      {},
      (all) => Array.isArray(all) && all.every(isVersion),
      VERSIONS_MAX,
    );
  }

  saveVersion(id: string, token: string, name: string, author: string): Promise<VersionInfo> {
    return this.call<VersionInfo>(
      `/api/projects/${id}/versions`,
      token,
      { method: 'POST', body: JSON.stringify({ name, author }) },
      isVersion,
    );
  }

  async versionData(id: string, token: string, versionId: string): Promise<Uint8Array> {
    const signal = this.limited(undefined, VERSION_MS);
    const res = await this.dial(
      `${this.base}/api/projects/${id}/versions/${step(versionId)}`,
      { headers: { Authorization: `Bearer ${token}` }, ...(signal && { signal }) },
      true,
    );
    if (!res.ok) {
      const said = await errorIn(res);
      throw new ApiError(said ?? noAnswer(this), res.status, said !== null);
    }
    if (!this.explicit) return new Uint8Array(await res.arrayBuffer());
    const data = await readAtMost(res, VERSION_MAX).catch((err: unknown) => {
      throw this.interrupted(err, signal);
    });
    if (!data) throw new Error('Could not load version (it is too large)');
    return data;
  }

  /** Delete a version. One that is already gone is deleted all the same. */
  async deleteVersion(id: string, token: string, versionId: string): Promise<void> {
    await this.send(`/api/projects/${id}/versions/${step(versionId)}`, token, { method: 'DELETE' });
  }

  // ───────────────────────────────────────────────── media and rooms ──

  private mediaPath(id: string, assetId: string): string {
    return `${this.base}/api/projects/${id}/media/${step(assetId)}`;
  }

  /**
   * The address of a file, with the link in it. What asks for it has to do so through `fetch` of
   * this object. A player element cannot, so it is given one only while contact holds.
   */
  mediaUrl(id: string, assetId: string, token: string): string {
    return `${this.mediaPath(id, assetId)}?t=${encodeURIComponent(token)}`;
  }

  /** How the engine is to ask for a `mediaUrl`; `undefined` where plain `fetch` will do. */
  get fetch(): typeof fetch | undefined {
    return this.explicit ? this.asked : undefined;
  }

  private readonly asked: typeof fetch = (input, init) =>
    this.dial(input instanceof Request ? input.url : String(input), init ?? {}, true);

  /**
   * The bytes of a file, from the first to the last. They are to go past the browser's cache: while
   * an answer is being written to it, Chromium has everybody else who asks for the same address wait,
   * 20 seconds long, and that is the player, for the part it is to play now.
   */
  getMedia(id: string, assetId: string, token: string, signal: AbortSignal): Promise<Response> {
    return this.dial(this.mediaUrl(id, assetId, token), { signal, cache: 'no-store' }, true);
  }

  /** Ask how much of a file the server holds. It answers for one that is not there, too. */
  probeMedia(id: string, assetId: string, token: string, signal?: AbortSignal): Promise<Response> {
    return this.dial(
      `${this.mediaPath(id, assetId)}?probe`,
      {
        method: 'HEAD',
        headers: { Authorization: `Bearer ${token}` },
        signal: this.limited(signal, REQUEST_MS),
      },
      true,
    );
  }

  /** Send a piece of a file, to be added at `offset` of `total` bytes. */
  putMedia(
    id: string,
    assetId: string,
    token: string,
    piece: { offset: number; total: number; mime: string; body: Blob },
    signal: AbortSignal,
  ): Promise<Response> {
    return this.dial(
      this.mediaPath(id, assetId),
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Upload-Offset': String(piece.offset),
          'Upload-Length': String(piece.total),
          'Content-Type': piece.mime,
        },
        body: piece.body,
        signal,
      },
      true,
    );
  }

  private roomUrl(id: string, kind: DocKind, token: string): string {
    const origin = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
    const base = this.base ? this.base.replace(/^http/, 'ws') : origin;
    return `${base}/ws/${id}/${kind}?t=${encodeURIComponent(token)}`;
  }

  /**
   * Where a document of a project is kept in step: the address, or for a server that has to show
   * who it is, a function that finds out before every connection and gives `null` for now is
   * not the time.
   */
  room(id: string, kind: DocKind, token: string): string | (() => Promise<string | null>) {
    const url = this.roomUrl(id, kind, token);
    if (!this.explicit) return url;
    return async () => ((await this.identify()) === 'same' ? url : null);
  }
}

const isProjectId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);

/**
 * An id as a part of an address. The ids of files stand in the project, where anybody who may edit
 * can write what they like, and `../` in one would lead the request, with the link in it, somewhere
 * else on the server. No server keeps anything under such an id, nor under this name for it.
 */
const step = (id: string): string => (isProjectId(id) ? id : '-');

/** Whether a text is written like a token. It goes into addresses and into links to other people. */
const isToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,900}\.[A-Za-z0-9_-]{1,100}$/.test(value);

const isVersion = (v: Partial<VersionInfo> | null | undefined): boolean =>
  isProjectId(v?.id) &&
  typeof v?.name === 'string' &&
  typeof v.author === 'string' &&
  Number.isFinite(v.createdAt);

// ──────────────────────────────────────────────────── the servers there are ──

const configured = (): string | undefined => import.meta.env.VITE_SERVER_URL as string | undefined;

/**
 * Whether this is the hosted editor, which has no server of its own. There, and only there,
 * projects name the server they are on.
 */
export const isHosted = (): boolean => configured() === 'none';

let home: Server | null = null;

/** The server this editor belongs to, or `null` in the hosted editor. */
export function homeServer(): Server | null {
  if (isHosted()) return null;
  home ??= new Server((configured() ?? '').replace(/\/$/, ''), null);
  return home;
}

const others = new Map<string, Server>();

/**
 * The server with this id at this address (as `serverOrigin` writes it). There is one object for
 * each, so that what one part of the editor finds out about it holds for all of them.
 */
export function serverAt(base: string, serverId: string): Server {
  const key = `${base} ${serverId}`;
  let server = others.get(key);
  if (!server) others.set(key, (server = new Server(base, serverId)));
  return server;
}

/**
 * The server a link or a project's entry belongs to: the home server where there is one, and
 * otherwise the one it names. `null` when it names none that can be asked.
 */
export function serverOf(at: { server?: string | null; serverId?: string | null }): Server | null {
  const mine = homeServer();
  if (mine) return mine;
  const base = serverOrigin(at.server);
  return base && isServerId(at.serverId) ? serverAt(base, at.serverId) : null;
}
