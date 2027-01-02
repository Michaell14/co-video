/**
 * The commands that put clips on the timeline and take them away, by what they leave behind: where
 * the playhead stands, what is said, and what one step of undo gives back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addGenerator,
  addTrack,
  applyEdits,
  clipEnd,
  clipsOnTrack,
  DEFAULT_DUCK,
  linkedIds,
  sourceTimeAt,
  tracksOf,
  type Asset,
  type Clip,
  type ID,
  type ProjectStore,
  type Role,
  type Track,
} from '@tandem/core';
import { landMove } from '../src/features/timeline/landing';
import { cmd, LOCKED_TRACK } from '../src/state/commands';
import { commentDeleted } from '../src/state/deletedComment';
import { cutsOn } from '../src/state/edits';
import { ATTRIBUTE_PARTS, useUI } from '../src/state/ui';
import { setTimelineWidth } from '../src/state/view';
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
/** Press the button of the last notice that has one. */
const press = (): void =>
  notices()
    .findLast(([, , action]) => action)![2]!
    .run();

/** `name start-end` of the clips of a track, in order; “V1” is the lowest picture track. */
function lane(store: ProjectStore, name: string): string[] {
  const { video, audio } = tracksOf(store.get());
  const track = (name[0] === 'V' ? video : audio)[Number(name.slice(1)) - 1];
  return track ? clipsOnTrack(store.get(), track.id).map((c) => `${called(c)} ${c.start}-${clipEnd(c)}`) : [];
}
const called = (c: Clip): string => c.text?.content ?? c.name.replace(/\.\w+$/, '') ?? c.id;

const file = (id: ID, seconds: number, more: Partial<Asset> = {}): Asset => ({
  ...plain().assets.outer,
  id,
  name: `${id}.mp4`,
  duration: seconds,
  ...more,
});
const SONG = file('song', 20, { name: 'song.ogg', kind: 'audio', hasVideo: false, hasAudio: true });
const VOICE = file('voice', 2, { ...SONG, id: 'voice', name: 'voice.ogg', duration: 2 });
const SHOT = file('shot', 4);
const MUTE = file('mute', 2, { hasAudio: false });

/** The project of the compound clips with none of its clips, and the files of these tests in its pool. */
function empty(): ProjectStore {
  const p = plain();
  return storeOf(
    applyEdits(p, [
      ...Object.keys(p.clips).map((id) => ({ op: 'removeClip', id }) as const),
      ...[SONG, VOICE, SHOT, MUTE].map((asset) => ({ op: 'addAsset', asset }) as const),
    ]),
  );
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  setTimelineWidth(1000);
  ui().set({
    selection: [],
    selectedTransition: null,
    selectedGap: null,
    clipboard: [],
    attributes: null,
    pasteParts: [...ATTRIBUTE_PARTS],
    rippleMode: false,
    linkedSelection: true,
    seqPath: [],
    dialog: null,
  });
});

describe('nudging', () => {
  it('stops at the next clip, and eats into nothing while the key is held', () => {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    cmd.addAsset(MUTE);
    cmd.seek(192);
    cmd.addAsset(SHOT);
    const [, mute] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
    ui().select([mute.id]);
    cmd.nudge(10);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'mute 130-190', 'shot 192-312']);
    expect(said()).toEqual([]);
    cmd.nudge(10);
    cmd.nudge(1);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'mute 132-192', 'shot 192-312']);
    expect(said()).toEqual(Array(2).fill('Another clip is in the way, so the move stops there.'));
    // Held down it says so once: the next word on it takes the place of the one before.
    expect(notices().map(([, , , , about]) => about)).toEqual(['nudge', 'nudge']);
    for (let i = 0; i < 3; i++) cmd.nudge(-10);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'mute 120-180', 'shot 192-312']);
  });
});

