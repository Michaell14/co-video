/**
 * The computer of somebody who shares their projects: the real command, as the site offers it, in a
 * process of its own. It finds a cloudflared, learns its web address from what that prints, makes
 * sure of it, and opens the browser. Another start brings another address.
 *
 * What is not real is Cloudflare: the program is a stand-in, and so is what answers at the addresses
 * (apps/server/test/share/standin.ts). Both the command and the browsers of a run find it there.
 */
import { expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from '../../apps/server/test/share/ports';
import { hasGone, Program } from '../../apps/server/test/share/processes';
import { StandIn } from '../../apps/server/test/share/standin';
import { builtSite, certificate, TUNNELS_PORT } from './build';

export interface Sharing {
  program: Program;
  /** The web address of this start. */
  address: string;
  /** What the command opens in the browser. */
  opened: string;
  /** Ctrl+C in its window. */
  stop(): Promise<void>;
}

export class Computer {
  /** Its addresses at which nothing answers, or somebody else does: those of a tunnel that is gone for good. */
  readonly silent = new Set<string>();
  private readonly started: Program[] = [];
  private env: NodeJS.ProcessEnv = {};

  private constructor(
    private readonly dir: string,
    readonly port: number,
    readonly internet: StandIn,
    /** The names Cloudflare gives it, one for each start. */
    private readonly names: readonly string[],
  ) {}

  /** Where it is reached: at home, and at every web address it has had, in their order. */
  get addresses(): string[] {
    const names = this.names.slice(0, this.started.length);
    return [this.address, ...names.map((name) => `https://${name}.trycloudflare.com`)];
  }

  /** Where its own browser finds it. */
  get address(): string {
    return `http://localhost:${this.port}`;
  }

  static async create(...names: string[]): Promise<Computer> {
    const dir = mkdtempSync(join(tmpdir(), 'tandem-host-'));
    const port = await freePort();
    const internet = await StandIn.start(dir, port, { port: TUNNELS_PORT, certificate: certificate() });
    const computer = new Computer(dir, port, internet, names);
    computer.env = await internet.environment({ runs: names.map((name) => ({ name })) });
    return computer;
  }

  /** Paste the line and press Enter, as far as `share.sh` has come when it starts what it fetched. */
  async share(): Promise<Sharing> {
    const start = this.started.length;
    const program = new Program(
      process.execPath,
      [join(builtSite(), 'share.mjs'), '--port', String(this.port)],
      { env: this.env },
    );
    this.started.push(program);
    await program.says('To stop sharing');
    const opened = await this.internet.opened();
    expect(opened, 'pages the command has opened').toHaveLength(start + 1);
    const tunnel = (await this.internet.starts())[start]!;
    const name = this.names[start]!;
    const address = `https://${name}.trycloudflare.com`;
    this.silent.delete(this.address);
    return {
      program,
      address,
      opened: opened[start]!,
      stop: async () => {
        this.silent.add(this.address).add(address);
        expect(await program.end('SIGINT')).toBe(0);
        // The name goes with the program that had it.
        this.internet.dead.add(name);
        expect(await hasGone(tunnel.pid, 10_000), 'the tunnel is gone').toBe(true);
      },
    };
  }

  async close(): Promise<void> {
    // Asked to end, the command takes its tunnel with it. Killed, it would leave that behind.
    await Promise.all(
      this.started.map(async (program) => {
        const patience = setTimeout(() => program.signal('SIGKILL'), 10_000);
        await program.end('SIGTERM');
        clearTimeout(patience);
      }),
    );
    await this.internet.close();
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
