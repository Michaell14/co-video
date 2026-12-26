/**
 * Several people in one project, and the wire between each of them and the server, which a test can
 * cut: what the specs of working together share.
 */
import { expect, type Browser, type BrowserContextOptions, type Locator, type Page } from '@playwright/test';
import { newProject, noReloads, trackErrors } from './helpers';

export interface Person {
  page: Page;
  errors: string[];
  leave: () => Promise<void>;
}

/** Runs in the page before anything of it: lets go of the wire when `__wire.cut` says so. */
function wire(): void {
  const net = ((window as any).__wire = {
    cut: false,
    /** The sockets that were open when the wire was cut. Nothing ever comes through them again. */
    dead: new Set<WebSocket>(),
    open: new Set<WebSocket>(),
  });
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args) {
      const url = String(args[0]);
      if (!url.includes('/ws/')) return new target(...(args as [string]));
      // Knocking on a dead line: nobody answers, and nobody says so either.
      if (net.cut) return { readyState: 0, bufferedAmount: 0, send() {}, close() {} };
      const ws = new target(...(args as [string]));
      net.open.add(ws);
      for (const type of ['onmessage', 'onclose'] as const) {
        let told: ((e: Event) => void) | null = null;
        Object.defineProperty(ws, type, { get: () => told, set: (fn) => (told = fn) });
        ws.addEventListener(type.slice(2), (e) => {
          if (!net.dead.has(ws)) told?.(e);
        });
      }
      const send = ws.send.bind(ws);
      ws.send = (data) => {
        if (!net.dead.has(ws)) send(data);
      };
      return ws;
    },
  });
}

/** Somebody with a browser of their own, whose wire can be cut (`cutWire`). */
async function somebody(browser: Browser, options?: BrowserContextOptions): Promise<Person> {
  const context = await browser.newContext(options);
  await noReloads(context);
  await context.addInitScript(wire);
  const page = await context.newPage();
  return { page, errors: trackErrors(page), leave: () => context.close() };
}

/** The owner of a new project that is on the server, called `name`. */
export async function owner(
  browser: Browser,
  name = 'Ada',
  options?: BrowserContextOptions,
): Promise<Person> {
  const one = await somebody(browser, options);
  await newProject(one.page);
  await one.page.waitForFunction(() => (window as any).tandem.session.getMeta().synced);
  await one.page.evaluate((name) => (window as any).tandem.session.renameUser(name), name);
  return one;
}

/** Somebody who opens the link `of` gives them and is called `name` from then on. */
export async function joins(
  browser: Browser,
  of: Page,
  name: string,
  role: 'editor' | 'commenter' | 'viewer' = 'editor',
  options?: BrowserContextOptions,
): Promise<Person> {
  const link: string = await of.evaluate((role) => (window as any).tandem.session.inviteLink(role), role);
  const one = await somebody(browser, options);
  await one.page.goto(link);
  await one.page.waitForFunction(() => {
    const { session } = (window as any).tandem ?? {};
    return session?.player && session.getMeta().synced;
  });
  await one.page.evaluate((name) => (window as any).tandem.session.renameUser(name), name);
  await expect(face(of, name)).toBeVisible();
  return one;
}

/**
 * The network of the person at `page` goes without a word, the way it does when a router takes a
 * nap: the sockets stay open as far as the browser can tell, and nothing goes through them.
 */
export const cutWire = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const net = (window as any).__wire;
    net.cut = true;
    for (const ws of net.open) net.dead.add(ws);
  });

/** The network is back. The server has noticed long since that the old sockets are gone. */
export const mendWire = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const net = (window as any).__wire;
    net.cut = false;
    for (const ws of net.dead) ws.close();
    window.dispatchEvent(new Event('online'));
  });

/** What the browser says to a page when it notices that the network has gone. */
export const saysOffline = (page: Page): Promise<void> =>
  page.evaluate(() => void window.dispatchEvent(new Event('offline')));

/** The face of the person called `name` in the top bar. */
export const face = (page: Page, name: string): Locator =>
  page.locator('.avatars').getByRole('button', { name: new RegExp(`^(Follow )?${name}`) });

/** The status in the top bar. */
export const status = (page: Page): Locator => page.locator('.conn');

/** The notices that say `text`. */
export const notice = (page: Page, text: string | RegExp): Locator =>
  page.locator('.toast', { hasText: text });

/** Start noting notices as they appear; `noticed` then lists the ones that said `text`. */
export const watchNotices = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const seen: string[] = ((window as any).__notices = []);
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of Array.from(r.addedNodes))
          if (n instanceof HTMLElement && n.classList.contains('toast'))
            seen.push(n.querySelector('span')?.textContent ?? '');
    }).observe(document.body, { childList: true, subtree: true });
  });

export const noticed = (page: Page, text = ''): Promise<string[]> =>
  page.evaluate((text) => ((window as any).__notices as string[]).filter((t) => t.includes(text)), text);

/** Put a title on the open timeline at `at`, five seconds long as every new one, and say its id. */
export const addTitle = (page: Page, content: string, at = 0): Promise<string> =>
  page.evaluate(
    ({ content, at }) => {
      const { session, cmd } = (window as any).tandem;
      const before = new Set(Object.keys(session.store.get().clips));
      cmd.seek(at);
      cmd.addText({ content });
      return Object.keys(session.store.get().clips).find((id) => !before.has(id))!;
    },
    { content, at },
  );

export const hasTitle = (page: Page, content: string): Promise<unknown> =>
  page.waitForFunction(
    (content) =>
      (Object.values((window as any).tandem.session.store.get().clips) as any[]).some(
        (c) => c.text?.content === content,
      ),
    content,
  );

const SHOTS = process.env.TANDEM_SHOTS;

/**
 * With TANDEM_SHOTS set to a folder: a picture of the page in the sizes of a small laptop and a
 * common one, for somebody to look at.
 */
export async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  const before = page.viewportSize()!;
  for (const [width, height] of [
    [1366, 650],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png` });
  }
  await page.setViewportSize(before);
}
