import { expect, test, type Download, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { ffprobe, hasFfprobe, importFixtures, newProject, noReloads, trackErrors } from './helpers';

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
});
