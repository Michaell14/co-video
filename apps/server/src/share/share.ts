/**
 * The share command: this computer serves its projects, and gets a web address for as long as the
 * window is open. What it does, in this order:
 *
 *   1. starts the server on this computer alone, unless its port or its data are in use
 *   2. gets a web address for it (cloudflared.ts, tailscale.ts, or the person's own)
 *   3. once that address leads here, opens the editor with the key to this server. The person's own
 *      address is taken at its word after a minute
 *   4. keeps the address alive (keeper.ts), and says so when it becomes another one
 *
 * There are two builds of it. In a clone it serves the clone's own editor. The one the website
 * offers has the address of the hosted editor built in, and serves none: `hostedEditor`.
 */
import { stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerHealth } from '@tandem/core';
import { DEFAULT_PORT, optionsFromEnvironment } from '../environment';
import { DataDirInUseError, assertDataDirFree, startLocked, whoAnswers } from '../lock';
import { SERVER_VERSION } from '../server';
import type { TandemServer, TandemServerOptions } from '../server';
import { errorCode } from '../util';
import { PlainError, readArguments } from './arguments';
import type { ShareArguments } from './arguments';
import { askYes } from './ask';
import { openBrowser } from './browser';
import { cloudflareTunnel, prepareCloudflared, writeEmptyConfig } from './cloudflared';
import { homeOf, loadCreateKey, openHome, swapLastAddress } from './home';
import type { Home } from './home';
import { Keeper } from './keeper';
import type { ShareLog } from './log';
import { freshLookup, isOnline, leadsTo } from './reach';
import { findTailscale, tailscaleFunnel } from './tailscale';
import * as texts from './texts';
import { ownAddress } from './tunnel';
import type { Tunnel } from './tunnel';

/** The port of the build from the website. Another one than a clone's, so that the two never meet. */
const HOSTED_PORT = 8788;
/** Where the server listens: this computer, by either of its numbers, and nowhere else. */
const LOOPBACK = ['127.0.0.1', '::1'] as const;
/** How long after a word about something that cannot be saved the next one comes. */
const WARN_AGAIN_MS = 10 * 60_000;
/** `apps/server` in a clone, as the bundle lies in its `dist/`. */
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** What the command is started with, besides its arguments. */
export interface Surroundings {
  /** The address of the hosted editor this build was made for, or `null` for one in a clone. */
  hostedEditor: string | null;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  arch: string;
}

/** Print to the terminal. Not through `console`, which goes to the log while this runs. */
export const say = (text: string): void => void process.stdout.write(`${text}\n`);

/** What `port` and `data` mean when nobody says, and which editor is used. */
interface Plan {
  /** The hosted editor in use, or `null` for the one of this clone. */
  editor: string | null;
  port: number;
  dataDir: string;
  /** Limits and the like from the environment, for a clone: `pnpm start` obeys them as well. */
  settings: Partial<TandemServerOptions>;
}

function makePlan(
  args: Pick<ShareArguments, 'editor' | 'port' | 'data'>,
  homeDir: string,
  { hostedEditor, env }: Surroundings,
): Plan {
  if (args.editor === 'own' && hostedEditor !== null) throw new PlainError(texts.NO_OWN_EDITOR);
  const editor = args.editor === null ? hostedEditor : args.editor === 'own' ? null : args.editor;
  const data = args.data === null ? null : resolve(args.data);
  if (hostedEditor !== null) {
    return {
      editor,
      port: args.port ?? HOSTED_PORT,
      dataDir: data ?? join(homeDir, 'data'),
      settings: {},
    };
  }
  // The same projects as `pnpm start` shows, at the same address: a browser tells the two apart by
  // nothing, and would take the links from one for refused at the other.
  let settings: ReturnType<typeof optionsFromEnvironment>;
  try {
    settings = optionsFromEnvironment(env, PACKAGE_DIR);
  } catch (err) {
    throw new PlainError(err instanceof Error ? err.message : String(err));
  }
  return {
    editor,
    port: args.port ?? (settings.port || DEFAULT_PORT),
    dataDir: data ?? settings.dataDir,
    settings,
  };
}

/** A Tandem has the port or our projects already: which kind it is, and what to do about it. */
function taken(answer: ServerHealth | 'silent', port: number): PlainError {
  if (answer === 'silent') return new PlainError(texts.runsSilently(port));
  // A server that asks for its key is what this command starts; `pnpm start` lets anybody in.
  return new PlainError(answer.create === 'key' ? texts.runsAlready(port) : texts.serverRunsAlready(port));
}

/**
 * How long the one who has our port gets to say who it is. It may be a Tandem that was started in
 * the same moment, on a computer that is busy with just that, and would be called another program.
 */
