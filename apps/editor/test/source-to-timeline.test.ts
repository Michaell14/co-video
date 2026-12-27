/**
 * Three-point editing as a person does it: a file is open in the source monitor, and one key puts what
 * is marked of it on the timeline. By what that leaves behind, what is said, and what undo gives back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addAssetToTimeline,
  addGenerator,
  applyEdits,
  clipEnd,
  clipsOnTrack,
  deleteClips,
  linkedIds,
  tracksOf,
  trimClips,
  type Asset,
  type Clip,
  type ID,
  type MarkedRange,
  type Project,
  type ProjectStore,
  type Role,
} from '@tandem/core';
import { cmd, effectiveSelection } from '../src/state/commands';
import { saidIn } from '../src/state/said';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { compound, plain, storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
const notices = () => vi.mocked(toast).mock.calls;
const said = (): string[] => notices().map(([text]) => String(text));

const file = (id: ID, seconds: number, more: Partial<Asset> = {}): Asset => ({
  ...plain().assets.outer,
  id,
  name: `${id}.mp4`,
  duration: seconds,
  ...more,
});
const TALK = file('talk', 60);
const SHOT = file('shot', 4);
const MUTE = file('mute', 5, { hasAudio: false });
const SONG = file('song', 60, { name: 'song.ogg', kind: 'audio', hasVideo: false });
const STILL = file('still', 0, { name: 'still.png', kind: 'image', hasAudio: false });

const video = (p: Project, n = 1) => tracksOf(p).video[n - 1].id;
const audio = (p: Project, n = 1) => tracksOf(p).audio[n - 1].id;
const on = (p: Project, track: ID, name: string): Clip =>
  clipsOnTrack(p, track).find((c) => c.name.startsWith(name))!;

/** Two shots with their sound on V1 and A1, 0-120 and 120-240, over a song on A2. */
function film(): ProjectStore {
  const p = plain();
  let q = applyEdits(p, [
    ...Object.keys(p.clips).map((id) => ({ op: 'removeClip', id }) as const),
    ...[TALK, SHOT, MUTE, SONG, STILL].map((asset) => ({ op: 'addAsset', asset }) as const),
  ]);
  const put = (asset: Asset, frame: number, sourceOut?: number) => {
    q = applyEdits(q, addAssetToTimeline(q, asset, { frame, sourceOut }).edits);
  };
  put(TALK, 0, 4);
  put(SHOT, 120);
  put(SONG, 0, 20);
  return storeOf(q);
}

/** Every lane that has clips on it: `V1: talk 0-120, shot 120-240`. */
function lanes(p: Project): string[] {
  const { video: pictures, audio: sounds } = tracksOf(p);
  const row = (kind: string) => (t: { id: ID }, i: number) => {
    const clips = clipsOnTrack(p, t.id).map(
      (c) => `${c.name.replace(/\.\w+$/, '')} ${c.start}-${clipEnd(c)}`,
    );
    return clips.length ? [`${kind}${i + 1}: ${clips.join(', ')}`] : [];
  };
  return [...pictures.flatMap(row('V')), ...sounds.flatMap(row('A'))];
}
const FILM = ['V1: talk 0-120, shot 120-240', 'A1: talk 0-120, shot 120-240', 'A2: song 0-600'];

/** Open `asset` in the monitor with these seconds of it marked, and these frames of the timeline. */
function source(asset: Asset, marks: [number | null, number | null] = [null, null], line?: MarkedRange) {
  ui().set({
    sourceAsset: asset.id,
    sourceMarks: { [asset.id]: { in: marks[0], out: marks[1], at: null } },
  });
  return line ?? null;
}

function stage(store = film(), frame = 0, role: Role = 'owner') {
  const player = open(store, frame, role);
  const steps = (): number => store.undoManager.undoStack.length;
  return { store, player, steps, now: () => lanes(store.get()) };
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  ui().set({
    selection: [],
    selectedTransition: null,
    selectedGap: null,
    rippleMode: false,
    linkedSelection: true,
    seqPath: [],
    sourceAsset: null,
    sourceMarks: {},
  });
});

