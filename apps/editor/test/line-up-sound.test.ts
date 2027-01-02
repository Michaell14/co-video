import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  makeClip,
  makeTrack,
  ProjectStore,
  ReviewStore,
  type Clip,
  type Edit,
  type ID,
  type Lined,
} from '@tandem/core';
import type { Aligned } from '@tandem/engine';
import type { Session } from '../src/session/session';
import { canLineUp, guesses, hearLineUp, lineUpIn, type LineUpHost } from '../src/state/lineUpSound';

/** What a session has is what is asked for. */
const ofSession: (s: Session) => LineUpHost = (s) => s;
void ofSession;

const file = (id: ID, duration: number, hasAudio = true) => ({
  ...ASSET_DEFAULTS,
  id,
  name: id,
  kind: id.endsWith('.wav') ? ('audio' as const) : ('video' as const),
  duration,
  hasVideo: !id.endsWith('.wav'),
  hasAudio,
});
const track = (id: ID, order: number) => ({
  ...makeTrack(id[0] === 'a' ? ('audio' as const) : ('video' as const), order),
  id,
});
const clip = (id: ID, trackId: ID, assetId: ID, start: number, duration: number, init: Partial<Clip> = {}) =>
  makeClip(trackId[0] === 'a' ? 'audio' : 'video', trackId, { id, assetId, start, duration, ...init });

/** A camera, a second one, a recorder that ran all the time, and a shot without sound. */
const FILM: Edit[] = [
  { op: 'settings', patch: { fpsNum: 30, fpsDen: 1 } },
  ...[track('v1', 0), track('v2', 1), track('a1', 0)].map((t): Edit => ({ op: 'addTrack', track: t })),
  ...[file('cam.mp4', 100), file('cam2.mp4', 100), file('mic.wav', 600), file('mute.mp4', 700, false)].map(
    (asset): Edit => ({ op: 'addAsset', asset }),
  ),
  ...[
    clip('one', 'v1', 'cam.mp4', 900, 300),
    clip('two', 'v2', 'cam2.mp4', 900, 300),
    clip('mic', 'a1', 'mic.wav', 0, 3000),
    clip('mute', 'v1', 'mute.mp4', 1200, 60),
  ].map((c): Edit => ({ op: 'addClip', clip: c })),
];
const CLIPS = ['one', 'two', 'mic', 'mute'];

const line = (id: ID, at: number, init: Partial<Lined> & { rate?: number } = {}): Lined => ({
  id,
  runs: [{ from: 0, to: 600, at, rate: init.rate ?? 1 }],
  uneven: init.uneven ?? 0,
  rough: init.rough ?? false,
});
const heard = (groups: Lined[][], unsure: Aligned['unsure'] = []): Aligned => ({ groups, unsure });
const ALL = heard([[line('mic.wav', 0), line('cam.mp4', 20), line('cam2.mp4', 21)]]);

function seat(role: 'editor' | 'viewer' = 'editor'): LineUpHost & { opened: string[] } {
  const opened: string[] = [];
  const s = {
    store: new ProjectStore(),
    review: new ReviewStore(),
    getMeta: () => ({ role }),
    opened,
    thumbs: { library: { open: async (id: string) => (opened.push(id), 'missing') } },
  };
  s.store.commit(FILM);
  return s as unknown as LineUpHost & { opened: string[] };
}
const starts = (s: LineUpHost): Record<ID, number> =>
  Object.fromEntries(Object.values(s.store.get().clips).map((c) => [c.id, c.start]));