const PORT_ANSWER_MS = 10_000;

/** Throws a `PlainError` when somebody listens at `port`. */
async function assertPortFree(port: number, again: texts.Again): Promise<void> {
  // Asked, and not only tried: where a program has the port on one of the two numbers only, the
  // system lets us have the other and says nothing. Browsers would then find that program.
  const urls = LOOPBACK.map((host) => `http://${host.includes(':') ? `[${host}]` : host}:${port}`);
  for (const answer of await Promise.all(urls.map((url) => whoAnswers(url, PORT_ANSWER_MS)))) {
    if (answer === 'other' || answer === 'silent') throw new PlainError(texts.portTaken(port, again));
    if (answer !== null) throw taken(answer, port);
  }
}

export class Share {
  /** The server, from the moment it begins to start. */
  private server: Promise<TandemServer> | null = null;
  private keeper: Keeper | null = null;
  private stopping = false;
  /** When each warning was said last. */
  private readonly warnedAt = new Map<string, number>();

  constructor(
    private readonly args: ShareArguments,
    private readonly home: Home,
    private readonly log: ShareLog,
    private readonly around: Surroundings,
  ) {}

  /** The line that starts this again with other options, as the person started it. */
  private readonly again: texts.Again = (options) =>
    `${this.around.env.TANDEM_AGAIN?.trim() || (this.around.hostedEditor ? 'node share.mjs' : 'pnpm share')} ${options}`;

  /**
   * Resolves once people can work together, or with `--tunnel none` the person alone. From then on
   * it runs by itself, until `stop`. Rejects with a `PlainError` when it cannot be.
   */
  async start(): Promise<void> {
    const { args, home, log, again } = this;
    const { env } = this.around;
    const plan = makePlan(args, home.dir, this.around);
    await openHome(env);
    const apps = resolve(PACKAGE_DIR, '..');
    const editorDist = plan.editor === null ? join(apps, 'editor/dist') : null;
    if (editorDist && !(await stat(join(editorDist, 'index.html')).catch(() => null))) {
      throw new PlainError(texts.NO_EDITOR);
    }

    let server: TandemServer;
    let createKey: string;
    const prepare = async (): Promise<TandemServer> => {
      // The projects first. Who has them has a better answer than who has the port, which may be
      // our own window that was put to sleep, and nothing here may be changed under a server that
      // runs, such as its key.
      await assertDataDirFree(plan.dataDir);
      await assertPortFree(plan.port, again);
      createKey = await loadCreateKey(plan.dataDir, args.newKey);
      return startLocked({
        ...plan.settings,
        dataDir: plan.dataDir,
        port: plan.port,
        hosts: LOOPBACK,
        publicUrl: null,
        createKey,
        openCreate: true,
        editorDist,
        siteDist: editorDist && join(apps, 'site/dist'),
        editorUrl: plan.editor,
        corsOrigin: plan.editor && new URL(plan.editor).origin,
        // Only where something adds the visitor's address for certain. Elsewhere a visitor could
        // write that header, and be somebody else to every limit with each request.
        trustProxy: args.url === null ? args.tunnel !== 'none' : args.behindProxy,
        onSaveFailed: (err) => this.warn('unsaved', texts.cannotSave(err)),
        onNoRoom: () => this.warn('room', texts.NO_ROOM),
      });
    };
    try {
      this.server = prepare();
      server = await this.server;
    } catch (err) {
      if (err instanceof DataDirInUseError) throw taken(err.answer, err.holder.port);
      if (errorCode(err) === 'EADDRINUSE') {
        // Free a moment ago. Most likely this was started twice, and the other one was quicker.
        await assertPortFree(plan.port, again);
        throw new PlainError(texts.portTaken(plan.port, again));
      }
      // The same code as for a file that may not be written, and that one names the file.
      if (errorCode(err) === 'EACCES' && (err as NodeJS.ErrnoException).syscall === 'listen') {
        throw new PlainError(texts.portForbidden(plan.port, again));
      }
      throw err;
    }
    log.begin();
    if (this.stopping) return;

    const connectLink = (publicUrl: string | null): string => {
      if (plan.editor === null) return `http://localhost:${server.port}/app/#/connect?k=${createKey}`;
      const words = new URLSearchParams({ l: String(server.port) });
      if (publicUrl !== null) words.set('s', publicUrl);
      words.set('k', createKey);
      words.set('v', server.id);
      return `${plan.editor}#/connect?${words}`;
    };
    /** Open the editor and say what to do there. */
    const welcome = async (publicUrl: string | null, changed: boolean): Promise<void> => {
      const link = connectLink(publicUrl);
      const opened = args.open && (await openBrowser(server.openOnce(link), env, this.around.platform, log));
      if (this.stopping) return;
      const ownEditor = plan.editor === null && args.url === null && args.tunnel === 'cloudflare';
      say(texts.steps({ link, opened, changed, local: publicUrl === null, ownEditor }));
    };

    if (args.url === null && args.tunnel === 'none') {
      await welcome(null, false);
      return;
    }
    const tunnel = await this.makeTunnel(server.port);
    if (this.stopping) return;
    say(args.url === null ? texts.GETTING_ADDRESS : texts.TRYING_ADDRESS);

    // Cloudflare makes a new name each time, which is not known everywhere at once.
    const lookup = args.url === null && args.tunnel === 'cloudflare' ? freshLookup() : undefined;
    let announced: { address: string; reached: boolean } | null = null;
    await new Promise<void>((ready) => {
      /** `reached`: from this computer, and so for certain. */
      const announce = (address: string, reached: boolean): void => {
        const before = announced;
        announced = { address, reached };
        void swapLastAddress(home, server.id, address)
          .catch((err: unknown) => {
            log.write('could not note the address:', err);
            return null;
          })
          .then(async (last) => {
            if (this.stopping) return;
            if (before === null) {
              if (!reached) say(texts.ownAddressUnreached(server.port));
              await welcome(address, last !== null && last !== address);
              ready();
            } else if (before.address !== address) {
              say(texts.ADDRESS_CHANGED);
            } else {
              say(before.reached ? texts.ADDRESS_BACK : texts.ADDRESS_REACHED);
            }
          });
      };
      this.keeper = new Keeper({
        tunnel,
        setPublicUrl: (address) => server.setPublicUrl(address),
        leadsHere: (address) => leadsTo(address, server.id, lookup),
        isOnline: () => isOnline(),
        onReady: (address) => announce(address, true),
        onUnreached: (address) => announce(address, false),
        onTrouble: (kind, why) => {
          if (args.url !== null) say(texts.ownAddressSilent(server.port));
          else say(kind === 'none' ? texts.noAddressYet(log.path, why) : texts.addressLost(log.path, why));
        },
        onAsks: say,
      });
      void this.keeper.run();
    });
  }

