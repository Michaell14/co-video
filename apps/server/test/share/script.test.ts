/**
 * share.sh, the script behind the one line for Mac and Linux, as people run it: by every shell this
 * computer has, piped in and as a file, with and without a terminal.
 *
 * Nothing of it leaves this computer or the test's own folder. The site and nodejs.org are a server
 * on 127.0.0.1, any other address leads to a proxy that is not there, the home folder is a temporary
 * one, and the programs that remove and move things refuse to touch anything outside it. The
 * Node.js that "arrives" is a few lines that start the one that runs the tests.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import {
  chmod,
  chown,
  lutimes,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHARE_END, buildShare } from '../../build.mjs';
import { findProgram } from '../../src/share/programs';
import { removeTempDirs, tempDir, waitFor } from '../helpers';
import { makeCertificate } from './certificate';
import { freePort } from './ports';
import { hasGone, isRunning, usePrograms } from './processes';
import type { Program } from './processes';
import { tarWith } from './standin';

/** Where systems keep their own programs. Not the `PATH` of whoever runs the tests. */
const SYSTEM = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin' };
const system = (name: string): string | null => findProgram(name, { env: SYSTEM });

const SHELLS = [['dash'], ['bash'], ['bash', '--posix'], ['busybox', 'sh']]
  .filter(([file]) => process.platform !== 'win32' && system(file))
  .map(([file, ...options]) => ({ name: [file, ...options].join(' '), shell: [system(file)!, ...options] }));

/** What the script may use besides the shell. Not `node`, and not `cloudflared`. */
const TOOLS = 'curl uname getconf ldd sysctl awk sha256sum cut tail tar gzip cat sleep grep find';
/** These change what is on the disk, so they are let loose on the folder of the test only. */
const CAREFUL = ['rm', 'mv', 'mkdir', 'mktemp', 'chmod'];
/** And these write where one of their options says. */
const WRITING = ['curl', 'wget', 'tar'];

/**
 * The options the script may use: what the programs of macOS, of GNU and of busybox all know, and mean
 * the same by. Most of them are not here to be tried, so whoever adds one has to look it up. `find` has
 * those of the `rm` it starts, and `gzip` is started by tar.
 */
const KNOWN: Record<string, string> = {
  awk: '-v',
  curl: '-fsSL -fL -s -# --proto --connect-timeout --speed-limit --speed-time -o',
  cut: '-d -f',
  find: '-prune -type -mtime -exec -rf',
  grep: '-qi',
  gzip: '-d',
  ldd: '--version',
  mkdir: '-p',
  mktemp: '-d',
  mv: '-f',
  openssl: '-sha256 -r',
  rm: '-rf',
  shasum: '-a',
  sysctl: '-n',
  tail: '-n',
  tar: '-xzof -C',
  uname: '-s -m',
  // The line of the website is among them. `--no-hsts` is for the one of GNU alone, and is used where `--help` speaks of it.
  wget: '-qO- --help --no-hsts -q -S -o -t -T -O',
};

const TARGET = `${process.platform}-${process.arch}`;
const NAME = `node-v24.99.1-${TARGET}`;
const SUMS = '/dist/latest-v24.x/SHASUMS256.txt';
const ARCHIVE = `/dist/latest-v24.x/${NAME}.tar.gz`;
const APP = '/site/share.mjs';

/** How often signals are sent all at once. bash left something behind within a dozen times. */
const ROUNDS = 25;

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
const sha256 = (content: Buffer): string => createHash('sha256').update(content).digest('hex');

/** Stands in for Tandem, and says how it was started. */
const TANDEM = `import { fstatSync } from 'node:fs';
console.log('started ' + JSON.stringify({
  args: process.argv.slice(2),
  node: process.env.WRAPPED ?? 'the one on PATH',
  terminal: process.stdin.isTTY === true,
  // The terminal or /dev/null, and not what the script itself came through.
  input: fstatSync(0).isCharacterDevice() ? 'device' : 'other',
  again: process.env.TANDEM_AGAIN,
}));
process.exitCode = Number(process.env.EXIT_CODE ?? 0);
${SHARE_END}
`;

/** Starts the Node.js of the tests, and lets it know by which name it was called. */
const NODE = `#!/bin/sh\nWRAPPED="$0" exec ${quoted(process.execPath)} "$@"\n`;
/** The same for one that takes itself for another version. */
const nodeOf = (version: string): string =>
  `if [ "$1" = -e ]; then set -- -e "Object.defineProperty(process, 'versions', { value: { node: '${version}' } }); $2"; fi\n` +
  `exec ${quoted(process.execPath)} "$@"`;

/** Something that does not get smaller, and is the same in every archive. */
const MUCH_ELSE = randomBytes(4000);

/** What nodejs.org offers for one system: much more than is needed, and owned by somebody there. */
function nodeArchive(program: string | Buffer = NODE): Buffer {
  const files = [
    ['bin/node', program],
    ['lib/much-else.js', MUCH_ELSE],
    ['LICENSE', 'text'],
  ] as const;
  // The end of each archive but the last is left out, which makes one of them.
  const parts = files.map(([name, content]) =>
    tarWith(`${NAME}/${name}`, typeof content === 'string' ? Buffer.from(content) : content, 4242),
  );
  return gzipSync(Buffer.concat([...parts.map((part) => part.subarray(0, -1024)), Buffer.alloc(1024)]));
}

const sumsFor = (archive: Buffer): string =>
  `${'0'.repeat(64)}  node-v24.99.1.tar.gz\n${'1'.repeat(64)}  ${NAME}.tar.xz\n` +
  `${sha256(archive)}  ${NAME}.tar.gz\n${'2'.repeat(64)}  node-v24.99.1-other-x64.tar.gz\n`;

/** Answers as a system of this name does, on this kind of computer. */
const unameOf = (name: string, kind: string): string =>
  `case $1 in -s) echo ${name} ;; *) echo ${kind} ;; esac`;

type Answer = string | Buffer | ((res: ServerResponse) => void);

/** Half of it, and then the connection breaks. */
const cutOff =
  (content: Buffer) =>
  (res: ServerResponse): void => {
    res.writeHead(200, { 'Content-Length': content.length });
    res.write(content.subarray(0, content.length / 2), () => res.destroy());
  };
/** Half of it, and then nothing more for as long as anybody waits. */
const standsStill = (res: ServerResponse): void => {
  res.writeHead(200, { 'Content-Length': 100_000 }).write('x'.repeat(50_000));
};

/**
 * A window with a terminal in it, where one line is typed. Node has no terminals to offer, Python
 * has. What arrives at its input is typed as well, and when it is killed the window is closed. The
 * first line it prints is the number of the process, and so of the group, that runs in there. The
 * shell that reads the line outlives Ctrl+C, as the one of a person does, and so has the exit code.
 */
const WINDOW = `
import os, pty, select, sys
pid, window = pty.fork()
if pid == 0:
    os.execv('/bin/sh', ['sh', '-c', 'trap : INT; ' + sys.argv[1]])
os.write(1, b'%d\\n' % pid)
inputs = [0, window]
while True:
    ready = select.select(inputs, [], [])[0]
    if 0 in ready:
        typed = os.read(0, 1024)
        if typed:
            os.write(window, typed)
        else:
            inputs.remove(0)
    if window in ready:
        try:
            shown = os.read(window, 65536)
        except OSError:
            shown = b''
        if not shown:
            break
        os.write(1, shown)
status = os.waitpid(pid, 0)[1]
os._exit(128 + os.WTERMSIG(status) if os.WIFSIGNALED(status) else os.WEXITSTATUS(status))
`;
const python = system('python3');

const run = usePrograms();
let script: string;
const servers: Server[] = [];
/**
 * The groups of processes the tests have started and that may still be there. One that has gone is
 * taken out at once: its number is given to another program before long, which is not ours to end.
 */
const groups = new Set<number>();
const forgetIfGone = (group: number): void => {
  if (!isRunning(-group)) groups.delete(group);
};
/** Whether all of a group ends by itself in good time. */
async function allGone(group: number): Promise<boolean> {
  const gone = await hasGone(-group);
  forgetIfGone(group);
  return gone;
}
/**
 * The exit code of a program that is to end by itself now. If it does not, this says what is left of
 * it: once in thousands of runs bash did not end, for a reason nobody could look at any more.
 */
