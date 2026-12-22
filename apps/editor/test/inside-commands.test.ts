/**
 * Commands run while a compound clip is open, and in a project that a newer version of Tandem has
 * changed: what means the open timeline works on it, what means the whole project works on the
 * main timeline, and what cannot be done says why.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAIN,
  SOUND_AT_NORMAL_SPEED,
  applyEdits,
  parseProjectFile,
  sequenceEnd,
  toEdl,
  tracksOf,
  type ProjectStore,
  type Role,
} from '@tandem/core';
import { readPresence } from '../src/session/presence';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { NEWER_NOTICE, accessNotice, mayEdit, refusalNotice } from '../src/state/access';
import { MAIN_ONLY, cmd } from '../src/state/commands';
import { markerEdits, rippleDeleteClips, rippleFollower } from '../src/state/edits';
import { enterSequence } from '../src/state/sequences';
import { retimeRefusal, reverseEdits } from '../src/state/timing';
import { useUI } from '../src/state/ui';
import { fitView, setTimelineWidth } from '../src/state/view';
import { toast } from '../src/ui/core';
import { deck, staged, type Deck } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));

/** As much of a session as the commands ask for: a store, a playhead, and who is asking. */
function open(store: ProjectStore, player: Deck, role: Role = 'owner', newer = false): Session {
  const meta = { role, newer, shared: false };
  const session = {
    store,
    player,
    getMeta: () => meta,
    get canEdit() {
      return mayEdit(meta);
    },
  } as unknown as Session;
  setCurrentSession(session);
  return session;
}

/** The stage with “Scene” open through its clip, the playhead 30 frames into it. */
function inside() {
  const made = staged();
  const player = deck(230);
  const session = open(made.store, player);
  enterSequence(session, made.seq, made.pic);
  expect(made.store.looking()).toBe(made.seq);
  return { ...made, player, session };
}

/** What a download hands the browser, kept here instead: the file's name and what is in it. */
function downloads(): { name: string; text: () => Promise<string> }[] {
  const saved: { name: string; text: () => Promise<string> }[] = [];
  let blob: Blob | null = null;
  vi.stubGlobal('document', {
    createElement: () => {
      const a = {
        href: '',
        download: '',
        click: () => {
          const held = blob!;
          saved.push({ name: a.download, text: () => held.text() });
        },
        remove: () => {},
      };
      return a;
    },
    body: { appendChild: () => {} },
  });
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
    blob = b as Blob;
    return 'blob:kept';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  return saved;
}