describe('lining clips up by their sound', () => {
  it('is offered for clips of two files with sound, to whoever may edit', () => {
    const s = seat();
    expect(canLineUp(s, ['one', 'mic'])).toBeNull();
    expect(canLineUp(s, ['one', 'mute'])).toMatch(/^Select clips of two or more recordings/);
    expect(canLineUp(seat('viewer'), ['one', 'mic'])).toBe('You have view-only access to this project.');
  });

  it('listens to the files that have sound, the longest first', async () => {
    const s = seat();
    const { unsure } = await hearLineUp(s, CLIPS);
    expect(s.opened).toEqual(['mic.wav', 'cam.mp4', 'cam2.mp4']);
    expect(unsure.map(({ why }) => why)).toEqual(['missing', 'missing', 'missing']);
  });

  it('moves them in one step, says so, and one undo brings them back', () => {
    const s = seat();
    const before = starts(s);
    const made = lineUpIn(s, { clips: CLIPS, heard: ALL });
    expect(made).toEqual({
      done: true,
      said: 'Lined up “cam2.mp4” and “mic.wav” with “cam.mp4”.',
      drift: 0,
    });
    expect(starts(s)).toEqual({ ...before, two: 930, mic: 300 });
    expect(new Set(['one', 'two', 'mic'].map((id) => s.store.get().clips[id].linkId)).size).toBe(1);
    s.store.undo();
    expect(starts(s)).toEqual(before);
    expect(s.store.get().clips.one.linkId).toBeNull();
  });

  it('goes by the project as it is by then, not by what it was when the listening began', () => {
    const s = seat();
    s.store.commit([{ op: 'updateClip', id: 'one', patch: { start: 700 } }]);
    s.store.commit([{ op: 'removeClip', id: 'two' }]);
    expect(lineUpIn(s, { clips: CLIPS, heard: ALL }).said).toBe('Lined up “mic.wav” with “cam.mp4”.');
    expect(starts(s)).toMatchObject({ one: 700, mic: 100 });
  });

  it('makes room in front for what began earlier, and everything goes along', () => {
    const s = seat();
    s.store.commit([
      { op: 'updateClip', id: 'one', patch: { start: 60 } },
      { op: 'setMarker', marker: { id: 'here', frame: 100, name: '', color: '#fff', note: '' } },
    ]);
    const { said } = lineUpIn(s, { clips: CLIPS, heard: ALL });
    expect(said).toBe(
      'Lined up “cam2.mp4” and “mic.wav” with “cam.mp4”. Everything begins 18 seconds later to make room.',
    );
    expect(starts(s)).toEqual({ one: 600, two: 630, mic: 0, mute: 1740 });
    expect(s.store.get().markers.here.frame).toBe(640);
    s.store.undo();
    expect(starts(s).one).toBe(60);
    expect(s.store.get().markers.here.frame).toBe(100);
  });

  it('takes the music that begins with the film along when it makes room', () => {
    const s = seat();
    // The first shot and the song begin together, which is when an insert leaves the song where it is.
    s.store.commit([
      { op: 'updateClip', id: 'one', patch: { start: 0 } },
      { op: 'addTrack', track: track('a9', 9) },
      { op: 'addAsset', asset: file('song.wav', 60) },
      { op: 'addClip', clip: clip('song', 'a9', 'song.wav', 0, 900) },
    ]);
    expect(lineUpIn(s, { clips: ['one', 'mic'], heard: ALL }).said).toContain(
      'Everything begins 20 seconds later to make room.',
    );
    expect(starts(s)).toMatchObject({ mic: 0, one: 600, song: 600 });
  });

  it('cuts off what finds no room while something is locked, and says so', () => {
    const s = seat();
    s.store.commit([
      { op: 'updateClip', id: 'one', patch: { start: 60 } },
      { op: 'updateTrack', id: 'v2', patch: { locked: true } },
    ]);
    const { said } = lineUpIn(s, { clips: ['one', 'mic'], heard: ALL });
    expect(said).toBe(
      'Lined up “mic.wav” with “cam.mp4”. 18 seconds from before the start of the timeline had to be cut off. Unlock all tracks to make room for them.',
    );
    expect(s.store.get().clips.mic).toMatchObject({ start: 0, sourceIn: 18, duration: 2460 });
  });

  it('says of every file that has not moved why it has not, and takes a guess when it is told to', () => {
    const s = seat();
    const cam2 = line('cam2.mp4', 50);
    const some = heard(
      [[line('mic.wav', 0), line('cam.mp4', 20)]],
      [
        { id: 'cam2.mp4', why: 'twice', maybe: { ...cam2, beside: 'mic.wav' } },
        { id: 'mute.mp4', why: 'silent', maybe: null },
      ],
    );
    expect(guesses(some)).toEqual(['cam2.mp4']);
    expect(lineUpIn(s, { clips: CLIPS, heard: some }).said).toBe(
      'Lined up “mic.wav” with “cam.mp4”. “cam2.mp4” fits in more than one place, so it has not moved. There is no sound in “mute.mp4” to line it up by.',
    );
    expect(starts(s).two).toBe(900);
    expect(lineUpIn(s, { clips: CLIPS, heard: some, accept: ['cam2.mp4'] }).done).toBe(true);
    expect(starts(s).two).toBe(1800);
    // Two files that nothing is sure of but the guess itself.
    const t = seat();
    const only = heard(
      [],
      [{ id: 'cam2.mp4', why: 'partly', maybe: { ...line('cam2.mp4', 5), beside: 'cam.mp4' } }],
    );
    expect(lineUpIn(t, { clips: ['one', 'two'], heard: only })).toEqual({
      done: false,
      said: 'Only a part of “cam2.mp4” is heard in the others, so it has not moved.',
      drift: 0,
    });
    lineUpIn(t, { clips: ['one', 'two'], heard: only, accept: ['cam2.mp4'] });
    expect(starts(t)).toMatchObject({ one: 900, two: 1050 });
  });

  it('names files that have nothing in common in one sentence', () => {
    const strange = (...ids: ID[]) => ids.map((id) => ({ id, why: 'strange' as const, maybe: null }));
    const said = (what: Aligned): string => lineUpIn(seat(), { clips: CLIPS, heard: what }).said;
    expect(said(heard([], strange('cam.mp4', 'mic.wav')))).toBe(
      '“cam.mp4” and “mic.wav” have not heard the same thing, so nothing has moved.',
    );
    expect(said(heard([[line('mic.wav', 0), line('cam.mp4', 20)]], strange('cam2.mp4')))).toBe(
      'Lined up “mic.wav” with “cam.mp4”. What is heard in “cam2.mp4” is not heard in the others.',
    );
  });

  it('does not say what is heard in others that nobody could listen to', () => {
    const [cam, mic] = [
      { id: 'cam.mp4', why: 'unreadable' as const, maybe: null },
      { id: 'mic.wav', why: 'strange' as const, maybe: null },
    ];
    const s = seat();
    expect(lineUpIn(s, { clips: CLIPS, heard: heard([], [cam, mic]) })).toMatchObject({
      done: false,
      said: '“cam.mp4” cannot be read, so it has not moved. There is nothing else to line “mic.wav” up with.',
    });
    // One that is still to come is worth another try.
    expect(lineUpIn(s, { clips: CLIPS, heard: heard([], [{ ...cam, why: 'missing' }, mic]) }).said).toBe(
      '“cam.mp4” is not here. It has not moved. Try again when the file is here. ' +
        'There is nothing else to line “mic.wav” up with.',
    );
  });

  it('takes one guess that goes by another, whichever of them it is told first', () => {
    // The first second of cam2 is second 5 of cam, and the first of cam is second 20 of the recorder.
    const cam: Aligned['unsure'][number] = {
      id: 'cam.mp4',
      why: 'partly',
      maybe: { ...line('cam.mp4', 20), beside: 'mic.wav' },
    };
    const cam2: Aligned['unsure'][number] = {
      id: 'cam2.mp4',
      why: 'twice',
      maybe: { ...line('cam2.mp4', 5), beside: 'cam.mp4' },
    };
    for (const unsure of [
      [cam, cam2],
      [cam2, cam],
    ]) {
      const s = seat();
      const accept = ['cam.mp4', 'cam2.mp4'];
      const { said } = lineUpIn(s, { clips: CLIPS, heard: heard([], unsure), accept });
      expect(said).toBe('Lined up “cam2.mp4” and “mic.wav” with “cam.mp4”.');
      expect(starts(s)).toMatchObject({ one: 900, two: 1050, mic: 300 });
    }
  });

  it('says how far clocks run apart, and that they do not any more once the speed goes along', () => {
    const slow = heard([[line('mic.wav', 0), line('cam.mp4', 20, { rate: 1 - 400e-6 })]]);
    const s = seat();
    s.store.commit([{ op: 'updateClip', id: 'one', patch: { duration: 3000, start: 1500 } }]);
    const made = lineUpIn(s, { clips: ['one', 'mic'], heard: slow });
    expect(made.drift).toBeCloseTo(0.016, 3);
    expect(made.said).toBe(
      'Lined up “mic.wav” with “cam.mp4”. “mic.wav” is up to 16 ms off at its ends, because the devices do not run equally fast.',
    );
    const again = lineUpIn(s, { clips: ['one', 'mic'], heard: slow, speeds: true });
    expect(again).toMatchObject({ done: true, drift: 0 });
    expect(s.store.get().clips.mic.speed).toBeCloseTo(1 - 400e-6, 9);
    expect(lineUpIn(s, { clips: ['one', 'mic'], heard: slow, speeds: true })).toMatchObject({
      done: false,
      said: '“mic.wav” was in place already.',
    });
  });

  it('says what is not right all the same: a gap, a part that is missing, a rough place', () => {
    const s = seat();
    const mic: Lined = {
      ...line('mic.wav', 0, { uneven: 0.06 }),
      runs: [
        { from: 0, to: 40, at: 0, rate: 1 },
        { from: 42, to: 600, at: 6.5, rate: 1 },
      ],
    };
    const { said } = lineUpIn(s, {
      clips: ['one', 'two', 'mic'],
      heard: heard([[mic, line('cam.mp4', 70), line('cam2.mp4', 71, { rough: true })]]),
    });
    expect(said).toContain('“mic.wav” is up to 60 ms off in places. Its recording has small gaps.');
    expect(said).toContain('“cam2.mp4” is lined up roughly, to about a frame.');
    expect(said).toMatch(
      /From \d:\d\d to \d:\d\d “mic.wav” is 6.5 seconds off, because a part of the recording is missing there\. Cut it there and line up both halves\./,
    );
  });

  it('does nothing for somebody who may only look', () => {
    const s = seat('viewer');
    expect(lineUpIn(s, { clips: CLIPS, heard: ALL })).toEqual({
      done: false,
      said: 'You have view-only access to this project.',
      drift: 0,
    });
  });
});
