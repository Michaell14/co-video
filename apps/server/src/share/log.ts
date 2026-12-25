/**
 * The log of the share command, `~/.tandem/tunnel.log`: everything the tunnel's program says, and
 * what the server would otherwise print between the few lines meant for the person at the terminal.
 *
 * People paste a log into a public question when something does not work, and cloudflared writes
 * the full address of every request it could not finish. In ours those addresses hold a key to a
 * project (`?t=`). So every line is cleaned on its way in, and nobody has to think of it later.
 */
import { fchmodSync, ftruncateSync, openSync, rmSync, writeSync } from 'node:fs';
import { format } from 'node:util';

const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** A line longer than this is cut. No program we start writes such lines in earnest. */
const MAX_LINE = 16 * 1024;

/** A text without the keys in it. */
export const redact = (text: string): string =>
  text.replace(/((?:[?&]|\\u0026)t=)[^&\s"]+/g, '$1***').replace(/(Bearer\s+)\S+/gi, '$1***');

/** Cuts what a program writes into lines, however it arrives, and hands each on once it is whole. */
export class LineReader {
  private rest = '';
  private skipping = false;

  constructor(private readonly onLine: (line: string) => void) {}

  write(chunk: string): void {
    const parts = (this.rest + chunk).split(/\r\n|\n|\r(?!$)/);
    this.rest = parts.pop() ?? '';
    for (const line of parts) {
      if (!this.skipping) this.onLine(line);
      this.skipping = false;
    }
    if (this.rest.length > MAX_LINE) {
      // Said once, without its end: a key that was cut in two would no longer look like one, so
      // the last piece without a space in it goes as well.
      if (!this.skipping) this.onLine(`${this.rest.slice(0, MAX_LINE).replace(/\S*$/, '')}(cut)`);
      this.skipping = true;
      this.rest = '';
    }
  }

  end(): void {
    if (this.rest !== '' && !this.skipping) this.onLine(this.rest);
    this.rest = '';
  }
}

export class ShareLog {
  private file: number | null = null;
  private written = 0;
  /** What was written before `begin`, and `null` from then on. */
  private held: string[] | null = [];

  constructor(readonly path: string) {}

  /**
   * Start the file afresh, with what was written until now. Called once it is certain that this
   * share is to run: one that finds another at work leaves that one's log as it is.
   */
  begin(): void {
    if (this.held === null) return;
    const held = this.held;
    this.held = null;
    try {
      // Removed first, not emptied: a share with other projects may still be writing to it.
      rmSync(this.path, { force: true });
      this.file = openSync(this.path, 'a', 0o600);
      // Again, as the mode given above is only what the umask leaves of it.
      fchmodSync(this.file, 0o600);
    } catch {
      // No log then, or one with the rights this file system gives. The folder is closed to others.
    }
    for (const text of held) this.append(text);
  }

  /** Write something down as `console.log` would print it, one line at a time and cleaned. */
  write(...values: unknown[]): void {
    const time = new Date().toISOString();
    const lines = format(...values).split('\n');
    const text = lines.map((line) => `${time} ${redact(line)}\n`).join('');
    if (this.held) this.held.push(text);
    else this.append(text);
  }

  private append(text: string): void {
    if (this.file === null) return;
    const bytes = Buffer.from(text, 'utf8');
    try {
      if (this.written + bytes.length > MAX_LOG_BYTES) {
        // It begins again: what is asked about is nearly always what happened last.
        ftruncateSync(this.file, 0);
        this.written = 0;
      }
      if (bytes.length <= MAX_LOG_BYTES) this.written += writeSync(this.file, bytes);
    } catch {
      // A full disk must not end the sharing for the sake of its log.
    }
  }
}
