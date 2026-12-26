/** The arguments of the share command. */
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { serverOrigin } from '@tandem/core';
import { errorCode } from '../util';

export const TUNNELS = ['cloudflare', 'tailscale', 'none'] as const;
export type TunnelName = (typeof TUNNELS)[number];

export interface ShareArguments {
  port: number | null;
  data: string | null;
  /** `'own'`, the address of a hosted editor, or `null` for what this build is made for. */
  editor: string | null;
  /** The address of a proxy or tunnel the person runs themselves. Goes instead of `tunnel`. */
  url: string | null;
  behindProxy: boolean;
  tunnel: TunnelName;
  newKey: boolean;
  open: boolean;
  yes: boolean;
  help: boolean;
  version: boolean;
}

/** The command cannot go on, for a reason that is said in plain words and nothing else. */
export class PlainError extends Error {}

/** The address of a hosted editor in the form links are added to, or `null`. */
export function editorAddress(text: string): string | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  if (serverOrigin(url.origin) === null || url.username || url.password) return null;
  url.hash = '';
  url.search = '';
  return url.href;
}

/** Reads the arguments, or throws a `PlainError` that says what is wrong with them. */
export function readArguments(argv: readonly string[]): ShareArguments {
  let values;
  try {
    ({ values } = parseArgs({
      // `pnpm share -- --port 9000`, the way npm wants it, hands the two dashes on as well.
      args: argv[0] === '--' ? argv.slice(1) : [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        port: { type: 'string' },
        data: { type: 'string' },
        editor: { type: 'string' },
        url: { type: 'string' },
        'behind-proxy': { type: 'boolean' },
        tunnel: { type: 'string' },
        'new-key': { type: 'boolean' },
        'no-open': { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    }));
  } catch (err) {
    // Node says what is wrong in words for developers, with the option in quotation marks.
    const said = err instanceof Error ? err.message : String(err);
    const option = /'(?:-\w, )?([^\s']+)/.exec(said)?.[1] ?? '';
    const wrong: Record<string, string> = {
      ERR_PARSE_ARGS_UNKNOWN_OPTION: `There is no ${option}.`,
      ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL: `"${option}" does not belong here.`,
      ERR_PARSE_ARGS_INVALID_OPTION_VALUE: said.includes('does not take')
        ? `${option} stands by itself, with nothing after it.`
        : `Something is missing after ${option}.`,
    };
    throw new PlainError(`${wrong[errorCode(err) ?? ''] ?? said} --help shows what there is.`);
  }

  let port: number | null = null;
  if (values.port !== undefined) {
    port = /^\d{1,5}$/.test(values.port) ? Number(values.port) : 0;
    if (port < 1 || port > 65535) {
      throw new PlainError(`--port needs a number from 1 to 65535, not "${values.port}".`);
    }
  }

  let editor: string | null = values.editor ?? null;
  if (editor !== null && editor !== 'own') {
    editor = editorAddress(editor);
    if (editor === null) {
      throw new PlainError(
        '--editor needs the address of a hosted editor that begins with https://,\nor "own".',
      );
    }
  }

  let url: string | null = null;
  if (values.url !== undefined) {
    url = serverOrigin(values.url);
    if (url === null) {
      throw new PlainError(
        '--url needs the web address at which others reach this computer:\nhttps:// and a name, with nothing after it.',
      );
    }
    if (values.tunnel !== undefined && values.tunnel !== 'none') {
      throw new PlainError('--url is for an address of your own. It does not go together with --tunnel.');
    }
  }
  if (values['behind-proxy'] && url === null) {
    throw new PlainError('--behind-proxy only goes together with --url.');
  }

  const tunnel = TUNNELS.find((name) => name === (values.tunnel ?? 'cloudflare'));
  if (!tunnel) {
    throw new PlainError(`--tunnel is one of ${TUNNELS.join(', ')}, not "${values.tunnel}".`);
  }
  if (values.data !== undefined && values.data.trim() === '') {
    throw new PlainError('--data needs the folder to keep the projects in.');
  }

  return {
    port,
    // A shell only knows `~` where a word begins with it. In `--data=~/Films`, and with Windows
    // PowerShell anywhere, it arrives as it was typed, and would be a folder of that name.
    data: values.data?.replace(/^~(?=$|[\\/])/, () => homedir()) ?? null,
    editor,
    url,
    behindProxy: values['behind-proxy'] ?? false,
    tunnel,
    newKey: values['new-key'] ?? false,
    open: !values['no-open'],
    yes: values.yes ?? false,
    help: values.help ?? false,
    version: values.version ?? false,
  };
}