describe('adding files at the playhead', () => {
  it('lays a song under the film when the playhead stands on its end, and leaves it there', () => {
    const store = empty();
    const player = open(store);
    cmd.addAsset(SHOT);
    expect(player.frame).toBe(120);
    cmd.addAsset(SONG);
    expect(lane(store, 'A2')).toEqual(['song 0-600']);
    expect(said()).toEqual(['“song.ogg” lies under the picture, from its start.']);
    // The next picture goes on from the last one, not from the end of the song.
    expect(player.frame).toBe(120);
    cmd.addAsset(MUTE);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'mute 120-180']);
  });

  it('lays the first picture over a song that was there before it, and the next ones after that', () => {
    const store = empty();
    const player = open(store);
    cmd.addAsset(SONG);
    expect(player.frame).toBe(600);
    cmd.addAsset(SHOT);
    expect([lane(store, 'V1'), lane(store, 'A1')]).toEqual([['shot 0-120'], ['song 0-600']]);
    expect(lane(store, 'A2')).toEqual(['shot 0-120']);
    expect(said()).toEqual(['“shot.mp4” lies over the sound, from its start.']);
    expect(player.frame).toBe(120);
    cmd.addAsset(MUTE);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'mute 120-180']);
    expect(said()).toHaveLength(1);
  });

  it('lays several pictures over a song in a row, and only where nobody has chosen another place', () => {
    const store = empty();
    const player = open(store);
    cmd.addAsset(SONG);
    cmd.addAssets([SHOT, MUTE]);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'mute 120-180']);
    expect(player.frame).toBe(180);
    expect(said()).toEqual(['2 pictures lie over the sound, from its start.']);
    press();
    expect(lane(store, 'V1')).toEqual([]);
    cmd.seek(90);
    cmd.addAsset(SHOT);
    expect(lane(store, 'V1')).toEqual(['shot 90-210']);
  });

  it('goes on after the last picture while the playhead rests at the start, and hides none', () => {
    const store = empty();
    const player = open(store);
    cmd.addAssets([SHOT, MUTE]);
    // So it stands when a project has been opened again.
    cmd.seek(0);
    cmd.addAsset(SHOT);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'mute 120-180', 'shot 180-300']);
    expect(player.frame).toBe(300);
    expect(said()).toEqual(['“shot.mp4” was added after the last picture.']);
    cmd.seek(0);
    cmd.addAssets([MUTE, SHOT, SONG]);
    expect(lane(store, 'V1').slice(3)).toEqual(['mute 300-360', 'shot 360-480']);
    expect(said().at(-1)).toBe('2 pictures were added after the last picture.');
    // On a track above the film it goes where the playhead is, from any other frame.
    cmd.seek(1);
    cmd.addAsset(MUTE);
    expect(lane(store, 'V2')).toEqual(['mute 1-61']);
    expect(said()).toHaveLength(2);
  });

  it('goes on where the film ends again when the last picture was taken back, with a song under it', () => {
    const store = empty();
    const player = open(store);
    cmd.addAsset(SHOT);
    cmd.addAsset(SONG);
    cmd.addAsset(MUTE);
    expect(player.frame).toBe(180);
    cmd.undo();
    expect(player.frame).toBe(120);
    cmd.addAsset(SHOT);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'shot 120-240']);
  });

  it('lays a single still over the start, and puts it after the film from the end of a longer song', () => {
    const store = empty();
    open(store);
    const LOGO: Asset = { ...SHOT, id: 'logo', name: 'logo.png', kind: 'image', hasAudio: false };
    store.commit([{ op: 'addAsset', asset: LOGO }]);
    cmd.addAsset(SHOT);
    cmd.addAsset(SONG);
    for (const once of [() => cmd.addAsset(LOGO), () => cmd.addAssets([LOGO])]) {
      cmd.seek(0);
      once();
      expect(lane(store, 'V2')).toEqual(['logo 0-150']);
      cmd.undo();
    }
    cmd.seek(600);
    cmd.addAsset(LOGO);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'logo 120-270']);
    // Several of them are a film that goes on.
    cmd.seek(0);
    cmd.addAssets([LOGO, LOGO]);
    expect(lane(store, 'V1').slice(2)).toEqual(['logo 270-420', 'logo 420-570']);
  });

  it('leaves the playhead on a still that is laid over the film, and goes to the end of any other', () => {
    const store = empty();
    const player = open(store);
    const LOGO: Asset = { ...SHOT, id: 'logo', name: 'logo.png', kind: 'image', hasAudio: false };
    store.commit([{ op: 'addAsset', asset: LOGO }]);
    cmd.addAsset(LOGO);
    expect(player.frame).toBe(150);
    for (const once of [() => cmd.addAsset(LOGO), () => cmd.addAssets([LOGO])]) {
      cmd.seek(40);
      once();
      expect(lane(store, 'V2')).toEqual(['logo 40-190']);
      expect(player.frame).toBe(40);
      cmd.undo();
    }
    // A shot over the film is followed by the next one.
    cmd.seek(40);
    cmd.addAsset(MUTE);
    expect(player.frame).toBe(100);
  });

  it('goes on after the last picture as well from the end of a song that is longer', () => {
    const store = empty();
    const player = open(store);
    cmd.addAsset(SHOT);
    cmd.addAsset(SONG);
    cmd.seek(600);
    cmd.addAsset(MUTE);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'mute 120-180']);
    expect(player.frame).toBe(180);
    expect(said().at(-1)).toBe('“mute.mp4” was added after the last picture.');
    // One frame before that end is a place that was chosen.
    cmd.seek(599);
    cmd.addAsset(MUTE);
    expect(lane(store, 'V1').at(-1)).toBe('mute 599-659');
  });

  it('goes under a title that was made before the first picture', () => {
    const store = empty();
    open(store);
    store.commit(addGenerator(store.get(), 'text', { frame: 0 }).edits);
    cmd.addAsset(SHOT);
    const at = Object.values(store.get().clips).filter((c) => c.type !== 'audio');
    expect(at.map((c) => c.start)).toEqual([0, 0]);
    expect(said()).toEqual([]);
  });

  it('takes back that step alone', () => {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    cmd.addAsset(SONG);
    const end = vi.fn();
    const stop = notices().at(-1)![5]!(end);
    store.commit([{ op: 'settings', patch: { background: '#111111' } }]);
    expect(end).not.toHaveBeenCalled();
    store.undo();
    press();
    expect(lane(store, 'A2')).toEqual([]);
    expect(lane(store, 'V1')).toEqual(['shot 0-120']);
    // The notice goes with what it says.
    expect(end).toHaveBeenCalled();
    stop();
  });

  it('lays sound at the playhead anywhere else, and where there is no picture', () => {
    const store = empty();
    const player = open(store);
    cmd.addAsset(VOICE);
    cmd.addAsset(VOICE);
    expect(lane(store, 'A1')).toEqual(['voice 0-60', 'voice 60-120']);
    cmd.seek(0);
    cmd.addAsset(SHOT);
    cmd.seek(30);
    cmd.addAsset(VOICE);
    expect(clipsOnTrack(store.get(), tracksOf(store.get()).audio.at(-1)!.id).map((c) => c.start)).toEqual([
      30,
    ]);
    // Past the end is a place that was chosen.
    cmd.seek(400);
    cmd.addAsset(VOICE);
    expect(player.frame).toBe(460);
    expect(said()).toEqual([]);
  });

  it('puts what is marked in the source monitor where the playhead stands, sound as well', () => {
    const store = empty();
    const player = open(store);
    cmd.addAsset(SHOT);
    ui().set({ sourceAsset: SONG.id, sourceMarks: { [SONG.id]: { in: 1, out: 3, at: null } } });
    cmd.addFromSource('over');
    expect([lane(store, 'A1'), lane(store, 'A2')]).toEqual([['shot 0-120'], ['song 120-180']]);
    expect(player.frame).toBe(180);
    expect(said()).toEqual([]);
    ui().set({ sourceAsset: null, sourceMarks: {} });
  });

  it('puts pictures end to end and the sound under them, from one start', () => {
    const store = empty();
    const player = open(store);
    cmd.addAssets([SONG, SHOT, VOICE, MUTE]);
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'mute 120-180']);
    expect([lane(store, 'A1'), lane(store, 'A2')]).toEqual([['shot 0-120'], ['song 0-600', 'voice 600-660']]);
    expect(player.frame).toBe(180);
    // Several sounds with nothing else go under the film as one does.
    cmd.addAssets([VOICE, VOICE]);
    expect(said()).toEqual(['2 sounds lie under the picture, from its start.']);
    expect(lane(store, 'A3')).toEqual(['voice 0-60', 'voice 60-120']);
  });

  it('starts at the start of a timeline that is empty, and past the end of one that is not', () => {
    const store = empty();
    const player = open(store);
    cmd.seek(500);
    expect(player.frame).toBe(0);
    cmd.addAsset(MUTE);
    cmd.seek(90);
    cmd.addAsset(MUTE);
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 90-150']);
    // Undo takes the clip away and the playhead back to the end there was.
    store.undo();
    expect(player.frame).toBe(60);
  });
});