beforeEach(() => {
  vi.useFakeTimers();
  setTimelineWidth(800);
  ui().set({ seqPath: [], selection: [], selectedTransition: null, preview: null, ppf: 4, scrollX: 0 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.mocked(toast).mockClear();
  setCurrentSession(null);
  ui().set({ seqPath: [], selection: [], selectedTransition: null, preview: null, ppf: 4, scrollX: 0 });
});

describe('the exports, with a compound clip open', () => {
  it('writes the EDL of the main timeline and says what it leaves out', async () => {
    const { store } = inside();
    const saved = downloads();
    cmd.exportEdl();
    expect(saved.map((f) => f.name)).toEqual(['Stage.edl']);
    const edl = await saved[0].text();
    expect(edl).toBe(toEdl(store.root()));
    // The clip of the main timeline is in it; those inside the compound clip are not.
    expect(edl).toContain('outer.mp4');
    expect(edl).not.toContain('inner.mp4');
    expect(said()).toHaveLength(1);
    expect(said()[0]).toMatch(/^EDL exported: /);
    expect(said()[0]).toMatch(/ 1 compound clip is left out of the EDL\.$/);
  });

  it('writes the subtitles of the main timeline and says which titles it leaves out', async () => {
    const { store } = inside();
    const saved = downloads();
    // A title inside is selected: it names nothing on the main timeline.
    ui().set({ selection: ['t'] });
    cmd.exportSubtitles();
    expect(saved).toHaveLength(1);
    const srt = await saved[0].text();
    expect(srt).toContain('Outside');
    expect(srt).not.toContain('Inside');
    expect(said()).toHaveLength(1);
    expect(said()[0]).toMatch(/ 1 title inside a compound clip is left out of the subtitles\.$/);
    expect(store.looking()).not.toBe(MAIN);
  });

  it('saves the whole project to a file: every timeline, from the main one', async () => {
    const { store, seq } = inside();
    const saved = downloads();
    cmd.saveProjectFile();
    expect(saved.map((f) => f.name)).toEqual(['Stage.tandem']);
    const read = parseProjectFile(await saved[0].text())!;
    expect(read.seq).toBe(MAIN);
    expect(read).toEqual(store.root());
    expect(Object.keys(read.sequences[seq].clips).sort()).toEqual(['b', 'c', 's', 't']);
    expect(Object.keys(read.clips)).toEqual(Object.keys(store.root().clips));
  });
});

describe('captions from a file, with a compound clip open', () => {
  it('go onto the main timeline, and the person is told so', () => {
    const { store, seq } = inside();
    const before = store.get();
    cmd.importSubtitles(
      '1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,500\nThere\n',
    );
    expect(said()).toEqual(['Added 2 captions to the main timeline']);
    // The open timeline is as it was.
    expect(store.looking()).toBe(seq);
    expect(store.get().clips).toBe(before.clips);
    expect(store.get().tracks).toBe(before.tracks);
    // The main timeline has the captions on a track of their own, at their times.
    const root = store.root();
    const captions = tracksOf(root).video.find((t) => t.name === 'Captions')!;
    expect(captions.seq).toBe(MAIN);
    const cues = Object.values(root.clips)
      .filter((c) => c.trackId === captions.id)
      .sort((a, b) => a.start - b.start);
    expect(cues.map((c) => [c.text?.content, c.start, c.duration])).toEqual([
      ['Hello', 30, 30],
      ['There', 90, 45],
    ]);
  });

  it('are added without that remark on the main timeline', () => {
    const made = staged();
    open(made.store, deck(0));
    cmd.importSubtitles('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
    expect(said()).toEqual(['Added 1 captions']);
  });
});

describe('markers and comments, with a compound clip open', () => {
  it('are not added: they live on the main timeline', () => {
    const { store } = inside();
    cmd.addMarker();
    cmd.addMarker(250);
    expect(store.root().markers).toEqual({});
    expect(said()).toEqual([MAIN_ONLY, MAIN_ONLY]);
    expect(MAIN_ONLY).toBe('Markers and comments live on the main timeline. Go back to add one.');
  });

  it('are still added on the main timeline', () => {
    const made = staged();
    open(made.store, deck(250));
    cmd.addMarker();
    expect(Object.values(made.store.get().markers).map((m) => m.frame)).toEqual([250]);
    expect(said()).not.toContain(MAIN_ONLY);
  });

  it('are gone to on the main timeline, out of whatever is open', () => {
    const { store, player, pic } = inside();
    cmd.seekMain(410);
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    expect(player.frame).toBe(410);
    expect(ui().selection).toEqual([pic]);
    // On the main timeline it is a plain seek.
    cmd.seekMain(120);
    expect(player.frame).toBe(120);
  });

  it('are not moved by a ripple inside: no follower, and no marker edits', () => {
    const { store } = inside();
    store.commit([{ op: 'setMarker', marker: { id: 'm', frame: 300, name: '', color: '#f00', note: '' } }]);
    const p = store.get();
    const r = rippleDeleteClips(p, ['b']);
    expect(r.spans.length).toBeGreaterThan(0);
    expect(markerEdits(p, r.edits, r.spans)).toEqual([]);
    const follow = rippleFollower(p, r.edits, r.spans);
    expect([0, 199, 230, 300, 5000].map(follow)).toEqual([0, 199, 230, 300, 5000]);
    // The same ripple planned on a main timeline moves what stands after it.
    const main = applyEdits(store.root(), []);
    const out = rippleDeleteClips(main, ['a']);
    expect(rippleFollower(main, out.edits, out.spans)(300)).toBe(240);
    expect(markerEdits(main, out.edits, out.spans)).toHaveLength(1);
  });
});

describe('commands that go by the open timeline', () => {
  it('fit the contents of the compound clip, which do not begin at zero', () => {
    const { store, seq } = inside();
    cmd.zoomFit();
    expect(store.looking()).toBe(seq);
    const fitted = fitView(200, 320, 800);
    expect([ui().ppf, ui().scrollX]).toEqual([fitted.ppf, fitted.scrollX]);
    // 120 frames across the width, not the 460 of the main timeline.
    expect(ui().ppf).toBeGreaterThan(fitView(0, sequenceEnd(store.root()), 800).ppf);
  });

  it('select, step and end by the open timeline', () => {
    const { player } = inside();
    cmd.selectAll();
    expect([...ui().selection].sort()).toEqual(['b', 'c', 's', 't']);
    cmd.goEnd();
    expect(player.frame).toBe(320);
    cmd.prevEdit();
    expect(player.frame).toBe(260);
    cmd.prevEdit();
    expect(player.frame).toBe(200);
  });
});

describe('the speed of a compound clip’s sound', () => {
  it('is not changed, and the picture linked to it stays as it is too', () => {
    const { store, pic, snd } = staged();
    const p = store.get();
    expect(retimeRefusal(p, [pic, snd], 2)).toBe(SOUND_AT_NORMAL_SPEED);
    expect(retimeRefusal(p, [snd], { speed: 0.5 })).toBe(SOUND_AT_NORMAL_SPEED);
    expect(reverseEdits(p, [pic, snd], true)).toEqual([]);
    // Back to normal speed is never refused, and a plain clip is changed as before.
    expect(retimeRefusal(p, [pic, snd], 1)).toBeNull();
    expect(retimeRefusal(p, ['a'], 2)).toBeNull();
    expect(reverseEdits(p, ['a'], true)).toEqual([{ op: 'updateClip', id: 'a', patch: { reverse: true } }]);
  });

  it('is refused with its reason when asked for by command', () => {
    const { store, pic, snd } = staged();
    open(store, deck(230));
    ui().set({ selection: [pic, snd], linkedSelection: true });
    const before = store.get();
    cmd.setReverse(true);
    expect(store.get()).toBe(before);
    expect(said()).toEqual([SOUND_AT_NORMAL_SPEED]);
  });
});

describe('a project that a newer version of Tandem has changed', () => {
  it('is edited by nobody, and whoever could have edited it is told to reload', () => {
    expect(NEWER_NOTICE).toBe('This project was changed by a newer version of Tandem. Reload to edit it.');
    expect(mayEdit({ role: 'owner' })).toBe(true);
    expect(mayEdit({ role: 'editor', newer: false })).toBe(true);
    for (const role of ['owner', 'editor', 'commenter', 'viewer'] as const) {
      expect(mayEdit({ role, newer: true })).toBe(false);
    }
    expect(refusalNotice({ role: 'owner', newer: true })).toBe(NEWER_NOTICE);
    expect(refusalNotice({ role: 'editor', newer: true })).toBe(NEWER_NOTICE);
    // Someone who could not edit it anyway is told of their access: a reload would not change that.
    expect(refusalNotice({ role: 'viewer', newer: true })).toBe(accessNotice('viewer'));
    expect(refusalNotice({ role: 'commenter', newer: true })).toBe(accessNotice('commenter'));
    expect(refusalNotice({ role: 'viewer' })).toBe(accessNotice('viewer'));
  });

  it('refuses every edit at the one place edits are refused', async () => {
    const { store } = staged();
    const session = open(store, deck(130), 'owner', true);
    expect(session.canEdit).toBe(false);
    ui().set({ selection: ['a'] });
    const before = store.get();
    cmd.split();
    cmd.delete(false);
    cmd.addMarker();
    cmd.addTrack('video');
    cmd.setReverse(true);
    cmd.importSubtitles('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
    await cmd.replaceWithProjectFile();
    await cmd.normalizeLoudness();
    expect(store.get()).toBe(before);
    expect(said()).toEqual(Array.from({ length: 8 }, () => NEWER_NOTICE));
  });

  it('tells a viewer of their access, as in any project', () => {
    const { store } = staged();
    open(store, deck(130), 'viewer', true);
    ui().set({ selection: ['a'] });
    cmd.split();
    expect(said()).toEqual([accessNotice('viewer')]);
  });
});

describe('which compound clip someone has open, as it is read from the room', () => {
  const who = { user: { id: 'u1', name: 'Swift Otter', color: '#22d3ee' }, role: 'editor' };

  it('is the sequence they name', () => {
    expect(readPresence({ ...who, seq: 'kq3Zt0aPl9Xc' })?.seq).toBe('kq3Zt0aPl9Xc');
  });

  it('is the main timeline for a client that does not say: one from before compound clips', () => {
    const read = readPresence(who)!;
    expect(read.seq).toBeUndefined();
    expect('seq' in read).toBe(false);
  });

  it('is the main timeline for anything that is not the id of a sequence', () => {
    for (const seq of [MAIN, '', 'x'.repeat(65), 7, null, true, {}, [], ['a'], { id: 'a' }, NaN]) {
      const read = readPresence({ ...who, seq })!;
      expect('seq' in read, JSON.stringify(seq)).toBe(false);
      // The rest of what they say is still read.
      expect(read.user.id).toBe('u1');
    }
  });
});
