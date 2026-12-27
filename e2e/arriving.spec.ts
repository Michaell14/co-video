import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { FIXTURES } from './helpers';
import { face, joins, notice, owner, shot, type Person } from './people';

const MEDIA = '**/api/projects/*/media/*';
const MB = 1024 * 1024;

/** The film of the fixtures, made `size` bytes long by a box that says it is empty space. */
function film(size: number): Buffer {
  const real = readFileSync(join(FIXTURES, 'testsrc.mp4'));
  const space = Buffer.alloc(size - real.length);
  space.writeUInt32BE(space.length, 0);
  space.write('free', 4, 'latin1');
  return Buffer.concat([real, space]);
}

/** Hold back what `who` sends to the server after the first `pieces` of every file. */
async function slowly(who: Person, pieces: number): Promise<{ goOn: () => void }> {
  const waiting: (() => void)[] = [];
  let held = true;
  await who.page.context().route(MEDIA, async (route) => {
    const from = Number(route.request().headers()['upload-offset'] ?? 0);
    if (route.request().method() === 'PUT' && held && from >= pieces * MB)
      await new Promise<void>((resolve) => waiting.push(resolve));
    // A page that has gone meanwhile has taken its requests with it.
    await route.fallback().catch(() => {});
  });
  return {
    goOn: () => {
      held = false;
      for (const go of waiting.splice(0)) go();
    },
  };
}

/** Bring `name`, four megabytes of film, into the project of `page`, and put it on the timeline. */
async function brings(page: Page, name: string): Promise<void> {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.evaluate(() => void (window as any).tandem.cmd.importMedia()),
  ]);
  await chooser.setFiles({ name, mimeType: 'video/mp4', buffer: film(4 * MB) });
  await expect(card(page, name)).toBeVisible();
  await page.evaluate((name) => {
    const { session, cmd } = (window as any).tandem;
    const asset = (Object.values(session.store.get().assets) as any[]).find((a) => a.name === name);
    cmd.addAssets([asset]);
    cmd.seek(5);
  }, name);
}

const card = (page: Page, name: string): Locator => page.locator('.asset', { hasText: name });

/** A disk that gives an error for one byte of the file called `name`, until `__disk.bad` is false. */
function badDisk({ name, at }: { name: string; at: number }): void {
  const disk = ((window as any).__disk = { bad: true, asked: 0 });
  const { slice, arrayBuffer, stream } = Blob.prototype;
  /** Where in the file a part of it begins. */
  const from = new WeakMap<Blob, number>();
  const start = (blob: Blob): number | undefined =>
    from.get(blob) ?? (blob instanceof File && blob.name === name ? 0 : undefined);
  const check = (first: number, end: number): void => {
    if (!disk.bad || first > at || end <= at) return;
    disk.asked++;
    throw new DOMException('The requested file could not be read.', 'NotReadableError');
  };
  Blob.prototype.slice = function (this: Blob, a = 0, b = this.size, type?: string) {
    const part = slice.call(this, a, b, type);
    const own = start(this);
    if (own !== undefined) from.set(part, own + a);
    return part;
  };
  Blob.prototype.arrayBuffer = async function () {
    const own = start(this);
    if (own !== undefined) check(own, own + this.size);
    return arrayBuffer.call(this);
  };
  Blob.prototype.stream = function () {
    const own = start(this);
    if (own === undefined) return stream.call(this);
    let pos = 0;
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull: async (out) => {
        if (pos >= this.size) return out.close();
        const next = Math.min(this.size, pos + 65_536);
        check(own + pos, own + next);
        out.enqueue(new Uint8Array(await arrayBuffer.call(slice.call(this, pos, next))));
        pos = next;
      },
    });
  };
}

/** What everybody has of the file called `name`, by what the project says of it. */
const known = (page: Page, name: string): Promise<{ uploaded: boolean; partUnread?: boolean }> =>
  page.evaluate((name) => {
    const { assets } = (window as any).tandem.session.store.get();
    const { uploaded, partUnread } = (Object.values(assets) as any[]).find((a) => a.name === name);
    return { uploaded, partUnread };
  }, name);