describe('Overwrite from the source monitor', () => {
  it('replaces the marked shot and its own sound, and not the music, in one step', () => {
    const { store, player, steps, now } = stage();
    player.range = source(SHOT, [1, null], { in: 120, out: 210 });
    const before = steps();
    cmd.addFromSource('over');
    expect(now()).toEqual([
      'V1: talk 0-120, shot 120-210, shot 210-240',
      'A1: talk 0-120, shot 120-210, shot 210-240',
      'A2: song 0-600',
    ]);
    expect(steps()).toBe(before + 1);
    // The marks have done what they were set for, and the playhead stands behind the piece.
    expect(player.range).toBeNull();
    expect(player.frame).toBe(210);
    expect(said()).toEqual(['Most of “shot.mp4” was replaced.']);
    expect(ui().sourceMarks[SHOT.id]).toMatchObject({ in: 1, out: null });
    store.undo();
    expect(now()).toEqual(FILM);
    expect(player.range).toEqual({ in: 120, out: 210 });
  });

  it('does not insert, though both ends of the place are cuts', () => {
    const { player, now } = stage();
    player.range = source(TALK, [10, null], { in: 120, out: 240 });
    cmd.addFromSource('over');
    expect(now()).toEqual(['V1: talk 0-120, talk 120-240', 'A1: talk 0-120, talk 120-240', 'A2: song 0-600']);
    expect(said()).toEqual(['“shot.mp4” was replaced.']);
  });

  it('takes the notice back with its button', () => {
    const { player, now } = stage();
    player.range = source(TALK, [10, null], { in: 120, out: 240 });
    cmd.addFromSource('over');
    notices()[0][2]!.run();
    expect(now()).toEqual(FILM);
    expect(player.range).toEqual({ in: 120, out: 240 });
  });

  it('says what does not fit, and never changes the speed', () => {
    const { store, player } = stage();
    player.range = source(SHOT, [1, 2], { in: 240, out: 300 });
    cmd.addFromSource('over');
    expect(said()).toEqual(['What is marked in the file is 1 s too short for the marked range.']);
    expect(on(store.get(), video(store.get()), 'shot').speed).toBe(1);
    player.range = source(SHOT, [1, 3], { in: 300, out: 345 });
    cmd.addFromSource('over');
    expect(said().at(-1)).toBe('15 frames were left off at the end to fit the marked range.');
    player.range = source(SHOT, [null, null], { in: 400, out: 550 });
    cmd.addFromSource('over');
    expect(said().at(-1)).toBe('The file is 1 s too short for the marked range.');
    // One mark in the file is enough to be the reason.
    player.range = source(SHOT, [3, null], { in: 600, out: 750 });
    cmd.addFromSource('over');
    expect(said().at(-1)).toBe('What is marked in the file is 4 s too short for the marked range.');
    player.range = source(MUTE, [null, null], { in: null, out: 90 });
    cmd.addFromSource('over');
    expect(said().at(-1)).toContain(
      'It would have begun before the timeline does: 2 s were left off at its beginning.',
    );
  });

  it('says nothing where nothing went that anyone would miss, but where it is to whoever cannot see it', () => {
    const { player, now } = stage();
    const line = { textContent: '' };
    saidIn(line as HTMLElement);
    player.frame = 240;
    source(MUTE);
    cmd.addFromSource('over');
    expect(line.textContent).toBe('On the timeline at 00:00:08:00');
    saidIn(null);
    expect(now()[0]).toBe('V1: talk 0-120, shot 120-240, mute 240-390');
    expect(player.frame).toBe(390);
    expect(said()).toEqual([]);
    expect(ui().selection).toEqual([]);
  });

  it('makes a still exactly as long as what is marked', () => {
    const { player, now } = stage();
    player.range = source(STILL, [null, null], { in: 240, out: 540 });
    cmd.addFromSource('over');
    expect(now()[0]).toBe('V1: talk 0-120, shot 120-240, still 240-540');
  });

  it('goes to the track of the selected shot, and selects the new one that takes its place', () => {
    const { store, player, now } = stage();
    const v2 = video(store.get(), 2);
    store.commit(addAssetToTimeline(store.get(), MUTE, { frame: 30, videoTrackId: v2 }).edits);
    const old = on(store.get(), v2, 'mute');
    ui().select([old.id]);
    player.range = source(MUTE, [1, null], { in: 40, out: 150 });
    // Not all of it goes, so what was selected stays selected.
    cmd.addFromSource('over');
    expect(ui().selection).toEqual([old.id]);
    expect(now()[0]).toBe(FILM[0]);
    player.range = { in: 30, out: 150 };
    cmd.addFromSource('over');
    const [next] = clipsOnTrack(store.get(), v2);
    expect(ui().selection).toEqual([next.id]);
    // The next one goes to the same track.
    player.frame = 200;
    cmd.addFromSource('over');
    expect(clipsOnTrack(store.get(), v2).map((c) => c.start)).toEqual([30, 150, 200]);
    expect(now()[0]).toBe(FILM[0]);
  });

  it('leaves a selected title alone, and a track that is locked or hidden', () => {
    const { store, player, now } = stage();
    const title = addGenerator(store.get(), 'text', { frame: 0, duration: 600 });
    store.commit(title.edits);
    ui().select(title.created);
    source(MUTE);
    cmd.addFromSource('over');
    expect(now()[0]).toBe('V1: mute 0-150, shot 150-240');
    for (const patch of [{ locked: true }, { hidden: true }]) {
      const other = stage();
      const p = other.store.get();
      other.store.commit([{ op: 'updateTrack', id: video(p), patch }]);
      source(MUTE);
      cmd.addFromSource('over');
      expect(other.now().slice(0, 2)).toEqual([FILM[0], 'V2: mute 0-150']);
    }
    expect(player.frame).toBe(150);
  });

  it('replaces a sound only where one is selected for itself', () => {
    const { store, now } = stage();
    source(SONG, [30, 32]);
    cmd.addFromSource('over');
    expect(now().slice(1)).toEqual([...FILM.slice(1), 'A3: song 0-60']);
    expect(said()).toEqual([]);
    store.undo();
    ui().select([on(store.get(), audio(store.get(), 2), 'song').id]);
    cmd.seek(60);
    cmd.addFromSource('over');
    expect(now().slice(1)).toEqual([FILM[1], 'A2: song 0-60, song 60-120, song 120-600']);
    expect(said()).toEqual(['2 s of “song.ogg” were replaced.']);
  });
});

