/** What the keys that play, step and mark mean while a file is open over the timeline, and while none is. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  makeClip,
  makeTrack,
  type Asset,
  type MarkedRange,
  type Project,
} from '@tandem/core';
import { sourceProject } from '../src/features/viewer/sourceProject';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { cmd, getTimelineWidth, setTimelineWidth } from '../src/state/commands';
import { saidIn } from '../src/state/said';
import { openFile, seenPlayer, seenRate } from '../src/state/seen';
import { handleKeyUp } from '../src/state/held';
import { COMMANDS, handleKey, MONITOR_KEYS } from '../src/state/shortcuts';
import { useUI, type SeqLevel } from '../src/state/ui';
import { toast } from '../src/ui/core';

vi.mock('../src/ui/core', async (original) => ({ ...(await original<object>()), toast: vi.fn() }));

const FILE: Asset = {
  ...ASSET_DEFAULTS,
  id: 'file',
  name: 'beach.mp4',
  kind: 'video',
  hasVideo: true,
  duration: 4,
  width: 640,
  height: 360,
  fps: 25,
};
const STILL: Asset = { ...FILE, id: 'still', name: 'photo.jpg', kind: 'image', duration: 0, fps: 0 };

/** A player that keeps what it is told. */
function fake(project: () => Project) {
  const told: unknown[] = [];
  const player = {
    told,
    frame: 0,
    playing: false,
    range: null as MarkedRange | null,
    getFrame: () => player.frame,
    getProject: project,
    getState: () => ({ playing: player.playing, range: player.range, loop: false }),
    play: () => {
      told.push('play');
      player.playing = true;
    },
    pause: () => {
      if (player.playing) told.push('pause');
      player.playing = false;
    },
    shuttle: (dir: number) => told.push(`shuttle ${dir}`),
    step: (n: number) => told.push(`step ${n}`),
    scrub: (f: number | null) => told.push(`scrub ${f}`),
    creep: (n: number) => told.push(`creep ${n}`),
    seek: (f: number, o?: { heard?: boolean }) => {
      told.push(`seek ${f}${o?.heard ? ' heard' : ''}`);
      player.frame = f;
    },
    setLoop: (on: boolean) => told.push(`loop ${on}`),
    setRange: (range: MarkedRange | null) => void (player.range = range),
    playRange: () => {
      if (player.range) told.push('playRange');
      return !!player.range;
    },
    playAround: () => told.push('playAround'),
  };
  return player;
}

let line: ReturnType<typeof fake>;
let monitor: ReturnType<typeof fake>;
/** As the monitor does when a file is opened in it: until then it is empty, or shows the one before. */
let shown: Project;

const film = ((): Project => {
  const track = makeTrack('video', 0);
  return applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), [
    { op: 'addAsset', asset: FILE },
    { op: 'addAsset', asset: STILL },
    { op: 'addTrack', track },
    { op: 'addClip', clip: makeClip('video', track.id, { assetId: FILE.id, start: 0, duration: 90 }) },
  ]);
})();
let project = film;
const openIt = (asset: Asset) => {
  useUI.getState().set({ sourceAsset: asset.id });
  shown = sourceProject(asset, project.settings);
};
const marks = () => useUI.getState().sourceMarks[FILE.id];
const press = (key: string, init: object = {}) => {
  const e = { key, code: '', target: null, repeat: false, preventDefault: vi.fn(), ...init };
  return handleKey(e as unknown as KeyboardEvent);
};

beforeEach(() => {
  project = film;
  shown = emptyProject();
  line = fake(() => project);
  monitor = fake(() => shown);
  const players = [line, monitor];
  setCurrentSession({
    store: { get: () => project, isEmpty: () => false },
    player: line,
    players: () => players,
    hush: () => players.forEach((p) => p.pause()),
    getMeta: () => ({ player: line, monitor }),
  } as unknown as Session);
  useUI.getState().set({ sourceAsset: null, sourceCue: null, sourceMarks: {}, recording: null });
});
afterEach(() => setCurrentSession(null));