  private async makeTunnel(port: number): Promise<Tunnel> {
    const { args, home, log, again } = this;
    const { env, platform, arch } = this.around;
    if (args.url !== null) return ownAddress(args.url);
    if (args.tunnel === 'tailscale') return tailscaleFunnel(findTailscale(env, platform), { port, env, log });
    let shown = 0;
    const file = await prepareCloudflared({
      home,
      log,
      env,
      platform,
      arch,
      again,
      say,
      agree: (question) => (args.yes ? Promise.resolve(true) : askYes(question)),
      progress: (share) => {
        // A line for each quarter: enough to see that something happens, on any kind of terminal.
        const quarter = Math.floor(share * 4);
        if (quarter > shown && quarter < 4) say(`${quarter * 25} %`);
        shown = Math.max(shown, quarter);
      },
    });
    await writeEmptyConfig(home);
    return cloudflareTunnel(file, { port, home, env, log });
  }

  /** Said once, and again when it still is so after some time: it is tried every few seconds. */
  private warn(about: 'unsaved' | 'room', text: string): void {
    const now = performance.now();
    if (now - (this.warnedAt.get(about) ?? -Infinity) < WARN_AGAIN_MS) return;
    this.warnedAt.set(about, now);
    say(text);
  }

  /** End the tunnel and the server. Rejects when something could not be saved. */
  async stop(): Promise<void> {
    this.stopping = true;
    // One that is still starting is waited for, so that it can end as it should. When it cannot
    // start at all there is nothing to end, and `start` says why.
    const server = await this.server?.catch(() => null);
    // Together: the tunnel stays up for the moment it takes the server to say goodbye to those who
    // are connected through it, so that their editors know at once.
    await Promise.all([this.keeper?.stop(), server?.close()]);
    const unsaved = server?.unsavedCount() ?? 0;
    if (unsaved > 0) throw new Error(`${unsaved} document(s) could not be written`);
  }
}

export const VERSION = SERVER_VERSION;

/** The text of `--help`, with what the options mean when they are left out. */
export async function helpText(around: Surroundings): Promise<string> {
  const plan = makePlan({ editor: null, port: null, data: null }, '~/.tandem', around);
  return texts.help({
    port: plan.port,
    data: around.hostedEditor === null ? plan.dataDir : '~/.tandem/data',
    editor: plan.editor ?? 'own',
  });
}

export { homeOf, readArguments };