describe('a shot without sound in the middle of somebody talking', () => {
  /** Ten seconds of talk with two seconds of another picture over them. */
  function covered() {
    const made = stage();
    const { store, player } = made;
    store.commit(deleteClips(store.get(), Object.keys(store.get().clips)));
    store.commit(addAssetToTimeline(store.get(), TALK, { frame: 0, sourceOut: 10 }).edits);
    player.range = source(MUTE, [null, null], { in: 90, out: 150 });
    cmd.addFromSource('over');
    const p = store.get();
    const [first, over, second] = clipsOnTrack(p, video(p));
    const sounds = clipsOnTrack(p, audio(p));
    return { ...made, p, first, over, second, sounds };
  }

  it('leaves the voice whole, and says nothing', () => {
    const { p, sounds } = covered();
    expect(lanes(p)).toEqual(['V1: talk 0-90, mute 90-150, talk 150-300', 'A1: talk 0-150, talk 150-300']);
    // What is one sound in two clips goes on where it was: nobody hears where it is cut.
    expect(sounds[1].sourceIn).toBeCloseTo(sounds[0].sourceIn + 5, 9);
    expect(said()).toEqual([]);
  });

  it('gives each picture the sound that it starts: moved, trimmed, unlinked or deleted, it takes that along', () => {
    const { store, p, first, second, sounds } = covered();
    expect(linkedIds(p, first.id).sort()).toEqual([first.id, sounds[0].id].sort());
    expect(linkedIds(p, second.id).sort()).toEqual([second.id, sounds[1].id].sort());
    const after = (edits: Parameters<typeof applyEdits>[1]) => lanes(applyEdits(p, edits));
    const both = effectiveSelection(p, [second.id]);
    const early = effectiveSelection(p, [first.id]);
    expect(after(deleteClips(p, early))).toEqual(['V1: mute 90-150, talk 150-300', 'A1: talk 150-300']);
    expect(after(deleteClips(p, both))).toEqual(['V1: talk 0-90, mute 90-150', 'A1: talk 0-150']);
    expect(after(trimClips(p, both, 'start', 15))[1]).toBe('A1: talk 0-150, talk 165-300');
    expect(after(trimClips(p, early, 'start', 15))[1]).toBe('A1: talk 15-150, talk 150-300');
    ui().select([second.id]);
    cmd.nudge(30);
    expect(lanes(store.get())).toEqual([
      'V1: talk 0-90, mute 90-150, talk 180-330',
      'A1: talk 0-150, talk 180-330',
    ]);
    store.undo();
    ui().select([second.id]);
    cmd.unlink();
    expect(store.get().clips[second.id].linkId).toBeNull();
    expect(linkedIds(store.get(), first.id)).toHaveLength(2);
  });

  it('is undone in one step, voice and all', () => {
    const { store, player } = covered();
    store.undo();
    expect(lanes(store.get())).toEqual(['V1: talk 0-300', 'A1: talk 0-300']);
    expect(player.range).toEqual({ in: 90, out: 150 });
  });

  it('cuts no sound where the shot reaches over the end of the picture, or the sound is locked', () => {
    const { store, player, now } = stage();
    player.range = source(MUTE, [null, null], { in: 60, out: 120 });
    cmd.addFromSource('over');
    expect(now().slice(0, 2)).toEqual(['V1: talk 0-60, mute 60-120, shot 120-240', FILM[1]]);
    store.undo();
    store.commit([{ op: 'updateTrack', id: audio(store.get()), patch: { locked: true } }]);
    player.range = { in: 30, out: 60 };
    cmd.addFromSource('over');
    expect(now().slice(0, 2)).toEqual(['V1: talk 0-30, mute 30-60, talk 60-120, shot 120-240', FILM[1]]);
  });

  it('says so where a shot with sound takes a piece of the voice', () => {
    const { store, player, now } = stage();
    store.commit(deleteClips(store.get(), Object.keys(store.get().clips)));
    store.commit(addAssetToTimeline(store.get(), TALK, { frame: 0, sourceOut: 10 }).edits);
    player.range = source(SHOT, [null, null], { in: 90, out: 150 });
    cmd.addFromSource('over');
    expect(now()).toEqual([
      'V1: talk 0-90, shot 90-150, talk 150-300',
      'A1: talk 0-90, shot 90-150, talk 150-300',
    ]);
    expect(said()).toEqual(['2 s of “talk.mp4” were replaced, with its sound.']);
    store.undo();
    // A shot over the cut between two of them takes a little of both.
    store.commit(
      addAssetToTimeline(store.get(), TALK, {
        frame: 300,
        sourceIn: 20,
        sourceOut: 30,
        videoTrackId: video(store.get()),
        audioTrackId: audio(store.get()),
      }).edits,
    );
    player.range = { in: 280, out: 320 };
    cmd.addFromSource('over');
    expect(said().at(-1)).toBe('Parts of “talk.mp4” and “talk.mp4” were replaced, with their sound.');
  });
});

