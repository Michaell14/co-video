/** Projects with sounds made here, for the tests of the mixer, the crossfades and the ducking. */
import type { Page } from '@playwright/test';
import {
  makeClip,
  makeTrack,
  tracksOf,
  type ClipType,
  type Edit,
  type Project,
} from '../packages/core/src/index';
import { drums, scaled, voice } from '../packages/core/test/signals';

/** Speech needs no more than this; the drums have pitches of up to 12 kHz in them. */
const RATE = 16000;
const DRUM_RATE = 48000;

/** A sound as a WAV file, 16 bit, one channel. */
export function wav(x: Float32Array, rate = RATE): Buffer {
  const out = Buffer.alloc(44 + x.length * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + x.length * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++)
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x[i])) * 32767), 44 + i * 2);
  return out;
}

/** Somebody who speaks from 2 to 4 s, from 7 to 8 s and from 11 to 13 s. */
export const talk = (seconds = 16, level = 0.3): Buffer =>
  wav(
    voice(
      seconds,
      [
        [2, 4],
        [7, 8],
        [11, 13],
      ],
      RATE,
      level,
    ),
  );

/** Drums twice a second: loud, and nothing that anybody says. */
export const beat = (seconds = 16, level = 0.5, seed = 5): Buffer =>
  wav(scaled(drums(seconds * DRUM_RATE, seed, DRUM_RATE), level), DRUM_RATE);

/** Bring files made here into the project, and wait until they are in it. Returns their ids by name. */
export async function importSounds(
  page: Page,
  files: Record<string, Buffer>,
): Promise<Record<string, string>> {
  const names = Object.keys(files);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.evaluate(() => void (window as any).tandem.cmd.importMedia()),
  ]);
  await chooser.setFiles(names.map((name) => ({ name, mimeType: 'audio/wav', buffer: files[name] })));
  const ids = () =>
    page.evaluate(
      (names) =>
        Object.fromEntries(
          (Object.values((window as any).tandem.session.store.get().assets) as any[])
            .filter((a) => names.includes(a.name))
            .map((a) => [a.name, a.id]),
        ),
      names,
    );
  await page.waitForFunction((names) => {
    const all = Object.values((window as any).tandem.session.store.get().assets) as any[];
    return names.every((name) => all.some((a) => a.name === name && a.duration > 0));
  }, names);
  return ids();
}

/** What a track is given when the test lays it out: its clips, as props of `makeClip`, and what else it has. */
export interface Row {
  id: string;
  track?: Record<string, unknown>;
  clips: ({ id: string; start: number; duration: number } & Record<string, unknown>)[];
}

/**
 * Lay the timeline out: the sound tracks `rows` in place of those there are, and the picture clips
 * `pictures` on the lowest picture track. The ids of tracks and clips are those the test gives.
 */
export async function layOut(page: Page, rows: Row[], pictures: Row['clips'] = []): Promise<void> {
  const p: Project = await page.evaluate(() => (window as any).tandem.session.store.get());
  const { video, audio } = tracksOf(p);
  const clip = (type: ClipType, trackId: string, props: Row['clips'][number]): Edit => ({
    op: 'addClip',
    clip: makeClip((props.type as ClipType) ?? type, trackId, props),
  });
  const edits: Edit[] = [
    ...Object.keys(p.clips).map((id): Edit => ({ op: 'removeClip', id })),
    ...audio.map((t): Edit => ({ op: 'removeTrack', id: t.id })),
    ...rows.map(({ id, track }, i): Edit => ({
      op: 'addTrack',
      track: { ...makeTrack('audio', i), ...track, id },
    })),
    ...rows.flatMap(({ id, clips }) => clips.map((c) => clip('audio', id, c))),
    ...pictures.map((c) => clip('video', video[0].id, c)),
  ];
  await page.evaluate((edits) => {
    const { session, ui } = (window as any).tandem;
    session.store.commit(edits);
    ui.getState().clearSelection();
  }, edits);
}
