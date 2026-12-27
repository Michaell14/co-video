import { expect, test, type Page } from '@playwright/test';
import { watch } from '../watch';

const clipCount = (page: Page): Promise<number> =>
  page.evaluate(() => Object.keys((window as any).tandem?.session?.store.get().clips ?? {}).length);

const meta = (page: Page): Promise<{ shared: boolean; online: boolean; role: string }> =>
  page.evaluate(() => {
    const { shared, online, role } = (window as any).tandem.session.getMeta();
    return { shared, online, role };
  });

async function editorOpen(page: Page): Promise<void> {
  await expect(page.locator('.tl')).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
}

test('the production build works in a browser: site, editor, a second person, export, offline', async ({
  page,
  context,
  browser,
}) => {
  const first = await watch(context);

  await test.step('the website’s menu works from the keyboard on a phone', async () => {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page).toHaveTitle(/Tandem/);
    const toggle = page.locator('.nav__toggle');
    const menu = page.locator('#nav-menu');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(menu).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(menu.locator('a').first()).toBeFocused();
    // Escape takes the menu away, and the keyboard goes back to the button that opened it.
    await page.keyboard.press('Escape');
    await expect(toggle).toBeFocused();
    await expect(menu).toHaveCount(0);
    await page.setViewportSize(size);
  });

  await test.step('the website of a clone shows the command of the clone', async () => {
    await page.getByRole('link', { name: 'Edit with friends' }).click();
    const block = page.getByRole('region', { name: 'Edit with friends' });
    await expect(block.locator('.term__typed')).toHaveText('pnpm share');
    // The scripts of the line for any computer are not here, so nothing is there to choose.
    await expect(block.getByRole('radio')).toHaveCount(0);
  });

  await test.step('the website carries its notices and leads to the editor', async () => {
    // The site lists what it is built from itself: it can be hosted without the editor.
    const link = page.locator('footer').getByRole('link', { name: 'Third-party notices' });
    const notices = await page.request.get(new URL((await link.getAttribute('href'))!, page.url()).href);
    expect(notices.status()).toBe(200);
    expect(notices.headers()['content-type']).toContain('text/plain');
    const text = await notices.text();
    expect(text).toContain('@fontsource-variable/inter (OFL-1.1)');
    expect(text).toContain('SIL OPEN FONT LICENSE');
    expect(text).not.toContain('mediabunny');

    await page.getByRole('link', { name: 'Open the editor' }).first().click();
    await expect(page.locator('.home__hero')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/app/');
  });

  await test.step('the editor opens under /app/ with its security headers', async () => {
    const response = await page.goto('/app/');
    const headers = response!.headers();
    expect(headers['content-security-policy']).toContain("script-src 'self'");
    expect(headers['permissions-policy']).toContain(
      'camera=(self), microphone=(self), display-capture=(self)',
    );
    await expect(page.locator('.home__hero')).toBeVisible();
    // What the build redistributes comes with the licences it is redistributed under.
    const notices = await page.request.get('/app/THIRD_PARTY_NOTICES.txt');
    expect(notices.headers()['content-type']).toContain('text/plain');
    expect(await notices.text()).toContain('SIL OPEN FONT LICENSE');
  });

  await test.step('a new project is shared, takes the sample and plays', async () => {
    await page.locator('.starter').first().click();
    await editorOpen(page);
    expect(page.url()).toContain('/app/#/p/');
    await expect.poll(() => meta(page).then((m) => m.shared)).toBe(true);
    await page.evaluate(() => void (window as any).tandem.cmd.loadSample());
    await expect(page.locator('.clip')).toHaveCount(5, { timeout: 60_000 });
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.values((window as any).tandem.session.store.get().assets).every((a: any) => a.uploaded),
          ),
        { timeout: 60_000 },
      )
      .toBe(true);
    const played = await page.evaluate(async () => {
      const { player } = (window as any).tandem.session;
      const from = player.getFrame();
      player.play();
      await new Promise((r) => setTimeout(r, 2000));
      const frames = player.getFrame() - from;
      player.pause();
      return frames;
    });
    expect(played).toBeGreaterThan(10);
    // The limiter is a script of its own for the browser's audio thread, loaded under the page's policy.
    expect(await page.evaluate(() => (window as any).tandem.session.player.limits)).toBe(true);
    expect(await page.evaluate(() => (window as any).tandem.session.player.compositor.gl.getError())).toBe(0);
  });

  await test.step('a second person joins by link and their edit arrives', async () => {
    const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('editor'));
    expect(new URL(link).pathname).toBe('/app/');
    const theirs = await browser.newContext();
    const second = await watch(theirs);
    const guest = await theirs.newPage();
    await guest.goto(link);
    await editorOpen(guest);
    await expect.poll(() => clipCount(guest)).toBe(5);
    expect((await meta(guest)).role).toBe('editor');
    await guest.evaluate(() => (window as any).tandem.cmd.addText({ content: 'From the guest' }));
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.values((window as any).tandem.session.store.get().clips).some(
            (c: any) => c.text?.content === 'From the guest',
          ),
        ),
      )
      .toBe(true);
    await theirs.close();
    expect(second.problems).toEqual([]);
  });

  await test.step('while the page is busy, workers decode the sound and read the microphone', async () => {
    // Each of the two is a script of its own in the build, and starts under the page's policy.
    const running = (name: RegExp) => page.workers().some((worker) => name.test(worker.url()));
    await page.evaluate(() => {
      const w = window as any;
      w.busy = true;
      const draw = (): void => {
        const began = performance.now();
        while (performance.now() - began < 40);
        if (w.busy) requestAnimationFrame(draw);
      };
      requestAnimationFrame(draw);
      w.tandem.cmd.seek(0);
      w.tandem.session.player.play();
    });
    await expect.poll(() => running(/\/offpage\.worker/)).toBe(true);
    await expect
      .poll(() => page.evaluate(() => Math.max(...(window as any).tandem.session.player.levels().master)))
      .toBeGreaterThan(0.01);

    const clips = await clipCount(page);
    await page.keyboard.press('Shift+r');
    await expect(page.locator('.rec')).toBeVisible();
    await expect.poll(() => running(/\/capture\.worker/)).toBe(true);
    await page.waitForTimeout(1500);
    await page.keyboard.press('Shift+r');
    await expect.poll(() => clipCount(page)).toBe(clips + 1);
    expect(running(/\/capture\.worker/)).toBe(false);
    await page.evaluate(() => void ((window as any).busy = false));
  });

  await test.step('the export dialog writes a file', async () => {
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      // A small frame and a second and a half, so that software encoding stays quick.
      session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
      session.player.setRange({ in: 100, out: 145 });
    });
    await page.keyboard.press('Control+e');
    await expect(page.locator('.exp')).toBeVisible();
    const download = page.waitForEvent('download');
    await page.locator('.dialog__foot .btn--primary').click();
    const file = await download;
    await expect(page.getByText('Export complete')).toBeVisible({ timeout: 100_000 });
    expect(file.suggestedFilename()).toMatch(/\.(mp4|webm)$/);
    await page.keyboard.press('Escape');
    await expect(page.locator('.exp')).toHaveCount(0);
  });

  await test.step('with no network the project opens again, whatever was visited meanwhile', async () => {
    const project = page.url();
    const clips = await clipCount(page);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    // Files inside the service worker's scope, opened as pages: neither may become the editor's
    // offline copy.
    const script = await page.evaluate(() => document.querySelector<HTMLScriptElement>('script[src]')!.src);
    const other = await context.newPage();
    await other.goto('/app/favicon.svg');
    await other.goto(script);
    await other.close();

    await first.offline(true);
    await page.goto('/app/');
    await expect(page.locator('.home__hero')).toBeVisible();
    await page.goto(project);
    await editorOpen(page);
    expect(await clipCount(page)).toBe(clips);
    expect((await meta(page)).online).toBe(false);
    // What it plays through is there as well: the limiter's script is among the files that are kept.
    await page.evaluate(() => {
      const { player } = (window as any).tandem.session;
      player.seek(0);
      player.play();
    });
    await expect
      .poll(() => page.evaluate(() => (window as any).tandem.session.player.limits), { timeout: 10_000 })
      .toBe(true);
    await page.evaluate(() => (window as any).tandem.session.player.pause());
    await first.offline(false);
  });

  expect(first.problems).toEqual([]);
});