describe('Insert from the source monitor', () => {
  it('goes in at the in point, and what follows moves along with the marks there', () => {
    const { store, player, steps, now } = stage();
    player.frame = 300;
    player.range = source(MUTE, [1, 2], { in: 120, out: null });
    const before = steps();
    cmd.addFromSource('insert');
    expect(now()[0]).toBe('V1: talk 0-120, mute 120-150, shot 150-270');
    expect(now()[1]).toBe('A1: talk 0-120, shot 150-270');
    expect(steps()).toBe(before + 1);
    expect(player.range).toBeNull();
    expect(player.frame).toBe(150);
    store.undo();
    expect(now()).toEqual(FILM);
    expect(player.range).toEqual({ in: 120, out: null });
  });

  it('cuts the shot it goes into with its sound, and leaves the music and the title over it whole', () => {
    const { store, player, now } = stage();
    const p = store.get();
    store.commit(addGenerator(p, 'text', { frame: 30, trackId: video(p, 2), duration: 60 }).edits);
    player.range = source(SHOT, [0, 1], { in: 60, out: null });
    cmd.addFromSource('insert');
    expect(now()).toEqual([
      'V1: talk 0-60, shot 60-90, talk 90-150, shot 150-270',
      'V2: Text 30-90',
      'A1: talk 0-60, shot 60-90, talk 90-150, shot 150-270',
      'A2: song 0-600',
    ]);
    expect(said()).toEqual([]);
    cmd.undo();
    expect(now().filter((lane) => !lane.startsWith('V2'))).toEqual(FILM);
    expect(player.range).toEqual({ in: 60, out: null });
  });

  it('goes in at the playhead when only an out point is marked, and leaves that where it was', () => {
    const { player, now } = stage();
    player.frame = 120;
    player.range = source(MUTE, [1, 2], { in: null, out: 60 });
    cmd.addFromSource('insert');
    expect(now()[0]).toBe('V1: talk 0-120, mute 120-150, shot 150-270');
    expect(player.range).toEqual({ in: null, out: 60 });
  });

  it('is refused where a locked track would be left behind', () => {
    const { store, player } = stage();
    store.commit([{ op: 'updateTrack', id: audio(store.get()), patch: { locked: true } }]);
    const before = store.get();
    player.range = source(MUTE, [1, 2], { in: 120, out: null });
    cmd.addFromSource('insert');
    expect(store.get()).toBe(before);
    expect(player.range).toEqual({ in: 120, out: null });
    expect(said()).toEqual(['Unlock A1 to insert here: its clips have to move too.']);
  });
});

