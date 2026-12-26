/** Watches the pages of a context for what no page of a finished build may do. */
import type { BrowserContext } from '@playwright/test';

/**
 * Everything a page of a finished build may not do: throw, log an error, ask its own server for a
 * file that is not there, or run into its Content-Security-Policy.
 *
 * `excused` says what of it is nothing to worry about, by what the browser says (for an answer that
 * is an error, the number alone) and the address it says it about. By default those are errors of
 * the API: it says 404 for media a collaborator has not finished uploading, and the editor asks again.
 */
export async function watch(
  context: BrowserContext,
  excused: (what: string, url: string) => boolean = ofTheApi,
): Promise<{ problems: string[]; offline: (off: boolean) => Promise<void> }> {
  const problems: string[] = [];
  let offline = false;
  context.on('weberror', (error) => problems.push(`uncaught: ${error.error().message}`));
  context.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const from = message.location().url;
    if (excused(text, from)) return;
    if (offline && /ERR_INTERNET_DISCONNECTED|WebSocket/.test(text)) return;
    problems.push(`console: ${text} (${from})`);
  });
  // A path that is right on the dev server and wrong under /app/ shows up here.
  context.on('response', (response) => {
    const status = response.status();
    if (status >= 400 && !excused(String(status), response.url())) {
      problems.push(`${status} for ${new URL(response.url()).pathname}`);
    }
  });
  await context.exposeBinding('reportPolicyViolation', (_source, what: string) => {
    problems.push(`Content-Security-Policy: ${what}`);
  });
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      void (window as any).reportPolicyViolation(`${event.violatedDirective} blocked ${event.blockedURI}`);
    });
  });
  return {
    problems,
    offline: async (off) => {
      offline = off;
      await context.setOffline(off);
    },
  };
}

const ofTheApi = (what: string, url: string): boolean =>
  /^(Failed to load resource|\d+$)/.test(what) && new URL(url).pathname.startsWith('/api/');
