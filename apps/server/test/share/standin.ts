/**
 * Stand-ins for what the share command talks to: the internet (Cloudflare's end of a tunnel, and
 * GitHub), the cloudflared program and the program that opens a browser.
 */
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { makeCertificate } from './certificate';

const HERE = dirname(fileURLToPath(import.meta.url));

/** What the fake cloudflared does at one start. */
export interface TunnelRun {
  /** The name it gets, without the domain. Left out: it never gets one. */
  name?: string;
  /** Seconds after which it ends by itself. */
  endsAfter?: number;
  /** It does not end when it is asked to. */
  deaf?: boolean;
  /** Further lines it prints before it has its address, and after. */
  says?: string[];
  later?: string[];
}

/** A tar archive with one file in it, as cloudflared comes for macOS. `owner` is the number of a user. */
export function tarWith(name: string, content: Buffer, owner = 0): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write('0000755\0', 100);
  for (const at of [108, 116]) header.write(`${owner.toString(8).padStart(7, '0')}\0`, at);
  header.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('        ', 148);
  header.write('0', 156);
  header.write('ustar\0', 257);
  const sum = header.reduce((all, byte) => all + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  const padding = Buffer.alloc((512 - (content.length % 512)) % 512);
  return Buffer.concat([header, content, padding, Buffer.alloc(1024)]);
}

const FAKE_CLOUDFLARED = `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const { runs, starts } = JSON.parse(process.env.FAKE_CLOUDFLARED);
let before = 0;
try { before = readFileSync(starts, 'utf8').split('\\n').length - 1; } catch {}
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('cloudflared version 2026.1.0'); process.exit(0); }
const set = Object.keys(process.env).filter((name) => name.startsWith('TUNNEL_'));
appendFileSync(starts, JSON.stringify({ pid: process.pid, args, set }) + '\\n');
const run = runs[Math.min(before, runs.length - 1)];
const say = (line) => process.stderr.write('2026-01-01T00:00:00Z ' + line + '\\n');
say('INF Thank you for trying Cloudflare Tunnel. See https://www.cloudflare.com/website-terms/');
say('INF Requesting new quick Tunnel on trycloudflare.com...');
say('ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": EOF');
for (const line of run.says ?? []) say(line);
if (run.name) {
  say('INF +--------------------------------------------------------------------------+');
  say('INF |  https://' + run.name + '.trycloudflare.com                                  |');
  say('INF +--------------------------------------------------------------------------+');
}
for (const line of run.later ?? []) say(line);
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => { if (!run.deaf) process.exit(0); });
}
setTimeout(() => process.exit(1), (run.endsAfter ?? 100) * 1000);
`;

/** Keeps its argument, so that a test can open the address as the browser would. */
const FAKE_XDG_OPEN = `#!${process.execPath}
require('node:fs').appendFileSync(process.env.FAKE_OPENED, process.argv.slice(2).join(' ') + '\\n');
process.exit(Number(process.env.FAKE_OPEN_CODE ?? 0));
`;

async function writeProgram(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  await chmod(path, 0o755);
}

const hostOf = (req: IncomingMessage): string => (req.headers.host ?? '').replace(/:\d+$/, '');
/** Which tunnel a request goes through. */
const nameOf = (req: IncomingMessage): string => hostOf(req).split('.')[0];

const readLines = async (path: string): Promise<string[]> =>
  (await readFile(path, 'utf8').catch(() => '')).split('\n').filter(Boolean);

/** What GitHub has to offer, by the test. */
export interface Release {
  /** `sha256:…`, left out when the release does not say. By default the right one. */
  digest?: string | null;
  /** The status the API answers with instead of the release. */
  refused?: number;
  /** The program that is downloaded. By default the fake cloudflared. */
  program?: string;
  /** Where the release says its files are. By default where they are. */
  downloads?: string;
}

export interface StandInOptions {
  /** Where it listens. Left out, the system chooses. */
  port?: number;
  /** One that is good for the names it is asked by. Left out, it makes one. */
  certificate?: { cert: string; key: string };
}

export class StandIn {
  /** Host and path of every request that reached it, besides those through a tunnel. */
  readonly asked: string[] = [];
  release: Release = {};
  /** Names whose tunnel is dead: Cloudflare answers for them itself. */
  readonly dead = new Set<string>();
  /** Resolves when files go through whole again: see `holdFiles`. */
  private held: Promise<void> | null = null;

  private constructor(
    private readonly dir: string,
    private readonly server: ReturnType<typeof createServer>,
    private readonly certPath: string,
    /** Where the tunnels lead to. */
    readonly target: number,
  ) {}

