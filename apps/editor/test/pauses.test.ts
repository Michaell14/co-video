import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  applyEdits,
  ASSET_DEFAULTS,
  clipEnd,
  clipsOnTrack,
  makeClip,
  makeTrack,
  ProjectStore,
  ReviewStore,
  type Clip,
  type Edit,
  type ID,
  type MarkedRange,
  type Project,
  type Spans,
  type Track,
} from '@tandem/core';
import type { Unheard } from '@tandem/engine';
import type { Session } from '../src/session/session';
import { hearPauses, lasting, pausesIn, removePausesIn, type PauseHost } from '../src/state/pauses';
import { useUI } from '../src/state/ui';

/** What a session has is what is asked for. */
const ofSession: (s: Session) => PauseHost = (s) => s;
void ofSession;

/** Somebody who talks in the seconds 0 to 2, 4 to 6 and 9 to 12 of a file: pauses at 60 to 120 and 180 to 270. */
const TALK: Spans = [
  [0, 2],
  [4, 6],
  [9, 12],
];
/** With room for four and a half frames beside each word. */
const HOLES = [
  [65, 115],
  [185, 265],
];

const file = (id: ID) => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.mp4`,
  kind: 'video' as const,
  duration: 60,
  hasVideo: true,
  hasAudio: true,
});

/** Tracks and clips whose ids say what they are. */
const track = (id: ID, order: number, init: Partial<Track> = {}): Track => ({
  ...makeTrack(id[0] === 'a' ? 'audio' : 'video', order),
  id,
  ...init,
});
const clip = (id: ID, trackId: ID, start: number, end: number, init: Partial<Clip> = {}): Clip =>
  makeClip(trackId[0] === 'a' ? 'audio' : 'video', trackId, {
    id,
    assetId: 'talk',
    start,
    duration: end - start,
    ...init,
  });
const words = (id: ID, start: number, end: number, trackId = 'words'): Clip =>
  makeClip('text', trackId, { id, start, duration: end - start });

/** Pictures without words on `v1`, the voice on `a1`, music on `a2`, titles on `v2` and captions on top. */
const FILM: Edit[] = [
  ...[
    track('v1', 0),
    track('v2', 1),
    track('words', 2, { name: 'Captions' }),
    track('a1', 0, { speech: true }),
    track('a2', 1),
  ].map((t): Edit => ({ op: 'addTrack', track: t })),
  ...['talk', 'shots', 'song'].map((id): Edit => ({ op: 'addAsset', asset: file(id) })),
  ...[
    clip('shot1', 'v1', 0, 200, { assetId: 'shots' }),
    clip('shot2', 'v1', 200, 360, { assetId: 'shots', sourceIn: 20 }),
    clip('voice', 'a1', 0, 360),
    clip('music', 'a2', 0, 360, { assetId: 'song' }),
    // One for each time something is said, and one in the middle of the second pause.
    words('c1', 0, 58),
    words('c2', 120, 178),
    words('c3', 200, 250),
    words('c4', 270, 350),
  ].map((c): Edit => ({ op: 'addClip', clip: c })),
];

interface Seat extends PauseHost {
  range: MarkedRange | null;
}

/** Nobody says anything in the pictures. */
function seat(
  heard: Record<ID, Spans | null> = { talk: TALK, shots: [] },
  role: 'editor' | 'viewer' = 'editor',
): Seat {
  const own: Seat = {
    store: new ProjectStore(),
    review: new ReviewStore(),
    range: null,
    player: { getState: () => ({ range: own.range }), setRange: (range) => (own.range = range) },
    getMeta: () => ({ role }),
    speech: {
      talk: (id) => heard[id] ?? null,
      ready: async () => {},
      progress: () => 1,
      subscribe: () => () => {},
    },
  };
  return own;
}

function connect(a: Y.Doc, b: Y.Doc): void {
  a.on('update', (u: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(b, u, 'remote'));
  b.on('update', (u: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(a, u, 'remote'));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a), 'remote');
}

const laid = (p: Project, id: ID): string =>
  clipsOnTrack(p, id)
    .map((c) => `${c.start}-${clipEnd(c)}`)
    .join(' ');

afterEach(() => useUI.setState({ markersFollow: true }));

describe('removing the pauses of a film', () => {
  it('takes everything along in one step, and gives it all back with one', () => {
    const s = seat();
    s.store.commit(FILM);
    const marks: [ID, number][] = [
      ['during', 30],
      // In the first pause: it goes to the cut, and not behind it.
      ['pause', 90],
      ['later', 300],
    ];
    for (const [id, frame] of marks)
      s.store.commit([{ op: 'setMarker', marker: { id, frame, name: id, note: '', color: '#ffffff' } }]);
    s.store.commit([
      {
        op: 'updateTrack',
        id: 'a2',
        patch: {
          volumeKeys: [
            { t: 0, v: 0, e: 'linear' },
            { t: 9, v: -20, e: 'linear' },
            { t: 11, v: 0, e: 'linear' },
          ],
        },
      },
    ]);
    s.store.undoManager.clear();
    const note = s.review.add({
      frame: 280,
      text: 'louder',
      authorId: 'u',
      authorName: 'Ben',
      authorColor: '#51cf66',
      x: null,
      y: null,
    });
    s.range = { in: 100, out: 280 };
    const before = s.store.get();
    expect(pausesIn(s, { clips: ['voice'] })!.pauses.map(({ from, to }) => [from, to])).toEqual(HOLES);

    const got = removePausesIn(s, { clips: ['voice'] });
    const p = s.store.get();
    expect(got.said).toBe('Removed 2 pauses, 4.3 seconds shorter. 1 caption went with what was cut out.');
    expect(got.done).toBe(true);
    expect([10, 90, 115, 300].map(got.went)).toEqual([10, 65, 65, 170]);
    expect(laid(p, 'a1')).toBe('0-65 65-135 135-230');
    expect(laid(p, 'a2')).toBe('0-230');
    // The pictures are whole. The captions go with the words all the same, and not with the pictures.
    expect(laid(p, 'v1')).toBe('0-135 135-230');
    expect(laid(p, 'words')).toBe('0-58 70-128 140-220');
    expect(marks.map(([id]) => p.markers[id].frame)).toEqual([30, 65, 170]);
    expect(s.review.get().find((c) => c.id === note)!.frame).toBe(150);
    expect(s.range).toEqual({ in: 65, out: 150 });
    // The music is as loud at each word as it was.
    const keys = p.tracks.a2.volumeKeys!;
    expect(keys.at(-1)).toMatchObject({ t: 200 / 30, v: 0 });
    expect(keys.some((k) => Math.abs(k.t - 140 / 30) < 1e-6 && k.v === -20)).toBe(true);

    expect(s.store.undoManager.undoStack).toHaveLength(1);
    s.store.undo();
    expect(s.store.get()).toEqual(before);
    expect(s.review.get().find((c) => c.id === note)!.frame).toBe(280);
    expect(s.range).toEqual({ in: 100, out: 280 });
  });

  it('keeps the caption over the last words of a take, which ends with it', () => {
    const s = seat();
    s.store.commit([
      ...FILM,
      { op: 'updateClip', id: 'c4', patch: { duration: 90 } },
      { op: 'addClip', clip: clip('later', 'a1', 360, 480) },
      { op: 'addClip', clip: words('c5', 360, 418) },
    ]);
    expect(removePausesIn(s, { clips: ['voice'] }).done).toBe(true);
    expect(laid(s.store.get(), 'words')).toBe('0-58 70-128 140-230 230-288');
  });

  it('keeps the caption of a word that is said in no time, and none that lay in a pause', () => {
    // Somebody says yes in a third of a second, and there is silence before it and after it.
    const s = seat({
      talk: [
        [0, 2],
        [4, 4.3],
        [9, 12],
      ],
      shots: [],
    });
    s.store.commit([
      ...FILM,
      { op: 'updateClip', id: 'c2', patch: { duration: 40 } },
      { op: 'updateClip', id: 'c3', patch: { start: 170, duration: 98 } },
    ]);
    const { said } = removePausesIn(s, { clips: ['voice'] });
    expect(said).toBe('Removed 2 pauses, 6 seconds shorter. 1 caption went with what was cut out.');
    const p = s.store.get();
    expect(p.clips.c2).toMatchObject({ start: 70, duration: 14 });
    expect(p.clips.c3).toBeUndefined();
  });

  it('leaves markers and comments where they are where they do not follow', () => {
    useUI.setState({ markersFollow: false });
    const s = seat();
    s.store.commit([
      ...FILM,
      { op: 'setMarker', marker: { id: 'm', frame: 300, name: '', note: '', color: '#ffffff' } },
    ]);
    removePausesIn(s, { clips: ['voice'] });
    expect(s.store.get().markers.m.frame).toBe(300);
    expect(laid(s.store.get(), 'words')).toBe('0-58 70-128 140-220');
  });

  it('goes by the project as it is by then, whoever has changed it since the plan was looked at', () => {
    const [mine, theirs] = [seat(), seat()];
    connect(mine.store.doc, theirs.store.doc);
    mine.store.commit(FILM);
    const looked = pausesIn(mine, { tracks: ['a1'] })!;
    const keep = new Set([looked.pauses[0].id]);
    // Somebody cuts the first second off, and splits what is left in the middle of the second pause.
    theirs.store.commit([
      { op: 'updateClip', id: 'voice', patch: { start: 0, duration: 200, sourceIn: 1 } },
      { op: 'addClip', clip: clip('rest', 'a1', 200, 330, { sourceIn: 1 + 200 / 30 }) },
      { op: 'updateTrack', id: 'v2', patch: { locked: true } },
      { op: 'addClip', clip: words('title', 300, 320, 'v2') },
    ]);
    const got = removePausesIn(mine, { tracks: ['a1'], keep });
    expect(got.said).toBe('Removed 1 pause, 2.7 seconds shorter. V2 is locked and has not moved.');
    for (const { store } of [mine, theirs]) {
      const p = store.get();
      // The pause that is to stay is still told from the others.
      expect(laid(p, 'a1')).toBe('0-155 155-250');
      expect(p.clips.title.start).toBe(300);
    }
    // Taking it back leaves what the other one did.
    mine.store.undo();
    expect(laid(theirs.store.get(), 'a1')).toBe('0-200 200-330');
    expect(theirs.store.get().clips.title.start).toBe(300);
  });

  it('says why nothing was done, and does nothing', () => {
    const refusals: [Seat, string][] = [
      [seat({ talk: TALK, shots: [] }, 'viewer'), 'You have view-only access to this project.'],
      [seat({ talk: null, shots: [] }), 'The sound is still being listened to.'],
      [seat({ talk: [], shots: [] }), 'Nobody speaks in these clips, so there are no pauses to remove.'],
      [seat({ talk: [[0, 12]], shots: [] }), 'No pause here is longer than 0.6 seconds.'],
    ];
    for (const [s, said] of refusals) {
      Y.applyUpdate(s.store.doc, stateOf(FILM), 'remote');
      const before = s.store.get();
      const got = removePausesIn(s, { clips: ['voice'] });
      expect(got).toMatchObject({ done: false, said });
      expect(got.went(77)).toBe(77);
      expect(s.store.get()).toBe(before);
    }
    const s = seat();
    s.store.commit(FILM);
    const keep = new Set(pausesIn(s, { clips: ['voice'] })!.pauses.map((x) => x.id));
    expect(removePausesIn(s, { clips: ['voice'], keep }).said).toBe('All of the pauses stay.');
  });

  it('says of a file it could not listen to what is the matter with it', () => {
    const s = seat({ talk: [], shots: [] });
    s.store.commit(FILM);
    let why: Unheard = 'unreadable';
    s.speech.unheard = (id) => id === 'talk';
    s.speech.whyUnheard = (id) => (id === 'talk' ? why : null);
    const said = (): string => removePausesIn(s, { clips: ['voice'] }).said;
    expect(said()).toBe('“talk.mp4” cannot be read, so its pauses are not known.');
    why = 'undecodable';
    expect(said()).toMatch(/the sound of “talk\.mp4”.*, so its pauses are not known\.$/);
    why = 'away';
    expect(said()).toBe('“talk.mp4” is not here. Its pauses are looked for as soon as the file is here.');
  });

  it('does not say that no pause is longer where the room beside the words leaves nothing of it', () => {
    // The words are a second apart, and half a second beside each of them is all of that.
    const s = seat({
      talk: [
        [0, 4],
        [5, 12],
      ],
      shots: [],
    });
    s.store.commit(FILM);
    expect(removePausesIn(s, { clips: ['voice'], shortest: 0.6, room: 0.5 })).toMatchObject({
      done: false,
      said: 'The pauses here are too short for so much room beside the words.',
    });
    expect(removePausesIn(s, { clips: ['voice'], shortest: 1.5, room: 0.5 }).said).toBe(
      'No pause here is longer than 1.5 seconds.',
    );
    expect(removePausesIn(s, { clips: ['voice'], shortest: 0.6, room: 0.05 }).done).toBe(true);
  });

  it('counts one second as one', () => {
    expect([0.9, 1, 1.04, 1.1, 2].map(lasting)).toEqual([
      '0.9 seconds',
      '1 second',
      '1 second',
      '1.1 seconds',
      '2 seconds',
    ]);
  });

  it('says how long it was in minutes and hours where it was that long', () => {
    const s = seat({
      talk: [
        [0, 1],
        [70, 71],
        [3700, 3701],
      ],
    });
    s.store.commit([
      { op: 'addTrack', track: track('a1', 0) },
      { op: 'addAsset', asset: { ...file('talk'), duration: 4000 } },
      { op: 'addClip', clip: clip('voice', 'a1', 0, 71 * 30) },
    ]);
    expect(removePausesIn(s, { clips: ['voice'] }).said).toBe('Removed 1 pause, 1:09 shorter.');
    s.store.undo();
    s.store.commit([{ op: 'updateClip', id: 'voice', patch: { duration: 3701 * 30 } }]);
    expect(removePausesIn(s, { clips: ['voice'] }).said).toBe('Removed 2 pauses, 1:01:37 shorter.');
  });
});

/** The document of a project with `edits`. */
function stateOf(edits: Edit[]): Uint8Array {
  const store = new ProjectStore();
  store.commit(edits);
  return Y.encodeStateAsUpdate(store.doc);
}

describe('listening before that', () => {
  it('waits for the files that are not known, says how far it is, and is there at once the next time', async () => {
    const heard: Record<ID, Spans | null> = {};
    const s = seat(heard);
    s.store.commit(FILM);
    const asked: string[][] = [];
    let told = (): void => {};
    let part = 0;
    s.speech.subscribe = (fn) => {
      told = fn;
      return () => (told = () => {});
    };
    s.speech.progress = () => part;
    s.speech.ready = async (ids) => {
      asked.push([...ids]);
      part = 0.5;
      told();
      for (const id of ids) heard[id] = TALK;
    };
    const parts: number[] = [];
    await hearPauses(s, { clips: ['voice'] }, { onProgress: (x) => parts.push(x) });
    expect(asked).toEqual([['talk', 'shots']]);
    expect(parts).toEqual([0.5]);
    told();
    expect(parts).toEqual([0.5]);
    expect(pausesIn(s, { clips: ['voice'] })!.pauses).toHaveLength(2);
    await hearPauses(s, { clips: ['voice'] });
    expect(asked).toHaveLength(1);
  });

  it('listens to what somebody else puts there meanwhile, and ends where there is no end to be had', async () => {
    const heard: Record<ID, Spans | null> = {};
    const s = seat(heard);
    s.store.commit(FILM);
    const asked: string[][] = [];
    s.speech.ready = async (ids) => {
      asked.push([...ids]);
      if (asked.length === 1) {
        s.store.commit([{ op: 'addClip', clip: clip('more', 'a1', 400, 500, { assetId: 'song' }) }]);
        for (const id of ids) heard[id] = TALK;
      }
    };
    await hearPauses(s, { tracks: ['a1'] });
    // The session is closed, say: nobody listens any more.
    expect(asked).toEqual([['talk', 'shots'], ['song']]);
  });

  it('can be given up', async () => {
    const s = seat({});
    s.store.commit(FILM);
    const stop = new AbortController();
    s.speech.ready = (_, signal) =>
      new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)));
    const waiting = hearPauses(s, { clips: ['voice'] }, { signal: stop.signal });
    stop.abort(new Error('enough'));
    await expect(waiting).rejects.toThrow('enough');
    await expect(hearPauses(s, { clips: ['voice'] }, { signal: stop.signal })).rejects.toThrow('enough');
  });
});