describe('the picture that is seen', () => {
  it('is that of the timeline until a file is open over it', () => {
    expect(seenPlayer()).toBe(line);
    expect(seenRate()).toBe(30);
    openIt(FILE);
    expect(seenPlayer()).toBe(monitor);
    expect(openFile()?.asset).toBe(FILE);
    expect(seenRate()).toBe(25);
    cmd.closeSource();
    expect(seenPlayer()).toBe(line);
  });

  it('is what plays, steps and loops', () => {
    openIt(FILE);
    cmd.togglePlay();
    cmd.step(1);
    cmd.shuttle(-1);
    cmd.creep(1);
    cmd.playAround();
    cmd.toggleLoop();
    expect(monitor.told).toEqual(['play', 'step 1', 'shuttle -1', 'creep 1', 'playAround', 'loop true']);
    expect(line.told).toEqual([]);
  });

  it('plays only once whatever sounds has been stopped, which is what K does with both', () => {
    line.playing = true;
    openIt(FILE);
    cmd.togglePlay();
    expect([line.told, monitor.told]).toEqual([['pause'], []]);
    line.playing = monitor.playing = true;
    press('k');
    handleKeyUp({ key: 'k', code: 'KeyK' } as KeyboardEvent);
    expect([line.playing, monitor.playing]).toEqual([false, false]);
  });

  it('goes to the ends of the file and to its marks, or for want of those to its ends', () => {
    openIt(FILE);
    cmd.goEnd();
    cmd.goStart();
    cmd.goToRange('out');
    cmd.goToRange('in');
    monitor.range = { in: 10, out: 20 };
    cmd.goToRange('out');
    cmd.goToRange('in');
    expect(monitor.told).toEqual([100, 0, 99, 0, 19, 10].map((f) => `seek ${f} heard`));
    expect(line.told).toEqual([]);
  });

  it('is all that is heard: the playhead of the timeline is moved behind it without a sound', () => {
    openIt(FILE);
    cmd.scrub(20);
    cmd.scrub(null);
    cmd.seek(30, false, true);
    expect(line.told).toEqual(['seek 20', 'scrub null', 'seek 30']);
    cmd.closeSource();
    line.told.length = 0;
    cmd.scrub(20);
    // Whoever does not ask to be heard is not: a press on the ruler goes somewhere to look.
    cmd.seek(30);
    cmd.seek(40, false, true);
    expect(line.told).toEqual(['scrub 20', 'seek 30', 'seek 40 heard']);
  });

  it('is where the person has put it once they take it somewhere, and nobody is followed any longer', () => {
    const { set } = useUI.getState();
    const level: SeqLevel = { seq: 'inside', via: null, frame: 0, range: null, scrollX: 0, ppf: 4 };
    for (const go of [() => cmd.scrub(20), () => cmd.seek(20)]) {
      set({ following: 7, seqPath: [level] });
      go();
      expect(useUI.getState().following).toBeNull();
      expect(useUI.getState().seqPath[0].moved).toBe(true);
    }
    for (const go of [() => cmd.step(1), () => cmd.creep(1)]) {
      set({ seqPath: [level] });
      go();
      expect(useUI.getState().seqPath[0].moved).toBe(true);
    }
    // Letting go of the playhead takes it nowhere.
    set({ following: 7, seqPath: [level] });
    cmd.scrub(null);
    expect(useUI.getState().following).toBe(7);
    expect(useUI.getState().seqPath[0].moved).toBeFalsy();
    set({ following: null, seqPath: [] });
  });

  it('has its playhead brought into sight where a key takes it, and leaves the timeline behind it alone', () => {
    const was = getTimelineWidth();
    setTimelineWidth(500);
    const scrolled = (go: () => void): boolean => {
      useUI.getState().set({ scrollX: 0, ppf: 4 });
      line.frame = 2000;
      go();
      return useUI.getState().scrollX > 0;
    };
    const keys = [() => cmd.step(1), () => cmd.creep(1), () => cmd.goToRange('out')];
    expect(scrolled(() => cmd.seek(2000))).toBe(true);
    expect(scrolled(() => cmd.seek(2000, false))).toBe(false);
    line.range = { in: 1900, out: 2001 };
    expect(keys.map(scrolled)).toEqual([true, true, true]);
    openIt(FILE);
    expect(keys.map(scrolled)).toEqual([false, false, false]);
    setTimelineWidth(was);
    useUI.getState().set({ scrollX: 0 });
  });

  it('goes to the marker or the keyframe beside it, heard, and stays where there is none', () => {
    const clip = Object.keys(project.clips)[0];
    const key = { t: 20, v: 1, e: 'linear' as const };
    project = applyEdits(film, [
      { op: 'setMarker', marker: { id: 'm', frame: 40, name: '', color: '#fff', note: '' } },
      { op: 'updateClip', id: clip, patch: { keyframes: { opacity: [key] } } },
    ]);
    useUI.getState().set({ selection: [clip] });
    for (const [go, at] of [
      [cmd.goToMarker, 40],
      [cmd.goToKeyframe, 20],
    ] as const) {
      line.told.length = 0;
      line.frame = 0;
      go(1);
      go(1);
      expect(line.told).toEqual([`seek ${at} heard`]);
    }
    useUI.getState().set({ selection: [] });
  });

  it('has nothing to play or to mark when it is a still', () => {
    openIt(STILL);
    cmd.togglePlay();
    cmd.shuttle(1);
    cmd.step(1);
    cmd.creep(1);
    cmd.markIn();
    cmd.markClip();
    cmd.playRange();
    expect([line.told, monitor.told]).toEqual([[], []]);
    expect(useUI.getState().sourceMarks).toEqual({});
  });
});

