/**
 * Everything the share command says to the person at the terminal.
 *
 * They are often no developer and see a command window for the first time, so: plain words, short
 * lines, no stack traces, and no more than is needed. A window is often 80 columns wide and breaks
 * what is longer in the middle of a word, so no line of a text is. The public address is never printed. It looks
 * like the thing to send to a friend, and it is not: the link comes from Share in the editor.
 */
import { dirname } from 'node:path';

const paragraph = (...lines: string[]): string => lines.join('\n');

/**
 * The whole line that starts the command again with these options. People who pasted one line from
 * a website cannot be expected to know where in it an option goes.
 */
export type Again = (options: string) => string;

export const STARTING = 'Starting. The first time this can take a minute.';
export const GETTING_ADDRESS = 'Getting a web address...';
export const TRYING_ADDRESS = 'Looking whether your web address leads here. This can take a minute.';
export const STOPPED = 'Sharing has stopped. Everything is saved.';
export const DOWNLOADING = 'Downloading cloudflared...';
export const RENEWING = 'Getting the newest cloudflared...';
export const UNCHECKED = paragraph(
  'It came from Cloudflare over an encrypted connection.',
  'It could not be checked further this time.',
);
export const ADDRESS_CHANGED = paragraph(
  'Your address has changed. Links you sent before no longer work.',
  'Your friends need a new one: press Share in your project.',
);
export const ADDRESS_BACK = 'Your web address works again. The links you sent still work.';
export const ADDRESS_REACHED = 'Your web address can now be reached from this computer as well.';

export const stoppedBadly = (log: string): string =>
  paragraph(
    'Sharing has stopped, but the last changes could not be saved on this computer.',
    'The browsers they were made in still have them: start this again, and open the',
    'project there.',
    `What went wrong is in ${log}`,
  );

/** `log` is `null` when there is none: without the folder it lies in, it could not be written either. */
export const brokeDown = (why: string, log: string | null): string =>
  paragraph(
    `Something went wrong: ${why}`,
    log ? `Start this again. If that does not help, more about it is in ${log}` : 'Start this again.',
  );

/**
 * What the system says when it does not let us write a file, in words that say what to do about
 * it. `null` for anything else.
 */
export function fileTrouble(err: unknown): string | null {
  const { code, path } = (err ?? {}) as NodeJS.ErrnoException;
  if (isFull(code)) return 'There is no room left on the disk. Make some, and start this again.';
  if (!path) return null;
  // A file on its way to its place has a name that means nothing to anybody.
  const place = path.endsWith('.tmp') ? dirname(path) : path;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return paragraph(
      `Tandem may not write to ${place}`,
      'It may belong to another user of this computer, or lie on a disk that is only',
      'for reading.',
      'Change that, and start this again.',
    );
  }
  if (code === 'EEXIST' || code === 'ENOTDIR') {
    return paragraph(
      `Tandem needs a folder at ${path}`,
      'There is a file in its place. Move that away, and start this again.',
    );
  }
  return null;
}

const isFull = (code: string | undefined): boolean => code === 'ENOSPC' || code === 'EDQUOT';

export const cannotSave = (err: unknown): string => {
  const { code, message } = (err ?? {}) as NodeJS.ErrnoException;
  return paragraph(
    '',
    ...(isFull(code)
      ? ['The disk is full, so changes to your projects cannot be saved on this', 'computer. Make some room.']
      : ['Changes to your projects cannot be saved on this computer at the moment:', `${message}`]),
    'This goes on trying. Keep this window open until then.',
  );
};

/** For files that the person or their friends add, and versions they save. Edits have more room. */
export const NO_ROOM = paragraph(
  '',
  'There is not enough room on your disk for new files and versions in your',
  'projects. Make some room. The files are then tried again by themselves.',
);

