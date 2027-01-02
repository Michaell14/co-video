/**
 * Captions from a text that somebody has, laid under a voice in a file a browser really decodes, and for
 * two people at once: what the screens for it call (`state/textCaptions.ts`).
 */
import { expect, test, type Page } from '@playwright/test';
import { add, noise, voice } from '../packages/core/test/signals';
import { inPage, problems } from './compound-stage';
import { joins, owner } from './people';
import { importSounds, layOut, wav } from './sound-stage';

/** What is said, and the seconds each sentence takes: somebody who speaks a little unevenly. */
const SAID: [string, number, number][] = [
  ['Hello and welcome to my kitchen.', 1, 3],
  ['Today we bake a very simple bread.', 3.4, 5.5],
  ['You need flour, water and salt.', 6, 7.7],
  ['Nothing else belongs in it.', 8.1, 9.9],
  ['Put it all in a bowl and stir.', 10.6, 12.2],
  ['Then wait for about an hour.', 12.6, 14.3],
];

const RATE = 16000;
/** Somebody who says that, over the noise of a street that is not far below. */
const street = (): Buffer =>
  wav(
    add(
      voice(
        16,
        SAID.map(([, from, to]) => [from, to] as const),
        RATE,
      ),
      noise(16 * RATE, 5, 0.05),
    ),
    RATE,
  );

const captions = (page: Page): Promise<{ text: string; start: number }[]> =>
  inPage(page, (t) =>
    (Object.values(t.session.store.get().clips) as any[])
      .filter((c) => c.type === 'text')
      .sort((a, b) => a.start - b.start)
      .map((c) => ({ text: c.text.content.replace('\n', ' '), start: c.start })),
  );

test('a text becomes captions under the voice that says it, for everybody, and one Undo takes them away', async ({
  browser,
}) => {
  const ada = await owner(browser);
  const files = await importSounds(ada.page, { 'Voice.wav': street() });
  await layOut(ada.page, [
    { id: 'a1', clips: [{ id: 'said', assetId: files['Voice.wav'], start: 60, duration: 480 }] },
  ]);
  const ben = await joins(browser, ada.page, 'Ben');

  const made = await inPage(
    ada.page,
    async (t, text) => {
      const { captionsFromText, hearCaptions } = await import('/src/state/textCaptions.ts' as string);
      const { session } = t;
      const voice = { tracks: ['a1'] };
      /** All of its steps. */
      const made = () => {
        const steps = captionsFromText(session, { text, ...voice });
        for (;;) {
          const step = steps.next();
          if (step.done) return step.value;
        }
      };
      const before = made();
      await hearCaptions(session, voice);
      return { before, after: made() };
    },
    SAID.map(([sentence]) => sentence).join(' '),
  );
  expect(made.before).toMatchObject({ done: false, said: 'The sound is still being listened to.' });
  expect(made.after.said).toBe('Added 3 captions, lined up roughly with the voice.');

  await expect.poll(async () => (await captions(ben.page)).length).toBe(3);
  for (const { page } of [ada, ben]) {
    const laid = await captions(page);
    // Two short sentences that follow each other closely are read together, one in each row.
    expect(laid.map((c) => c.text)).toEqual([0, 2, 4].map((i) => `${SAID[i][0]} ${SAID[i + 1][0]}`));
    laid.forEach((c, i) =>
      expect(Math.abs(c.start - (60 + 30 * SAID[2 * i][1])), JSON.stringify(laid)).toBeLessThan(5),
    );
  }

  await inPage(ada.page, (t) => t.cmd.undo());
  for (const { page } of [ada, ben]) await expect.poll(() => captions(page)).toEqual([]);
  for (const one of [ada, ben]) {
    expect(problems(one.errors)).toEqual([]);
    await one.leave();
  }
});