describe('marks', () => {
  it('are put on the file that is open, the frame that is seen included', () => {
    openIt(FILE);
    monitor.frame = 25;
    cmd.markIn();
    expect(marks()).toEqual({ in: 1, out: null, at: null });
    monitor.range = { in: 25, out: null };
    monitor.frame = 49;
    cmd.markOut();
    expect(marks()).toEqual({ in: 1, out: 2, at: null });
    expect(line.range).toBeNull();
    cmd.markClip();
    expect(marks()).toEqual({ in: 0, out: 4, at: null });
    cmd.clearRange();
    expect(marks()).toEqual({ in: null, out: null, at: null });
  });

  it('are said to whoever cannot see them, in the frames of what is marked', () => {
    const read = { textContent: '' };
    saidIn(read as HTMLElement);
    line.frame = 31;
    cmd.markIn();
    expect(read.textContent).toBe('In point at 00:00:01:01');
    openIt(FILE);
    monitor.frame = 49;
    cmd.markOut();
    expect(read.textContent).toBe('Out point at 00:00:01:24');
    monitor.range = { in: null, out: 50 };
    cmd.clearRange();
    expect(read.textContent).toBe('In and out cleared');
    // Said once more it is read once more, and with nothing to take away nothing is said.
    cmd.clearRange();
    expect(read.textContent).toBe('In and out cleared\u00a0');
    monitor.range = null;
    cmd.clearRange();
    expect(read.textContent).toBe('In and out cleared\u00a0');
    saidIn(null);
  });

  it('are put on the timeline by its own menu, whatever is seen', () => {
    openIt(FILE);
    line.frame = 12;
    monitor.frame = 40;
    cmd.markIn('line');
    expect(line.range).toEqual({ in: 12, out: null });
    expect(marks()).toBeUndefined();
    cmd.clearRange('line');
    expect(line.range).toBeNull();
  });

  it('are played from in to out, and a file without any from end to end', () => {
    openIt(FILE);
    monitor.frame = 60;
    cmd.playRange();
    expect(monitor.told).toEqual(['seek 0', 'play']);
    monitor.told.length = 0;
    monitor.range = { in: 10, out: 20 };
    cmd.playRange();
    expect(monitor.told).toEqual(['playRange']);
  });
});

describe('playing the timeline from its own menu', () => {
  it('closes the file that lies over it: what is played is what is seen', () => {
    line.range = { in: 10, out: 20 };
    for (const [play, told] of [
      [() => cmd.playRange('line'), 'playRange'],
      [() => cmd.playAround('line'), 'playAround'],
    ] as const) {
      line.told.length = 0;
      openIt(FILE);
      play();
      expect(useUI.getState().sourceAsset).toBeNull();
      expect(line.told).toEqual([told]);
    }
    expect(monitor.told).toEqual([]);
  });
});

describe('opening a file', () => {
  it('stops the timeline, and stands on the second that was asked for', () => {
    line.playing = true;
    cmd.openSource(FILE.id, 1.5);
    expect(line.told).toEqual(['pause']);
    expect(useUI.getState()).toMatchObject({
      sourceAsset: 'file',
      sourceCue: { assetId: 'file', time: 1.5 },
    });
    cmd.openSource(FILE.id);
    expect(useUI.getState().sourceCue).toBeNull();
  });

  it('waits until a recording is over, which is spoken over the timeline', () => {
    useUI.getState().set({ recording: { trackId: null, start: 0 } as never });
    line.playing = true;
    cmd.openSource(FILE.id);
    expect(useUI.getState().sourceAsset).toBeNull();
    expect(line.playing).toBe(true);
    expect(toast).toHaveBeenCalledWith('Stop the recording first.', 'info');
  });
});

describe('the keys of the monitor', () => {
  it('each run a command that is there', () => {
    for (const does of Object.values(MONITOR_KEYS))
      if (does)
        expect(
          COMMANDS.some(({ id }) => id === does.id),
          does.id,
        ).toBe(true);
  });

  it('close it, and do nothing to the clips behind it', () => {
    const add = vi.spyOn(cmd, 'addFromSource').mockImplementation(() => {});
    openIt(FILE);
    expect(press(',', { code: 'Comma' })).toBe(true);
    expect(press('.', { code: 'Period' })).toBe(true);
    expect(press('>', { code: 'Period', shiftKey: true })).toBe(true);
    expect(add.mock.calls).toEqual([['insert'], ['over'], ['free']]);
    add.mockRestore();
    const nudge = vi.spyOn(cmd, 'nudge').mockImplementation(() => {});
    expect(press('<', { code: 'Comma', shiftKey: true })).toBe(true);
    expect(nudge).not.toHaveBeenCalled();
    press('Escape');
    expect(useUI.getState().sourceAsset).toBeNull();
    press('<', { code: 'Comma', shiftKey: true });
    expect(nudge).toHaveBeenCalledOnce();
    nudge.mockRestore();
  });
});