describe('Add on top from the source monitor', () => {
  it('replaces nothing, lies over the film, and leaves the marks', () => {
    const { store, player, now } = stage();
    player.range = source(SHOT, [1, null], { in: 30, out: 60 });
    ui().select([on(store.get(), video(store.get()), 'talk').id]);
    cmd.addFromSource('free');
    expect(now()).toEqual([FILM[0], 'V2: shot 30-60', ...FILM.slice(1), 'A3: shot 30-60']);
    expect(player.range).toEqual({ in: 30, out: 60 });
    expect(said()).toEqual([]);
  });

  it('does not go under a shot that would cover it', () => {
    const { store, now } = stage();
    const v2 = video(store.get(), 2);
    store.commit(addAssetToTimeline(store.get(), MUTE, { frame: 300, videoTrackId: v2 }).edits);
    cmd.seek(330);
    source(MUTE, [0, 1]);
    cmd.addFromSource('free');
    // V1 has room there.
    expect(now().slice(0, 3)).toEqual([FILM[0], 'V2: mute 300-450', 'V3: mute 330-360']);
  });
});

describe('the first picture of a project', () => {
  const TALL = file('tall', 4, { width: 1080, height: 1920 });
  /** A project with a song and no picture, and the playhead where that leaves it. */
  const songOnly = () => {
    const store = film();
    const p = store.get();
    const pictures = Object.values(p.clips).filter((c) => c.name !== SONG.name);
    store.commit([
      ...pictures.map(({ id }) => ({ op: 'removeClip', id }) as const),
      { op: 'addAsset', asset: TALL },
    ]);
    return stage(store, 600);
  };

  it('is asked about when it has another shape, in the notice that tells the rest', () => {
    for (const how of ['insert', 'over', 'free'] as const) {
      const { now } = songOnly();
      vi.mocked(toast).mockClear();
      source(TALL);
      cmd.addFromSource(how);
      expect(now()).toEqual(['V1: tall 0-120', 'A1: tall 0-120', 'A2: song 0-600']);
      expect(notices()).toHaveLength(1);
      expect(said()).toEqual([
        '“tall.mp4” lies over the sound, from its start. This clip is upright (9:16), the project is wide (16:9).',
      ]);
      expect(notices()[0][2]).toMatchObject({ label: expect.stringContaining('9:16') });
    }
    const { player } = songOnly();
    vi.mocked(toast).mockClear();
    player.range = source(TALL, [2, 4], { in: 0, out: 90 });
    cmd.addFromSource('over');
    expect(notices()).toHaveLength(1);
    expect(said()).toEqual([
      'What is marked in the file is 1 s too short for the marked range. This clip is upright (9:16), the project is wide (16:9).',
    ]);
  });

  it('is not asked about when it has the shape of the frame, nor is a second one', () => {
    const { now } = songOnly();
    vi.mocked(toast).mockClear();
    source(SHOT);
    cmd.addFromSource('over');
    source(TALL);
    cmd.addFromSource('over');
    expect(now()[0]).toBe('V1: shot 0-120, tall 120-240');
    expect(said()).toEqual(['“shot.mp4” lies over the sound, from its start.']);
  });

  it('goes over the music from its start, however it is put there, and moves nothing', () => {
    for (const how of ['insert', 'over', 'free'] as const)
      for (const at of [0, 600]) {
        const { store, player, now } = songOnly();
        cmd.seek(at);
        vi.mocked(toast).mockClear();
        source(SHOT, [1, 3]);
        cmd.addFromSource(how);
        expect(now()).toEqual(['V1: shot 0-60', 'A1: shot 0-60', 'A2: song 0-600']);
        // The next one goes after it.
        expect(player.frame).toBe(60);
        expect(said()).toEqual(at ? ['“shot.mp4” lies over the sound, from its start.'] : []);
        if (at) notices()[0][2]!.run();
        else store.undo();
        expect(now()).toEqual(['A2: song 0-600']);
      }
  });

  it('goes where the playhead or a mark was put, and a sound goes after the music', () => {
    const { now } = songOnly();
    vi.mocked(toast).mockClear();
    source(SHOT);
    cmd.seek(90);
    cmd.addFromSource('over');
    expect(now()[0]).toBe('V1: shot 90-210');
    const marked = songOnly();
    marked.player.range = source(SHOT, [1, 3], { in: 300, out: null });
    cmd.addFromSource('over');
    expect(marked.now()[0]).toBe('V1: shot 300-360');
    const heard = songOnly();
    source(SONG);
    cmd.addFromSource('over');
    expect(heard.now()).toEqual(['A1: song 600-2400', 'A2: song 0-600']);
    expect(said()).toEqual([]);
  });
});

