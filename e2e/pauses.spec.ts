/**
 * Removing the pauses from what somebody says, with files a browser really decodes, and for two people
 * at once: what the screens for it call (`state/pauses.ts`).
 */
import { expect, test, type Page } from '@playwright/test';
import { inPage, problems } from './compound-stage';
import { joins, owner } from './people';
import { beat, importSounds, layOut, talk } from './sound-stage';

/** The clips on a track, as the frames from the first to the last of each. */
const laid = (page: Page, trackId: string): Promise<string> =>
  inPage(
    page,
    (t, id) =>
      (Object.values(t.session.store.get().clips) as any[])
        .filter((c) => c.trackId === id)
        .sort((a, b) => a.start - b.start)
        .map((c) => `${c.start}-${c.start + c.duration}`)
        .join(' '),
    trackId,
  );

test('the pauses of a take are heard and taken out for everybody, and one Undo brings them back', async ({
  browser,
}) => {
  const ada = await owner(browser);
  // Somebody who speaks from 2 to 4, from 7 to 8 and from 11 to 13 seconds, and drums under all of it.
  const files = await importSounds(ada.page, { 'Take.wav': talk(16), 'Song.wav': beat(16) });
  await layOut(ada.page, [
    { id: 'a1', clips: [{ id: 'take', assetId: files['Take.wav'], start: 0, duration: 480 }] },
    { id: 'a2', clips: [{ id: 'song', assetId: files['Song.wav'], start: 0, duration: 480 }] },
  ]);
  const ben = await joins(browser, ada.page, 'Ben');
  await expect.poll(() => laid(ben.page, 'a2')).toBe('0-480');

  const heard = await inPage(ada.page, async (t) => {
    const { hearPauses, pausesIn } = await import('/src/state/pauses.ts' as string);
    const { session } = t;
    const place = { clips: ['take'] };
    const first = pausesIn(session, place);
    const parts: number[] = [];
    const stop = new AbortController();
    const left = hearPauses(session, place, { signal: stop.signal }).catch((err: Error) => err.message);
    stop.abort(new Error('enough'));
    const gaveUp = await left;
    await hearPauses(session, place, { onProgress: (part: number) => parts.push(part) });
    return { first, gaveUp, parts, plan: pausesIn(session, place) };
  });
  expect(heard.first).toBeNull();
  expect(heard.gaveUp).toBe('enough');
  for (const part of heard.parts) expect(part >= 0 && part <= 1).toBe(true);
  const { pauses, refused } = heard.plan;
  expect(refused).toBeNull();
  // Half a tenth of a second beside where the words are.
  const wanted = [
    [0, 55.5],
    [124.5, 205.5],
    [244.5, 325.5],
    [394.5, 480],
  ];
  expect(pauses).toHaveLength(4);
  pauses.forEach((pause: { from: number; to: number }, i: number) => {
    expect(Math.abs(pause.from - wanted[i][0]), JSON.stringify(pauses)).toBeLessThan(2.5);
    expect(Math.abs(pause.to - wanted[i][1]), JSON.stringify(pauses)).toBeLessThan(2.5);
  });

  // Ben listens to it meanwhile, and goes on listening.
  await inPage(ben.page, (t) => t.session.player.play());
  const done = await inPage(
    ada.page,
    async (t, keep) => {
      const { removePausesIn } = await import('/src/state/pauses.ts' as string);
      const { done, said } = removePausesIn(t.session, { clips: ['take'], keep: new Set(keep) });
      return { done, said, playing: t.session.player.getState().playing };
    },
    [pauses[1].id],
  );
  expect(done.done).toBe(true);
  expect(done.said).toMatch(/^Removed 3 pauses, 7\.\d seconds shorter\.$/);
  expect(done.playing).toBe(false);
  const after = await laid(ada.page, 'a1');
  expect(after.split(' ')).toHaveLength(2);
  const end = after.split('-').at(-1);
  expect(await laid(ada.page, 'a2')).toBe(`0-${end}`);
  await expect.poll(() => laid(ben.page, 'a1')).toBe(after);
  expect(await laid(ben.page, 'a2')).toBe(`0-${end}`);
  expect(await inPage(ben.page, (t) => t.session.player.getState().playing)).toBe(true);
  await inPage(ben.page, (t) => t.session.player.pause());

  await inPage(ada.page, (t) => t.cmd.undo());
  for (const { page } of [ada, ben]) {
    await expect.poll(() => laid(page, 'a1')).toBe('0-480');
    expect(await laid(page, 'a2')).toBe('0-480');
  }
  for (const one of [ada, ben]) {
    expect(problems(one.errors)).toEqual([]);
    await one.leave();
  }
});
