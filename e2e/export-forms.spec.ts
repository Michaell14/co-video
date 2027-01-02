import { expect, test, type Download, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  ffprobe,
  hasFfprobe,
  importFixtures,
  markRange,
  newProject,
  noReloads,
  trackErrors,
} from './helpers';

/** What is made of a film besides a film: its sound alone. */

const dialog = (page: Page): Locator => page.getByRole('dialog');
const exportButton = (page: Page): Locator => page.locator('.dialog__foot .btn--primary');
const card = (page: Page, name: string): Locator => page.locator('.exp__preset', { hasText: name });
const format = (page: Page): Locator => dialog(page).getByRole('button', { name: /^Format/ });
const option = (page: Page, name: string): Locator => page.getByRole('option', { name, exact: true });

/** Choose a command by what somebody would call it, with the keyboard alone. */
async function askFor(page: Page, words: string, title: string): Promise<void> {
  await page.keyboard.press('Control+k');
  await page.keyboard.type(words);
  await expect(page.getByRole('option', { selected: true })).toContainText(title);
  await page.keyboard.press('Enter');
}

async function exported(page: Page): Promise<{ download: Download; path: string }> {
  const coming = page.waitForEvent('download');
  await exportButton(page).click();
  const download = await coming;
  await expect(page.getByText('Export complete')).toBeVisible();
  return { download, path: await download.path() };
}

/** A tone of a few seconds on the timeline. */
async function tone(page: Page): Promise<number> {
  await importFixtures(page, ['tone.ogg']);
  return page.evaluate(() => {
    const { session, cmd } = (window as any).tandem;
    session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
    cmd.addAsset(Object.values(session.store.get().assets)[0]);
    const [clip] = Object.values(session.store.get().clips) as any[];
    return clip.duration / 30;
  });
}

/**
 * An encoder for AAC, which the Chromium of the tests is without. What it writes is silence, and AAC
 * all the same: a player opens it and says how long it is.
 */
async function withAac(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Real = AudioEncoder;
    const SILENCE = Uint8Array.of(0x21, 0x00, 0x49, 0x90, 0x02, 0x19, 0x00, 0x23, 0x80);
    class Encoder extends EventTarget {
      encodeQueueSize = 0;
      state = 'unconfigured';
      private real: AudioEncoder | null = null;
      private fed = 0;
      private given = 0;
      private rate = 48000;
      constructor(private init: AudioEncoderInit) {
        super();
      }
      static async isConfigSupported(config: AudioEncoderConfig): Promise<AudioEncoderSupport> {
        return config.codec.startsWith('mp4a') ? { supported: true, config } : Real.isConfigSupported(config);
      }
      configure(config: AudioEncoderConfig): void {
        this.state = 'configured';
        if (config.codec.startsWith('mp4a')) this.rate = config.sampleRate;
        else (this.real = new Real(this.init)).configure(config);
      }
      private give(until: number): void {
        for (; this.given * 1024 < until; this.given++) {
          const chunk = new EncodedAudioChunk({
            type: 'key',
            timestamp: (this.given * 1024 * 1e6) / this.rate,
            duration: (1024 * 1e6) / this.rate,
            data: SILENCE,
          });
          // AAC-LC, 48 kHz, two channels.
          const decoderConfig = {
            codec: 'mp4a.40.2',
            sampleRate: this.rate,
            numberOfChannels: 2,
            description: Uint8Array.of(0x11, 0x90),
          };
          this.init.output(chunk, this.given ? {} : { decoderConfig });
        }
      }
      encode(data: AudioData): void {
        if (this.real) return this.real.encode(data);
        this.fed += data.numberOfFrames;
        this.give(Math.floor(this.fed / 1024) * 1024);
      }
      async flush(): Promise<void> {
        if (this.real) return this.real.flush();
        this.give(this.fed);
      }
      close(): void {
        this.state = 'closed';
        this.real?.close();
      }
    }
    (window as any).AudioEncoder = Encoder;
  });
}

test.beforeEach(async ({ page }) => {
  await noReloads(page);
});

