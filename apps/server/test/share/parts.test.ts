/** The parts of the share command by themselves, and what it does on systems other than this one. */
import { createServer, isIP } from 'node:net';
import type { AddressInfo } from 'node:net';
import files, { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PlainError, editorAddress, readArguments } from '../../src/share/arguments';
import { askYes } from '../../src/share/ask';
import { browserOpener, openBrowser } from '../../src/share/browser';
import {
  cloudflareTunnel,
  cloudflaredEnvironment,
  prepareCloudflared,
  quickTunnelAddress,
} from '../../src/share/cloudflared';
import type { PrepareOptions } from '../../src/share/cloudflared';
import { cloudflaredAsset, fileFromTar } from '../../src/share/download';
import { loadCreateKey, openHome, swapLastAddress } from '../../src/share/home';
import { LineReader, ShareLog, redact } from '../../src/share/log';
import { findProgram } from '../../src/share/programs';
import { LANDMARKS, freshLookup, isOnline } from '../../src/share/reach';
import { funnelAddress, tailscaleFunnel, tailscalePage } from '../../src/share/tailscale';
import * as texts from '../../src/share/texts';
import type { TunnelEvents } from '../../src/share/tunnel';
import { startProgram } from '../../src/share/tunnel';
import { removeTempDirs, tempDir } from '../helpers';
import { tarWith } from './standin';

afterAll(removeTempDirs);
const windows = process.platform === 'win32';

describe('arguments', () => {
  it('mean what they say, and nothing when there are none', () => {
    const none = {
      port: null,
      data: null,
      editor: null,
      url: null,
      behindProxy: false,
      tunnel: 'cloudflare',
      newKey: false,
      open: true,
      yes: false,
      help: false,
      version: false,
    };
    expect(readArguments([])).toEqual(none);
    // `pnpm share -- --port 9000` hands the two dashes on.
    expect(readArguments(['--', '--port', '9000'])).toEqual({ ...none, port: 9000 });
    expect(
      readArguments(
        '--port=1 --data d --editor own --url https://A.example:443/ --behind-proxy --new-key --no-open -y'.split(
          ' ',
        ),
      ),
    ).toEqual({
      ...none,
      port: 1,
      data: 'd',
      editor: 'own',
      url: 'https://a.example',
      behindProxy: true,
      newKey: true,
      open: false,
      yes: true,
    });
    expect(readArguments(['--tunnel', 'none'])).toEqual({ ...none, tunnel: 'none' });
    // No shell puts the home folder in here.
    expect(readArguments(['--data=~/Films']).data).toBe(`${homedir()}/Films`);
    expect(readArguments(['--data', '~']).data).toBe(homedir());
    expect(readArguments(['--data', '~films/~/x']).data).toBe('~films/~/x');
    expect(readArguments(['--editor', 'https://a.example/x/app/?q#/old']).editor).toBe(
      'https://a.example/x/app/',
    );
  });

  it.each([
    [['--prot', '1'], 'There is no --prot.'],
    [['--port'], 'Something is missing after --port.'],
    [['--port', '--yes'], 'Something is missing after --port.'],
    [['--yes=1'], '--yes stands by itself'],
    [['x'], '"x" does not belong here.'],
    [['--', '--', '--yes'], '"--yes" does not belong here.'],
    [['--port', '0'], 'from 1 to 65535'],
    [['--port', '70000'], 'from 1 to 65535'],
    [['--port', '80x'], 'from 1 to 65535'],
    [['--tunnel', 'ngrok'], 'cloudflare, tailscale, none'],
    [['--url', 'http://a.example'], '--url needs'],
    [['--url', 'https://a.example/path'], '--url needs'],
    [['--url', 'https://a.example', '--tunnel', 'tailscale'], 'does not go together'],
    [['--behind-proxy'], 'only goes together with --url'],
    [['--editor', 'a.example'], '--editor needs'],
    [['--editor', 'javascript:alert(1)'], '--editor needs'],
    [['--data', ' '], '--data needs'],
  ])('that are wrong are answered in one line: %j', (argv, words) => {
    expect(() => readArguments(argv)).toThrow(PlainError);
    expect(() => readArguments(argv)).toThrow(words);
  });

  it('take a hosted editor only at an address links may lead to', () => {
    expect(editorAddress('http://localhost:5173/app/')).toBe('http://localhost:5173/app/');
    expect(editorAddress('http://a.example/')).toBeNull();
    expect(editorAddress('https://user:word@a.example/')).toBeNull();
  });
});

