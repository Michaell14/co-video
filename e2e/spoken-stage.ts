/** A film in which somebody talks, made here: for the tests of what listens to what is said. */
import { expect, type Page } from '@playwright/test';
import { add, hum, noise, talk } from '../packages/engine/test/recording';
import { inPage, localProject } from './compound-stage';
import { importFixtures, noReloads } from './helpers';
import { beat, importSounds, layOut, wav } from './sound-stage';

/** Speech needs no more than this. */
export const RATE = 16000;

/** Somebody who talks for `seconds` beside a fan, with the hum of the mains, as a file. */
export function interviewFile(seconds = 40, seed = 7): Buffer {
  const { sound } = talk(seconds, seed, RATE);
  return wav(add(sound, hum(sound.length, RATE, 50, 0.02), noise(sound.length, 3, 0.01)), RATE);
}

/** Somebody who talks in a quiet room, and the sentences: from the first sound of each to the last, in seconds. */
export function quietFile(seconds = 40, seed = 7): { file: Buffer; spans: [number, number][] } {
  const { sound, spans } = talk(seconds, seed, RATE);
  return { file: wav(add(sound, noise(sound.length, 3, 0.0004)), RATE), spans };
}

/** Frames of a shot of the interview. */
export const SHOT = 290;

/**
 * An interview in three shots `v1` to `v3` with their sound `s1` to `s3` on A1, one take cut in three,
 * over the song `m` on A2. Give `file` for another recording than the noisy one.
 */
export async function interview(page: Page, file = interviewFile()): Promise<void> {
  await localProject(page);
  await importFixtures(page, ['testsrc-long.mp4']);
  await layInterview(page, file);
}

/** The same on a phone, which first says what it is good for. */
export async function onPhone(page: Page, file = interviewFile()): Promise<void> {
  await noReloads(page);
  await page.route('**/api/health', (route) => route.abort());
  await page.goto('/');
  await page.getByRole('button', { name: 'Look around anyway' }).tap();
  await page.locator('.starter').first().tap();
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
  await importFixtures(page, ['testsrc-long.mp4']);
  await layInterview(page, file);
}

/** The same in a project that is open, with the picture in it. */
export async function layInterview(page: Page, file = interviewFile()): Promise<void> {
  const { 'Interview.wav': voice, 'Song.wav': song } = await importSounds(page, {
    'Interview.wav': file,
    'Song.wav': beat(30),
  });
  const film: string = await inPage(
    page,
    (t) =>
      (Object.values(t.session.store.get().assets) as any[]).find((a) => a.name === 'testsrc-long.mp4').id,
  );
  const shots = [0, 1, 2].map((i) => ({
    start: i * SHOT,
    duration: SHOT,
    linkId: `shot${i + 1}`,
  }));
  await layOut(
    page,
    [
      {
        id: 'a1',
        track: { name: 'Voice' },
        clips: shots.map((shot, i) => ({
          ...shot,
          id: `s${i + 1}`,
          assetId: voice,
          name: 'Interview.wav',
          sourceIn: shot.start / 30,
        })),
      },
      {
        id: 'a2',
        track: { name: 'Music' },
        clips: [{ id: 'm', assetId: song, name: 'Song.wav', start: 0, duration: 3 * SHOT, volume: -12 }],
      },
    ],
    shots.map((shot, i) => ({ ...shot, id: `v${i + 1}`, assetId: film, name: 'testsrc-long.mp4' })),
  );
  await inPage(page, (t) => t.cmd.zoomFit());
}

/** Bring the keyboard from the heads of the tracks to the first clip, as Tab does. */
export async function intoClips(page: Page): Promise<void> {
  await page.locator('.th .icon-btn').last().focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('.clip:focus')).toHaveCount(1);
}