test.describe('the sound alone', () => {
  test('is found by the word mp3, and becomes a small file where the browser can make one', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await withAac(page);
    await newProject(page);
    const seconds = await tone(page);
    await askFor(page, 'mp3', 'Export audio only…');
    await expect(card(page, 'Audio only')).toHaveAttribute('aria-pressed', 'true');
    await expect(card(page, 'Audio only')).toContainText('M4A, plays everywhere');
    await expect(format(page)).toHaveText('M4A');
    await expect(dialog(page)).toContainText('There is no MP3, because browsers can’t make one.');
    const { download, path } = await exported(page);
    expect(download.suggestedFilename()).toBe('Untitled project.m4a');
    const file = readFileSync(path);
    expect(file.subarray(4, 8).toString()).toBe('ftyp');
    // What it begins with says all that a player has to know: it plays while it is still coming.
    expect(file.indexOf('moov')).toBeLessThan(file.indexOf('mdat'));

    // Another time the dialog begins with the film again.
    await dialog(page).getByRole('button', { name: 'Done' }).click();
    await page.keyboard.press('Control+e');
    await expect(card(page, 'Match project')).toHaveAttribute('aria-pressed', 'true');
    expect(errors).toEqual([]);

    test.skip(!hasFfprobe(), 'ffprobe not installed');
    const { streams, format: whole } = ffprobe(path);
    expect(streams.map((s) => s.codec_name)).toEqual(['aac']);
    expect(Math.abs(Number(whole.duration) - seconds)).toBeLessThan(0.1);
  });

  test('says what this browser cannot make, and is chosen and exported with the keyboard alone', async ({
    page,
  }) => {
    await newProject(page);
    const seconds = await tone(page);
    await askFor(page, 'sound only', 'Export audio only…');
    // This browser has no AAC: the card is the one it can keep.
    await expect(card(page, 'Audio only')).toContainText('Uncompressed WAV');
    await expect(format(page)).toHaveText('WAV');
    await expect(exportButton(page)).toBeEnabled();
    await format(page).focus();
    await page.keyboard.press('ArrowDown');
    await expect(option(page, 'WAV')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    const m4a = option(page, 'M4A');
    await expect(m4a).toBeFocused();
    await expect(m4a).toHaveAttribute('aria-description', /This browser can’t make M4A/);
    await expect(page.getByRole('tooltip')).toContainText('Chrome on Windows or a Mac can.');
    // Pressed all the same, it changes nothing.
    await page.keyboard.press('Enter');
    await expect(m4a).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(format(page)).toHaveText('Opus');
    await expect(format(page)).toBeFocused();
    await expect(dialog(page)).toContainText('Opus, 48 kHz stereo');

    const coming = page.waitForEvent('download');
    await exportButton(page).press('Enter');
    const download = await coming;
    expect(download.suggestedFilename()).toBe('Untitled project.opus');
    const file = readFileSync(await download.path());
    expect(file.subarray(0, 4).toString()).toBe('OggS');
    // A tenth of what a WAV of it has.
    expect(file.length).toBeLessThan(seconds * 48000 * 4 * 0.2);
    // It can be brought back in.
    test.skip(!hasFfprobe(), 'ffprobe not installed');
    const { streams, format: whole } = ffprobe(await download.path());
    expect(streams.map((s) => s.codec_name)).toEqual(['opus']);
    expect(Math.abs(Number(whole.duration) - seconds)).toBeLessThan(0.1);
  });

  test('of a long film says how long it still takes, and nothing of frames', async ({ page }) => {
    await newProject(page);
    await tone(page);
    // An hour of it, in pieces.
    await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const [clip] = Object.values(store.get().clips) as any[];
      const many = Math.ceil((3600 * 30) / clip.duration);
      store.commit(
        Array.from({ length: many - 1 }, (_, i) => ({
          op: 'addClip',
          clip: { ...clip, id: `again${i}`, start: (i + 1) * clip.duration },
        })),
      );
    });
    await askFor(page, 'sound only', 'Export audio only…');
    // What takes long enough to be asked where it is to go is asked by the browser, which nobody answers here.
    await page.evaluate(() => delete (window as any).showSaveFilePicker);
    await exportButton(page).click();
    const running = page.locator('.exp__run');
    await expect(running).toContainText(/Mixing audio.*Remaining\d+:\d\d/s);
    await expect(running).toContainText('The sound is mixed on this machine.');
    await expect(running).not.toContainText(/frame/i);
    await dialog(page).getByRole('button', { name: 'Cancel export' }).click();
    await expect(exportButton(page)).toBeVisible();
  });

  test('is no file of silence without a word', async ({ page }) => {
    await newProject(page);
    const seconds = await tone(page);
    const mute = (muted: boolean): Promise<void> =>
      page.evaluate((muted) => {
        const { store } = (window as any).tandem.session;
        const { trackId } = (Object.values(store.get().clips) as any[]).find((c) => c.type === 'audio');
        store.commit([{ op: 'updateTrack', id: trackId, patch: { muted } }]);
      }, muted);
    await mute(true);
    await askFor(page, 'sound only', 'Export audio only…');
    const said = dialog(page).getByText(/^Nothing is heard in this/);
    await expect(said).toHaveText(
      'Nothing is heard in this film, so the file would be silent. Look whether a track or a clip is muted.',
    );
    // It can be meant.
    await expect(exportButton(page)).toBeEnabled();
    // A film may be silent, and a GIF always is.
    for (const other of ['Match project', 'GIF']) {
      await card(page, other).click();
      await expect(said).toHaveCount(0);
    }
    await card(page, 'Audio only').click();
    await expect(said).toBeVisible();
    await mute(false);
    await expect(said).toHaveCount(0);

    // A part of it in which there is none.
    await page.keyboard.press('Escape');
    await page.evaluate(
      (from) => {
        const { session, cmd } = (window as any).tandem;
        session.player.seek(from);
        cmd.addSolid('#204060');
      },
      Math.ceil(seconds * 30) + 30,
    );
    await markRange(page, { in: Math.ceil(seconds * 30) + 30, out: Math.ceil(seconds * 30) + 60 });
    await askFor(page, 'sound only', 'Export audio only…');
    await expect(said).toContainText('in this part');
    await dialog(page).getByRole('button', { name: 'Entire timeline' }).click();
    await expect(said).toHaveCount(0);
  });
});