/** The steps, once everything runs. `opened`: a page with the connect link is open in a browser. */
export function steps({
  link,
  opened,
  changed,
  local,
  ownEditor,
}: {
  link: string;
  opened: boolean;
  /** The address is another one than last time. */
  changed: boolean;
  /** There is no web address, because the person wanted none. */
  local: boolean;
  /** Friends use the editor this computer serves, at an address that is another one next time. */
  ownEditor: boolean;
}): string {
  // On another day the page connects by itself, and has no such button.
  const second = '2. In your project, press Share. The link for your friends comes from there.';
  const lines = ['', 'Tandem is sharing from this computer.', ''];
  if (opened) {
    lines.push(
      '1. A page has opened in your browser. Press Connect if it asks you to.',
      second,
      '',
      'No page, or the wrong browser? Copy this into the browser you edit in.',
      'It is your key: do not send it to anyone.',
      link,
    );
  } else {
    lines.push(
      '1. Copy this into the browser you edit in. Press Connect if it asks you to.',
      second,
      '',
      'This is your key: do not send it to anyone.',
      link,
    );
  }
  if (local) {
    lines.push('', 'There is no web address (--tunnel none). Links only work on this computer.');
  }
  if (changed) lines.push('', ADDRESS_CHANGED);
  if (ownEditor) {
    lines.push(
      '',
      'Your friends get another web address each time you start this. What they change',
      'while you are away stays behind at the old one. To avoid that, use an address',
      'that stays the same (--tunnel tailscale, or --url), or --editor with the',
      'address of a hosted editor.',
    );
  }
  lines.push(
    '',
    'Keep this window open and the computer awake.',
    'To stop sharing, close this window. Nothing is lost.',
    '',
  );
  return paragraph(...lines);
}

// ---- The web address -------------------------------------------------------------------------

/**
 * With a clock that is wrong by months no secure connection is believed: what the other side shows
 * seems to have expired, or not to have begun. Nothing else says so in words a person could use.
 */
export const WRONG_CLOCK = 'Is the date of this computer right? With a wrong one no connection is possible.';

/** `why` is what the tunnel's own words point to, when they do. */
export const noAddressYet = (log: string, why: string | null = null): string =>
  paragraph(
    'There is no web address yet. This goes on trying until there is one.',
    why ?? 'Is this computer on the internet?',
    `What the tunnel says is in ${log}`,
  );

export const addressLost = (log: string, why: string | null = null): string =>
  paragraph(
    'Your web address has stopped working. This goes on trying until there is one',
    'again.',
    ...(why ? [why] : []),
    `What the tunnel says is in ${log}`,
  );

/** Said once, above the steps: they are shown all the same. */
export const ownAddressUnreached = (port: number): string =>
  paragraph(
    '',
    'Your web address (--url) could not be reached from this computer. Your friends',
    'may still reach it: many routers do not lead back in to their own address. Ask',
    'one of them to try.',
    'If it does not open for them either: it has to pass everything on to',
    `http://127.0.0.1:${port}, WebSockets included.`,
  );

export const ownAddressSilent = (port: number): string =>
  paragraph(
    'Your web address (--url) does not lead to this computer at the moment.',
    `It has to pass everything on to http://127.0.0.1:${port}, WebSockets included.`,
    'This goes on trying until it does.',
  );

// ---- cloudflared -----------------------------------------------------------------------------

export const askForCloudflared = (folder: string): string =>
  paragraph(
    '',
    'Tandem needs one more program, once: cloudflared, from Cloudflare.',
    'It gives this computer a web address that your friends can open.',
    'It is free and needs no account. About 40 MB.',
    'While you share, what you and your friends send each other passes through',
    'Cloudflare, under its terms: https://www.cloudflare.com/website-terms/',
    '',
    `It goes into ${folder}`,
    'Download it? Press Enter for yes, or type n for no: ',
  );

export const nobodyToAsk = (again: Again): string =>
  paragraph(
    'Tandem needs the program cloudflared, and there is nobody here to ask whether',
    'it may download it.',
    `To allow it: ${again('--yes')}`,
    `The ways to do without: ${again('--help')}`,
  );

/** The ways to an address that need no download by us. */
function ways(platform: string, again: Again): string[] {
  const install =
    platform === 'darwin'
      ? 'brew install cloudflared'
      : platform === 'win32'
        ? 'winget install Cloudflare.cloudflared'
        : 'https://developers.cloudflare.com/tunnel/downloads/';
  // A window of Windows that is open already does not hear of a program that was put in since.
  const then = platform === 'win32' ? 'start this again in a new window' : 'start this again';
  return [
    `- Install cloudflared yourself, then ${then}:`,
    `    ${install}`,
    '- Use Tailscale, with an account there. The address then stays the same:',
    `    ${again('--tunnel tailscale')}`,
    '- Use a web address of your own that leads to this computer:',
    `    ${again('--url https://...')}`,
  ];
}