async function endsNow(program: Program): Promise<number | null> {
  let deadline: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => (deadline = setTimeout(resolve, 45_000, 'late')));
  const code = await Promise.race([program.end(), late]);
  clearTimeout(deadline);
  if (code !== 'late') return code;
  const all = spawnSync('ps', ['-axwwo', 'pgid=,pid=,ppid=,stat=,args='], { encoding: 'utf8' }).stdout;
  const left = all.split('\n').filter((line) => Number.parseInt(line, 10) === program.pid);
  throw new Error(`it has not ended:\n${left.join('\n')}\nand has said:\n${program.output}`);
}

/** Where the careful programs write down what they refused. */
const strays: string[] = [];
/** Where all of them write down with which options they were called. */
const uses: string[] = [];

/** The real programs, by size and date: a test must not be what changes them, on anybody's computer. */
const realPrograms = (): string[] =>
  [...TOOLS.split(' '), ...CAREFUL, 'sh', 'dash', 'bash', 'busybox', 'wget', 'shasum', 'openssl', 'python3']
    .map(system)
    .filter((file) => file !== null)
    .map((file) => `${file} ${statSync(file).size} ${statSync(file).mtimeMs}`);
const before = realPrograms();

beforeAll(async () => {
  script = await readFile(fileURLToPath(new URL('../../../../scripts/share.sh', import.meta.url)), 'utf8');
});
afterAll(async () => {
  for (const group of groups) {
    try {
      process.kill(-group, 'SIGKILL');
    } catch {
      // It has gone, as it should have.
    }
  }
  await Promise.all(
    servers.map((server) => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    }),
  );
  const written = (files: string[]): string[] =>
    files.filter((file) => existsSync(file)).map((file) => readFileSync(file, 'utf8'));
  const refused = written(strays);
  // The last line is empty, or half of one where the disk was full.
  const options = new Set(written(uses).flatMap((text) => text.split('\n').slice(0, -1)));
  await removeTempDirs();
  // Everything goes into one folder, and nothing else on the computer changes.
  expect(refused).toEqual([]);
  expect(realPrograms()).toEqual(before);
  const known = Object.entries(KNOWN).flatMap(([name, all]) => all.split(' ').map((one) => `${name} ${one}`));
  expect([...options].filter((option) => !known.includes(option)).join('\n')).toBe('');
});

interface Setup {
  /** What is on the `PATH`. */
  tools?: string;
  /** The name of the home folder. */
  user?: string;
  /** What to change in the script. */
  change?: (script: string) => string;
}