test.describe('a file somebody has just brought', () => {
  test('is said to be on its way, by whom and how far, and is there for all when it has come', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    const vic = await joins(browser, ada.page, 'Vic', 'viewer');
    const upload = await slowly(ada, 1);
    // Whatever Bo's screen marks as offline or missing from here on, however briefly.
    await bo.page.evaluate(() => {
      const seen: string[] = ((window as any).__red = []);
      new MutationObserver(() => {
        for (const el of document.querySelectorAll('.asset[data-offline="true"], .clip[data-missing="true"]'))
          seen.push(el.className);
      }).observe(document.body, { childList: true, subtree: true, attributes: true });
    });
    await brings(ada.page, 'dusk.mp4');

    const line = 'Ada is uploading this, 25%';
    await expect(card(bo.page, 'dusk.mp4').getByRole('img', { name: line })).toBeVisible();
    await expect(card(bo.page, 'dusk.mp4').locator('.asset__progress[data-theirs] i')).toHaveCSS(
      'width',
      /^[1-9]/,
    );
    const chips = bo.page.locator('.clip [data-chip="arriving"]');
    await expect(chips).toHaveCount(await bo.page.locator('.clip').count());
    await expect(chips.first()).toContainText('25%');
    await expect(bo.page.locator('.clip').first()).toHaveAttribute(
      'aria-label',
      /Ada is uploading its media/,
    );
    // On a clip with no room for a sentence there is the share, and the sentence when it is asked.
    const zoom = await bo.page.evaluate(() => (window as any).tandem.ui.getState().ppf as number);
    await bo.page.evaluate((ppf) => (window as any).tandem.ui.getState().set({ ppf }), zoom / 4);
    await expect(chips.first()).toHaveText('25%');
    await chips.first().hover();
    await expect(bo.page.getByRole('tooltip')).toHaveText(line);
    await bo.page.evaluate((ppf) => (window as any).tandem.ui.getState().set({ ppf }), zoom);
    for (const { page } of [bo, vic]) {
      await page.evaluate(() => (window as any).tandem.cmd.seek(5, false));
      await expect(page.locator('.viewer__media')).toHaveText('Ada is uploading dusk.mp4, 25%');
    }
    expect(await bo.page.evaluate(() => (window as any).__red)).toEqual([]);

    // Whoever asks for more is told more: the inspector of the clip, and the source monitor.
    await bo.page.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      const clip = (Object.values(session.store.get().clips) as any[]).find((c) => c.type === 'video');
      ui.getState().select([clip.id]);
    });
    await expect(bo.page.locator('.insp__trouble')).toContainText(
      'Ada is uploading this file, 25%. It appears here by itself.',
    );
    await shot(bo.page, 'arriving');
    await shot(vic.page, 'arriving-viewer');
    await card(bo.page, 'dusk.mp4').dblclick();
    await expect(bo.page.locator('.source__away')).toHaveText('Ada is uploading this file, 25%');
    await shot(bo.page, 'arriving-source');
    // At Ada's own screen it is her upload, and nothing she waits for.
    await expect(ada.page.locator('[data-chip="arriving"], [data-theirs]')).toHaveCount(0);

    upload.goOn();
    await expect(bo.page.locator('.source__screen[data-ready]')).toBeVisible();
    await expect(chips).toHaveCount(0);
    await expect(bo.page.locator('.asset__progress[data-theirs]')).toHaveCount(0);
    await expect(vic.page.locator('.viewer__media')).toHaveCount(0);
    expect(await bo.page.evaluate(() => (window as any).__red)).toEqual([]);
    for (const one of [ada, bo, vic]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('is what an export is told to wait for, and it goes on when the file has come', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    const upload = await slowly(ada, 1);
    await brings(ada.page, 'dusk.mp4');
    await expect(bo.page.locator('.clip [data-chip="arriving"]').first()).toContainText('25%');
    await bo.page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'export' }));
    const dialog = bo.page.getByRole('dialog', { name: 'Export' });
    const problems = dialog.locator('.exp__problems li');
    await expect(problems).toHaveCount(1);
    await expect(problems).toContainText(
      'Ada is uploading “dusk.mp4” (25%). Wait for it, or export without it.',
    );
    await expect(dialog.getByRole('button', { name: 'Export anyway' })).toBeEnabled();
    await shot(bo.page, 'arriving-export');
    upload.goOn();
    await expect(problems).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
    for (const one of [ada, bo]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('is waited for by an export that then begins by itself, or that goes on without it', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    const upload = await slowly(ada, 1);
    await brings(ada.page, 'dusk.mp4');
    await expect(bo.page.locator('.clip [data-chip="arriving"]').first()).toContainText('25%');
    await bo.page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'export' }));
    const set = bo.page.getByRole('dialog', { name: 'Export', exact: true });
    const wait = set.getByRole('button', { name: 'Wait, then export' });
    const waiting = bo.page.getByRole('dialog', { name: 'Waiting to export' });
    await wait.click();
    await expect(waiting).toContainText('Ada is uploading “dusk.mp4” (25%).');
    await shot(bo.page, 'arriving-export-waits');
    // Cancelled, the settings are there again, and nothing was exported.
    await waiting.getByRole('button', { name: 'Cancel export' }).click();
    await expect(wait).toBeEnabled();

    // Without the file, which the result says.
    await wait.click();
    const [bare] = await Promise.all([
      bo.page.waitForEvent('download'),
      waiting.getByRole('button', { name: 'Export without it' }).click(),
    ]);
    expect(bare.suggestedFilename()).toMatch(/\.mp4$/);
    const gaps = bo.page.getByRole('dialog', { name: 'Exported with gaps' });
    await expect(gaps).toContainText('Ada was still uploading “dusk.mp4”');
    await gaps.getByRole('button', { name: 'Done' }).click();

    // Nobody presses anything when the file has come.
    await bo.page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'export' }));
    await wait.click();
    await expect(waiting).toBeVisible();
    const file = bo.page.waitForEvent('download');
    upload.goOn();
    await file;
    const done = bo.page.getByRole('dialog', { name: 'Export complete' });
    await expect(done).toBeVisible();
    await expect(done.locator('.callout--warn')).toHaveCount(0);
    for (const one of [ada, bo]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('is said so of a compound clip that has it inside', async ({ browser }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    const upload = await slowly(ada, 2);
    await brings(ada.page, 'dusk.mp4');
    await ada.page.evaluate(() => {
      const { session, cmd, ui } = (window as any).tandem;
      ui.getState().select(Object.keys(session.store.get().clips));
      cmd.makeCompound();
    });
    const chips = bo.page.locator('.clip [data-chip="arriving"]');
    await expect(chips.first()).toContainText('75%');
    await expect(bo.page.locator('.clip[data-missing="true"]')).toHaveCount(0);
    await bo.page.evaluate(() => (window as any).tandem.cmd.seek(5, false));
    await expect(bo.page.locator('.viewer__media')).toHaveText(
      'Ada is uploading dusk.mp4 in “Compound 1”, 75%',
    );
    await shot(bo.page, 'arriving-inside');
    upload.goOn();
    await expect(chips).toHaveCount(0);
    await expect(bo.page.locator('.viewer__media')).toHaveCount(0);
    for (const one of [ada, bo]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('is waited for when that person has gone, whose browser asks before it lets them go', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    const upload = await slowly(ada, 1);
    await brings(ada.page, 'dusk.mp4');
    await expect(bo.page.locator('.clip [data-chip="arriving"]').first()).toContainText('25%');
    // The copy on Ada's own device is written: what is asked about is the rest of the upload.
    await ada.page.waitForFunction(() => {
      const { session } = (window as any).tandem;
      return Object.keys(session.store.get().assets).every((id) => !session.media.get(id).unsaved);
    });

    const project = ada.page.url();
    const asked: string[] = [];
    ada.page.on('dialog', (d) => {
      asked.push(d.type());
      void d.accept();
    });
    // The browser only asks on pages somebody has touched.
    await ada.page.locator('.viewer').first().click();
    await ada.page.goto('about:blank');
    expect(asked).toEqual(['beforeunload']);
    await expect(face(bo.page, 'Ada')).toHaveCount(0);
    const waiting = 'Media offline: waiting for Ada’s device to send it';
    await expect(card(bo.page, 'dusk.mp4').getByRole('img', { name: waiting })).toBeVisible();
    await expect(bo.page.locator('.clip[data-missing="true"]').first()).toBeVisible();
    await shot(bo.page, 'arriving-gone');

    // She is back, and the rest of it goes on by itself.
    upload.goOn();
    await ada.page.goto(project);
    await expect(bo.page.locator('.clip[data-missing="true"]')).toHaveCount(0, { timeout: 20_000 });
    await expect
      .poll(() =>
        bo.page.evaluate(() =>
          (Object.values((window as any).tandem.session.store.get().assets) as any[]).every(
            (a) => a.uploaded,
          ),
        ),
      )
      .toBe(true);
    for (const one of [ada, bo]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('stops where a part of it cannot be read, and everybody is told what to do', async ({ browser }) => {
    const ada = await owner(browser);
    // In the second megabyte, which is behind the film: it plays here from the first frame to the last.
    await ada.page.context().addInitScript(badDisk, { name: 'dusk.mp4', at: 1.5 * MB });
    await ada.page.reload();
    await ada.page.waitForFunction(() => (window as any).tandem?.session?.getMeta().synced);
    const bo = await joins(browser, ada.page, 'Bo');
    const vic = await joins(browser, ada.page, 'Vic', 'viewer');
    await brings(ada.page, 'dusk.mp4');

    const said = notice(ada.page, 'Part of “dusk.mp4”');
    await expect(said).toContainText(
      'Part of “dusk.mp4” can’t be read from this computer’s disk, so the others can’t get it. Import another copy of it.',
    );
    await expect(said.getByRole('button')).toHaveText(['Replace file', 'Try again']);
    await expect(ada.page.locator('.conn')).toContainText('Media not uploaded');
    await shot(ada.page, 'part-unread');
    // It is told of once, although the copy to the device and the upload both come upon it.
    await expect(ada.page.locator('.toast')).toHaveCount(1);
    await expect(ada.page.locator('.viewer__media')).toHaveCount(0);

    const mark = 'Media offline: part of the file can’t be read on Ada’s computer';
    await expect(
      card(bo.page, 'dusk.mp4').getByRole('img', { name: `${mark}. Relink it with another copy` }),
    ).toBeVisible();
    await expect(card(vic.page, 'dusk.mp4').getByRole('img', { name: mark, exact: true })).toBeVisible();
    for (const { page } of [bo, vic]) {
      await page.evaluate(() => (window as any).tandem.cmd.seek(5, false));
      await expect(page.locator('.viewer__media')).toHaveText(
        'Media offline: part of dusk.mp4 can’t be read',
      );
    }
    await shot(bo.page, 'part-unread-others');

    // Nothing goes round: the disk is not asked again, and no more is sent.
    const counts = () => ada.page.evaluate(() => (window as any).__disk.asked as number);
    const before = await counts();
    const asked: string[] = [];
    ada.page.on('request', (r) => r.url().includes('/media/') && asked.push(r.method()));
    await ada.page.waitForTimeout(6000);
    expect([await counts(), asked]).toEqual([before, []]);

    // The same place again: the same words, once.
    await said.getByRole('button', { name: 'Try again' }).click();
    await expect(said).toHaveCount(0);
    await expect(said).toHaveCount(1);
    // And then the disk gives it back.
    await ada.page.evaluate(() => void ((window as any).__disk.bad = false));
    await said.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => known(bo.page, 'dusk.mp4')).toEqual({ uploaded: true });
    await expect(bo.page.locator('.viewer__media')).toHaveCount(0);
    await expect(bo.page.locator('.asset[data-offline="true"], .clip[data-missing="true"]')).toHaveCount(0);
    await expect(ada.page.locator('.conn')).toContainText('All changes synced');
    await expect(said).toHaveCount(0);
    for (const one of [ada, bo, vic]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('is replaced by another copy where a part of it cannot be read', async ({ browser }) => {
    const ada = await owner(browser);
    await ada.page.context().addInitScript(badDisk, { name: 'dusk.mp4', at: 1.5 * MB });
    await ada.page.reload();
    await ada.page.waitForFunction(() => (window as any).tandem?.session?.getMeta().synced);
    const bo = await joins(browser, ada.page, 'Bo');
    await brings(ada.page, 'dusk.mp4');
    const said = notice(ada.page, 'Part of “dusk.mp4”');
    const [chooser] = await Promise.all([
      ada.page.waitForEvent('filechooser'),
      said.getByRole('button', { name: 'Replace file' }).click(),
    ]);
    await chooser.setFiles({ name: 'dusk again.mp4', mimeType: 'video/mp4', buffer: film(2 * MB) });
    await expect(said).toHaveCount(0);
    await expect.poll(() => known(bo.page, 'dusk again.mp4').catch(() => null)).toEqual({ uploaded: true });
    await expect(card(bo.page, 'dusk.mp4')).toHaveCount(0);
    await expect(bo.page.locator('.clip[data-missing="true"]')).toHaveCount(0);
    for (const one of [ada, bo]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });
});