  static async start(dir: string, target: number, options: StandInOptions = {}): Promise<StandIn> {
    const names = ['*.trycloudflare.com', 'api.github.com', 'github.com', 'objects.example', 'localhost'];
    const { cert, key } = options.certificate ?? makeCertificate(names);
    const certPath = join(dir, 'authority.pem');
    await writeFile(certPath, cert);
    const server = createServer({ cert, key });
    const standIn = new StandIn(dir, server, certPath, target);
    server.on('request', (req: IncomingMessage, res: ServerResponse) => standIn.answer(req, res));
    server.on('upgrade', (req: IncomingMessage, socket, head: Buffer) => {
      if (standIn.dead.has(nameOf(req))) {
        socket.end('HTTP/1.1 530 \r\nConnection: close\r\n\r\n');
        return;
      }
      const to = connect(target, '127.0.0.1', () => {
        const lines = [`${req.method} ${req.url} HTTP/1.1`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
        }
        to.write(`${lines.join('\r\n')}\r\nX-Forwarded-For: 203.0.113.9\r\n\r\n`);
        to.write(head);
        socket.pipe(to).pipe(socket);
      });
      // The browser answers a goodbye with its own. Unread, it would keep the connection open, and
      // `close` waiting, for good.
      to.on('close', () => socket.resume());
      to.on('error', () => socket.destroy());
      socket.on('error', () => to.destroy());
    });
    await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
    return standIn;
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  /**
   * From now on the line is so slow that no file gets through a tunnel whole: a first piece of it
   * arrives, and the rest when what is returned here is called. What asks for a part of a file gets it.
   */
  holdFiles(): () => void {
    let letGo = (): void => undefined;
    this.held = new Promise((resolve) => (letGo = resolve));
    return () => {
      this.held = null;
      letGo();
    };
  }

  private answer(req: IncomingMessage, res: ServerResponse): void {
    const host = hostOf(req);
    if (host.endsWith('.trycloudflare.com') || host === 'localhost') {
      this.tunnel(nameOf(req), req, res);
      return;
    }
    this.asked.push(`${host}${req.url}`);
    void this.github(host, req.url ?? '', res);
  }

  private tunnel(name: string, req: IncomingMessage, res: ServerResponse): void {
    const gone = (): void =>
      void res.writeHead(530, { 'Content-Type': 'text/html' }).end('<h1>Error 1033</h1>');
    if (this.dead.has(name)) return gone();
    const headers = { ...req.headers, 'x-forwarded-for': '203.0.113.9', 'cf-connecting-ip': '203.0.113.9' };
    const { method, url: path } = req;
    const on = request({ host: '127.0.0.1', port: this.target, method, path, headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      const { held } = this;
      if (!held || method !== 'GET' || !path?.includes('/media/') || req.headers.range) {
        answer.pipe(res);
        return;
      }
      answer.once('data', (piece: Buffer) => {
        answer.pause();
        res.write(piece);
        void held.then(() => answer.pipe(res));
      });
      res.on('close', () => answer.destroy());
    });
    on.on('error', gone);
    req.pipe(on);
  }

  /** The files of a release, each of which is the fake cloudflared in the form of that system. */
  private async github(host: string, path: string, res: ServerResponse): Promise<void> {
    const program = Buffer.from(this.release.program ?? FAKE_CLOUDFLARED);
    const names = ['linux-amd64', 'linux-arm64', 'linux-arm', 'darwin-arm64.tgz', 'darwin-amd64.tgz'];
    const files = new Map(
      names.map((name) => [
        `cloudflared-${name}`,
        name.endsWith('.tgz') ? gzipSync(tarWith('cloudflared', program)) : program,
      ]),
    );
    const releases = '/cloudflare/cloudflared/releases';
    if (host === 'api.github.com' && path === `/repos${releases}/latest`) {
      if (this.release.refused) {
        res.writeHead(this.release.refused).end('{"message":"API rate limit exceeded"}');
        return;
      }
      const assets = [...files].map(([name, content]) => ({
        name,
        browser_download_url: `${this.release.downloads ?? `https://github.com${releases}`}/download/2026.1.0/${name}`,
        digest:
          this.release.digest === undefined
            ? `sha256:${createHash('sha256').update(content).digest('hex')}`
            : this.release.digest,
      }));
      res.end(JSON.stringify({ tag_name: '2026.1.0', assets }));
      return;
    }
    const wanted = /^\/cloudflare\/cloudflared\/releases\/(?:latest\/download|download\/2026\.1\.0)\/(.+)$/;
    const name = host === 'github.com' ? wanted.exec(path)?.[1] : undefined;
    if (name) {
      // As GitHub does it: the file itself is on another host.
      res.writeHead(302, { Location: `https://objects.example/${name}` }).end();
      return;
    }
    const content = host === 'objects.example' ? files.get(path.slice(1)) : undefined;
    if (content) res.writeHead(200, { 'Content-Length': content.length }).end(content);
    else res.writeHead(404).end();
  }

  /**
   * The environment for the command: a home of its own, a `PATH` with nothing but `programs` on
   * it, and everything it may want from the internet at hand here.
   */
  async environment({
    runs = [{ name: 'quiet-lake-1234' }],
    programs = ['cloudflared', 'xdg-open'],
    unknown = 0,
  }: { runs?: TunnelRun[]; programs?: string[]; unknown?: number } = {}): Promise<NodeJS.ProcessEnv> {
    const bin = join(this.dir, 'programs');
    await mkdir(bin, { recursive: true });
    const texts: Record<string, string> = { cloudflared: FAKE_CLOUDFLARED, 'xdg-open': FAKE_XDG_OPEN };
    for (const name of programs) await writeProgram(join(bin, name), texts[name]);
    return {
      HOME: this.dir,
      TANDEM_HOME: join(this.dir, 'home'),
      PATH: bin,
      DISPLAY: ':0',
      NODE_OPTIONS: `--import=${pathToFileURL(join(HERE, 'preload.mjs')).href}`,
      NODE_EXTRA_CA_CERTS: this.certPath,
      TANDEM_TEST_INTERNET: JSON.stringify({ port: this.port, log: join(this.dir, 'names'), unknown }),
      FAKE_CLOUDFLARED: JSON.stringify({ runs, starts: join(this.dir, 'starts') }),
      FAKE_OPENED: join(this.dir, 'opened'),
    };
  }

  /** Every start of the fake cloudflared until now. */
  async starts(): Promise<{ pid: number; args: string[]; set: string[] }[]> {
    const lines = await readLines(join(this.dir, 'starts'));
    return lines.map((line) => JSON.parse(line) as { pid: number; args: string[]; set: string[] });
  }

  /** The addresses the browser was opened at. */
  opened = (): Promise<string[]> => readLines(join(this.dir, 'opened'));

  /** The names that were looked up, each with who was asked. */
  names = (): Promise<string[]> => readLines(join(this.dir, 'names'));

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}