describe('a sound that is added by itself', () => {
  /** A shot of four seconds with its sound on A1, a gap of two, and the shot again. */
  function film(): ProjectStore {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT, { frame: 0 });
    cmd.addAsset(SHOT, { frame: 180 });
    vi.mocked(toast).mockClear();
    return store;
  }
  const FILM = ['shot 0-120', 'shot 180-300'];
  const ways: Record<string, () => void> = {
    plus: () => cmd.addAsset(VOICE),
    'several at once': () => cmd.addAssets([VOICE]),
    overwrite: () => cmd.addFromSource('over'),
    'add on top': () => cmd.addFromSource('free'),
  };

  it('does not go to the track with the sound of the film, though that is free there', () => {
    for (const [what, add] of Object.entries(ways)) {
      const store = film();
      ui().set({ sourceAsset: VOICE.id, sourceMarks: {}, selection: [] });
      // In the gap between the two shots there is room for it beside their own sound.
      cmd.seek(120);
      add();
      expect([lane(store, 'V1'), lane(store, 'A1')], what).toEqual([FILM, FILM]);
      expect(lane(store, 'A2'), what).toEqual(['voice 120-180']);
      // The next one goes to the same track, where only sounds like it are.
      cmd.seek(330);
      add();
      expect(lane(store, 'A2'), what).toEqual(['voice 120-180', 'voice 330-390']);
      expect(tracksOf(store.get()).audio, what).toHaveLength(2);
      ui().set({ sourceAsset: null });
    }
  });

  it('goes to the first track of an empty project, and to that of other sounds that are linked to nothing', () => {
    const store = empty();
    open(store);
    cmd.addAsset(VOICE);
    cmd.addAsset(VOICE);
    expect(lane(store, 'A1')).toEqual(['voice 0-60', 'voice 60-120']);
    expect(tracksOf(store.get()).audio).toHaveLength(tracksOf(empty().get()).audio.length);
  });

  it('has the track to itself after its end too, when the film was laid over it', () => {
    const store = empty();
    open(store);
    cmd.addAsset(VOICE);
    // Longer than the sound, so the last ones begin where there is room on its track again.
    for (const add of [
      () => cmd.addAsset(SHOT),
      () => cmd.addAsset(SHOT),
      () => cmd.addAssets([SHOT]),
      () => {
        ui().set({ sourceAsset: SHOT.id, sourceMarks: {}, selection: [] });
        cmd.addFromSource('insert');
        ui().set({ sourceAsset: null });
      },
    ])
      add();
    const row = ['shot 0-120', 'shot 120-240', 'shot 240-360', 'shot 360-480'];
    expect([lane(store, 'V1'), lane(store, 'A1'), lane(store, 'A2')]).toEqual([row, ['voice 0-60'], row]);
  });

  it('is a compound clip with nothing but sound in it as well', () => {
    const store = film();
    cmd.addAsset(VOICE, { frame: 0 });
    const [voice] = clipsOnTrack(store.get(), tracksOf(store.get()).audio[1].id);
    const { seq } = compound(store, [voice.id]);
    cmd.seek(120);
    cmd.addCompound(seq);
    expect(lane(store, 'A1')).toEqual(FILM);
    const [, below] = tracksOf(store.get()).audio;
    expect(clipsOnTrack(store.get(), below.id).map((c) => [c.start, clipEnd(c)])).toEqual([
      [0, 60],
      [120, 180],
    ]);
  });

  it('is not laid where nobody would hear it, nor on a track that is locked', () => {
    for (const patch of [{ muted: true }, { locked: true }]) {
      const store = film();
      if (tracksOf(store.get()).audio.length < 2) store.commit(addTrack(store.get(), 'audio').edits);
      store.commit([{ op: 'updateTrack', id: tracksOf(store.get()).audio[1].id, patch }]);
      cmd.seek(0);
      cmd.addAsset(VOICE);
      expect([lane(store, 'A2'), lane(store, 'A3')]).toEqual([[], ['voice 0-60']]);
    }
  });

  it('is pasted and duplicated beside what is there, and nothing of the film moves', () => {
    const store = film();
    cmd.addAsset(VOICE, { frame: 0 });
    cmd.addAsset(VOICE, { frame: 60 });
    const [first] = clipsOnTrack(store.get(), tracksOf(store.get()).audio[1].id);
    ui().select([first.id]);
    cmd.duplicate();
    expect([lane(store, 'V1'), lane(store, 'A1')]).toEqual([FILM, FILM]);
    expect(lane(store, 'A2')).toEqual(['voice 0-60', 'voice 60-120']);
    expect(lane(store, 'A3')).toEqual(['voice 60-120']);
    store.undo();
    ui().select([first.id]);
    cmd.copy();
    cmd.seek(30);
    cmd.paste();
    expect(lane(store, 'A2')).toEqual(['voice 0-60', 'voice 60-120']);
    expect(lane(store, 'A3')).toEqual(['voice 30-90']);
    // Where its own track has room it goes there, and nothing is said of any of it but the copying.
    cmd.seek(120);
    cmd.paste();
    expect(lane(store, 'A2')).toEqual(['voice 0-60', 'voice 60-120', 'voice 120-180']);
    expect([lane(store, 'V1'), lane(store, 'A1')]).toEqual([FILM, FILM]);
    expect(said()).toEqual(['Copied 1 clip']);
  });

  it('is pasted into another project off the track of its film', () => {
    const store = film();
    const [clip] = clipsOnTrack(store.get(), tracksOf(store.get()).audio[0].id);
    ui().set({
      clipboard: [
        { ...clip, assetId: VOICE.id, name: 'voice', duration: 60, linkId: null, trackId: 'elsewhere' },
      ],
    });
    cmd.seek(120);
    cmd.paste();
    expect([lane(store, 'A1'), lane(store, 'A2')]).toEqual([FILM, ['voice 120-180']]);
  });

  it('makes room when that is asked for: by a paste insert, and by a copy with ripple editing on', () => {
    for (const ask of [
      () => {
        cmd.copy();
        cmd.seek(60);
        cmd.pasteInsert();
      },
      () => {
        ui().set({ rippleMode: true });
        cmd.duplicate();
      },
    ]) {
      const store = film();
      cmd.addAsset(VOICE, { frame: 0 });
      cmd.addAsset(VOICE, { frame: 60 });
      const [first] = clipsOnTrack(store.get(), tracksOf(store.get()).audio[1].id);
      ui().select([first.id]);
      ask();
      expect(lane(store, 'A2')).toEqual(['voice 0-60', 'voice 60-120', 'voice 120-180']);
      expect(lane(store, 'V1').at(-1)).toBe('shot 240-360');
      ui().set({ rippleMode: false });
    }
  });
});