/** A computer without Node.js for one test, and the internet as it sees it. */
async function computer({ tools = TOOLS, user = "Zoë & Jan's 电脑 100%", change }: Setup = {}) {
  const text = change ? change(script) : script;
  const dir = await tempDir();
  const programs = join(dir, 'programs');
  const userHome = join(dir, user);
  await mkdir(programs);
  await mkdir(userHome);
  // Every program is a file of the test's own that starts the real one, and never a link to it: who
  // writes a stand-in to the name of a link writes over the real one. For the same reason a stand-in
  // is always a new file, which is then given the name.
  let written = 0;
  const program = async (name: string, text: string): Promise<void> => {
    const fresh = join(dir, `program ${++written}`);
    await writeFile(fresh, `#!/bin/sh\n${text}\n`, { flag: 'wx' });
    await chmod(fresh, 0o755);
    await rename(fresh, join(programs, name));
  };
  const strayed = join(dir, 'strayed');
  strays.push(strayed);
  const used = join(programs, '.used');
  uses.push(used);
  /** Writes down the options a program is called with, unless the test has made the disk full. */
  const noted = (name: string): string =>
    `for word in "$@"; do case $word in -*) echo "${name} $word" 2>/dev/null >>${quoted(used)} ;; esac; done\n`;
  for (const name of tools.split(' ')) {
    const file = system(name);
    const writes = `last=
for word in "$@"; do
  case $last,$word in
    -[oOC],*/../* | -[oOC],*/..) ;;
    -[oOC],${quoted(userHome)}/*) last=; continue ;;
    -[oOC],*) ;;
    *) last=$word; continue ;;
  esac
  echo "${name} $*" >>${quoted(strayed)}
  exit 1
done
`;
    const first = noted(name) + (WRITING.includes(name) ? writes : '');
    if (file) await program(name, `${first}exec ${quoted(file)} "$@"`);
  }
  /** One of the careful programs, with something that happens right before or after its work. */
  const careful = (name: string, { before = '', after = '' } = {}): Promise<void> =>
    program(
      name,
      `${noted(name)}for word in "$@"; do
  case $word in
    */../* | */..) ;;
    -* | 700 | ${quoted(userHome)}/*) continue ;;
  esac
  echo "${name} $*" >>${quoted(strayed)}
  exit 1
done
${before}
${quoted(system(name) ?? name)} "$@"
code=$?
${after}
exit $code`,
    );
  for (const name of CAREFUL) await careful(name);

  const archive = nodeArchive();
  const internet = new Map<string, Answer>([
    [APP, TANDEM],
    [SUMS, sumsFor(archive)],
    [ARCHIVE, archive],
  ]);
  const reply = (res: ServerResponse, answer: Answer | undefined): void => {
    if (typeof answer === 'function') answer(res);
    else res.writeHead(answer === undefined ? 404 : 200).end(answer ?? '<h1>Not found</h1>');
  };
  const listen = async (server: Server): Promise<number> => {
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  };
  const asked: string[] = [];
  const server = createServer((req, res) => {
    const path = req.url ?? '';
    asked.push(path);
    reply(res, internet.get(path));
  });
  const origin = `http://127.0.0.1:${await listen(server)}`;
  const site = `${origin}/site`;
  // As the build of the site does it.
  internet.set('/site/share.sh', text.replaceAll('@TANDEM_SITE@', site));

  const env: NodeJS.ProcessEnv = {
    PATH: programs,
    HOME: userHome,
    TANDEM_HOME: join(userHome, 'the tandem'),
    TANDEM_SITE: `${site}/`,
    TANDEM_NODE_DIST: `${origin}/dist/`,
    // Whatever would go to a real address gets no further than this.
    https_proxy: 'http://127.0.0.1:9',
  };
  const started = (program: Program, group = program.pid): Program => {
    groups.add(group);
    if (program.code === undefined) program.child.once('exit', () => forgetIfGone(group));
    else forgetIfGone(group);
    return program;
  };
  /** The same internet with https, except for what is in `answers`. Below /moved it is there again. */
  const secure = async () => {
    const certificate = makeCertificate(['localhost']);
    const authority = join(dir, 'authority.pem');
    await writeFile(authority, certificate.cert);
    await writeFile(join(dir, 'settings of wget'), `ca_certificate = ${authority}\n`);
    Object.assign(env, {
      CURL_CA_BUNDLE: authority,
      WGETRC: join(dir, 'settings of wget'),
      no_proxy: 'localhost',
    });
    const answers = new Map<string, Answer>();
    const server = createSecureServer(certificate, (req, res) => {
      const path = req.url ?? '';
      const moved = path.startsWith('/moved/');
      // As GitHub Pages and nodejs.org do. curl would go by it at once, and the test is about the rest.
      if (moved) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      reply(
        res,
        moved ? internet.get(path.slice('/moved'.length)) : (answers.get(path) ?? internet.get(path)),
      );
    });
    return { origin: `https://localhost:${await listen(server)}`, answers };
  };
  // In a session of its own, where there is no terminal, whatever the tests themselves run in.
  const options = { env, cwd: dir, detached: true };

  return {
    dir,
    userHome,
    home: join(userHome, 'the tandem'),
    env,
    site,
    internet,
    asked,
    program,
    careful,
    secure,
    /** `sh <script`, which is what `curl … | sh` is for the shell. */
    pipe(shell: string[], args: string[] = []): Program {
      const [file, ...before] = [...shell, '-s', '--', ...args];
      const piped = run(file, before, { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
      piped.child.stdin?.on('error', () => undefined).end(text);
      return started(piped);
    },
    /** `sh share.sh`, for somebody who has downloaded it first. */
    async file(shell: string[], args: string[] = []): Promise<Program> {
      const path = join(dir, 'share.sh');
      await writeFile(path, text);
      const [file, ...before] = [...shell, path, ...args];
      return started(run(file, before, options));
    },
    /** The line of the website, typed into a terminal. */
    async type(shell: string[], args: string[] = [], fetch = 'curl -fsSL') {
      delete env.TANDEM_HOME;
      const line = `${fetch} ${site}/share.sh | ${[...shell, '-s', '--', ...args].map(quoted).join(' ')}`;
      const window = run(python!, ['-I', '-c', WINDOW, line], {
        ...options,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      window.child.stdin?.on('error', () => undefined);
      await window.says('\n');
      const group = Number.parseInt(window.output, 10);
      started(window, group);
      return {
        window,
        group,
        home: join(userHome, '.tandem'),
        press: (keys: string) => void window.child.stdin?.write(keys),
        /** What stood in the window, the number before it left out. */
        shown: () => window.output.replace(/^\d+\n/, '').replaceAll('\r\n', '\n'),
      };
    },
  };
}

/** The command itself, made in the folder of a test. */
async function realTandem(dir: string): Promise<Buffer> {
  const outfile = join(dir, 'share.mjs');
  await buildShare({ outfile, hostedEditor: 'https://a.example/app/' });
  return readFile(outfile);
}

/** How Tandem was started, or `null` when it was not. */
const startOf = (output: string) =>
  JSON.parse(/^started (.*?)\r?$/m.exec(output)?.[1] ?? 'null') as {
    args: string[];
    node: string;
    terminal: boolean;
    input: string;
    again: string;
  } | null;

const filesIn = async (folder: string): Promise<string[]> =>
  (await readdir(folder, { recursive: true }).catch(() => [])).sort();
const NODE_FILES = ['node', 'node/LICENSE', 'node/bin', 'node/bin/node'];
const APP_FILES = ['app', 'app/share.mjs'];

const modeOf = async (path: string): Promise<string> => ((await stat(path)).mode & 0o777).toString(8);

it.skipIf(process.platform === 'win32')('there is a shell to try share.sh with', () => {
  expect(SHELLS).not.toEqual([]);
});

describe.concurrent.each(SHELLS)('share.sh with $name', ({ shell }) => {
  it('gets Node.js once it may, and Tandem, and runs it', async () => {
    const { home, userHome, site, asked, pipe, file } = await computer();
    const again = `curl -fsSL ${site}/share.sh | sh -s --`;
    for (const refused of [pipe(shell, ['--port', '9000']), await file(shell, ['--port', '9000'])]) {
      expect(await refused.end()).toBe(1);
      expect(refused.output).toBe(
        'Tandem needs Node.js, and there is nobody here to ask whether it may be\ndownloaded.\n' +
          `To allow it: ${again} --yes\nThe options you have given go behind that.\n`,
      );
    }
    expect(asked).toEqual([]);
    expect(await readdir(userHome)).toEqual([]);

    const first = pipe(shell, ['--yes', '--port', '9000', '--data', 'two  words']);
    expect(await first.end()).toBe(0);
    const { args, ...rest } = startOf(first.output)!;
    expect(rest).toEqual({ node: join(home, 'node/bin/node'), terminal: false, input: 'device', again });
    expect(args.slice(-5)).toEqual(['--yes', '--port', '9000', '--data', 'two  words']);
    expect(first.output).toMatch(/^Downloading Node\.js\.\.\.\nstarted .*\n$/);
    expect(asked).toEqual([SUMS, ARCHIVE, APP]);
    expect(await filesIn(home)).toEqual([...APP_FILES, ...NODE_FILES]);
    expect(await readdir(userHome)).toEqual(['the tandem']);

    // Nobody else on this computer can look into it, nor put another program there.
    const folders = ['', 'app', 'node', 'node/bin'];
    expect(await Promise.all(folders.map((name) => modeOf(join(home, name))))).toEqual(
      folders.map(() => '700'),
    );
    expect(await modeOf(join(home, 'app/share.mjs'))).toBe('600');
    for (const name of await filesIn(home)) {
      expect((await stat(join(home, name))).uid, name).toBe(process.getuid?.());
    }

    // From then on without a question, and with the newest Tandem each time.
    asked.length = 0;
    const next = await file(shell);
    expect(await next.end()).toBe(0);
    expect(startOf(next.output)).toMatchObject({ args: [], node: join(home, 'node/bin/node') });
    expect(asked).toEqual([APP]);
  });

  it('hands on the arguments as they are, and the exit code', async () => {
    const { env, program, pipe, file } = await computer();
    await program('node', nodeOf(process.versions.node));
    const words = ['--data', ' two  words ', '', `it's "$HOME" \`x\` \\ * ;`, 'Zoë\nand Jan', '--', '-n'];
    env.EXIT_CODE = '7';
    for (const started of [pipe(shell, words), await file(shell, words)]) {
      expect(await started.end()).toBe(7);
      expect(startOf(started.output)?.args).toEqual(words);
    }
    // `pnpm share -- --help`, as npm wants it, may have taught somebody to write two of them.
    const dashes = pipe(shell, ['--', '--help']);
    expect(await dashes.end()).toBe(7);
    expect(startOf(dashes.output)?.args).toEqual(['--help']);
  });

  it('uses the Node.js that is there, if it is new enough', async () => {
    const { home, asked, program, pipe } = await computer();
    const nodeOn = async (): Promise<string | undefined> => {
      const program = pipe(shell);
      const code = await program.end();
      if (code === 1) expect(program.output).toContain('there is nobody here to ask');
      return startOf(program.output)?.node;
    };
    for (const version of ['18.20.4', '9.9.9']) {
      await program('node', nodeOf(version));
      expect(await nodeOn(), version).toBeUndefined();
    }
    // What a version manager leaves there when no version is chosen.
    await program('node', 'echo "No version is set for command node"; exit 126');
    expect(await nodeOn()).toBeUndefined();
    expect(asked).toEqual([]);
    for (const version of ['20.0.0', '100.1.0']) {
      await program('node', nodeOf(version));
      expect(await nodeOn(), version).toBe('the one on PATH');
    }
    expect(await filesIn(home)).toEqual(APP_FILES);

    // Ours from last time is as good, but only if it still runs.
    await program('node', nodeOf('18.20.4'));
    expect(await pipe(shell, ['--yes']).end()).toBe(0);
    expect(await nodeOn()).toBe(join(home, 'node/bin/node'));
    await writeFile(join(home, 'node/bin/node'), 'half of it');
    expect(await nodeOn()).toBeUndefined();
    const repaired = pipe(shell, ['--yes']);
    expect(await repaired.end()).toBe(0);
    expect(startOf(repaired.output)?.node).toBe(join(home, 'node/bin/node'));
    expect(await filesIn(home)).toEqual([...APP_FILES, ...NODE_FILES]);
  });

  it('keeps nothing of a Node.js that did not arrive as it should', async () => {
    const { home, internet, pipe } = await computer();
    // What is there for somebody who asks for no file in particular.
    internet.set('/dist/latest-v24.x/', '<h1>Index</h1>');
    const archive = nodeArchive();
    const noArchive = Buffer.from('<h1>Come in</h1>');
    const foreign = nodeArchive(Buffer.from('\x7fELF of another kind of computer'));
    const cases: [string, Answer | undefined, Answer | undefined, string][] = [
      ['no list', undefined, archive, 'Node.js could not be downloaded.\nTry again'],
      ['no archive', sumsFor(archive), undefined, 'Node.js could not be downloaded.\nTry again'],
      ['not for us', sumsFor(archive).replaceAll(TARGET, 'x'), archive, 'Node.js could not be downloaded.'],
      ['cut off', sumsFor(archive), cutOff(archive), 'Node.js could not be downloaded.\nTry again'],
      ['changed', sumsFor(archive), foreign, 'is not the one nodejs.org has published, so nothing'],
      ['no archive at all', sumsFor(noArchive), noArchive, 'Node.js could not be unpacked into'],
      ['does not run', sumsFor(foreign), foreign, 'does not run on this computer.'],
    ];
    for (const [name, sums, file, words] of cases) {
      for (const [path, answer] of [[SUMS, sums] as const, [ARCHIVE, file] as const]) {
        if (answer === undefined) internet.delete(path);
        else internet.set(path, answer);
      }
      const program = pipe(shell, ['--yes']);
      expect(await program.end(), name).toBe(1);
      expect(program.output, name).toContain(words);
      expect(startOf(program.output), name).toBeNull();
      expect(await filesIn(home), name).toEqual([]);
    }
  });

  it('starts the Tandem from last time when there is no whole new one', async () => {
    const { home, internet, program, pipe } = await computer();
    await program('node', nodeOf(process.versions.node));
    const wrong: [string, Answer | undefined][] = [
      ['half of it', TANDEM.slice(0, -5)],
      ['broken off', cutOff(Buffer.from(TANDEM))],
      ["a hotel's page", '<html>Please sign in to the Wi-Fi</html>\n'],
      ['a page with zeros in it', Buffer.from('<html>\0\0</html>')],
      ['nothing', ''],
      ['no such file', undefined],
    ];
    const publish = (answer: Answer | undefined): void => {
      if (answer === undefined) internet.delete(APP);
      else internet.set(APP, answer);
    };
    for (const [name, answer] of wrong) {
      publish(answer);
      const first = pipe(shell);
      expect(await first.end(), name).toBe(1);
      expect(first.output, name).toMatch(
        /^Tandem could not be fetched from \S+\/site\nIs this computer on the internet\? Try again in a moment\.\n$/,
      );
      expect(await filesIn(home), name).toEqual([]);
    }
    publish(TANDEM);
    expect(await pipe(shell).end()).toBe(0);
    for (const [name, answer] of wrong) {
      publish(answer);
      const later = pipe(shell);
      expect(await later.end(), name).toBe(0);
      expect(later.output, name).toMatch(
        /^The newest Tandem could not be fetched\. This starts the one from last time\.\nstarted .*\n$/,
      );
      expect(await filesIn(home), name).toEqual(APP_FILES);
    }
    expect(await readFile(join(home, 'app/share.mjs'), 'utf8')).toBe(TANDEM);
  });

  it('does nothing at all when it was cut off itself', async () => {
    const { dir, userHome, asked, program } = await computer();
    const ran = join(dir, 'ran');
    // The first thing the script does is to look for this one.
    await program('node', `echo ran >>${quoted(ran)}\nexit 1`);
    const cuts = join(dir, 'cuts');
    await mkdir(cuts);
    const lines = script.trimEnd().split('\n');
    let end = 0;
    for (const line of lines) {
      for (const at of new Set([end + Math.floor(line.length / 2), end + line.length])) {
        if (at < script.trimEnd().length) await writeFile(join(cuts, String(at)), script.slice(0, at));
      }
      end += line.length + 1;
    }
    const all = 'cd "$1"; shift; for cut in *; do "$@" <"$cut" 2>/dev/null; done; echo done';
    const tried = async (): Promise<string> => {
      const program = run('/bin/sh', ['-c', all, 'sh', cuts, ...shell], {
        env: { PATH: join(dir, 'programs'), HOME: userHome, TANDEM_SITE: 'http://127.0.0.1:9' },
        cwd: dir,
        detached: true,
      });
      expect(await program.end()).toBe(0);
      return program.output;
    };
    expect((await readdir(cuts)).length).toBeGreaterThan(lines.length);
    expect(await tried()).toBe('done\n');
    expect(existsSync(ran)).toBe(false);
    // The whole of it would have been noticed.
    await writeFile(join(cuts, 'whole'), script.trimEnd());
    await tried();
    expect(existsSync(ran)).toBe(true);
    expect(asked).toEqual([]);
    expect(await readdir(userHome)).toEqual([]);
  });

  it('says so when nodejs.org has nothing for this system', async () => {
    const { userHome, site, asked, program, pipe } = await computer();
    const says = async (words: string): Promise<void> => {
      const refused = pipe(shell, ['--yes']);
      expect(await refused.end()).toBe(1);
      expect(refused.output).toBe(words);
    };
    const own = 'Install Node.js 20 or newer yourself (https://nodejs.org), then try again.\n';
    const uname = (name: string, kind: string): Promise<void> => program('uname', unameOf(name, kind));
    await uname('Linux', 'armv7l');
    await says(`This script has no Node.js for this kind of computer (armv7l).\n${own}`);
    await uname('FreeBSD', 'amd64');
    await says(`This script has no Node.js for this kind of system (FreeBSD).\n${own}`);
    await uname('MINGW64_NT-10.0', 'x86_64');
    await says(
      'This is the line for Mac and Linux. On Windows, open PowerShell and enter\nthis one:\n' +
        `  irm ${site}/share.ps1 | iex\n`,
    );
    await uname('Linux', 'aarch64');
    await program('getconf', 'echo 32');
    await says(`This script has no Node.js for a 32-bit system.\n${own}`);
    await program('getconf', 'echo 64');
    await program('ldd', 'echo "musl libc (x86_64)" >&2; exit 1');
    await says(
      'The Node.js from nodejs.org does not run on this system (musl).\n' +
        'Install the one of your system, version 20 or newer, then start this again.\nOn Alpine Linux:\n' +
        '  apk add nodejs\n',
    );
    expect(asked).toEqual([]);
    expect(await readdir(userHome)).toEqual([]);
  });

  it('asks nodejs.org for the file of this kind of computer', async () => {
    const { internet, asked, program, pipe } = await computer();
    const kinds = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'];
    internet.set(SUMS, kinds.map((kind) => `${'0'.repeat(64)}  node-v24.99.1-${kind}.tar.gz\n`).join(''));
    await program('getconf', 'echo 64');
    await program('ldd', 'echo "ldd (GNU libc) 2.39"');
    for (const [name, machine, translated, kind] of [
      ['Linux', 'x86_64', '', 'linux-x64'],
      ['Linux', 'aarch64', '', 'linux-arm64'],
      ['Darwin', 'arm64', '0', 'darwin-arm64'],
      ['Darwin', 'x86_64', '', 'darwin-x64'],
      // A terminal made for Intel, on a Mac with a processor of Apple's.
      ['Darwin', 'x86_64', '1', 'darwin-arm64'],
    ]) {
      asked.length = 0;
      await program('uname', unameOf(name, machine));
      await program('sysctl', translated ? `echo ${translated}` : 'exit 1');
      expect(await pipe(shell, ['--yes']).end()).toBe(1);
      expect(asked).toEqual([SUMS, `/dist/latest-v24.x/node-v24.99.1-${kind}.tar.gz`]);
    }
  });

  it('says so when it cannot write', async () => {
    const { home, env, asked, internet, program, pipe } = await computer();
    await writeFile(home, 'a file in its place');
    const nowhere = pipe(shell, ['--yes']);
    expect(await nowhere.end()).toBe(1);
    expect(nowhere.output).toBe(`Nothing can be written into ${home}.\n`);
    expect(await readFile(home, 'utf8')).toBe('a file in its place');
    expect(asked).toEqual([]);

    delete env.TANDEM_HOME;
    delete env.HOME;
    const homeless = pipe(shell, ['--yes']);
    expect(await homeless.end()).toBe(1);
    expect(homeless.output).toBe('HOME is not set, so there is nowhere to put anything.\n');
  });

  it.skipIf(process.getuid?.() !== 0 || !system('setpriv'))(
    'does the same for somebody who is not root',
    async () => {
      const { dir, home, userHome, asked, pipe } = await computer();
      const NOBODY = 65534;
      const asNobody = [
        system('setpriv')!,
        `--reuid=${NOBODY}`,
        `--regid=${NOBODY}`,
        '--clear-groups',
        ...shell,
      ];
      // The home folder of somebody else.
      await chmod(dir, 0o755);
      const locked = pipe(asNobody, ['--yes']);
      expect(await locked.end()).toBe(1);
      expect(locked.output).toBe(`Nothing can be written into ${home}.\n`);
      expect(asked).toEqual([]);
      expect(await readdir(userHome)).toEqual([]);
      // And their own.
      await chown(userHome, NOBODY, NOBODY);
      const started = pipe(asNobody, ['--yes']);
      expect(await started.end(), started.output).toBe(0);
      expect(startOf(started.output)?.node).toBe(join(home, 'node/bin/node'));
      expect(await filesIn(home)).toEqual([...APP_FILES, ...NODE_FILES]);
      for (const name of await filesIn(home)) expect((await stat(join(home, name))).uid, name).toBe(NOBODY);
      expect(await modeOf(home)).toBe('700');
    },
  );

  it.each(['curl', 'wget'].filter(system))('says so when the disk is full, with %s', async (only) => {
    const { home, internet, program, pipe } = await computer({ tools: TOOLS.replace('curl', only) });
    // No file may grow past half a kilobyte here, which is what a full disk is like.
    internet.set(APP, `${'//\n'.repeat(1000)}${TANDEM}`);
    const full = ['/bin/sh', '-c', `trap '' XFSZ; ulimit -f 1; exec "$@"`, 'sh', ...shell];
    const words =
      'What was downloaded could not be written to the disk. Is it full? Make some\nroom, and start this again.\n';
    const noNode = pipe(full, ['--yes']);
    expect(await noNode.end()).toBe(1);
    expect(noNode.output).toBe(`Downloading Node.js...\n${words}`);
    expect(await filesIn(home)).toEqual([]);
    await program('node', nodeOf(process.versions.node));
    const noTandem = pipe(full);
    expect(await noTandem.end()).toBe(1);
    expect(noTandem.output).toBe(words);
    expect(await filesIn(home)).toEqual([]);
  });

  it('is content with a folder that is empty, or that a start before this one has begun', async () => {
    const { env, userHome, program, pipe } = await computer();
    await program('node', nodeOf(process.versions.node));
    const files = ['.DS_Store', 'node/LICENSE', 'node/bin/node', 'part.a1B2c3/sums'];
    for (const there of [[], files, ['app/share.mjs', 'data/x'], ['tunnel.log', 'bin/cloudflared']]) {
      const place = join(userHome, `place for ${there.join().replaceAll('/', ' ')}`);
      await mkdir(place);
      for (const name of there) {
        await mkdir(dirname(join(place, name)), { recursive: true });
        await writeFile(join(place, name), 'x');
      }
      for (const name of [place, `${place}/`]) {
        env.TANDEM_HOME = name;
        const program = pipe(shell);
        expect(await program.end(), program.output).toBe(0);
      }
      expect(await filesIn(place)).toEqual(expect.arrayContaining([...there, ...APP_FILES]));
      expect(await modeOf(place)).toBe('700');
    }
    // It may be a link to another disk, and need not say where it begins.
    await mkdir(join(userHome, 'other disk'));
    await symlink(join(userHome, 'other disk'), join(userHome, 'link'));
    env.TANDEM_HOME = join(userHome, 'link');
    expect(await pipe(shell).end()).toBe(0);
    expect(await filesIn(join(userHome, 'other disk'))).toEqual(APP_FILES);
    env.TANDEM_HOME = '-from here';
    const inHome = ['/bin/sh', '-c', 'cd "$HOME" && exec "$@"', 'sh', ...shell];
    const from = pipe(inHome);
    expect(await from.end(), from.output).toBe(0);
    expect(await filesIn(join(userHome, '-from here'))).toEqual(APP_FILES);
  });

  it('leaves a folder alone that is in use for something else', async () => {
    const { env, dir, userHome, asked, program, pipe } = await computer();
    const refuses = async (place: string, name = place): Promise<void> => {
      env.TANDEM_HOME = place;
      // Also where no names are filled in for a `*`.
      for (const started of [pipe(shell, ['--yes']), pipe([...shell, '-f'], ['--yes'])]) {
        expect(await started.end(), place).toBe(1);
        expect(started.output).toBe(
          `There are other things in ${name} already,\nand Tandem needs a folder of its own.\n` +
            'Set TANDEM_HOME to one that is empty, or that does not exist yet.\n',
        );
      }
    };
    // Among them a Node.js that is too old for Tandem, which it would otherwise replace.
    for (const there of ['a letter.txt', '.hidden', 'app/share.js', 'node/lib/x.js', 'bin/cloudflared']) {
      const place = join(dir, there.replaceAll('/', ' in '));
      await mkdir(dirname(join(place, there)), { recursive: true });
      await writeFile(join(place, there), 'mine');
      await mkdir(join(place, 'node/bin'), { recursive: true });
      await writeFile(join(place, 'node/bin/node'), 'mine');
      await chmod(place, 0o755);
      const before = await filesIn(place);
      await refuses(place);
      await refuses(`${place}/`);
      expect(await filesIn(place)).toEqual(before);
      expect(await readFile(join(place, 'node/bin/node'), 'utf8')).toBe('mine');
      expect(await modeOf(place)).toBe('755');
      await symlink(place, `${place} linked`);
      await refuses(`${place} linked`);
    }
    // A link to nowhere is something as well.
    await mkdir(join(dir, 'links'));
    await symlink('nowhere', join(dir, 'links/one'));
    await refuses(join(dir, 'links'));
    await writeFile(join(userHome, 'mine'), '');
    await refuses(userHome);
    await refuses('/');
    expect(asked).toEqual([]);
    expect(await readdir(userHome)).toEqual(['mine']);

    // The usual place is Tandem's own, whatever a later version of it or a clone has put there.
    delete env.TANDEM_HOME;
    await program('node', nodeOf(process.versions.node));
    await mkdir(join(userHome, '.tandem'));
    await writeFile(join(userHome, '.tandem/something new'), '');
    expect(await pipe(shell).end()).toBe(0);
  });

  it('clears away what a power cut has left, and nothing else', async () => {
    const { home, userHome, program, pipe } = await computer();
    await program('node', nodeOf(process.versions.node));
    expect(await pipe(shell).end()).toBe(0);
    const daysAgo = (days: number): Date => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    for (const [name, days] of [
      ['part.a1B2c3', 3],
      ['part.today0', 0],
      ['part.of mine', 3],
      ['parts', 3],
    ] as const) {
      await mkdir(join(home, name));
      await writeFile(join(home, name, 'sums'), 'x');
      await utimes(join(home, name), daysAgo(days), daysAgo(days));
    }
    await mkdir(join(userHome, 'elsewhere'));
    await writeFile(join(userHome, 'elsewhere/letter'), 'x');
    await utimes(join(userHome, 'elsewhere'), daysAgo(3), daysAgo(3));
    await symlink(join(userHome, 'elsewhere'), join(home, 'part.linked'));
    await lutimes(join(home, 'part.linked'), daysAgo(3), daysAgo(3));
    const later = pipe(shell);
    expect(await later.end()).toBe(0);
    expect(later.output).toMatch(/^started .*\n$/);
    expect((await readdir(home)).sort()).toEqual([
      'app',
      'part.linked',
      'part.of mine',
      'part.today0',
      'parts',
    ]);
    expect(await readdir(join(userHome, 'elsewhere'))).toEqual(['letter']);
  });

  it('does not mind what is switched on for every shell', async () => {
    for (const options of ['-e', '-eu', '-euf', '-m']) {
      const { home, internet, pipe } = await computer();
      const first = pipe([...shell, options], ['--yes', '--port', '9000']);
      expect(await first.end(), `${options}: ${first.output}`).toBe(0);
      expect(startOf(first.output)?.node).toBe(join(home, 'node/bin/node'));
      internet.delete(APP);
      expect(await pipe([...shell, options]).end(), options).toBe(0);
      expect(await filesIn(home)).toEqual([...APP_FILES, ...NODE_FILES]);
    }
  });

  it('keeps its own files to the person, and leaves the rights of all others as they were', async () => {
    const { internet, program, pipe } = await computer();
    await program('node', nodeOf(process.versions.node));
    internet.set(APP, `console.log(process.umask().toString(8));\n${SHARE_END}\n`);
    for (const mask of ['22', '2', '77']) {
      const started = pipe(['/bin/sh', '-c', `umask ${mask}; exec "$@"`, 'sh', ...shell]);
      expect(await started.end()).toBe(0);
      expect(started.output).toBe(`${mask}\n`);
    }
  });

  it('starts from a home folder that is a link', async () => {
    const { dir, env, userHome, internet, program, pipe } = await computer();
    await program('node', nodeOf(process.versions.node));
    internet.set(APP, await realTandem(dir));
    delete env.TANDEM_HOME;
    env.HOME = join(userHome, 'link');
    await mkdir(join(userHome, 'really here'));
    await symlink('really here', env.HOME);
    const started = pipe(shell, ['--version']);
    expect(await started.end()).toBe(0);
    expect(started.output).toMatch(/^\d+\.\d+\.\d+\n$/);
    expect(await filesIn(join(userHome, 'really here/.tandem'))).toEqual(APP_FILES);
  });

  it('is content with a home folder of any name but one', async () => {
    const { userHome, asked, pipe } = await computer({ user: 'back\\slash' });
    const refused = pipe(shell, ['--yes']);
    expect(await refused.end()).toBe(1);
    expect(refused.output).toBe(
      `Tandem cannot be started from a folder with a \\ in its name, such as ${userHome}/the tandem.\n` +
        'Set TANDEM_HOME to another one.\n',
    );
    expect(asked).toEqual([]);
    expect(await readdir(userHome)).toEqual([]);
    for (const user of ['with  spaces', '-n $HOME `x` "y"', 'Ελένη:二 [a]*', '#1?a=%41&b']) {
      const { home, pipe } = await computer({ user });
      const program = pipe(shell, ['--yes']);
      expect(await program.end(), program.output).toBe(0);
      expect(startOf(program.output)?.node).toBe(join(home, 'node/bin/node'));
      expect(await filesIn(home), user).toEqual([...APP_FILES, ...NODE_FILES]);
    }
  });

  it('is not troubled by another start at the same time', async () => {
    const { home, asked, internet, careful, pipe } = await computer();
    // Neither gets its archive before both have asked for it, and what then removes or moves
    // something takes its time, so that each is in the way of the other as much as can be.
    const archive = nodeArchive();
    const waiting: ServerResponse[] = [];
    internet.set(ARCHIVE, (res) => {
      waiting.push(res);
      if (waiting.length === 2) for (const one of waiting) one.writeHead(200).end(archive);
    });
    for (const name of ['rm', 'mv']) await careful(name, { after: 'sleep 0.2' });
    const starts = [pipe(shell, ['--yes']), pipe(shell, ['--yes'])];
    for (const start of starts) {
      expect(await start.end(), start.output).toBe(0);
      expect(startOf(start.output)?.node).toBe(join(home, 'node/bin/node'));
    }
    expect(asked.filter((path) => path === ARCHIVE)).toHaveLength(2);
    expect(await filesIn(home)).toEqual([...APP_FILES, ...NODE_FILES]);
  });

  it.each(['curl', 'wget'].filter(system))('does with nothing but %s', async (only) => {
    const { home, site, internet, pipe } = await computer({ tools: TOOLS.replace('curl', only) });
    const refused = pipe(shell);
    expect(await refused.end()).toBe(1);
    // The line to start it again is one that works here.
    const again = `${only === 'curl' ? 'curl -fsSL' : 'wget -qO-'} ${site}/share.sh | sh -s --`;
    expect(refused.output).toMatch(/there is nobody here to ask .*\ndownloaded\.\nTo allow it: .* --yes\n$/);
    expect(refused.output).toContain(`To allow it: ${again} --yes\n`);

    internet.set(ARCHIVE, cutOff(nodeArchive()));
    const broken = pipe(shell, ['--yes']);
    expect(await broken.end()).toBe(1);
    expect(broken.output).toBe(
      'Downloading Node.js...\nNode.js could not be downloaded.\n' +
        'Try again in a moment. Or install Node.js yourself: https://nodejs.org\n',
    );
    expect(await filesIn(home)).toEqual([]);

    internet.set(ARCHIVE, nodeArchive());
    const program = pipe(shell, ['--yes']);
    expect(await program.end()).toBe(0);
    expect(startOf(program.output)).toMatchObject({ again });
    internet.delete(APP);
    const later = pipe(shell);
    expect(await later.end()).toBe(0);
    expect(later.output).toContain('This starts the one from last time.');
    expect(await filesIn(home)).toEqual([...APP_FILES, ...NODE_FILES]);
  });

  it.each(['curl', 'wget'].filter(system))('never leaves https with %s', async (only) => {
    const { env, dir, home, userHome, site, asked, secure, pipe } = await computer({
      tools: TOOLS.replace('curl', only),
    });
    const { origin, answers } = await secure();
    env.TANDEM_SITE = `${origin}/site`;
    env.TANDEM_NODE_DIST = `${origin}/dist`;
    const plain = new URL(site).origin;
    const to =
      (location: string): Answer =>
      (res) =>
        res.writeHead(302, { Location: location }).end();
    for (const path of [SUMS, ARCHIVE, APP]) {
      answers.set(path, to(`${plain}${path}`));
      const led = pipe(shell, ['--yes']);
      expect(await led.end(), path).toBe(1);
      expect(led.output, path).toMatch(
        /(Node\.js could not be downloaded\.|Is this computer on the internet\?)/,
      );
      expect(startOf(led.output)).toBeNull();
      // curl does not even ask there.
      if (only === 'curl') expect(asked).toEqual([]);
      // From one address with https to another is as good as straight there.
      answers.set(path, to(`${origin}/moved${path}`));
    }
    const program = pipe(shell, ['--yes']);
    expect(await program.end(), program.output).toBe(0);
    expect(startOf(program.output)?.node).toBe(join(home, 'node/bin/node'));
    // Nothing else on the computer has changed: wget has a list of sites that it keeps by itself.
    expect(await readdir(userHome)).toEqual(['the tandem']);
    expect((await readdir(dir)).filter((name) => name.startsWith('wget'))).toEqual([]);
  });

  it.skipIf(!system('wget'))('asks nothing of wget that the one of busybox does not know', async () => {
    const { home, program, pipe } = await computer({ tools: TOOLS.replace('curl', 'wget') });
    // It goes by the short options, and ends with what it knows where it does not know something.
    await program(
      'wget',
      `for word in "$@"; do
  case $word in --*) echo 'Usage: wget [-cqS] [-O FILE] [-o LOGFILE] [-T SEC] URL...' >&2; exit 1 ;; esac
done
exec ${quoted(system('wget')!)} "$@"`,
    );
    const started = pipe(shell, ['--yes']);
    expect(await started.end(), started.output).toBe(0);
    expect(await filesIn(home)).toEqual([...APP_FILES, ...NODE_FILES]);
  });

  it('takes wget where curl came as a snap, which may not write there', async () => {
    const snap = async (tools: string) => {
      const here = await computer({ tools });
      await mkdir(join(here.dir, 'snap/bin'), { recursive: true });
      await here.program('../snap/bin/curl', 'exit 23');
      here.env.PATH += `:${join(here.dir, 'snap/bin')}`;
      const started = here.pipe(shell, ['--yes']);
      return { ...here, started, code: await started.end() };
    };
    const alone = await snap(TOOLS.replace('curl', ''));
    expect(alone.code).toBe(1);
    expect(alone.started.output).toBe(
      'The curl of this computer came as a snap, and may not write where Tandem is\n' +
        'kept. Install another one (sudo apt install curl), then start this again.\n',
    );
    expect(await readdir(alone.userHome)).toEqual([]);
    if (!system('wget')) return;
    const { code, started, site } = await snap(TOOLS.replace('curl', 'wget'));
    expect(code, started.output).toBe(0);
    expect(startOf(started.output)?.again).toBe(`wget -qO- ${site}/share.sh | sh -s --`);
  });

  it('says so when Node.js cannot be put in its place', async () => {
    const { home, careful, pipe } = await computer();
    await careful('mv', { before: 'exit 1' });
    const program = pipe(shell, ['--yes']);
    expect(await program.end()).toBe(1);
    expect(program.output).toBe(`Downloading Node.js...\nNode.js could not be put into ${home}.\n`);
  });

  it('goes nowhere when nobody has told it its site', async () => {
    const { env, userHome, asked, pipe } = await computer();
    // As it is in the repository.
    env.TANDEM_SITE = '@TANDEM_SITE@';
    const program = pipe(shell, ['--yes']);
    expect(await program.end()).toBe(1);
    expect(program.output).toBe(
      'This copy of the script does not know its site. Get it from there, or set\nTANDEM_SITE.\n',
    );
    expect(asked).toEqual([]);
    expect(await readdir(userHome)).toEqual([]);
  });

  it('needs one of the two', async () => {
    const { userHome, pipe } = await computer({ tools: TOOLS.replace('curl', '') });
    const program = pipe(shell, ['--yes']);
    expect(await program.end()).toBe(1);
    expect(program.output).toBe('This needs curl or wget. Install one of them, then start this again.\n');
    expect(await readdir(userHome)).toEqual([]);
  });

  it('leaves nothing behind when it is stopped the moment it has made its folder', async () => {
    const { home, careful, pipe } = await computer();
    await careful('mktemp', { after: 'kill -TERM "$PPID"' });
    const stopped = pipe(shell, ['--yes']);
    const code = await stopped.end();
    expect(await filesIn(home)).toEqual([]);
    expect(code).toBe(143);
  });

  it('ends a download that has only just begun', async () => {
    // A computer that is busy with something else may pause at any place, and here it does.
    const pause = (text: string): string => {
      const paused = text.replaceAll(/ &$/gm, '$&\nsleep 0.5');
      expect(paused.match(/^sleep 0\.5$/gm)).toHaveLength(2);
      return paused;
    };
    for (const only of ['curl', 'wget'].filter(system)) {
      const { home, internet, asked, pipe } = await computer({
        tools: TOOLS.replace('curl', only),
        change: pause,
      });
      internet.set(SUMS, standsStill);
      const stopped = pipe(shell, ['--yes']);
      await waitFor(() => asked.includes(SUMS));
      // To the shell alone, as when somebody ends it by its number.
      expect(await stopped.end('SIGTERM')).toBe(143);
      expect(await allGone(stopped.pid), `${only} still runs`).toBe(true);
      expect(await filesIn(home)).toEqual([]);
    }
  });

  it('neither gets nor removes anything because of what is in the environment', async () => {
    const { env, home, userHome, asked, program, careful, pipe } = await computer();
    await program('node', nodeOf(process.versions.node));
    const theirs = join(userHome, 'theirs');
    await mkdir(theirs);
    Object.assign(env, { get: 'yes', both: 'yes', part: theirs, ended: '1' });
    const started = pipe(shell);
    expect(await started.end()).toBe(0);
    expect(startOf(started.output)?.args).toEqual([]);
    expect(asked).toEqual([APP]);
    // Before it has made a folder of its own.
    await careful('mkdir', { after: 'kill -TERM "$PPID"' });
    expect(await pipe(shell).end()).toBe(143);
    expect((await readdir(userHome)).sort()).toEqual(['the tandem', 'theirs']);
    expect(await filesIn(home)).toEqual(APP_FILES);
  });

  it('ends a download once, and none that is over: its number may be another program by then', async () => {
    // The shell has a `kill` of its own, so it is watched from inside. It is started in the folder of the test.
    const { dir, home, internet, asked, program, pipe } = await computer({
      change: (text) => text.replace(/^set \+efu$/m, '$&\nkill() { echo x >>killed; command kill "$@"; }'),
    });
    const killed = join(dir, 'killed');
    await program('tar', 'kill -TERM "$PPID"\nsleep 0.2');
    expect(await pipe(shell, ['--yes']).end()).toBe(143);
    expect(asked).toEqual([SUMS, ARCHIVE]);
    expect(existsSync(killed)).toBe(false);
    asked.length = 0;
    internet.set(SUMS, standsStill);
    const stopped = pipe(shell, ['--yes']);
    await waitFor(() => asked.includes(SUMS));
    expect(await stopped.end('SIGTERM')).toBe(143);
    expect(await readFile(killed, 'utf8')).toBe('x\n');
    expect(await filesIn(home)).toEqual([]);
  });

  it('clears up only once the download has ended', async () => {
    const { dir, home, program, pipe } = await computer();
    const [begun, ended] = [join(dir, 'begun'), join(dir, 'ended')];
    // One that takes its time, and would go on writing meanwhile.
    await program(
      'curl',
      `trap 'sleep 0.5; echo x >${quoted(ended)}; exit 1' TERM\necho x >${quoted(begun)}\nwhile :; do sleep 0.05; done`,
    );
    const stopped = pipe(shell, ['--yes']);
    await waitFor(() => existsSync(begun));
    const last = new Promise<boolean>((done) => {
      stopped.child.once('exit', () => done(existsSync(ended)));
    });
    expect(await stopped.end('SIGTERM')).toBe(143);
    expect(await last).toBe(true);
    expect(await filesIn(home)).toEqual([]);
  });

  it('clears up when signals come all at once, as from a window that closes', async () => {
    const { home, internet, asked, pipe } = await computer();
    internet.set(SUMS, standsStill);
    for (let round = 0; round < ROUNDS; round++) {
      asked.length = 0;
      const stopped = pipe(shell, ['--yes']);
      await waitFor(() => asked.includes(SUMS));
      for (const signal of ['SIGHUP', 'SIGINT', 'SIGHUP', 'SIGTERM', 'SIGHUP'] as const) {
        process.kill(-stopped.pid, signal);
        // A moment that is another one each time.
        for (const until = performance.now() + round / 20; performance.now() < until;);
      }
      expect([129, 130, 143]).toContain(await endsNow(stopped));
      expect(await filesIn(home), `round ${round}`).toEqual([]);
    }
  });

  it.each(['shasum', 'openssl'].filter(system))('does with %s where there is no sha256sum', async (only) => {
    const { home, pipe } = await computer({ tools: TOOLS.replace('sha256sum', only) });
    const program = pipe(shell, ['--yes']);
    expect(await program.end(), program.output).toBe(0);
    expect(startOf(program.output)?.node).toBe(join(home, 'node/bin/node'));
  });

  it('keeps nothing that it cannot check', async () => {
    const { home, pipe } = await computer({ tools: TOOLS.replace('sha256sum', '') });
    const program = pipe(shell, ['--yes']);
    expect(await program.end()).toBe(1);
    expect(program.output).toContain(
      'Nothing here can check the file that arrived, so nothing of it was kept.\n',
    );
    expect(await filesIn(home)).toEqual([]);
  });

  it('gives no file here a name that is not one of a Node.js', async () => {
    const { home, internet, asked, pipe } = await computer();
    const archive = nodeArchive();
    const wrong = [`node-v24.99.1-x/../../../a-${TARGET}.tar.gz`, `x${NAME}.tar.gz`, `${NAME}.tar.gz.asc`];
    internet.set(SUMS, wrong.map((name) => `${sha256(archive)}  ${name}\n`).join('') + sumsFor(archive));
    expect(await pipe(shell, ['--yes']).end()).toBe(0);
    expect(asked).toEqual([SUMS, ARCHIVE, APP]);
    expect(await filesIn(home)).toEqual([...APP_FILES, ...NODE_FILES]);
  });

  it('has made way for the command, which ends in good order', async () => {
    const { home, internet, program, pipe, dir } = await computer();
    await program('node', nodeOf(process.versions.node));
    internet.set(APP, await realTandem(dir));
    const port = await freePort();
    const sharing = pipe(shell, ['--tunnel', 'none', '--no-open', '--port', String(port)]);
    await sharing.says('To stop sharing');
    expect((await fetch(`http://localhost:${port}/api/health`)).status).toBe(200);
    // To the one process there is: the shell is not in between any more.
    expect(await sharing.end('SIGHUP')).toBe(0);
    expect(sharing.output).toContain('Sharing has stopped. Everything is saved.');
    expect(await allGone(sharing.pid)).toBe(true);
    expect(await readdir(join(home, 'data'))).not.toContain('lock');
  });
});

describe.concurrent.each(python ? SHELLS : [])('share.sh in a terminal, with $name', ({ shell }) => {
  const FOR_BOTH = (folder: string): string => `
Tandem needs two programs, once. Both are free and need no account:
- Node.js, which runs it, from nodejs.org. About 50 MB.
- cloudflared, from Cloudflare. It gives this computer a web address that your
  friends can open. About 40 MB.
While you share, what you and your friends send each other passes through
Cloudflare, under its terms: https://www.cloudflare.com/website-terms/

Everything goes into ${folder}, your projects as well.
Nothing else on your computer changes. To remove it later, delete that folder.
Download them? Press Enter for yes, or type n for no: `;
  const FOR_ONE = (
    folder: string,
    where = `Everything goes into ${folder}, your projects as well.`,
  ): string => `
Tandem needs one more program, once: Node.js, which runs it.
It comes from nodejs.org, is free and needs no account. About 50 MB.

${where}
Nothing else on your computer changes. To remove it later, delete that folder.
Download it? Press Enter for yes, or type n for no: `;

  it.each([
    ['Enter', '\n'],
    ['y', 'y\n'],
    ['Yes with a space', ' Yes \n'],
  ])('takes %s for a yes, to both programs', async (_name, keys) => {
    const { asked, type } = await computer();
    const { window, home, press, shown } = await type(shell);
    await window.says('type n for no: ');
    expect(shown()).toBe(FOR_BOTH(home));
    expect(asked).toEqual(['/site/share.sh']);
    press(keys);
    expect(await window.end()).toBe(0);
    // The command does not ask about cloudflared again, and can ask about other things.
    expect(startOf(shown())).toMatchObject({ args: ['--yes'], terminal: true });
    expect(await filesIn(home)).toEqual([...APP_FILES, ...NODE_FILES]);
  });

  it.each([
    ['n', 'n\n', 1],
    ['nonsense', 'what?\n', 1],
    ['a backslash', '\\\n', 1],
    ['Ctrl+D', '\x04', 1],
    ['Ctrl+C', '\x03', 130],
  ])('downloads nothing after %s', async (_name, keys, code) => {
    const { userHome, asked, type } = await computer();
    const { window, group, press, shown } = await type(shell);
    await window.says('type n for no: ');
    press(keys);
    expect(await window.end()).toBe(code);
    if (code === 1) {
      expect(shown()).toContain(
        '\nNothing was downloaded. You can install Node.js yourself (https://nodejs.org),\n' +
          'and then start this again.\n',
      );
    }
    expect(asked).toEqual(['/site/share.sh']);
    expect(await readdir(userHome)).toEqual([]);
    expect(await allGone(group)).toBe(true);
  });

  it('has done nothing when the window is closed at the question', async () => {
    const { userHome, asked, type } = await computer();
    const { window, group } = await type(shell);
    await window.says('type n for no: ');
    void window.end('SIGKILL');
    expect(await allGone(group)).toBe(true);
    expect(asked).toEqual(['/site/share.sh']);
    expect(await readdir(userHome)).toEqual([]);
  });

  it('says it in its own words when a download with a bar fails', async () => {
    const { internet, type } = await computer();
    internet.set(ARCHIVE, cutOff(nodeArchive()));
    const { window, home, shown } = await type(shell, ['--yes']);
    expect(await window.end()).toBe(1);
    expect(shown()).toMatch(/^Downloading Node\.js\.\.\.\n/);
    expect(shown()).toMatch(
      /\nNode\.js could not be downloaded\.\nTry again in a moment\. Or install Node\.js yourself: \S+\n$/,
    );
    expect(await filesIn(home)).toEqual([]);
  });

  it('leaves Ctrl+C to the command, which ends in good order', async () => {
    const { dir, internet, program, type } = await computer();
    await program('node', nodeOf(process.versions.node));
    internet.set(APP, await realTandem(dir));
    const port = await freePort();
    const { window, group, home, press, shown } = await type(shell, [
      '--tunnel',
      'none',
      '--no-open',
      '--port',
      String(port),
    ]);
    await window.says('To stop sharing');
    press('\x03');
    expect(await window.end()).toBe(0);
    expect(shown()).toContain('Sharing has stopped. Everything is saved.');
    expect(await allGone(group)).toBe(true);
    expect(await readdir(join(home, 'data'))).not.toContain('lock');
  });

  it('goes by nothing that happens to be in the environment', async () => {
    const { env, type } = await computer();
    // Every name the script has a use for, but those that are meant to be set.
    const names = [...script.matchAll(/^ *(?:.*(?:then|else|&&|\)) )?([a-z_]+)=/gm)].map((match) => match[1]);
    expect(names).toEqual(
      expect.arrayContaining(['part', 'ended', 'before', 'both', 'get', 'where', 'code']),
    );
    for (const name of names) env[name] = '--tunnel';
    const { window, home, press, shown } = await type(shell, ['--port', '9000']);
    await window.says('type n for no: ');
    expect(shown()).toBe(FOR_BOTH(home));
    press('\n');
    expect(await window.end()).toBe(0);
    expect(startOf(shown())?.args).toEqual(['--yes', '--port', '9000']);
    expect(await filesIn(home)).toEqual([...APP_FILES, ...NODE_FILES]);
  });

  it('speaks of cloudflared only when it is needed', async () => {
    for (const args of [['--tunnel=cloudflare'], ['--tunnel', 'cloudflare']]) {
      const { type } = await computer();
      const { window, home, press, shown } = await type(shell, args);
      await window.says('type n for no: ');
      expect(shown()).toBe(FOR_BOTH(home));
      press('n\n');
      expect(await window.end()).toBe(1);
    }
    for (const args of [
      ['--tunnel', 'none'],
      ['--tunnel=tailscale'],
      ['--url', 'https://a.example'],
      ['--url=https://a.example'],
      ['--help'],
      ['-h'],
      ['--version'],
      ['-v'],
    ]) {
      const { type } = await computer();
      const { window, home, press, shown } = await type(shell, args);
      await window.says('type n for no: ');
      expect(shown()).toBe(FOR_ONE(home));
      press('\n');
      expect(await window.end()).toBe(0);
      expect(startOf(shown())?.args).toEqual(args);
    }
    for (const place of ['on the PATH', 'from last time']) {
      const { userHome, program, type } = await computer();
      if (place === 'on the PATH') await program('cloudflared', 'exit 0');
      else {
        await mkdir(join(userHome, '.tandem/bin'), { recursive: true });
        await writeFile(join(userHome, '.tandem/bin/cloudflared'), '', { mode: 0o700 });
      }
      const { window, home, press, shown } = await type(shell, ['--tunnel', 'cloudflare']);
      await window.says('type n for no: ');
      expect(shown(), place).toBe(FOR_ONE(home));
      press('n\n');
      expect(await window.end()).toBe(1);
    }
  });

  it('does not say that the projects are in its folder when they are not', async () => {
    for (const args of [['--data', '/a place'], ['--data=/a place']]) {
      const { type } = await computer();
      const { window, home, press, shown } = await type(shell, ['--tunnel', 'none', ...args]);
      await window.says('type n for no: ');
      expect(shown()).toBe(FOR_ONE(home, `Everything but your projects goes into ${home}.`));
      press('n\n');
      expect(await window.end()).toBe(1);
    }
  });

  it('knows its site from the build, as nobody sets it', async () => {
    const { env, site, internet, type } = await computer();
    // The one that is filled in is on this computer as well.
    expect(site).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect(internet.get('/site/share.sh')).not.toContain('@TANDEM_SITE@');
    delete env.TANDEM_SITE;
    const { window, shown } = await type(shell, ['--yes']);
    expect(await window.end()).toBe(0);
    expect(startOf(shown())?.again).toBe(`curl -fsSL ${site}/share.sh | sh -s --`);
  });

  it('asks nothing with --yes, nor when there is a Node.js', async () => {
    const { program, type } = await computer();
    for (const yes of ['--yes', '-y']) {
      const { type } = await computer();
      const allowed = await type(shell, [yes]);
      expect(await allowed.window.end()).toBe(0);
      expect(allowed.shown()).not.toContain('Press Enter');
      expect(startOf(allowed.shown())).toMatchObject({ terminal: true });
    }
    await program('node', nodeOf(process.versions.node));
    const there = await type(shell);
    expect(await there.window.end()).toBe(0);
    expect(there.shown()).toMatch(/^started .*\n$/);
    expect(startOf(there.shown())).toMatchObject({ args: [], terminal: true });
  });

  it('clears up even when Ctrl+C is pressed again and again', async () => {
    const { dir, internet, asked, careful, type } = await computer();
    const clearing = join(dir, 'clearing');
    await careful('rm', { before: `echo begun >>${quoted(clearing)}\nsleep 0.3` });
    internet.set(ARCHIVE, standsStill);
    const { window, home, press } = await type(shell, ['--yes']);
    await waitFor(() => asked.includes(ARCHIVE));
    press('\x03');
    await waitFor(() => existsSync(clearing));
    press('\x03\x03');
    expect(await window.end()).toBe(130);
    expect(await filesIn(home)).toEqual([]);
    // Not cut off by it and begun once more, either.
    expect(await readFile(clearing, 'utf8')).toBe('begun\n');
  });

  for (const only of ['curl', 'wget'].filter(system)) {
    it.each([
      ['the list', SUMS],
      ['Node.js', ARCHIVE],
      ['Tandem', APP],
    ])(`leaves nothing behind when it is stopped while ${only} gets %s`, async (_name, path) => {
      for (const how of ['Ctrl+C', 'closed']) {
        const { dir, userHome, internet, asked, type } = await computer({
          tools: TOOLS.replace('curl', only),
        });
        internet.set(path, standsStill);
        const fetch = only === 'curl' ? 'curl -fsSL' : 'wget -qO-';
        const { window, group, home, press, shown } = await type(shell, ['--yes'], fetch);
        await waitFor(() => asked.includes(path));
        if (how === 'closed') void window.end('SIGKILL');
        else {
          press('\x03');
          expect(await window.end()).toBe(130);
          // Somebody who stops it does not want to hear that something did not work.
          expect(shown()).not.toMatch(/could not|started|erminated|curl:|wget:|line \d/);
        }
        expect(await allGone(group), `${how}: something still runs`).toBe(true);
        expect(await filesIn(home), how).toEqual(path === APP ? NODE_FILES : []);
        expect(await readdir(userHome), how).toEqual(['.tandem']);
        expect((await readdir(dir)).sort(), how).toEqual(['programs', "Zoë & Jan's 电脑 100%"].sort());
      }
    });
  }
});