export const otherWays = (platform: string, again: Again): string =>
  paragraph('Nothing was downloaded. There are other ways:', ...ways(platform, again));

export const noCloudflared = (platform: string, arch: string, again: Again): string =>
  paragraph(
    `Cloudflare has no cloudflared to download for this computer (${platform} ${arch}).`,
    'Other ways:',
    ...ways(platform, again),
  );

export const noDownload = (platform: string, again: Again): string =>
  paragraph(
    'cloudflared could not be downloaded. Try again in a moment.',
    'There are other ways as well:',
    ...ways(platform, again),
  );

export const WRONG_FILE = paragraph(
  'The file that arrived is not the one Cloudflare has published, so nothing of it',
  'was kept. Try again in a moment. If it happens again, something on the way',
  'changes your downloads.',
);

// ---- Tailscale -------------------------------------------------------------------------------

export const NO_TAILSCALE = paragraph(
  'Tailscale is not on this computer. Get it from https://tailscale.com/download,',
  'sign in, and start this again.',
);

export const tailscaleAsks = (page: string): string =>
  paragraph(
    'Tailscale needs something from you first. Open this page:',
    page,
    'This goes on by itself then.',
  );

// ---- The port and the projects ---------------------------------------------------------------
//
// A port is part of the address projects are shared at, so it is not to be another one each time.

export const runsAlready = (port: number): string =>
  paragraph(
    `Tandem is sharing from this computer already (port ${port}).`,
    'Look for the window it runs in. Or close that one and start this again.',
  );

export const serverRunsAlready = (port: number): string =>
  paragraph(
    `A Tandem server is running on this computer already (port ${port}).`,
    'Stop that one and start this again.',
  );

export const runsSilently = (port: number): string =>
  paragraph(
    `Tandem is running on this computer already (port ${port}), but it does not answer.`,
    'Look for the window it runs in and close it, then start this again. If there is',
    'no such window, restart the computer.',
  );

export const portTaken = (port: number, again: Again): string =>
  paragraph(
    `Another program on this computer uses port ${port}, which Tandem needs.`,
    'Close that program and start this again.',
    'Or start it with another port, and use the same one every time from then on:',
    `  ${again(`--port ${port < 65_000 ? port + 10 : port - 10}`)}`,
  );

export const portForbidden = (port: number, again: Again): string =>
  paragraph(
    `This computer does not let Tandem use port ${port}.`,
    'Start this with another port, and use the same one every time from then on:',
    // Far away from it: those below 1024 are all closed to ordinary users, and Windows keeps its
    // own by the hundred.
    `  ${again(`--port ${port < 1024 ? port + 8000 : port < 60_000 ? port + 2000 : port - 2000}`)}`,
  );

export const NO_EDITOR = 'The editor of this copy has not been built yet. Start this with: pnpm share';

export const NO_OWN_EDITOR = paragraph(
  'This copy has no editor of its own, so "--editor own" does not work here.',
  'It does in a clone of the repository, with: pnpm share',
);

// ---- Help ------------------------------------------------------------------------------------

export const help = ({ port, data, editor }: { port: number; data: string; editor: string }): string =>
  `Share projects from this computer, so that others can edit them with you.

  --port <number>       the port on this computer (${port})
  --data <folder>       where the projects are kept (${data})
  --editor <address>    the hosted editor to use, or "own" for the one of this
                        copy (${editor})
  --tunnel <name>       how others reach this computer:
                          cloudflare  a web address from Cloudflare, another
                                      one each time (usual)
                          tailscale   one that stays the same, with an account
                                      at Tailscale
                          none        not at all, only this computer
  --url <address>       a web address of your own that leads to this port.
                        Starts no tunnel
  --behind-proxy        with --url: your proxy adds each visitor's address to
                        X-Forwarded-For. Without it all visitors together have
                        the limits of one
  --new-key             make a new key for the editor. Connect links from
                        before end
  --no-open             do not open the browser, only show the link
  --yes, -y             download what is needed without asking
  --version, -v         show the version
  --help, -h            show this
`;