describe('a timeline that nobody has zoomed', () => {
  it('stays in view as it grows, until somebody zooms, and from “Fit” on again', () => {
    const store = empty();
    open(store);
    const long = file('long', 30);
    const inView = (): boolean => {
      const end = Math.max(...Object.values(store.get().clips).map(clipEnd));
      return ui().scrollX === 0 && end * ui().ppf <= 1000;
    };
    cmd.zoomFit();
    cmd.addAsset(long);
    expect(inView()).toBe(false);
    cmd.keepFitted();
    expect(inView()).toBe(true);

    cmd.zoom(2);
    const chosen = ui().ppf;
    cmd.addAsset(long);
    cmd.keepFitted();
    expect(ui().ppf).toBe(chosen);

    cmd.zoomFit();
    cmd.addAsset(long);
    cmd.keepFitted();
    expect(inView()).toBe(true);
  });
});

describe('pasting', () => {
  it('goes on from the end of what was pasted: three times make a row', () => {
    const store = empty();
    const player = open(store);
    cmd.addAsset(SHOT);
    cmd.copy();
    cmd.paste();
    cmd.paste();
    expect(lane(store, 'V1')).toEqual(['shot 0-120', 'shot 120-240', 'shot 240-360']);
    expect(lane(store, 'A1')).toEqual(lane(store, 'V1'));
    expect(player.frame).toBe(360);
    // Inserted too: in front of what is there, one after the other.
    cmd.seek(0);
    cmd.pasteInsert();
    cmd.pasteInsert();
    expect(lane(store, 'V1')).toHaveLength(5);
    expect(player.frame).toBe(240);
  });

  it('says which clips it has replaced, with the sound of each, and gives them back', () => {
    const store = empty();
    open(store);
    cmd.addAsset(MUTE);
    cmd.addAsset(SHOT);
    const before = store.get().clips;
    ui().select(Object.values(before).flatMap((c) => (c.assetId === 'mute' ? [c.id] : [])));
    cmd.copy();
    cmd.seek(100);
    vi.mocked(toast).mockClear();
    cmd.paste();
    // Not half of it is gone, so there is nothing to be told.
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'shot 60-100', 'mute 100-160', 'shot 160-180']);
    expect(said()).toEqual([]);
    store.undo();
    cmd.seek(60);
    cmd.paste();
    cmd.paste();
    expect(said().at(-1)).toMatch(/shot.* was replaced\.$/);
    press();
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 60-120', 'shot 120-180']);
  });

  it('takes the sound of a shot along that it goes over, and not with linked selection off', () => {
    for (const linked of [true, false]) {
      const store = empty();
      open(store);
      cmd.addAsset(SHOT);
      cmd.addAsset(SHOT);
      // The sound of the second shot is on a track of its own, where nothing is in its way.
      const [, second] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
      const sound = linkedIds(store.get(), second.id).find((id) => id !== second.id)!;
      const { edits, trackId } = addTrack(store.get(), 'audio');
      store.commit([...edits, { op: 'updateClip', id: sound, patch: { trackId } }]);
      ui().select([second.id]);
      ui().set({ linkedSelection: true });
      cmd.copy();
      cmd.seek(60);
      ui().set({ linkedSelection: linked });
      cmd.paste();
      expect(lane(store, 'V1')).toEqual(['shot 0-60', 'shot 60-180', 'shot 180-240']);
      expect(lane(store, 'A1')).toEqual([linked ? 'shot 0-60' : 'shot 0-120']);
    }
  });

  it('leaves the voice of a shot alone where a picture without sound goes over it', () => {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    cmd.addAsset(MUTE);
    const [shot, mute] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
    ui().select([mute.id]);
    cmd.copy();
    cmd.seek(20);
    cmd.paste();
    expect(lane(store, 'V1')).toEqual(['shot 0-20', 'mute 20-80', 'shot 80-120', 'mute 120-180']);
    // It is heard all through. Each of the two pictures has the sound that begins under it.
    const [a, b] = clipsOnTrack(store.get(), tracksOf(store.get()).audio[0].id);
    expect([a.start, clipEnd(a), clipEnd(b)]).toEqual([0, 80, 120]);
    expect(b.sourceIn).toBeCloseTo(sourceTimeAt(a, a.duration, store.get()), 9);
    expect(linkedIds(store.get(), a.id)).toContain(shot.id);
    expect(linkedIds(store.get(), b.id)).not.toContain(shot.id);
  });

  it('is refused, with the reason, where an insert would tear a pair apart', () => {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    cmd.copy();
    store.commit([{ op: 'updateTrack', id: tracksOf(store.get()).audio[0].id, patch: { locked: true } }]);
    const before = store.get().clips;
    cmd.seek(60);
    vi.mocked(toast).mockClear();
    cmd.pasteInsert();
    expect(store.get().clips).toBe(before);
    expect(said()).toHaveLength(1);
  });
});