test.describe('a GIF', () => {
  const told = (page: Page): Locator => page.locator('.exp__est');
  const size = (page: Page): Locator => dialog(page).getByRole('button', { name: /^Size/ });

  /** Two plain colours, one after the other, each for half of `frames`. */
  async function twoColours(page: Page, frames: number): Promise<void> {
    await page.evaluate((frames) => {
      const { session, cmd } = (window as any).tandem;
      for (const [i, fill] of ['#c02040', '#2060c0'].entries()) {
        session.player.seek((i * frames) / 2);
        const before = Object.keys(session.store.get().clips);
        cmd.addSolid(fill);
        const id = Object.keys(session.store.get().clips).find((id) => !before.includes(id));
        session.store.commit([
          { op: 'updateClip', id, patch: { start: (i * frames) / 2, duration: frames / 2 } },
        ]);
      }
    }, frames);
  }

  /** What a browser makes of the file: how many pictures, for how long, and the middle of some of them. */
  async function played(page: Page, path: string, at: number[]) {
    const bytes = [...readFileSync(path)];
    return page.evaluate(
      async ({ bytes, at }) => {
        const decoder = new (window as any).ImageDecoder({ data: new Uint8Array(bytes), type: 'image/gif' });
        await decoder.tracks.ready;
        await decoder.completed;
        const { frameCount, repetitionCount } = decoder.tracks.selectedTrack;
        let ms = 0;
        const begins: number[] = [];
        const middles: number[][] = [];
        let shape = '';
        for (let i = 0; i < frameCount; i++) {
          const { image } = await decoder.decode({ frameIndex: i });
          shape = `${image.displayWidth}x${image.displayHeight}`;
          begins.push(Math.round(ms));
          ms += image.duration / 1000;
          const canvas = new OffscreenCanvas(image.displayWidth, image.displayHeight);
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(image, 0, 0);
          middles.push([...ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data].slice(0, 3));
          image.close();
        }
        // A picture stands until the next one: the last that has begun is the one that is seen.
        const seen = at.map((t: number) => middles[begins.filter((b) => b <= t).length - 1]);
        return { shape, ms: Math.round(ms), loops: repetitionCount, seen };
      },
      { bytes, at },
    );
  }

  const near = (is: number[], hex: string): number =>
    Math.max(...is.map((v, i) => Math.abs(v - parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16))));

  test('says how large it will be, is made of the film, and goes round', async ({ page }) => {
    const errors = trackErrors(page);
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    const seconds = await page.evaluate(
      () => (Object.values((window as any).tandem.session.store.get().clips) as any[])[0].duration / 30,
    );
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await card(page, 'GIF').click();
    await expect(format(page)).toHaveText('GIF');
    await expect(size(page)).toHaveText('480×270');
    // It has no sound and asks nothing of an encoder: there is nothing to be chosen for them.
    for (const gone of ['Codec', 'Bitrate', 'Quality', 'Acceleration'])
      await expect(dialog(page).getByText(gone, { exact: true })).toHaveCount(0);
    await expect(told(page)).toContainText('working out the size…');
    await expect(told(page)).toContainText(/≈ [\d.]+ [KM]B/, { timeout: 30_000 });
    const [, much, unit] = /≈ ([\d.]+) (KB|MB)/.exec((await told(page).textContent())!)!;
    const { download, path } = await exported(page);
    expect(download.suggestedFilename()).toBe('Untitled project.gif');
    const bytes = readFileSync(path).length;
    const said = Number(much) * (unit === 'MB' ? 1024 * 1024 : 1024);
    expect(Math.abs(said - bytes) / bytes).toBeLessThan(0.3);
    const { shape, ms, loops } = await played(page, path, []);
    expect(shape).toBe('480x270');
    expect(Math.abs(ms / 1000 - seconds)).toBeLessThan(0.05);
    expect(loops).toBe(Infinity);
    expect(errors).toEqual([]);
  });

  test('is thirty seconds at most, and is shortened, given up and made with the keyboard alone', async ({
    page,
  }) => {
    await newProject(page);
    // Forty seconds: the second colour comes after twenty.
    await twoColours(page, 1200);
    await askFor(page, 'gif', 'Export as a GIF…');
    await expect(card(page, 'GIF')).toBeFocused();
    await expect(card(page, 'GIF')).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog(page)).toContainText('A GIF is 30 seconds long at most, and this is 0:40.0.');
    await expect(exportButton(page)).toBeDisabled();
    await expect(told(page)).toHaveText('0:40.0');
    const first = dialog(page).getByRole('button', { name: 'Only the first 30 seconds' });
    await page.keyboard.press('Tab');
    await expect(first).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(first).toHaveCount(0);
    await expect(dialog(page)).toBeFocused();
    await expect(dialog(page)).toContainText('0:30 of 0:40');
    await expect(told(page)).toContainText('0:30.0');

    // The smallest of the sizes.
    await size(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(size(page)).toHaveText('320×180');

    // Given up in the middle of it, nothing is made, and it can be made again.
    let files = 0;
    page.on('download', () => files++);
    await exportButton(page).press('Enter');
    await expect(dialog(page)).toContainText('Choosing the colours');
    await page.keyboard.press('Tab');
    await expect(dialog(page).getByRole('button', { name: 'Cancel export' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(exportButton(page)).toHaveText('Export');
    expect(files).toBe(0);

    const coming = page.waitForEvent('download');
    await exportButton(page).press('Enter');
    const path = await (await coming).path();
    const { shape, ms, loops, seen } = await played(page, path, [100, 19_800, 20_100, 29_900]);
    expect(shape).toBe('320x180');
    expect(ms).toBe(30_000);
    expect(loops).toBe(Infinity);
    for (const [i, colour] of ['#c02040', '#c02040', '#2060c0', '#2060c0'].entries())
      expect(near(seen[i], colour), `${i}: ${seen[i]}`).toBeLessThan(6);
    // Two pictures that stand still are two pictures.
    expect(readFileSync(path).length).toBeLessThan(6000);
  });

  test('takes its thirty seconds of the film, and leaves the film and the marks as they were', async ({
    page,
  }) => {
    await newProject(page);
    await twoColours(page, 1200);
    const marks = (): Promise<unknown> =>
      page.evaluate(() => (window as any).tandem.session.player.getState().range);
    const told = page.locator('.exp__est');
    const first = dialog(page).getByRole('button', { name: 'Only the first 30 seconds' });

    await askFor(page, 'gif', 'Export as a GIF…');
    await first.click();
    await expect(told).toContainText('0:30.0');
    // The film that is exported after it is the whole one.
    await card(page, 'Match project').click();
    await expect(told).toContainText('0:40.0');
    expect(await marks()).toBe(null);

    // Back on the timeline, the marks are those that were there.
    await page.keyboard.press('Escape');
    await markRange(page, { in: 60, out: 1100 });
    const own = await marks();
    await askFor(page, 'gif', 'Export as a GIF…');
    await first.click();
    await expect(told).toContainText('0:30.0');
    expect(await marks()).not.toEqual(own);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    expect(await marks()).toEqual(own);

    // What somebody has marked since is theirs.
    await askFor(page, 'gif', 'Export as a GIF…');
    await first.click();
    await page.evaluate(() => (window as any).tandem.session.player.setRange({ in: 5, out: 50 }));
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    expect(await marks()).toEqual({ in: 5, out: 50 });
  });
});

test.describe('chapters', () => {
  /** What somebody would find when they paste. */
  const pasted = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText());
  const mark = (page: Page, marks: [seconds: number, name: string][]): Promise<void> =>
    page.evaluate((marks) => {
      const { session } = (window as any).tandem;
      session.store.commit(
        marks.map(([seconds, name], i) => ({
          op: 'setMarker',
          marker: { id: `mark${i}`, frame: seconds * 30, name, color: '#ffb020', note: '' },
        })),
      );
    }, marks);
  /** A minute of a plain colour. */
  const minute = (page: Page): Promise<void> =>
    page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.addSolid('#2060c0');
      const [id] = Object.keys(session.store.get().clips);
      session.store.commit([
        { op: 'updateClip', id, patch: { duration: 1800 } },
        { op: 'settings', patch: { width: 320, height: 180 } },
      ]);
    });

  test.beforeEach(({ context }) => context.grantPermissions(['clipboard-read', 'clipboard-write']));

  test('are copied from the ruler, put right, and say what YouTube has against them', async ({ page }) => {
    await newProject(page);
    await minute(page);
    const ruler = page.locator('.ruler');
    const entry = page.getByRole('menuitem', { name: 'Copy as chapters' });
    await ruler.click({ button: 'right', position: { x: 200, y: 10 } });
    // There is nothing to copy yet, and that says how there will be.
    await expect(entry).toHaveAttribute('aria-disabled', 'true');
    await entry.hover();
    await expect(page.getByRole('tooltip')).toHaveText('There are no markers yet. Press M to add one.');
    await page.keyboard.press('Escape');

    await mark(page, [[24, 'The harbour']]);
    await ruler.click({ button: 'right', position: { x: 200, y: 10 } });
    await entry.click();
    await expect(page.getByText('2 chapters copied. YouTube wants three at least.')).toBeVisible();
    expect(await pasted(page)).toBe('0:00 Start\n0:24 The harbour');

    await mark(page, [
      [24, 'The harbour'],
      [48, 'Marker 2'],
    ]);
    // On the flag of a marker the entry is there as well.
    await page.locator('.marker').first().press('ContextMenu');
    await entry.click();
    await expect(page.getByText('3 chapters copied. Paste them into the description')).toBeVisible();
    expect(await pasted(page)).toBe('0:00 Start\n0:24 The harbour\n0:48 Chapter 3');
  });

  test('of the part that is exported are copied in the dialog and once it is done, by the keyboard', async ({
    page,
  }) => {
    await newProject(page);
    await minute(page);
    await askFor(page, 'timestamps', 'Copy as chapters');
    await expect(page.getByText('There are no markers yet. Press M to add one.')).toBeVisible();
    await page.keyboard.press('Control+e');
    const copy = dialog(page).getByRole('button', { name: 'Copy as chapters' });
    await expect(card(page, 'Match project')).toBeVisible();
    // Nobody is shown a button for what they have not got.
    await expect(copy).toHaveCount(0);
    await page.keyboard.press('Escape');

    await mark(page, [
      [5, 'Before'],
      [22, 'One'],
      [34, 'Two'],
    ]);
    await markRange(page, { in: 300, out: 1800 });
    await askFor(page, 'chapters', 'Copy as chapters');
    await expect(page.getByText('3 chapters of the whole film copied.')).toBeVisible();
    expect(await pasted(page)).toBe('0:00 Before\n0:22 One\n0:34 Two');

    // The file begins ten seconds in, and its chapters count from there. “Before” is the one it begins in.
    await askFor(page, 'sound only', 'Export audio only…');
    await copy.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => pasted(page)).toBe('0:00 Before\n0:12 One\n0:24 Two');
    // A GIF has no description to put them into.
    await card(page, 'GIF').press('Enter');
    await expect(copy).toHaveCount(0);
    await card(page, 'Audio only').press('Enter');
    await expect(copy).toBeVisible();

    await page.evaluate(() => navigator.clipboard.writeText(''));
    await exportButton(page).press('Enter');
    await expect(page.getByText('Export complete')).toBeVisible();
    await copy.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => pasted(page)).toBe('0:00 Before\n0:12 One\n0:24 Two');
  });
});
