/**
 * A stand-in for GitHub Pages: a plain file server that treats the hosted build the way Pages does,
 * so that a test meets the same surprises. Nothing of ours is in its headers (so no policy but the
 * one in the page), every file may be kept for ten minutes, an address that is not there is a 404
 * with the site's own page for it, never the editor, and the site stands under the repository's
 * name on an origin it shares with others.
 *
 * Not copied: compression, HTTP/2 and the ten minutes it can take until Pages' own cache lets go
 * of a file. The headers are as Pages sent them when this was written.
 */
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';

/** What Pages calls the files of the build. A name it has no type for is `application/octet-stream`. */
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.sh': 'application/x-sh',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
};

export interface Certificate {
  /** Both as PEM. A program on this computer takes the certificate as one of its authorities. */
  key: string;
  cert: string;
  /** What Chromium knows the key by, see `pagesBrowserArgs`. */
  spki: string;
}

export interface PagesOptions {
  /** The folder `pnpm build:hosted` wrote. */
  dir: string;
  /** The path of the build's `--url`. */
  base?: string;
  /** Left out, the system chooses one. */
  port?: number;
  /** The name in the addresses. The server itself listens on 127.0.0.1, whatever it is called. */
  host?: string;
  /** With one the site is on https, as it is on Pages. */
  certificate?: Certificate;
}

export interface Pages {
  /** Where the site is, with its slash at the end. */
  url: string;
  port: number;
  /** Every request so far, as `GET /co-video/app/ 200`. */
  requests: string[];
  /** Publishes another build in place of the one before it, all at once, as a deploy does. */
  publish(dir: string): void;
  close(): Promise<void>;
}

/** Starts the server. Close it when the test is over. */
export async function startPages(options: PagesOptions): Promise<Pages> {
  const base = options.base ?? '/co-video/';
  const host = options.host ?? 'localhost';
  let root = resolve(options.dir);
  const requests: string[] = [];

  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const { pathname, search } = new URL(req.url ?? '/', 'http://pages');
    const plain = { 'Access-Control-Allow-Origin': '*', Server: 'GitHub.com' };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, plain).end();
      return;
    }
    // Another project of the account, or none: not this site's affair, nor its 404 page's.
    if (`${pathname}/` !== base && !pathname.startsWith(base)) {
      res.writeHead(404, { ...plain, 'Content-Type': TYPES['.html'] }).end('<h1>404</h1>');
      return;
    }
    const target = resolve(root, `.${sep}${decodeURIComponent(pathname.slice(base.length))}`);
    const inside = target === root || target.startsWith(root + sep);
    const isFolder =
      inside &&
      (await stat(target).then(
        (info) => info.isDirectory(),
        () => false,
      ));
    if (isFolder && !pathname.endsWith('/')) {
      res.writeHead(301, { ...plain, Location: `${origin}${pathname}/${search}` }).end();
      return;
    }
    const candidates = !inside
      ? []
      : isFolder
        ? [join(target, 'index.html')]
        : pathname.endsWith('/')
          ? []
          : [target, `${target}.html`];
    let body: Buffer | null = null;
    let type = TYPES['.html']!;
    for (const file of candidates) {
      body = await readFile(file).catch(() => null);
      if (!body) continue;
      type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
      break;
    }
    if (!body) {
      const missing = await readFile(join(root, '404.html')).catch(() => Buffer.from('<h1>404</h1>'));
      res.writeHead(404, { ...plain, 'Content-Type': type, 'Content-Length': missing.length });
      res.end(req.method === 'HEAD' ? undefined : missing);
      return;
    }
    const etag = `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"`;
    const headers = {
      ...plain,
      'Content-Type': type,
      'Cache-Control': 'max-age=600',
      ETag: etag,
      'Accept-Ranges': 'bytes',
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers).end();
      return;
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    const from = range ? Number(range[1]) : 0;
    const to = range?.[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    if (range && (from > to || from >= body.length)) {
      res.writeHead(416, { ...plain, 'Content-Range': `bytes */${body.length}` }).end();
      return;
    }
    const part = body.subarray(from, to + 1);
    res.writeHead(range ? 206 : 200, {
      ...headers,
      'Content-Length': part.length,
      ...(range ? { 'Content-Range': `bytes ${from}-${to}/${body.length}` } : null),
    });
    res.end(req.method === 'HEAD' ? undefined : part);
  };

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    res.on('finish', () => requests.push(`${req.method} ${req.url} ${res.statusCode}`));
    answer(req, res).catch(() => res.writeHead(400).end());
  };
  const server = options.certificate
    ? createHttpsServer(options.certificate, handle)
    : createHttpServer(handle);
  await new Promise<void>((done, failed) => {
    server.once('error', failed);
    server.listen(options.port ?? 0, '127.0.0.1', done);
  });
  const { port } = server.address() as AddressInfo;
  const origin = `${options.certificate ? 'https' : 'http'}://${host}:${port}`;

  return {
    url: `${origin}${base}`,
    port,
    requests,
    publish: (dir) => void (root = resolve(dir)),
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

/** A certificate for the given names that nobody has signed, made with this machine's openssl. */
export function makeCertificate(names: readonly string[]): Certificate {
  const dir = mkdtempSync(join(tmpdir(), 'tandem-cert-'));
  try {
    const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
    execFileSync(
      'openssl',
      // prettier-ignore
      ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '2',
        '-subj', '/CN=Tandem test', '-addext', `subjectAltName=${names.map((name) => `DNS:${name}`).join(',')}`,
        '-keyout', key, '-out', cert],
      { stdio: 'pipe' },
    );
    const pem = readFileSync(cert, 'utf8');
    const publicKey = new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' });
    const spki = createHash('sha256').update(publicKey).digest('base64');
    return { key: readFileSync(key, 'utf8'), cert: pem, spki };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * How Chromium has to be started to meet the site as it would meet Pages, and the addresses of quick
 * tunnels as it would meet Cloudflare. `ports` are where the two are on this computer.
 *
 * The certificate nobody signed counts as a good one, under any name. A context's
 * `ignoreHTTPSErrors` and `--ignore-certificate-errors` only look away: with those a service worker
 * is not registered, or nothing is put into the browser's cache, and both are what is tested here.
 *
 * And the two ports count as places on the internet, so that the browser asks before a page may reach
 * `localhost`, and does not ask for what is at the end of a tunnel.
 *
 * Any other name leads nowhere, whatever a page asks for: no test reaches the real internet.
 */
export const pagesBrowserArgs = (
  ports: { pages: number; tunnels: number },
  certificate: Certificate,
): string[] => [
  `--ignore-certificate-errors-spki-list=${certificate.spki}`,
  `--ip-address-space-overrides=${[ports.pages, ports.tunnels].map((port) => `127.0.0.1:${port}=public`).join()}`,
  `--host-resolver-rules=MAP *.trycloudflare.com 127.0.0.1:${ports.tunnels}, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE *.localhost, EXCLUDE 127.0.0.1`,
  // Where the system names a proxy, that one would be handed the names as they are, and look for them
  // on the real internet. `--no-proxy-server` does not keep the headless browser from it.
  '--proxy-server=direct://',
];