describe('where a locked track holds one half of a pair', () => {
  /** A shot whose sound is on a locked track, with another one behind it and the playhead inside. */
  function held() {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    cmd.addAsset(SHOT);
    const { video, audio } = tracksOf(store.get());
    store.commit([{ op: 'updateTrack', id: audio[0].id, patch: { locked: true } }]);
    ui().select([clipsOnTrack(store.get(), video[0].id)[0].id]);
    cmd.seek(60);
    vi.mocked(toast).mockClear();
    return store;
  }
  const REFUSED = ['Unlock A1 to insert here: its clips have to move too.'];

  it('no frame is held: what follows would go later without its sound', () => {
    const store = held();
    const before = store.get();
    cmd.freezeFrame();
    expect(store.get()).toBe(before);
    expect(said()).toEqual(REFUSED);
  });

  it('nothing is duplicated between the shots either', () => {
    const store = held();
    const before = store.get();
    cmd.duplicate();
    expect(store.get()).toBe(before);
    expect(said()).toEqual(REFUSED);
  });
});

describe('what was just added', () => {
  it('is selected, but not where several files make the beginning of the film', () => {
    const store = empty();
    open(store);
    cmd.addAssets([SHOT, MUTE]);
    // To be put into another order one at a time: a drag of one would take the others along.
    expect(ui().selection).toEqual([]);
    cmd.addAssets([SHOT, MUTE]);
    expect(ui().selection).toHaveLength(3);
    const one = empty();
    open(one);
    cmd.addAssets([SHOT]);
    expect(ui().selection).toHaveLength(2);
  });
});

describe('a gap', () => {
  /** Three clips of two seconds in a row, with the middle one taken away. */
  function holed(ripple = false) {
    const store = empty();
    const player = open(store);
    for (let i = 0; i < 3; i++) cmd.addAsset(MUTE);
    const [, middle, last] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
    ui().set({ rippleMode: ripple });
    ui().select([middle.id]);
    cmd.delete(false);
    return { store, player, last };
  }

  it('that a delete leaves can be closed from its notice, as a step of its own', () => {
    const { store } = holed();
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 120-180']);
    expect(notices().map(([text, , action]) => [text, action?.label])).toEqual([
      ['That left a gap in the picture.', 'Close gap'],
    ]);
    press();
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 60-120']);
    store.undo();
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 120-180']);
    // The notice may still be there when somebody has filled the gap.
    cmd.seek(60);
    cmd.addAsset(MUTE);
    press();
    expect(said().at(-1)).toBe('There is no gap there any more.');
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 60-120', 'mute 120-180']);
  });

  it('that leaves more than one is closed in one step, and only one that is still there', () => {
    const store = empty();
    open(store);
    for (let i = 0; i < 5; i++) cmd.addAsset(MUTE);
    const row = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
    ui().select([row[1].id, row[3].id]);
    cmd.delete(false);
    const holes = ['mute 0-60', 'mute 120-180', 'mute 240-300'];
    expect(lane(store, 'V1')).toEqual(holes);
    expect(notices().map(([text, , action]) => [text, action?.label])).toEqual([
      ['That left gaps in the picture.', 'Close gaps'],
    ]);
    press();
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 60-120', 'mute 120-180']);
    store.undo();
    expect(lane(store, 'V1')).toEqual(holes);
  });

  it('that a faster clip leaves is offered to be closed, with the transition into the next one whole again', () => {
    for (const faster of [() => cmd.setSpeed(2), () => cmd.setRamp('rampUp')]) {
      vi.mocked(toast).mockClear();
      const store = empty();
      open(store);
      for (let i = 0; i < 3; i++) cmd.addAsset(MUTE);
      const row = () => clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
      const [, middle, last] = row();
      store.commit([
        { op: 'updateClip', id: last.id, patch: { transIn: { type: 'dissolve', duration: 10, params: {} } } },
      ]);
      ui().select([middle.id]);
      faster();
      expect(clipEnd(row()[1])).toBeLessThan(120);
      expect(row()[2].start).toBe(120);
      expect(notices().map(([text, , action]) => [text, action?.label])).toEqual([
        ['That left a gap in the picture.', 'Close gap'],
      ]);
      press();
      expect(row()[2].start).toBe(clipEnd(row()[1]));
      expect(row()[2].transIn?.duration).toBe(10);
      // A slower one runs into the next clip, which has a notice of its own, and leaves no gap.
      vi.mocked(toast).mockClear();
      cmd.setRamp('none');
      cmd.setSpeed(0.5);
      expect(said().length).toBeGreaterThan(0);
      for (const text of said()) expect(text).toMatch(/^The next clip is in the way/);
    }
  });

  it('that a deleted range leaves is offered, and the one before a first shot that is trimmed', () => {
    const store = empty();
    const player = open(store);
    cmd.addAsset(SHOT);
    ui().clearSelection();
    player.getState = () => ({ range: { in: 40, out: 80 }, playing: false });
    cmd.delete(false);
    expect(lane(store, 'V1')).toEqual(['shot 0-40', 'shot 80-120']);
    expect(said()).toEqual(['That left a gap in the picture.']);
    store.undo();

    vi.mocked(toast).mockClear();
    const [shot] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
    ui().select([shot.id]);
    cmd.seek(20);
    cmd.extendEdit();
    expect(lane(store, 'V1')).toEqual(['shot 20-120']);
    expect(said()).toEqual(['That left a gap in the picture.']);
    press();
    expect(lane(store, 'V1')).toEqual(['shot 0-100']);
  });

  it('stays on a track that somebody has locked meanwhile, and that is the reason given', () => {
    const { store } = holed();
    store.commit([{ op: 'updateTrack', id: tracksOf(store.get()).video[0].id, patch: { locked: true } }]);
    press();
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 120-180']);
    expect(said().at(-1)).toBe(LOCKED_TRACK);
  });

  it('is offered for as long as it is there, on the timeline it is on', () => {
    const { store, last } = holed();
    const end = vi.fn();
    const stop = notices().at(-1)![2]!.watch!(end);
    store.commit([{ op: 'updateClip', id: last.id, patch: { start: 130 } }]);
    expect(end).not.toHaveBeenCalled();
    store.undo();
    store.undo();
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 60-120', 'mute 120-180']);
    expect(end).toHaveBeenCalled();
    stop();
  });

  it('is not there to be closed under ripple editing, nor offered for the track above', () => {
    const { store } = holed(true);
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 60-120']);
    expect(said()).toEqual([]);
  });

  it('that a trim by the keyboard opens is offered once, and not again as it gets longer', () => {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    cmd.addAsset(SHOT);
    const [first] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
    ui().select([first.id]);
    cmd.setDuration(100);
    cmd.setDuration(90);
    expect(said()).toEqual(['That left a gap in the picture.']);
  });

  it('is offered to be closed when a shot is taken to the end, and not when it is pulled away', () => {
    const store = empty();
    open(store);
    for (let i = 0; i < 3; i++) cmd.addAsset(MUTE);
    const [first, , last] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
    const drag = (id: ID, start: number): void => {
      const before = store.get();
      store.commit([{ op: 'updateClip', id, patch: { start } }]);
      cmd.offerToClose(before, new Set([id]));
    };
    drag(last.id, 150);
    expect(said()).toEqual([]);
    store.undo();
    drag(first.id, 180);
    expect(said()).toEqual(['That left a gap in the picture.']);
    press();
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 60-120', 'mute 120-180']);
    // Let go of a little way behind the last one, it leaves two of them.
    drag(clipsOnTrack(store.get(), first.trackId)[0].id, 200);
    expect(said().at(-1)).toBe('That left gaps in the picture.');
    press();
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 60-120', 'mute 120-180']);
  });

  it('that is selected is closed by Delete, and one that somebody else closed is only let go of', () => {
    const { store, last } = holed();
    ui().set({ selectedGap: last.id });
    cmd.cut();
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 120-180']);
    cmd.delete(false);
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 60-120']);
    expect(ui().selectedGap).toBeNull();
    ui().set({ selectedGap: last.id });
    const { clips } = store.get();
    cmd.delete(false);
    expect(store.get().clips).toBe(clips);
    expect(ui().selectedGap).toBeNull();
  });

  it('is let go of by selecting anything else', () => {
    const { last } = holed();
    for (const change of [
      () => ui().select([last.id]),
      () => ui().clearSelection(),
      () => cmd.selectAll(),
      () => ui().set({ selectedTransition: { clipId: last.id, side: 'in' } }),
    ]) {
      ui().set({ selectedGap: last.id });
      change();
      expect(ui().selectedGap).toBeNull();
    }
  });
});

