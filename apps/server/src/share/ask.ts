/** Asking the person at the terminal. */
import { createInterface } from 'node:readline';

/** The input of a terminal, or of something else. */
type AskedAt = NodeJS.ReadableStream & { isTTY?: boolean };

/**
 * Ask a question that is answered by Enter for yes. Resolves to `null` when there is no terminal
 * and so nobody to answer. Anything but a clear yes is a no.
 */
export function askYes(question: string, input: AskedAt = process.stdin): Promise<boolean | null> {
  if (!input.isTTY) return Promise.resolve(null);
  process.stdout.write(question);
  return new Promise((done) => {
    // Without the line editing of a terminal, so that Ctrl+C remains the signal it always is.
    const lines = createInterface({ input, terminal: false });
    let answer: string | null = null;
    lines.once('line', (line) => {
      answer = line.trim().toLowerCase();
      lines.close();
    });
    lines.once('close', () => {
      input.pause();
      // Closed without a line: the terminal has gone, or Ctrl+D was pressed.
      if (answer === null) process.stdout.write('\n');
      done(answer === '' || answer === 'y' || answer === 'yes');
    });
  });
}
