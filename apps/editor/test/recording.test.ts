import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSET_DEFAULTS, type Asset } from '@tandem/core';
import type { CaptureAsk, Recorded } from '@tandem/engine';
import { atStake } from '../src/session/leaving';
import { bringBack, keepRecording, openRecording, type RecordingHost } from '../src/state/recording';
import { clip, stage, track } from './watch-stage';

/** What the engine does is tried in the browser (e2e/engine-capture.spec.ts). Here it only answers. */
const forgotten: string[] = [];
const held: string[] = [];
let refuse: string | null = null;
let running: FakeRecording | null = null;
const { CaptureRefused } = await vi.hoisted(async () => ({
  CaptureRefused: class extends Error {},
}));
class FakeRecording {
  onNow = null;
  onGone = null;
  onEnd: ((r: Recorded) => void) | null = null;
  begun = false;
  begin(): void {
    this.begun = true;
  }
  stop = async (): Promise<Recorded> => recorded();
  cancelled = false;
  cancel = async (): Promise<void> => void (this.cancelled = true);
}
vi.mock('@tandem/engine', async (real) => ({
  ...(await real<typeof import('@tandem/engine')>()),
  CaptureRefused,
  Recording: {
    open: async (_ask: CaptureAsk) => {
      if (refuse) throw new CaptureRefused(refuse);
      return (running = new FakeRecording());
    },
  },
  forgetRecording: async (id: string) => void forgotten.push(id),
  withRecording: (id: string, work: () => Promise<unknown>) => {
    held.push(id);
    return work();
  },
  rescueRecording: async (id: string) => {
    if (id === 'gone') throw new CaptureRefused('This recording cannot be read any more.');
    return { ...recorded(), id, said: ['The recording was broken off. Its last few seconds are missing.'] };
  },
}));

const recorded = (said: string[] = []): Recorded => ({
  ...{ id: 'rec', seconds: 5, said },
  files: [
    { kind: 'screen', file: new File(['x'], 'screen.mkv'), seconds: 5, width: 1920, height: 1080 },
    { kind: 'microphone', file: new File(['y'], 'microphone.wav'), seconds: 5 },
  ],
});
const EMPTY: Recorded = { id: 'rec', seconds: 0, said: ['Nothing was recorded.'], files: [] };

function host(role?: 'viewer') {
  const s = stage([track('v1', 0), track('a1', 0)], [clip('one', 'v1', 0, 60)], role);
  const files: File[] = [];
  let asked = 0;
  const more = {
    /** Files the device has no room for. */
    full: false,
    left: false,
    files,
    media: {
      savesSettled: async () => {},
      // What is on the device is noted a moment later.
      get: () => ({ unsaved: more.full ? ('failed' as const) : asked++ < 5 ? ('saving' as const) : null }),
    },
    importFiles: (async (list, { step }) => {
      files.push(...list);
      const assets = list.map((f): Asset => {
        const video = f.type.startsWith('video');
        return {
          ...ASSET_DEFAULTS,
          ...{ id: f.name, name: f.name, kind: video ? 'video' : 'audio', duration: 5 },
          ...{ width: 1920, height: 1080, hasVideo: video, hasAudio: !video },
        };
      });
      s.store.commit(
        assets.map((asset) => ({ op: 'addAsset', asset })),
        { into: step },
      );
      return assets;
    }) as RecordingHost['importFiles'],
  };
  return Object.assign(s, more, { set: (full: boolean) => (more.full = full) });
}
beforeEach(() => {
  forgotten.length = held.length = 0;
  refuse = null;
  running = null;
});

describe('a recording that is over', () => {
  it('comes into the library and onto the timeline in one step, and is let go of where it was written', async () => {
    const s = host();
    const at = { seq: s.store.looking(), frame: 30 };
    const r = await keepRecording(s, recorded(), at);
    expect(r).toMatchObject({ done: true, stays: false, said: 'The recording is on the timeline.' });
    expect(s.files.map((f) => [f.name, f.type])).toEqual([
      ['Screen 1.mkv', 'video/x-matroska'],
      ['Microphone 1.wav', 'audio/wav'],
    ]);
    expect(r.ids.map((id) => s.p.clips[id].start)).toEqual([30, 30]);
    expect(s.p.clips.one.duration).toBe(60);
    expect(s.steps).toBe(1);
    expect(forgotten).toEqual(['rec']);
    // The next one gets the next number, for all of its files.
    s.store.commit([{ op: 'removeAsset', id: 'Screen 1.mkv' }]);
    await keepRecording(s, recorded(), at);
    expect(s.files.slice(2).map((f) => f.name)).toEqual(['Screen 2.mkv', 'Microphone 2.wav']);
    s.store.undoManager.undo();
    expect(Object.keys(s.p.assets)).not.toContain('Screen 2.mkv');
    expect(Object.values(s.p.clips).filter((c) => c.name?.includes('2'))).toEqual([]);
  });

  it('is only in the library when another timeline is open by now', async () => {
    const s = host();
    const r = await keepRecording(s, recorded(['The recording has ended.']), { seq: 'another', frame: 0 });
    expect(r.ids).toEqual([]);
    expect(r.said).toMatch(/^The recording has ended\. The recording is in the library\. Another timeline/);
    expect((await keepRecording(s, recorded(), null)).said).toBe('The recording is in the library.');
  });

  it('stays where it was written as long as the project does not have it on the device', async () => {
    const s = host();
    s.set(true);
    const r = await keepRecording(s, recorded(), null);
    expect(r).toMatchObject({ done: true, stays: true });
    expect(r.said).toMatch(/This device has no room for its copy in the project\./);
    const viewer = host('viewer');
    const no = await keepRecording(viewer, recorded(), null);
    expect(no).toMatchObject({ done: false, stays: true });
    expect(no.said).toMatch(
      /The recording stays on this device\. A project you may edit offers it to you\.$/,
    );
    expect(viewer.files).toEqual([]);
    expect(forgotten).toEqual([]);
    // Nothing is kept of nothing.
    expect(await keepRecording(s, EMPTY, null)).toMatchObject({ done: false, said: 'Nothing was recorded.' });
    expect(forgotten).toEqual(['rec']);
  });
});