describe('a playhead past the end', () => {
  it('has no next edit, and is not taken back to the end by asking for one', () => {
    const store = empty();
    const player = open(store);
    cmd.addAsset(MUTE);
    cmd.seek(100);
    cmd.nextEdit();
    expect(player.frame).toBe(100);
    cmd.prevEdit();
    expect(player.frame).toBe(60);
  });
});

describe('pasting attributes', () => {
  function two(role: Role = 'owner') {
    const store = empty();
    open(store, 0, role);
    if (role === 'viewer') return { store, from: '', to: '' };
    cmd.addAsset(MUTE);
    cmd.addAsset(MUTE);
    const [from, to] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id).map((c) => c.id);
    const zoom = [
      { t: 0, v: 1, e: 'linear' as const },
      { t: 30, v: 2, e: 'linear' as const },
    ];
    store.commit([
      { op: 'updateClip', id: from, patch: { flipH: true, x: 0.2, keyframes: { scaleX: zoom } } },
    ]);
    ui().select([from]);
    cmd.copyAttributes();
    ui().select([to]);
    vi.mocked(toast).mockClear();
    return { store, from, to };
  }

  it('takes all of it along and names it, and with a choice made before, that choice', () => {
    const { store, from, to } = two();
    cmd.pasteAttributes();
    expect(store.get().clips[to]).toMatchObject({
      flipH: true,
      x: 0.2,
      keyframes: store.get().clips[from].keyframes,
    });
    expect(said()).toEqual(['Transform and keyframes pasted onto 1 clip']);
    cmd.pasteAttributes();
    expect(said().at(-1)).toBe('Nothing was pasted: the clips have all of it already.');
    store.undo();
    ui().set({ pasteParts: ['transform'] });
    cmd.pasteAttributes();
    expect(store.get().clips[to].keyframes).toEqual({});
    expect(said().at(-1)).toBe('Transform pasted onto 1 clip');
  });

  it('says so when it is the choice that leaves nothing, and asks for another', () => {
    const { store, to } = two();
    const { clips } = store.get();
    ui().set({ pasteParts: ['sound'] });
    cmd.pasteAttributes();
    expect(store.get().clips).toBe(clips);
    expect(said()).toEqual(['Nothing was pasted: all that is chosen is sound.']);
    press();
    expect(ui().dialog).toBe('attributes');
    expect(ui().selection).toEqual([to]);
  });

  it('asks which only where there is something to paste and something to paste it onto', () => {
    const { store, to } = two();
    ui().set({ selection: [] });
    cmd.chooseAttributes();
    ui().set({ selection: [to], attributes: null });
    cmd.chooseAttributes();
    expect(said()).toEqual([
      'Select the clips to paste the attributes onto.',
      'Copy the attributes of a clip first.',
    ]);
    two('viewer');
    cmd.chooseAttributes();
    expect(ui().dialog).toBeNull();
    expect(store).toBeDefined();
  });
});

