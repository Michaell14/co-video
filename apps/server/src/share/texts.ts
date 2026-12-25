/**
 * Everything the share command says to the person at the terminal.
 *
 * They are often no developer and see a command window for the first time, so: plain words, short
 * lines, no stack traces, and no more than is needed. The public address is never printed. It looks
 * like the thing to send to a friend, and it is not: the link comes from Share in the editor.
 */

const paragraph = (...lines: string[]): string => lines.join('\n');

/**
 * The whole line that starts the command again with these options. People who pasted one line from
 * a website cannot be expected to know where in it an option goes.
 */
export type Again = (options: string) => string;

/** A port is part of the address projects are shared at, so it is not to be another one each time. */
const anotherPort = (port: number, again: Again): string[] => [
  'Or start it with another port, and use the same one every time from then on:',
  `  ${again(`--port ${port < 65000 ? port + 10 : port - 10}`)}`,
];

export const STARTING = 'Starting. The first time this can take a minute.';
export const GETTING_ADDRESS = 'Getting a web address...';
export const STOPPED = 'Sharing has stopped. Everything is saved.';
export const DOWNLOADING = 'Downloading cloudflared...';
export const RENEWING = 'Getting the newest cloudflared...';
export const UNCHECKED =
  'It came from Cloudflare over an encrypted connection. It could not be checked further this time.';
export const ADDRESS_CHANGED =
  'Your address has changed. Links you sent before no longer work. Share gives you new ones.';
export const ADDRESS_BACK = 'Your web address works again. The links you sent still work.';

export const stoppedBadly = (log: string): string =>
  `Sharing has stopped, but something could not be saved. What went wrong is in ${log}`;

export const brokeDown = (why: string, log: string): string =>
  paragraph(`Something went wrong: ${why}`, `More about it is in ${log}`);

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
  const second = '2. Press Share in the editor. The link for your friends comes from there.';
  const lines = ['', 'Tandem is sharing from this computer.', ''];
  if (opened) {
    lines.push(
      '1. A page has opened in your browser. Press Connect there.',
      second,
      '',
      'No page, or the wrong browser? Copy this into the browser you edit in.',
      'It is your key: do not send it to anyone.',
      link,
    );
  } else {
    lines.push(
      '1. Copy this into the browser you edit in, and press Connect there.',
      second,
      '',
      'This is your key: do not send it to anyone.',
      link,
    );
  }
  if (local) {
    lines.push('', 'There is no web address (--tunnel none), so links only work on this computer.');
  }
  if (changed) lines.push('', ADDRESS_CHANGED);
  if (ownEditor) {
    lines.push(
      '',
      'Your friends get another web address each time you start this. What they change while you are',
      'away stays behind at the old one. To avoid that, use an address that stays the same',
      '(--tunnel tailscale, or --url), or --editor with the address of a hosted editor.',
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

export const noAddressYet = (log: string): string =>
  paragraph(
    'There is no web address yet. This goes on trying until there is one.',
    `Is this computer on the internet? What the tunnel says is in ${log}`,
  );

export const addressLost = (log: string): string =>
  paragraph(
    'Your web address has stopped working. This goes on trying until there is one again.',
    `What the tunnel says is in ${log}`,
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
    'Tandem needs one more program, once: cloudflared. It gives this computer a web address that your',
    'friends can open. It is free, needs no account and comes from Cloudflare. It takes about 40 MB in',
    `${folder}. While you share, what you and your friends send each other passes through Cloudflare,`,
    'under its terms: https://www.cloudflare.com/website-terms/',
    'Download it? Press Enter for yes, or type n for no: ',
  );

export const nobodyToAsk = (again: Again): string =>
  paragraph(
    'Tandem needs the program cloudflared, and there is nobody here to ask whether it may download it.',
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
  return [
    `- Install cloudflared yourself, then start this again: ${install}`,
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
    `Cloudflare has no cloudflared to download for this computer (${platform} ${arch}). Other ways:`,
    ...ways(platform, again),
  );

export const noDownload = (platform: string, again: Again): string =>
  paragraph(
    'cloudflared could not be downloaded. Try again in a moment. There are other ways as well:',
    ...ways(platform, again),
  );

export const WRONG_FILE = paragraph(
  'The file that arrived is not the one Cloudflare has published, so nothing of it was kept.',
  'Try again in a moment. If it happens again, something on the way changes your downloads.',
);

// ---- Tailscale -------------------------------------------------------------------------------

export const NO_TAILSCALE = paragraph(
  'Tailscale is not on this computer. Get it from https://tailscale.com/download, sign in,',
  'and start this again.',
);

export const tailscaleAsks = (page: string): string =>
  paragraph(
    'Tailscale needs something from you first. Open this page:',
    page,
    'This goes on by itself then.',
  );

// ---- The port and the projects ---------------------------------------------------------------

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

export const portTaken = (port: number, again: Again): string =>
  paragraph(
    `Another program on this computer uses port ${port}, which Tandem needs.`,
    'Close that program and start this again.',
    ...anotherPort(port, again),
  );

export const portForbidden = (port: number, again: Again): string =>
  paragraph(`This computer does not let Tandem use port ${port}.`, ...anotherPort(port, again));

export const NO_EDITOR = 'The editor of this copy has not been built yet. Start this with: pnpm share';

export const NO_OWN_EDITOR = paragraph(
  'This copy has no editor of its own, so "--editor own" does not work here. It does in a clone',
  'of the repository, with: pnpm share',
);

// ---- Help ------------------------------------------------------------------------------------

export const help = ({ port, data, editor }: { port: number; data: string; editor: string }): string =>
  `Share projects from this computer, so that others can edit them with you in Tandem.

  --port <number>       the port on this computer (${port})
  --data <folder>       where the projects are kept (${data})
  --editor <address>    the hosted editor to use, or "own" for the one of this copy (${editor})
  --tunnel <name>       how others reach this computer:
                          cloudflare  a web address from Cloudflare, another one each time (usual)
                          tailscale   one that stays the same, with an account at Tailscale
                          none        not at all, only this computer
  --url <address>       a web address of your own that leads to this port. Starts no tunnel
  --behind-proxy        with --url: your proxy adds each visitor's address to X-Forwarded-For.
                        Without it all visitors together have the limits of one
  --new-key             make a new key for the editor. Connect links from before end
  --no-open             do not open the browser, only show the link
  --yes, -y             download what is needed without asking
  --version, -v         show the version
  --help, -h            show this
`;