describe('recording into a project that is left meanwhile', () => {
  it('stays where it was written', async () => {
    const s = host();
    const open = await openRecording(s, { screen: true });
    if ('said' in open) throw new Error(open.said);
    open.begin({ frame: 0 });
    const take = s.importFiles;
    s.importFiles = async (...given) => {
      const assets = await take(...given);
      s.left = true;
      return assets;
    };
    expect(await open.stop()).toMatchObject({ done: false, stays: true });
    expect(forgotten).toEqual([]);
    expect(held).toEqual(['rec']);
    expect(await keepRecording(s, recorded(), null)).toMatchObject({ done: false, stays: true });
    expect(s.files).toHaveLength(2);
  });
});

describe('recording into the project', () => {
  it('is not thrown away any more once it is on its way into the project', async () => {
    const s = host();
    const open = await openRecording(s, { screen: true });
    if ('said' in open) throw new Error(open.said);
    open.begin({ frame: 0 });
    running!.onEnd!(recorded());
    await open.cancel();
    expect(running!.cancelled).toBe(false);
    expect(await open.kept).toMatchObject({ done: true, stays: false });
  });

  it('lies where the playhead was when it was begun, and asks before the page is left meanwhile', async () => {
    const s = host();
    const open = await openRecording(s, { screen: true });
    if ('said' in open) throw new Error(open.said);
    expect(atStake()).not.toContain('recording');
    open.begin({ frame: 75 });
    expect(running!.begun).toBe(true);
    expect(atStake()).toContain('recording');
    const r = await open.stop();
    expect(r.ids.map((id) => s.p.clips[id].start)).toEqual([75, 75]);
    expect(atStake()).not.toContain('recording');
    expect(await open.kept).toBe(r);
  });

  it('is taken in as well when it ends by itself, and only once', async () => {
    const s = host();
    const open = await openRecording(s, { screen: true });
    if ('said' in open) throw new Error(open.said);
    open.begin({ frame: 0 });
    running!.onEnd!(recorded(['The screen is not shared any more, so the recording has ended.']));
    const r = (await open.kept)!;
    expect(r.said).toMatch(/^The screen is not shared any more, so the recording has ended\. /);
    expect(await open.stop()).toBe(r);
    expect(s.files).toHaveLength(2);
  });

  it('is not begun any more when the sharing was stopped during the countdown', async () => {
    const s = host();
    const open = await openRecording(s, { screen: true });
    if ('said' in open) throw new Error(open.said);
    running!.onEnd!({ ...EMPTY, said: ['The screen is not shared any more, so nothing was recorded.'] });
    open.begin({ frame: 0 });
    expect((await open.kept)!.said).toBe('The screen is not shared any more, so nothing was recorded.');
    expect(running!.begun).toBe(false);
    expect(atStake()).not.toContain('recording');
  });

  it('says why there is none', async () => {
    refuse = 'Nothing was shared, so nothing is recorded.';
    expect(await openRecording(host(), { screen: true })).toEqual({ said: refuse });
    refuse = null;
    expect(await openRecording(host('viewer'), { screen: true })).toHaveProperty('said');
    expect(running).toBeNull();
    const open = await openRecording(host(), { screen: true });
    if ('said' in open) throw new Error(open.said);
    open.begin({ frame: 0 });
    await open.cancel();
    expect(await open.kept).toBeNull();
    expect(atStake()).not.toContain('recording');
  });
});

describe('a recording that was left behind', () => {
  it('is taken in like any other, and says that its end is missing', async () => {
    const s = host();
    const r = await bringBack(s, 'old', { frame: 12 });
    expect(r.said).toBe(
      'The recording was broken off. Its last few seconds are missing. The recording is on the timeline.',
    );
    expect(s.p.clips[r.ids[0]].start).toBe(12);
    expect(forgotten).toEqual(['old']);
    expect(await bringBack(s, 'gone', null)).toMatchObject({
      ...{ done: false, stays: true, said: 'This recording cannot be read any more.' },
    });
    const gone = new AbortController();
    gone.abort();
    expect((await bringBack(s, 'gone', null, { signal: gone.signal })).said).toMatch(/^Stopped\./);
  });
});