describe('out of sync', () => {
  function apart() {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    const [picture] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
    const [sound] = clipsOnTrack(store.get(), tracksOf(store.get()).audio[0].id);
    store.commit([{ op: 'updateClip', id: sound.id, patch: { start: 5 } }]);
    ui().select([picture.id, sound.id]);
    vi.mocked(toast).mockClear();
    return { store, picture, sound };
  }

  it('it is the sound that goes to the picture, or the clip that was asked', () => {
    const { store, picture, sound } = apart();
    cmd.putInSync('move');
    expect(store.get().clips[sound.id].start).toBe(0);
    store.undo();
    cmd.putInSync('move', picture.id);
    expect(store.get().clips[picture.id].start).toBe(5);
    cmd.putInSync('move');
    expect(said()).toEqual(['Picture and sound are in sync here.']);
  });

  it('the picture goes when the sound is on a locked track, and neither when both are', () => {
    const { store, picture, sound } = apart();
    const lock = (id: ID) => store.commit([{ op: 'updateTrack', id, patch: { locked: true } }]);
    lock(sound.trackId);
    cmd.putInSync('move');
    expect(store.get().clips[picture.id].start).toBe(5);
    store.undo();
    lock(picture.trackId);
    cmd.putInSync('move');
    expect(store.get().clips[picture.id].start).toBe(0);
    expect(said()).toEqual(['That track is locked. Unlock it to change its clips.']);
  });
});

describe('a transition that repeats frames', () => {
  it('says so as it is set, and with several says how many', () => {
    const store = empty();
    open(store);
    // Whole files: there is nothing beyond the cuts.
    for (let i = 0; i < 3; i++) cmd.addAsset(MUTE);
    const [, second, third] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
    cmd.applyTransition('crossDissolve', second.id);
    expect(said()).toEqual([
      'This transition repeats frames. Trim the clips at the cut to make room for it.',
    ]);
    ui().select([second.id, third.id]);
    cmd.applyTransition('crossDissolve');
    expect(said().at(-1)).toMatch(/added to 2 clips\. They repeat frames\. Trim the clips/);
    // The open side of a clip needs nothing beyond it.
    vi.mocked(toast).mockClear();
    cmd.applyTransition('crossDissolve', third.id, 'out');
    expect(said()).toEqual([]);
  });
});

describe('inside a compound clip', () => {
  it('a gap is offered and closed there, wherever one is looking by then', () => {
    const store = empty();
    open(store);
    for (let i = 0; i < 3; i++) cmd.addAsset(MUTE);
    const row = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id).map((c) => c.id);
    const { created } = compound(store, row, 'Scene');
    cmd.openCompound(created[0]);
    const inside = store.looking();
    ui().select([row[1]]);
    cmd.delete(false);
    cmd.backToParent();
    press();
    expect(store.looking()).toBe(inside);
    expect(lane(store, 'V1')).toEqual(['mute 0-60', 'mute 60-120']);
  });

  it('the very start, where something goes before the first shot, is where its contents begin', () => {
    const store = empty();
    open(store);
    for (let i = 0; i < 3; i++) cmd.addAsset(SHOT);
    const later = Object.values(store.get().clips).filter((c) => c.start >= 120);
    const { created } = compound(
      store,
      later.map((c) => c.id),
      'Scene',
    );
    cmd.openCompound(created[0]);
    const p = store.get();
    const { video, audio } = tracksOf(p);
    expect(lane(store, 'V1')).toEqual(['shot 120-240', 'shot 240-360']);
    expect(cutsOn(p, video[0].id)).toEqual([120, 240]);
    expect(cutsOn(p, audio[0].id)).toEqual([240]);
    // With the first shot in the hand there is nothing at the start that it would go before.
    const [first] = clipsOnTrack(p, video[0].id);
    expect(cutsOn(p, video[0].id, new Set([first.id]))).toEqual([240]);
    // Taken there by its picture or by its sound, the second shot goes before the first.
    const second = Object.values(p.clips).filter((c) => c.start === 240);
    for (const held of second) {
      const placements = second.map((c) => ({ id: c.id, trackId: c.trackId, start: 120 }));
      const landing = landMove(p, placements, {
        ripple: false,
        other: false,
        linked: true,
        onto: held.trackId,
        begins: 120,
        copy: false,
        byPicture: held.type !== 'audio',
      });
      expect(landing).toMatchObject({ mode: 'Insert', at: 120, lost: [] });
      const after = applyEdits(p, landing.edits).clips;
      expect([after[first.id].start, after[held.id].start]).toEqual([240, 120]);
    }
  });
});