describe('the question', () => {
  const answer = async (keys: string | null): Promise<boolean | null> => {
    const terminal = Object.assign(new PassThrough(), { isTTY: true });
    const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      const asked = askYes('Shall I? ', terminal);
      if (keys === null) terminal.end();
      else terminal.write(keys);
      const said = await asked;
      expect(written).toHaveBeenCalledWith('Shall I? ');
      return said;
    } finally {
      written.mockRestore();
    }
  };

  it('is a yes with Enter, and a no with anything that is not clearly a yes', async () => {
    for (const yes of ['\n', '\r\n', 'y\n', ' YES \n']) expect(await answer(yes), yes).toBe(true);
    for (const no of ['n\n', 'no\n', 'what?\n', null]) expect(await answer(no), `${no}`).toBe(false);
    // Nobody is there to answer when the input is no terminal.
    expect(await askYes('Shall I? ', new PassThrough())).toBeNull();
  });
});

describe('what the system refuses', () => {
  const refusal = (code: string, path?: string) => Object.assign(new Error(`${code}: words`), { code, path });

  it('is said with what to do about it', () => {
    expect(texts.fileTrouble(refusal('ENOSPC'))).toMatch(/no room left on the disk.*start this again/i);
    for (const path of ['/x/y', '/x/y/create-key.0a1b.tmp']) {
      expect(texts.fileTrouble(refusal('EACCES', path))).toMatch(/may not write to \/x\/y\n/);
    }
    expect(texts.fileTrouble(refusal('EEXIST', '/x/y'))).toMatch(/needs a folder at \/x\/y\n/);
    // Not about a file, so not to be explained as one.
    for (const other of [refusal('EACCES'), refusal('ECONNRESET'), new Error('x'), null, 'text']) {
      expect(texts.fileTrouble(other)).toBeNull();
    }
    expect(texts.cannotSave(refusal('ENOSPC'))).toContain('The disk is full');
    expect(texts.cannotSave(refusal('EIO'))).toContain('at the moment:\nEIO: words');
  });

  it('is asked of the system again where Node only says that a folder is not there', async () => {
    // As on a disk that is only for reading. The whole path at once: ENOENT, whatever the reason.
    const dir = await tempDir();
    const mkdirs = vi.spyOn(files, 'mkdir').mockImplementation((path, options) => {
      const whole = (options as { recursive: boolean }).recursive;
      return Promise.reject(refusal(whole ? 'ENOENT' : 'EROFS', String(path)));
    });
    syncBuiltinESMExports();
    try {
      for (const make of [
        () => openHome({ TANDEM_HOME: join(dir, 'a/b') }),
        () => loadCreateKey(join(dir, 'a/b'), false),
      ]) {
        const err: unknown = await make().then(
          () => null,
          (reason: unknown) => reason,
        );
        expect(texts.fileTrouble(err)).toContain(`Tandem may not write to ${join(dir, 'a')}\n`);
      }
    } finally {
      mkdirs.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it('is a port now and then, and the one that is proposed is far from it', () => {
    const line = (options: string) => `the line ${options}`;
    expect(texts.portForbidden(80, line)).toContain('the line --port 8080');
    expect(texts.portForbidden(8788, line)).toContain('the line --port 10788');
    expect(texts.portForbidden(65_535, line)).toContain('the line --port 63535');
  });
});

describe('a text', () => {
  it('has no line that a window of 80 columns would break', () => {
    const again = (options: string) => `node share.mjs ${options}`;
    const error = Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO', path: '/x' });
    const all: Record<string, unknown[]> = {
      stoppedBadly: ['/log'],
      brokeDown: ['It broke.', '/log'],
      fileTrouble: [{ ...error, code: 'EROFS' }],
      cannotSave: [{ ...error, code: 'ENOSPC' }],
      noAddressYet: ['/log'],
      addressLost: ['/log', texts.WRONG_CLOCK],
      ownAddressUnreached: [8788],
      ownAddressSilent: [8788],
      askForCloudflared: ['/home/someone/.tandem/bin'],
      nobodyToAsk: [again],
      otherWays: ['linux', again],
      noCloudflared: ['freebsd', 'x64', again],
      noDownload: ['win32', again],
      tailscaleAsks: ['https://login.tailscale.com/x'],
      runsAlready: [8788],
      serverRunsAlready: [8788],
      runsSilently: [8788],
      portTaken: [8788, again],
      portForbidden: [8788, again],
      help: [{ port: 8788, data: '~/.tandem/data', editor: 'https://a.example/app/' }],
    };
    const steps = {
      link: 'https://a.example/#/connect',
      opened: true,
      changed: true,
      local: true,
      ownEditor: true,
    };
    const said = [texts.steps(steps), texts.steps({ ...steps, opened: false })];
    for (const [name, text] of Object.entries(texts)) {
      if (typeof text === 'string') said.push(text);
      else if (name !== 'steps') said.push(String((text as (...args: unknown[]) => unknown)(...all[name])));
    }
    expect(said.flatMap((text) => text.split('\n')).filter((line) => line.length > 79)).toEqual([]);
  });
});

describe('the log', () => {
  it('holds no key, however it is written', () => {
    expect(redact('GET /ws/x/project?t=abc.def&schema=2 and "https://a/b?x=1&t=abc"')).toBe(
      'GET /ws/x/project?t=***&schema=2 and "https://a/b?x=1&t=***"',
    );
    // As it stands in JSON written by Go.
    expect(redact('{"dest":"https://a/b?x=1\\u0026t=abc"}')).toBe('{"dest":"https://a/b?x=1\\u0026t=***"}');
    expect(redact('Authorization: Bearer abc.def-g next')).toBe('Authorization: Bearer *** next');
    expect(redact('start=1 &tt=2 ?at=3')).toBe('start=1 &tt=2 ?at=3');
  });

  it('is read in lines, however they arrive', () => {
    const lines: string[] = [];
    const reader = new LineReader((line) => lines.push(line));
    for (const chunk of ['on', 'e\ntwo\r', '\nthree\rfo', 'ur\n\nfi', 've']) reader.write(chunk);
    expect(lines).toEqual(['one', 'two', 'three', 'four', '']);
    reader.end();
    expect(lines.at(-1)).toBe('five');
  });

  it('never cuts a key in two so that half of it stays', () => {
    const lines: string[] = [];
    const reader = new LineReader((line) => lines.push(redact(line)));
    const long = `${'word '.repeat(3275)}https://a/b?t=${'k'.repeat(40)}`;
    reader.write(long.slice(0, 16_390));
    reader.write(`${long.slice(16_390)} more\nnext\n`);
    expect(lines).toHaveLength(2);
    expect(lines.join('')).not.toContain('kk');
    expect(lines[1]).toBe('next');
  });

  it('is new each time, belongs to one person and stays small', async () => {
    const path = join(await tempDir(), 'tunnel.log');
    await writeFile(path, 'yesterday', { mode: 0o644 });
    const log = new ShareLog(path);
    log.write('before', { it: 'begins' });
    expect(await readFile(path, 'utf8')).toBe('yesterday');
    log.begin();
    log.write('two\nlines');
    expect(await readFile(path, 'utf8')).toMatch(/^\S+Z before \{ it: 'begins' \}\n\S+Z two\n\S+Z lines\n$/);
    if (!windows) expect((await stat(path)).mode & 0o777).toBe(0o600);
    const megabyte = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 12; i++) log.write(`${i} ${megabyte}`);
    const { size } = await stat(path);
    expect(size).toBeGreaterThan(1024 * 1024);
    expect(size).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect((await readFile(path, 'utf8')).includes(' 11 xxx')).toBe(true);
  });
});

describe('the folder of the command', () => {
  it.skipIf(windows)('has the rights that a person gave to a folder of their own', async () => {
    const userHome = await tempDir();
    const modeOf = async (path: string) => (await stat(path)).mode & 0o777;
    const theirs = join(userHome, 'projects');
    await mkdir(theirs);
    await chmod(theirs, 0o755);
    await openHome({ TANDEM_HOME: theirs });
    expect(await modeOf(theirs)).toBe(0o755);
    // Ours is closed, also when something made it before us.
    const ours = join(userHome, '.tandem');
    await mkdir(ours);
    await chmod(ours, 0o755);
    vi.stubEnv('HOME', userHome);
    try {
      expect((await openHome({})).dir).toBe(ours);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await modeOf(ours)).toBe(0o700);
  });

  it('is closed to others, and keeps one key until another is asked for', async () => {
    const dir = join(await tempDir(), 'deep/home');
    const home = await openHome({ TANDEM_HOME: dir });
    if (!windows) expect((await stat(dir)).mode & 0o777).toBe(0o700);
    const data = join(home.dir, 'data');
    const key = await loadCreateKey(data, false);
    expect(key).toMatch(/^[\w-]{43}$/);
    if (!windows) expect((await stat(data)).mode & 0o777).toBe(0o700);
    expect(await loadCreateKey(data, false)).toBe(key);
    const other = await loadCreateKey(data, true);
    expect(other).not.toBe(key);
    expect(await loadCreateKey(data, false)).toBe(other);
    await writeFile(join(data, 'create-key'), 'hello');
    await expect(loadCreateKey(data, false)).rejects.toThrow('--new-key');
  });

  it('remembers the last address of each server', async () => {
    const home = await openHome({ TANDEM_HOME: await tempDir() });
    expect(await swapLastAddress(home, 'one', 'https://a.example')).toBeNull();
    expect(await swapLastAddress(home, 'two', 'https://b.example')).toBeNull();
    expect(await swapLastAddress(home, 'one', 'https://c.example')).toBe('https://a.example');
    expect(await swapLastAddress(home, 'one', 'https://c.example')).toBe('https://c.example');
    expect(await swapLastAddress(home, 'two', 'https://b.example')).toBe('https://b.example');
    for (const broken of ['', 'null', '[1]', '{"one":']) {
      await writeFile(join(home.dir, 'address'), broken);
      expect(await swapLastAddress(home, 'one', 'https://d.example'), broken).toBeNull();
      expect(await swapLastAddress(home, 'one', 'https://d.example'), broken).toBe('https://d.example');
    }
  });
});

describe('programs', () => {
  it.each([
    ['darwin', 'arm64', 'cloudflared-darwin-arm64.tgz'],
    ['darwin', 'x64', 'cloudflared-darwin-amd64.tgz'],
    ['win32', 'x64', 'cloudflared-windows-amd64.exe'],
    ['win32', 'arm64', 'cloudflared-windows-amd64.exe'],
    ['linux', 'x64', 'cloudflared-linux-amd64'],
    ['linux', 'arm64', 'cloudflared-linux-arm64'],
    ['linux', 'arm', 'cloudflared-linux-arm'],
    ['win32', 'ia32', null],
    ['freebsd', 'x64', null],
  ])('cloudflared for %s %s is %s', (platform, arch, asset) => {
    expect(cloudflaredAsset(platform, arch)).toBe(asset);
  });

  it.skipIf(windows)('are looked for in the whole folders of PATH and then in the usual places', async () => {
    const dir = await tempDir();
    const [first, second] = [join(dir, 'a'), join(dir, 'b')];
    for (const folder of [first, second]) await mkdir(folder);
    const find = (PATH: string, others: string[] = []) =>
      findProgram('tool', { env: { PATH }, platform: 'linux', others });
    // Neither a folder of that name nor a file that is no program is one.
    await mkdir(join(first, 'tool'));
    await writeFile(join(second, 'tool'), '');
    expect(find(`${first}:${second}`)).toBeNull();
    await chmod(join(second, 'tool'), 0o755);
    expect(find(`${first}:${second}`)).toBe(join(second, 'tool'));
    expect(find('', [join(second, 'tool')])).toBe(join(second, 'tool'));
    const here = process.cwd();
    process.chdir(second);
    try {
      expect(find(':.:../b')).toBeNull();
    } finally {
      process.chdir(here);
    }
  });

  it('that open a browser are those of the system, started without a shell', async () => {
    expect(browserOpener({ PATH: '' }, 'linux')).toBeNull();
    if (windows) {
      expect(browserOpener(process.env, 'win32')).toMatchObject({ args: ['url.dll,FileProtocolHandler'] });
      return;
    }
    const dir = await tempDir();
    const opener = join(dir, 'xdg-open');
    const log = new ShareLog(join(dir, 'log'));
    for (const [code, worked] of [
      [0, true],
      [3, false],
    ] as const) {
      await writeFile(opener, `#!/bin/sh\necho "$1" >> ${dir}/opened\nexit ${code}\n`);
      await chmod(opener, 0o755);
      const env = { PATH: dir, WAYLAND_DISPLAY: 'wayland-0' };
      expect(await openBrowser("http://localhost:1/?a=1&b='$(id)", env, 'linux', log)).toBe(worked);
    }
    // Without a screen nothing is tried.
    expect(await openBrowser('http://localhost:1/', { PATH: dir }, 'linux', log)).toBe(false);
    expect(await readFile(join(dir, 'opened'), 'utf8')).toBe("http://localhost:1/?a=1&b='$(id)\n".repeat(2));
  });

  it('that the system refuses to start are said to have ended, and break nothing', async () => {
    const dir = await tempDir();
    const log = new ShareLog(join(dir, 'log'));
    // A NUL is refused with an exception, like a broken program on Windows; the other by an event.
    for (const args of [['\0'], []]) {
      const onLine = vi.fn();
      await new Promise<void>((onEnd) => {
        const file = join(dir, 'missing');
        const program = startProgram({ file, args, env: {}, log, onLine, onEnd });
        void program.stop();
      });
      expect(onLine).not.toHaveBeenCalled();
    }
    log.begin();
    expect((await readFile(join(dir, 'log'), 'utf8')).match(/could not be started/g)).toHaveLength(2);
    if (windows) return;
    const env = { PATH: dir, DISPLAY: ':0' };
    await writeFile(join(dir, 'xdg-open'), '#!/bin/sh\n', { mode: 0o755 });
    expect(await openBrowser('http://localhost:1/\0', env, 'linux', log)).toBe(false);
  });

  it('come out of an archive as they were put in', () => {
    const program = Buffer.from('#!/bin/sh\n'.repeat(100));
    const archive = tarWith('cloudflared', program);
    expect(fileFromTar(archive, 'cloudflared')).toEqual(program);
    expect(fileFromTar(archive, 'other')).toBeNull();
    expect(fileFromTar(archive.subarray(0, 900), 'cloudflared')).toBeNull();
    const second = Buffer.concat([tarWith('LICENSE', Buffer.from('text')).subarray(0, 1024), archive]);
    expect(fileFromTar(second, 'cloudflared')).toEqual(program);
    expect(fileFromTar(Buffer.alloc(0), 'cloudflared')).toBeNull();
  });
});

describe('cloudflared', () => {
  const options = async (change: Partial<PrepareOptions>): Promise<PrepareOptions & { said: string[] }> => {
    const said: string[] = [];
    const home = await openHome({ TANDEM_HOME: await tempDir() });
    return {
      home,
      log: new ShareLog(home.log),
      env: { PATH: '' },
      platform: 'linux',
      arch: 'x64',
      again: (words) => `the line ${words}`,
      say: (text) => said.push(text),
      agree: () => Promise.resolve(false),
      progress: () => undefined,
      ...change,
      said,
    };
  };

  it('is asked for in these words, and a no leads to the other ways', async () => {
    let question = '';
    const given = await options({
      agree: (text) => {
        question = text;
        return Promise.resolve(false);
      },
    });
    await expect(prepareCloudflared(given)).rejects.toThrow('There are other ways:');
    expect(question.replace(given.home.bin, '<folder>')).toMatchInlineSnapshot(`
      "
      Tandem needs one more program, once: cloudflared, from Cloudflare.
      It gives this computer a web address that your friends can open.
      It is free and needs no account. About 40 MB.
      While you share, what you and your friends send each other passes through
      Cloudflare, under its terms: https://www.cloudflare.com/website-terms/

      It goes into <folder>
      Download it? Press Enter for yes, or type n for no: "
    `);
    for (const [platform, words] of [
      ['darwin', 'brew install cloudflared'],
      ['win32', 'winget install Cloudflare.cloudflared'],
      ['linux', 'the line --tunnel tailscale'],
      ['linux', 'the line --url https://...'],
    ] as const) {
      await expect(prepareCloudflared({ ...given, platform })).rejects.toThrow(words);
    }
    await expect(prepareCloudflared({ ...given, platform: 'freebsd' })).rejects.toThrow(
      'Cloudflare has no cloudflared to download for this computer (freebsd x64)',
    );
  });

  it('gives its address in the middle of much else', () => {
    const said = (line: string) => quickTunnelAddress(line);
    expect(said('INF |  https://some-new-words-here.trycloudflare.com          |')).toBe(
      'https://some-new-words-here.trycloudflare.com',
    );
    expect(said('ERR Post "https://api.trycloudflare.com/tunnel": EOF')).toBeNull();
    expect(said('INF Requesting new quick Tunnel on trycloudflare.com...')).toBeNull();
    expect(said('see https://www.cloudflare.com/website-terms/')).toBeNull();
    expect(said('https://a.trycloudflare.com.evil.example/')).toBeNull();
  });

  it.skipIf(windows)('says when the clock of the computer is what is in its way', async () => {
    const dir = await tempDir();
    const file = join(dir, 'cloudflared');
    const said =
      'ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": tls: failed to ' +
      'verify certificate: x509: certificate has expired or is not yet valid: current time ' +
      '2019-01-01T00:00:00Z is before 2025-11-02T00:00:00Z';
    await writeFile(file, `#!/bin/sh\necho '${said}' >&2\n`, { mode: 0o755 });
    const home = await openHome({ TANDEM_HOME: join(dir, 'home') });
    const events = { address: vi.fn(), asks: vi.fn(), blames: vi.fn() };
    await new Promise<void>((ended) => {
      const given: TunnelEvents = { ...events, ended };
      const log = new ShareLog(home.log);
      cloudflareTunnel(file, { port: 1, home, env: process.env, log }).start(given);
    });
    expect(events.blames.mock.calls).toEqual([[texts.WRONG_CLOCK]]);
    expect(events.address).not.toHaveBeenCalled();
  });

  it('is not turned into another tunnel by what is set for that one', () => {
    const env = { PATH: '/bin', TUNNEL_TOKEN: 'x', TUNNEL_URL: 'y', TUNNEL_TRANSPORT_PROTOCOL: 'http2' };
    expect(cloudflaredEnvironment(env)).toEqual({ PATH: '/bin', TUNNEL_TRANSPORT_PROTOCOL: 'http2' });
  });
});

describe('tailscale', () => {
  it('gives its address, or a page to open first', () => {
    expect(funnelAddress('https://my-pc.tail1234.ts.net/')).toBe('https://my-pc.tail1234.ts.net');
    expect(funnelAddress('https://my-pc.tail1234.ts.net:8443')).toBe('https://my-pc.tail1234.ts.net:8443');
    expect(funnelAddress('Available on the internet:')).toBeNull();
    expect(funnelAddress('https://a.ts.net.evil.example/')).toBeNull();
    expect(funnelAddress('|-- proxy http://127.0.0.1:8788')).toBeNull();
    const page = 'https://login.tailscale.com/f/funnel?node=abc';
    expect(tailscalePage(`         ${page}`)).toBe(page);
    expect(funnelAddress(page)).toBeNull();
  });

  it.skipIf(windows)('is run in the foreground, and what it asks for is passed on', async () => {
    const dir = await tempDir();
    const file = join(dir, 'tailscale');
    await writeFile(
      file,
      `#!/bin/sh
echo "$*" > ${dir}/args
echo 'Funnel is not enabled on your tailnet.'
echo 'To enable, visit:'
echo '         https://login.tailscale.com/f/funnel?node=abc' >&2
echo 'Available on the internet:'
echo 'https://my-pc.tail1234.ts.net/'
exec sleep 60
`,
    );
    await chmod(file, 0o755);
    const said: string[] = [];
    const log = new ShareLog(join(dir, 'log'));
    const tunnel = tailscaleFunnel(file, { port: 8788, env: process.env, log });
    const address = await new Promise<string>((resolve) => {
      const running = tunnel.start({
        address: (found) => void running.stop().then(() => resolve(found)),
        asks: (text) => said.push(text),
        blames: (text) => said.push(text),
        ended: () => said.push('ended'),
      });
    });
    expect(address).toBe('https://my-pc.tail1234.ts.net');
    expect(said.join('\n')).toContain('https://login.tailscale.com/f/funnel?node=abc');
    expect(said.at(-1)).toBe('ended');
    expect(await readFile(join(dir, 'args'), 'utf8')).toBe('funnel 8788\n');
  });
});

describe('names and the way out', () => {
  const fail = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));
  const look = (resolver: Parameters<typeof freshLookup>[0], name: string, all: boolean) =>
    new Promise((resolve) => {
      freshLookup(resolver)(name, { all }, (err, ...found) => resolve(err ? err.code : found));
    });

  it('are asked of the system only when our resolver does not answer', async () => {
    const known = { resolve4: () => Promise.resolve(['192.0.2.1']), resolve6: fail('ENODATA') };
    expect(await look(known, 'a.example', false)).toEqual(['192.0.2.1', 4]);
    expect(await look(known, 'a.example', true)).toEqual([[{ address: '192.0.2.1', family: 4 }]]);
    // Not known yet. The system would remember that it was not.
    const unknown = { resolve4: fail('ENOTFOUND'), resolve6: fail('ENOTFOUND') };
    expect(await look(unknown, 'localhost', false)).toBe('ENOTFOUND');
    // A network that lets nobody ask but its own.
    const silent = { resolve4: fail('ETIMEOUT'), resolve6: fail('ECONNREFUSED') };
    expect(await look(silent, 'localhost', false)).toEqual([
      expect.stringMatching(/^(127\.0\.0\.1|::1)$/),
      expect.any(Number),
    ]);
  });

  it('the internet is there when one of several addresses answers', async () => {
    const server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    expect(await isOnline(['127.0.0.2', '127.0.0.1'], port)).toBe(true);
    await new Promise((resolve) => server.close(resolve));
    expect(await isOnline(['127.0.0.1'], port)).toBe(false);
    // A network may have either kind of address, and not the other.
    expect(new Set(LANDMARKS.map(isIP))).toEqual(new Set([4, 6]));
  });
});
