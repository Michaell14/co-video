/** The command that lines clips up by their sound: what its notice offers, and what it does when it ends early. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ASSET_DEFAULTS,
  makeClip,
  makeTrack,
  ProjectStore,
  ReviewStore,
  type Edit,
  type ID,
  type Lined,
} from '@tandem/core';
import type { Aligned } from '@tandem/engine';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { cmd } from '../src/state/commands';
import { mayLineUp, whyNoLineUp } from '../src/state/hearCommands';
import { hearLineUp, type HearLineUpOptions } from '../src/state/lineUpSound';
import { useUI } from '../src/state/ui';
import { workNow } from '../src/state/working';
import { toast, type ToastAction } from '../src/ui/core';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));
vi.mock('../src/state/lineUpSound', async (original) => ({
  ...(await original<typeof import('../src/state/lineUpSound')>()),
  hearLineUp: vi.fn(),
}));

const FILM: Edit[] = [
  { op: 'settings', patch: { fpsNum: 30, fpsDen: 1 } },
  ...(['video', 'audio', 'audio'] as const).map((kind, i): Edit => ({
    op: 'addTrack',
    track: { ...makeTrack(kind, i), id: `t${i}` },
  })),
  ...['cam', 'mic', 'phone'].map((id): Edit => ({
    op: 'addAsset',
    asset: {
      ...ASSET_DEFAULTS,
      id,
      name: id,
      kind: id === 'cam' ? 'video' : 'audio',
      duration: 600,
      hasAudio: true,
    },
  })),
  ...['cam', 'mic', 'phone'].map((id, i): Edit => ({
    op: 'addClip',
    clip: makeClip(i ? 'audio' : 'video', `t${i}`, { id, assetId: id, start: 900, duration: 3000 }),
  })),
];

const line = (id: ID, at: number, rate = 1): Lined => ({
  id,
  runs: [{ from: 0, to: 600, at, rate }],
  uneven: 0,
  rough: false,
});
/** The recorder began two seconds before the camera; its clock is right, or a little fast. */
const heard = (rate = 1, unsure: Aligned['unsure'] = []): Aligned => ({
  groups: [[line('cam', 2), line('mic', 0, rate)]],
  unsure,
});
/** The phone is most likely seven seconds behind the recorder. */
const GUESS: Aligned['unsure'] = [
  { id: 'phone', why: 'twice', maybe: { ...line('phone', 7), beside: 'mic' } },
];

let s: Session;
beforeEach(() => {
  s = {
    store: new ProjectStore(),
    review: new ReviewStore(),
    closing: new AbortController(),
    getMeta: () => ({ role: 'editor' }),
    canEdit: true,
    thumbs: { library: {} },
  } as unknown as Session;
  s.store.commit(FILM);
  setCurrentSession(s);
  useUI.getState().select(['cam', 'mic', 'phone']);
  vi.mocked(toast).mockReset();
  vi.mocked(hearLineUp).mockReset();
});
afterEach(() => {
  expect(workNow()).toBeNull();
  setCurrentSession(null);
});

const start = (id: ID): number => s.store.get().clips[id].start;
/** The last notice: what it says, and its button. */
const notice = (): { said: string; action?: ToastAction } => {
  const [said, , action] = vi.mocked(toast).mock.lastCall!;
  return { said: said as string, action };
};
const answers = (what: Aligned): void => void vi.mocked(hearLineUp).mockResolvedValue(what);

it('moves the clips in one step and offers Undo where all is well', async () => {
  answers(heard());
  await cmd.lineUp();
  expect(start('mic')).toBe(840);
  expect(notice().said).toBe('Lined up “mic” with “cam”.');
  expect(notice().action?.label).toBe('Undo');
  notice().action!.run();
  expect(start('mic')).toBe(900);
});

it('offers to match the speeds first, and then the likeliest places', async () => {
  answers(heard(1 - 400e-6, GUESS));
  await cmd.lineUp();
  expect(start('phone')).toBe(900);
  expect(notice().said).toContain('because the devices do not run equally fast');
  expect(notice().action?.label).toBe('Match their speed');
  notice().action!.run();
  expect(s.store.get().clips.mic.speed).toBeCloseTo(1 / (1 - 400e-6), 9);
  // What is still not sure is offered now, and what was put right stays so.
  expect(notice().action?.label).toBe('Put it at the likeliest place');
  notice().action!.run();
  expect(start('phone')).not.toBe(900);
  expect(s.store.get().clips.mic.speed).toBeCloseTo(1 / (1 - 400e-6), 9);
  expect(notice().action?.label).toBe('Undo');
});

it('offers the likeliest place also where nothing could be moved', async () => {
  answers({ groups: [], unsure: GUESS });
  await cmd.lineUp(['mic', 'phone']);
  expect(start('phone')).toBe(900);
  expect(notice().said).toBe('“phone” fits in more than one place, so it has not moved.');
  notice().action!.run();
  expect(notice().said).toMatch(/^Lined up/);
  // One notice after the other, and never two beside each other that say something else.
  expect(vi.mocked(toast).mock.calls.map((call) => call[4])).toEqual(['line-up', 'line-up']);
});

it('tells what it is doing, moves nothing when it is given up, and says when it could not', async () => {
  let options!: HearLineUpOptions;
  vi.mocked(hearLineUp).mockImplementation((_, __, given) => {
    options = given!;
    return new Promise((_, no) =>
      given!.signal!.addEventListener('abort', () => no(given!.signal!.reason), { once: true }),
    );
  });
  const going = cmd.lineUp();
  expect(workNow()).toMatchObject({ name: 'Listening…', part: null });
  options.onProgress!(0.25, 'listening');
  expect(workNow()).toMatchObject({ name: 'Listening…', part: 0.25 });
  options.onProgress!(0.8, 'comparing');
  expect(workNow()).toMatchObject({ name: 'Comparing…', part: 0.8 });
  // Meanwhile the entry of the menu is off, and says why.
  expect(whyNoLineUp(s, ['cam', 'mic'])).toBe('“Comparing” has to end first.');
  workNow()!.stop();
  await going;
  expect(toast).not.toHaveBeenCalled();
  expect([start('mic'), start('phone')]).toEqual([900, 900]);

  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(hearLineUp).mockRejectedValue(new Error('the worker is gone'));
  await cmd.lineUp();
  expect(notice().said).toBe('The clips could not be listened to. Nothing has moved.');
});

it('says nothing in another project than the one it was begun in', async () => {
  let done!: (what: Aligned) => void;
  vi.mocked(hearLineUp).mockReturnValue(new Promise((yes) => (done = yes)));
  const going = cmd.lineUp();
  setCurrentSession(null);
  done(heard());
  await going;
  expect(toast).not.toHaveBeenCalled();
  expect(start('mic')).toBe(900);
});

it('is offered for things that are not one already, and says what it wants', async () => {
  const p = s.store.get();
  expect(mayLineUp(p, ['cam'])).toBe(false);
  expect(mayLineUp(p, ['cam', 'mic'])).toBe(true);
  s.store.commit(['cam', 'mic'].map((id) => ({ op: 'updateClip', id, patch: { linkId: 'one' } })));
  expect(mayLineUp(s.store.get(), ['cam', 'mic'])).toBe(false);
  expect(mayLineUp(s.store.get(), ['cam', 'mic', 'phone'])).toBe(true);
  await cmd.lineUp(['phone']);
  expect(notice().said).toBe(
    'Select clips of two or more recordings of the same thing, for example a camera and a recorder.',
  );
  expect(hearLineUp).not.toHaveBeenCalled();
});