describe('an undo that finds the place of a clip taken', () => {
  it('says where the clip is now, by its picture alone', () => {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    cmd.addAsset(MUTE);
    const [shot] = clipsOnTrack(store.get(), tracksOf(store.get()).video[0].id);
    // The shot is made shorter, and somebody else moves the next one up to it.
    store.commit(
      Object.values(store.get().clips)
        .filter((c) => c.linkId === shot.linkId)
        .map((c) => ({ op: 'updateClip', id: c.id, patch: { duration: 60 } })),
    );
    const next = Object.values(store.get().clips).find((c) => c.start === 120)!;
    store.commit([{ op: 'updateClip', id: next.id, patch: { start: 60 } }], { undoable: false });
    cmd.undo();
    expect([lane(store, 'V1'), lane(store, 'V2')]).toEqual([['mute 60-120'], ['shot 0-120']]);
    expect(said()).toEqual(['There is something else where “shot.mp4” was, so it is on V2 now.']);
    // Made again it goes back to where it was, and there is nothing to say of that.
    cmd.redo();
    expect(lane(store, 'V1')).toEqual(['shot 0-60', 'mute 60-120']);
    expect(said()).toHaveLength(1);
  });

  /** A sound that is shortened, the place taken by somebody else, and the undo of it: what is said. */
  function backOnA2(a1: Partial<Track>, a2: Partial<Track>): string {
    vi.mocked(toast).mockClear();
    const store = empty();
    open(store);
    store.commit(addTrack(store.get(), 'audio').edits);
    const { audio } = tracksOf(store.get());
    store.commit([
      { op: 'updateTrack', id: audio[0].id, patch: a1 },
      { op: 'updateTrack', id: audio[1].id, patch: a2 },
    ]);
    cmd.addAsset(VOICE, { audioTrackId: audio[0].id });
    const [voice] = clipsOnTrack(store.get(), audio[0].id);
    store.commit([{ op: 'updateClip', id: voice.id, patch: { duration: 20 } }]);
    const other = { ...voice, id: 'other', assetId: SONG.id, start: 30, linkId: null };
    store.commit([{ op: 'addClip', clip: other }], { undoable: false });
    cmd.undo();
    expect(lane(store, 'A2')).toEqual(['voice 0-60']);
    return said().join('|');
  }

  it('says what the volume of the other track makes of a sound', () => {
    const now = 'There is something else where “voice.ogg” was, so it is on A2 now.';
    const points = (...volumeKeys: [t: number, v: number][]): Partial<Track> => ({
      volumeKeys: volumeKeys.map(([t, v]) => ({ t, v, e: 'linear' })),
    });
    expect(backOnA2({}, {})).toBe(now);
    expect(backOnA2({ volume: -6 }, { volume: -6.2 })).toBe(now);
    expect(backOnA2({}, { volume: -6 })).toBe(`${now} It is quieter there.`);
    // The points go before the fader, and those after the end of the sound are none of its business.
    expect(backOnA2(points([0, -9], [2, -9]), { volume: -9 })).toBe(now);
    expect(backOnA2({ volume: -3 }, points([0, -3], [2, -3], [5, -20]))).toBe(now);
    expect(backOnA2(points([0, -9], [2, -9]), points([0, -9], [1, 0], [2, -9]))).toBe(
      `${now} It is louder there.`,
    );
    expect(backOnA2(points([0, -9], [2, 0]), points([0, 0], [2, -9]))).toBe(
      `${now} It has a different volume there.`,
    );
    expect(backOnA2({}, { muted: true })).toBe(`${now} It is not heard there.`);
    expect(backOnA2({ muted: true }, {})).toBe(`${now} It is heard there.`);
    expect(backOnA2({ muted: true }, { muted: true, volume: -9 })).toBe(now);
  });

  it('says whether the sound goes down for a voice on the other track', () => {
    const now = 'There is something else where “voice.ogg” was, so it is on A2 now.';
    const down = (enabled: boolean): Partial<Track> => ({ duck: { ...DEFAULT_DUCK, enabled } });
    expect(backOnA2(down(true), {})).toBe(`${now} It is not lowered for voices there.`);
    expect(backOnA2(down(false), down(true))).toBe(`${now} It is lowered for voices there.`);
    expect(backOnA2(down(true), down(true))).toBe(now);
    // How loud it is comes first: that is heard all the time.
    expect(backOnA2(down(true), { volume: -6 })).toBe(`${now} It is quieter there.`);
  });

  it('names the track of the sound where it is not that of the picture', () => {
    const store = empty();
    open(store);
    const { trackId, edits } = addTrack(store.get(), 'audio');
    store.commit([...edits, { op: 'updateTrack', id: trackId, patch: { volume: -12 } }]);
    cmd.addAsset(SHOT);
    cmd.addAsset(SHOT);
    const shots = () => Object.values(store.get().clips);
    store.commit(
      shots()
        .filter((c) => c.start === 0)
        .map((c) => ({ op: 'updateClip', id: c.id, patch: { duration: 60 } })),
    );
    // Somebody else moves the next shot up to it, picture and sound.
    store.commit(
      shots()
        .filter((c) => c.start === 120)
        .map((c) => ({ op: 'updateClip', id: c.id, patch: { start: 60 } })),
      { undoable: false },
    );
    cmd.undo();
    expect([lane(store, 'V2'), lane(store, 'A2')]).toEqual([['shot 0-120'], ['shot 0-120']]);
    expect(said()).toEqual([
      'There is something else where “shot.mp4” was, so it is on V2 now. Its sound is quieter on A2.',
    ]);
  });
});

describe('a notice with a way back', () => {
  it('leaves another project alone that was opened meanwhile', () => {
    open(empty());
    cmd.addAsset(SHOT);
    cmd.sayWithUndo('Something was done.');
    const other = empty();
    open(other);
    cmd.addAsset(SHOT);
    const { clips } = other.get();
    vi.mocked(toast).mock.calls.length = 1;
    press();
    expect(other.get().clips).toBe(clips);
    expect(said()).toEqual(['Something was done.']);
  });

  it('takes back nothing that was done after it', () => {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    cmd.sayWithUndo('Something was done.');
    const { clips } = store.get();
    store.commit([{ op: 'settings', patch: { background: '#111111' } }]);
    press();
    expect(said().at(-1)).toBe('Something was changed after that. Undo it first.');
    expect(store.get().settings.background).toBe('#111111');
    store.undo();
    press();
    expect(store.get().clips).not.toEqual(clips);
  });

  it('means what it says also right after a comment was deleted, which the keys bring back', () => {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    cmd.sayWithUndo('Something was done.');
    const { clips } = store.get();
    const putBack = vi.fn(() => true);
    commentDeleted(store.doc, putBack);
    press();
    expect(putBack).not.toHaveBeenCalled();
    expect(store.get().clips).toEqual({});
    store.redo();
    commentDeleted(store.doc, putBack);
    cmd.undo();
    expect(putBack).toHaveBeenCalledOnce();
    expect(store.get().clips).toEqual(clips);
  });

  it('leaves the step before it alone when nothing is left of its own', () => {
    const store = empty();
    open(store);
    cmd.addAsset(SHOT);
    const before = store.get().clips;
    cmd.addAsset(MUTE);
    cmd.sayWithUndo('Something was done.');
    // Somebody else takes that shot away again.
    const ids = Object.keys(store.get().clips).filter((id) => !before[id]);
    store.commit(
      ids.map((id) => ({ op: 'removeClip', id })),
      { undoable: false },
    );
    press();
    expect(store.get().clips).toEqual(before);
    expect(said().at(-1)).toBe('Nothing is left of it to undo: someone else has changed it since.');
    cmd.undo();
    expect(store.get().clips).toEqual({});
  });
});