describe('whoever and wherever', () => {
  it('a viewer is refused in the words of every other edit', () => {
    const { store } = stage(film(), 0, 'viewer');
    const before = store.get();
    source(SHOT);
    for (const how of ['insert', 'over', 'free'] as const) cmd.addFromSource(how);
    expect(store.get()).toBe(before);
    expect(said().length).toBeGreaterThan(0);
  });

  it('inside a compound clip it is the timeline there that is written on, from where that begins', () => {
    const store = film();
    const p = store.get();
    const ids = [...clipsOnTrack(p, video(p)), ...clipsOnTrack(p, audio(p))].slice(0, 4).map((c) => c.id);
    // Its contents begin at 120, as they lay outside.
    const right = ids.filter((id) => p.clips[id].start === 120);
    const { seq } = compound(store, right);
    const { player } = stage(store);
    const outside = lanes(store.get());
    store.look(seq);
    player.range = source(MUTE, [null, null], { in: null, out: 180 });
    cmd.addFromSource('over');
    expect(lanes(store.get())).toEqual(['V1: mute 120-180, shot 180-240', 'A1: shot 120-240']);
    expect(said()).toEqual([
      'It would have begun before the timeline does: 3 s were left off at its beginning.',
    ]);
    store.look('main');
    expect(lanes(store.get())).toEqual(outside);
  });

  it('nothing is open: it says how to open something', () => {
    const { store } = stage();
    const before = store.get();
    cmd.addFromSource('over');
    expect(store.get()).toBe(before);
    expect(said()).toEqual([
      'Nothing is open in the source monitor. Double-click a file in the media pool to open it there.',
    ]);
  });
});
