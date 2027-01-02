import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  MAIN,
  ProjectStore,
  deleteSequence,
  makeIndependent,
  innerFrameAt,
  isRefused,
  reaches,
  takeApart,
  viewOf,
  type Edit,
  type ID,
  type Refused,
  type Project,
  type ProjectStore as Store,
} from '@tandem/core';
import {
  enterSequence,
  followSequences,
  goToPeer,
  leaveSequence,
  notePlaced,
  rangeOfMain,
  removedNotice,
  retimedPath,
  selectedElsewhere,
  showsTheSame,
  unusedNotice,
} from '../src/state/sequences';
import { useUI, type SeqLevel } from '../src/state/ui';
import { setTimelineWidth } from '../src/state/view';
import { toast } from '../src/ui/core';
import { NOW, compound, deck, hostOf, staged } from './compound-stage';

// Coming back out by itself is said in a toast: here it is only noted.
vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));

/** A store on a document of its own that starts with everything `s` has, and hears of nothing after. */
function fork(s: Store): Store {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(s.doc), 'remote');
  return new ProjectStore(doc);
}

/** Hand `to` everything `from` has, as it arrives from someone else. */
const send = (from: Store, to: Store): void =>
  Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc), 'remote');

beforeEach(() => {
  setTimelineWidth(800);
  ui().set({ seqPath: [], selection: [], selectedTransition: null, preview: null, ppf: 4, scrollX: 0 });
});

afterEach(() => {
  vi.mocked(toast).mockClear();
  ui().set({ seqPath: [], selection: [], selectedTransition: null, preview: null, ppf: 4, scrollX: 0 });
});

describe('going into a compound clip', () => {
  it('goes to the frame the clip was showing under the playhead, and keeps the playhead where it is on screen', () => {
    const { store, seq, pic } = staged();
    // The clip is moved away from where it was made: frame 530 of the timeline shows frame 230 inside.
    store.commit([{ op: 'updateClip', id: pic, patch: { start: 500 } }]);
    const host = hostOf(store, deck(530));
    host.player.range = { in: 510, out: 600 };
    ui().set({
      scrollX: 1800,
      selection: ['a'],
      selectedTransition: { clipId: 'a', side: 'in' },
      preview: store.get(),
    });

    expect(enterSequence(host, seq, pic)).toBe(true);

    expect(store.looking()).toBe(seq);
    expect(store.get().seq).toBe(seq);
    expect(host.player.frame).toBe(230);
    expect(host.player.frame).toBe(innerFrameAt(store.root().clips[pic], 30, store.root()));
    // What was left behind is remembered, and the timeline that opens starts clean.
    expect(ui().seqPath).toEqual([
      { seq, via: pic, frame: 530, range: { in: 510, out: 600 }, scrollX: 1800, ppf: 4, fitted: false },
    ]);
    expect(host.player.range).toBeNull();
    expect(ui().selection).toEqual([]);
    expect(ui().selectedTransition).toBeNull();
    expect(ui().preview).toBeNull();
    // The playhead was 320 pixels into the view, and still is: 230 × 4 − 600.
    expect(ui().scrollX).toBe(600);
    expect(ui().ppf).toBe(4);
  });

  it('goes to where the contents begin when the playhead is not on the clip', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(100));
    expect(enterSequence(host, seq, pic)).toBe(true);
    expect(host.player.frame).toBe(200);
    // The playhead was 400 pixels into the view.
    expect(ui().scrollX).toBe(400);
  });

  it('brings a playhead that was out of view into it', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(1000));
    enterSequence(host, seq, pic);
    expect(host.player.frame).toBe(200);
    expect(ui().scrollX).toBe(200 * 4 - 120);
  });

  it('opens by the sequence alone from where no clip of it is at hand', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(230));
    expect(enterSequence(host, seq)).toBe(true);
    // Nothing says through which clip, so nothing says which frame of it the playhead was on.
    expect(host.player.frame).toBe(200);
    expect(ui().seqPath[0].via).toBeNull();

    host.player.seek(250);
    expect(leaveSequence(host)).toBe(true);
    expect(host.player.frame).toBe(230);
    expect(ui().selection).toEqual([]);
    expect(store.root().clips[pic]).toBeDefined();
  });

  it('does not take a clip that shows something else for the way in', () => {
    const { store, seq } = staged();
    const host = hostOf(store, deck(130));
    expect(enterSequence(host, seq, 'a')).toBe(true);
    expect(ui().seqPath[0].via).toBeNull();
    expect(host.player.frame).toBe(200);
  });

  it('follows the clip’s own clock for a clip that plays its contents at another speed', () => {
    const { store, seq, pic, snd } = staged();
    store.commit([{ op: 'updateClip', id: pic, patch: { speed: 2, duration: 60 } }]);
    const host = hostOf(store, deck(220));
    enterSequence(host, seq, pic);
    const inner = innerFrameAt(store.root().clips[pic], 20, store.root());
    expect(inner).toBe(240);
    expect(host.player.frame).toBe(inner);
    // A frame inside is not one frame of such a clip: the way back leads to where it began.
    host.player.seek(250);
    leaveSequence(host);
    expect(host.player.frame).toBe(220);
    expect(ui().selection).toEqual([pic, snd]);
  });

  it('is refused for the main timeline, for a sequence that is not there and for the one that is open', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(230));
    expect(enterSequence(host, MAIN)).toBe(false);
    expect(enterSequence(host, 'nothing')).toBe(false);
    expect(enterSequence(host, 'constructor')).toBe(false);
    expect(ui().seqPath).toEqual([]);
    expect(store.looking()).toBe(MAIN);
    expect(host.player.frame).toBe(230);

    enterSequence(host, seq, pic);
    const inside = { path: ui().seqPath, frame: host.player.frame };
    expect(enterSequence(host, seq, pic)).toBe(false);
    expect(ui().seqPath).toBe(inside.path);
    expect(host.player.frame).toBe(inside.frame);
  });

  it('works without a player: the viewer may not be up yet', () => {
    const { store, seq, pic } = staged();
    const host = { store, player: null };
    expect(enterSequence(host, seq, pic)).toBe(true);
    expect(store.looking()).toBe(seq);
    expect(ui().seqPath[0]).toMatchObject({ seq, via: pic, frame: 0, range: null });
    expect(leaveSequence(host)).toBe(true);
    expect(store.looking()).toBe(MAIN);
  });
});

describe('coming back out', () => {
  it('stays on the frame that is showing, and finds the timeline as it was left', () => {
    const { store, seq, pic, snd } = staged();
    store.commit([{ op: 'updateClip', id: pic, patch: { start: 500 } }]);
    const host = hostOf(store, deck(530));
    host.player.range = { in: 510, out: 600 };
    ui().set({ scrollX: 1800 });
    enterSequence(host, seq, pic);

    // Inside: the playhead moves, a range is marked, the view is zoomed and scrolled, a clip selected.
    host.player.seek(260);
    host.player.setRange({ in: 210, out: 250 });
    ui().set({ ppf: 8, scrollX: 50, selection: ['b'], preview: store.get() });

    expect(leaveSequence(host)).toBe(true);

    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    // Frame 260 inside is 60 frames into the clip, which begins at 500.
    expect(host.player.frame).toBe(560);
    expect(host.player.range).toEqual({ in: 510, out: 600 });
    expect(ui().ppf).toBe(4);
    expect(ui().scrollX).toBe(1800);
    expect(ui().selection).toEqual([pic, snd]);
    expect(ui().preview).toBeNull();
  });

  it('selects what a click on the clip it was gone into through would: its other half with it, or not', () => {
    const { store, seq, pic, snd } = staged();
    const host = hostOf(store, deck(230));
    enterSequence(host, seq, pic);
    leaveSequence(host);
    expect(ui().selection).toEqual([pic, snd]);
    // Gone into through the sound, that comes first: it is where the keyboard goes back to.
    enterSequence(host, seq, snd);
    leaveSequence(host);
    expect(ui().selection).toEqual([snd, pic]);
    // With linked selection off, a click selects one clip.
    ui().set({ linkedSelection: false });
    enterSequence(host, seq, pic);
    leaveSequence(host);
    expect(ui().selection).toEqual([pic]);
    ui().set({ linkedSelection: true });
    // Two halves that are not linked are two clips.
    store.commit([pic, snd].map((id) => ({ op: 'updateClip', id, patch: { linkId: null } })));
    enterSequence(host, seq, snd);
    leaveSequence(host);
    expect(ui().selection).toEqual([snd]);
  });

  it('goes back to where the playhead stood when the frame inside is not one the clip shows', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(100));
    enterSequence(host, seq, pic);
    // Left untouched, the playhead is on the first frame of the contents, where nobody put it.
    leaveSequence(host);
    expect(host.player.frame).toBe(100);

    host.player.seek(100);
    enterSequence(host, seq, pic);
    host.player.seek(150);
    leaveSequence(host);
    expect(host.player.frame).toBe(100);

    // One frame past the clip's last is not on it either.
    enterSequence(host, seq, pic);
    host.player.seek(320);
    leaveSequence(host);
    expect(host.player.frame).toBe(100);
  });

  it('keeps the place and the view of someone who only looked around inside', () => {
    const { store, seq, pic, snd } = staged();
    const host = hostOf(store, deck(900));
    host.player.range = { in: 880, out: 990 };
    // The playhead is out of view as well, and stays there.
    ui().set({ ppf: 5, scrollX: 40 });
    enterSequence(host, seq, pic);
    expect(host.player.frame).toBe(200);
    // Played, not put anywhere: on a frame that the clip does show.
    host.player.seek(260);
    leaveSequence(host);
    expect(host.player.frame).toBe(900);
    expect([ui().ppf, ui().scrollX]).toEqual([5, 40]);
    expect(host.player.range).toEqual({ in: 880, out: 990 });
    expect(ui().selection).toEqual([pic, snd]);
  });

  it('takes along the frame that the person put the playhead on themselves', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(900));
    enterSequence(host, seq, pic);
    host.player.seek(260);
    notePlaced();
    // Noted once: a step after the other changes nothing any more.
    const path = ui().seqPath;
    notePlaced();
    expect(ui().seqPath).toBe(path);
    leaveSequence(host);
    expect(host.player.frame).toBe(260);

    // Put back on the frame it was opened at, it stands where nobody needed it: as if untouched.
    host.player.seek(900);
    enterSequence(host, seq, pic);
    notePlaced();
    host.player.seek(200);
    leaveSequence(host);
    expect(host.player.frame).toBe(900);

    // Nothing is noted on the main timeline.
    notePlaced();
    expect(ui().seqPath).toEqual([]);
  });

  it('scrolls the timeline it returns to only as far as the playhead needs', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(210));
    enterSequence(host, seq, pic);
    host.player.seek(310);
    // 310 × 4 is 1240 pixels along: out of a view that is 800 wide and was not scrolled.
    leaveSequence(host);
    expect(host.player.frame).toBe(310);
    expect(ui().scrollX).toBe(1240 - 800 + 120);
  });

  it('leaves the timeline it returns to where it was while the playhead is in view, however near an edge', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(210));
    ui().set({ scrollX: 800 });
    enterSequence(host, seq, pic);
    host.player.seek(205);
    leaveSequence(host);
    expect(host.player.frame).toBe(205);
    expect(ui().scrollX).toBe(800);
    // One frame further it is out of view on that side.
    ui().set({ scrollX: 824 });
    enterSequence(host, seq, pic);
    host.player.seek(205);
    leaveSequence(host);
    expect(ui().scrollX).toBe(820 - 120);
  });

  it('selects nothing when the clip it went in through is gone', () => {
    const { store, seq, pic, snd } = staged();
    const host = hostOf(store, deck(230));
    enterSequence(host, seq, pic);
    host.player.seek(240);
    store.commit([
      { op: 'removeClip', id: pic },
      { op: 'removeClip', id: snd },
    ]);
    // The compound clip is still in the library, and still open.
    expect(store.looking()).toBe(seq);
    leaveSequence(host);
    expect(host.player.frame).toBe(230);
    expect(ui().selection).toEqual([]);
  });

  it('does nothing on the main timeline', () => {
    const { store } = staged();
    const host = hostOf(store, deck(42));
    ui().set({ selection: ['a'] });
    expect(leaveSequence(host)).toBe(false);
    expect(leaveSequence(host, 3)).toBe(false);
    expect(host.player.frame).toBe(42);
    expect(ui().selection).toEqual(['a']);
  });
});

describe('a compound clip inside a compound clip', () => {
  /** “Scene” moved to 500 on the main timeline, with `b` made into “Detail” inside it. */
  function nested() {
    const made = staged();
    const { store, seq, pic } = made;
    store.commit([{ op: 'updateClip', id: pic, patch: { start: 500 } }]);
    const host = hostOf(store, deck(530));
    enterSequence(host, seq, pic);
    const detail = compound(store, ['b'], 'Detail');
    return { ...made, host, detail: detail.seq, detailPic: detail.created[0] };
  }

  it('is gone into from the one it is in, and each level remembers its own timeline', () => {
    const { store, seq, pic, host, detail, detailPic } = nested();
    expect(host.player.frame).toBe(230);
    ui().set({ ppf: 6, scrollX: 900 });
    host.player.setRange({ in: 205, out: 255 });

    expect(enterSequence(host, detail, detailPic)).toBe(true);
    expect(store.looking()).toBe(detail);
    expect(host.player.frame).toBe(230);
    expect(ui().seqPath.map((l) => [l.seq, l.via, l.frame, l.ppf])).toEqual([
      [seq, pic, 530, 4],
      [detail, detailPic, 230, 6],
    ]);
    expect(ui().seqPath[1].range).toEqual({ in: 205, out: 255 });
    expect(host.player.range).toBeNull();

    // One step out: the timeline of “Scene”, as it was.
    host.player.seek(245);
    expect(leaveSequence(host)).toBe(true);
    expect(store.looking()).toBe(seq);
    expect(host.player.frame).toBe(245);
    expect(host.player.range).toEqual({ in: 205, out: 255 });
    expect(ui().ppf).toBe(6);
    expect(ui().selection).toEqual([detailPic]);
    expect(ui().seqPath).toHaveLength(1);
  });

  it('is left for the main timeline in one go, through every clip on the way', () => {
    const { store, pic, snd, host, detail, detailPic } = nested();
    enterSequence(host, detail, detailPic);
    host.player.seek(245);
    expect(leaveSequence(host, 2)).toBe(true);
    expect(store.looking()).toBe(MAIN);
    // Frame 245 of “Detail” is frame 245 of “Scene”, which the clip at 500 shows on its 45th frame.
    expect(host.player.frame).toBe(545);
    expect(ui().selection).toEqual([pic, snd]);
    expect(ui().ppf).toBe(4);
    expect(ui().seqPath).toEqual([]);
  });

  it('keeps the place on every timeline on the way that the person did not leave themselves', () => {
    const { store, seq, pic, host } = nested();
    leaveSequence(host);
    // From where the clip is not, into “Scene” and on into “Detail”, which is not under it there either.
    host.player.seek(40);
    enterSequence(host, seq, pic);
    expect(host.player.frame).toBe(200);
    const [title] = compound(store, ['t'], 'Words').created;
    store.commit([{ op: 'updateClip', id: title, patch: { start: 290 } }]);
    const words = store.get().clips[title].seqId!;
    enterSequence(host, words, title);
    // Played inside: back out in one go, the main timeline is as it was left.
    host.player.seek(230);
    leaveSequence(host, 2);
    expect(host.player.frame).toBe(40);

    // Placed inside “Words”: the frame is taken along, and counts as placed in “Scene” as well.
    enterSequence(host, seq, pic);
    enterSequence(host, words, title);
    host.player.seek(210);
    notePlaced();
    leaveSequence(host);
    expect(host.player.frame).toBe(300);
    leaveSequence(host);
    // “Scene” is shown from 500 on, and begins at its frame 200.
    expect(host.player.frame).toBe(600);

    // Placed in “Scene” only: what happens in “Words” is no reason to lose that place.
    host.player.seek(40);
    enterSequence(host, seq, pic);
    host.player.seek(215);
    notePlaced();
    enterSequence(host, words, title);
    host.player.seek(230);
    leaveSequence(host);
    expect(host.player.frame).toBe(215);
    leaveSequence(host);
    expect(host.player.frame).toBe(515);
  });

  it('is left in one go as it is step by step, whoever put the playhead where', () => {
    const { store, seq, pic, host, detail, detailPic } = nested();
    store.look(detail);
    const deep = compound(store, ['b'], 'Core');
    store.look(seq);
    leaveSequence(host);
    const steps: [ID, ID][] = [
      [seq, pic],
      [detail, detailPic],
      [deep.seq, deep.created[0]],
    ];
    const seen = new Set<string>();
    // Every way of having placed the playhead or not in each of the three, on the clip that is
    // gone into next and off it, and with the contents of the last one shown in part only.
    for (let way = 0; way < 128; way++) {
      const bit = (i: number): boolean => ((way >> i) & 1) === 1;
      const go = (out: () => void) => {
        ui().set({ seqPath: [], ppf: 4, scrollX: 3 });
        store.look(MAIN);
        host.player.seek(bit(0) ? 520 : 40);
        steps.forEach(([to, via], i) => {
          enterSequence(host, to, via);
          host.player.seek(bit(1 + 2 * i) ? 215 + i : 290 + i);
          if (bit(2 + 2 * i)) notePlaced();
          ui().set({ scrollX: 100 * (i + 1) });
        });
        out();
        return [host.player.frame, ui().scrollX, ui().selection, ui().seqPath, store.looking()];
      };
      for (const levels of [2, 3]) {
        const one = go(() => leaveSequence(host, levels));
        expect(one, `${way}, ${levels}`).toEqual(
          go(() => {
            for (let i = 0; i < levels; i++) leaveSequence(host);
          }),
        );
        seen.add(JSON.stringify(one.slice(0, 2)));
      }
    }
    expect(seen.size).toBeGreaterThan(6);
  });

  it('is left for the main timeline however many levels are asked for', () => {
    const { store, host, detail, detailPic } = nested();
    enterSequence(host, detail, detailPic);
    expect(leaveSequence(host, 9)).toBe(true);
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
  });

  it('opens no compound clip twice: asking for one that is open further out goes back to it', () => {
    const { store, seq, host, detail, detailPic } = nested();
    enterSequence(host, detail, detailPic);
    expect(enterSequence(host, seq)).toBe(true);
    expect(store.looking()).toBe(seq);
    expect(ui().seqPath.map((l) => l.seq)).toEqual([seq]);
    expect(ui().selection).toEqual([detailPic]);
  });
});

describe('a compound clip that stops existing while it is open', () => {
  it('puts the person back on the main timeline as they left it, and says which one went', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(230));
    host.player.range = { in: 100, out: 400 };
    ui().set({ ppf: 5, scrollX: 700 });
    const stop = followSequences(host);
    enterSequence(host, seq, pic);
    host.player.seek(250);
    ui().set({ ppf: 9, scrollX: 10, selection: ['b'], preview: store.get() });

    // Whoever made it takes that back.
    store.undo();

    expect(store.get().sequences[seq]).toBeUndefined();
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    expect(ui().selection).toEqual([]);
    expect(ui().preview).toBeNull();
    expect(host.player.frame).toBe(230);
    expect(host.player.range).toEqual({ in: 100, out: 400 });
    expect([ui().ppf, ui().scrollX]).toEqual([5, 700]);
    expect(said()).toEqual(['“Scene” was removed. You are back on the main timeline.']);
    stop();
  });

  it('does so when someone else deletes it, under the name it had last', () => {
    const { store, seq, pic } = staged();
    const other = fork(store);
    const host = hostOf(store, deck(230));
    const stop = followSequences(host);
    enterSequence(host, seq, pic);
    store.commit([{ op: 'updateSequence', id: seq, patch: { name: 'Opening' } }]);
    expect(said()).toEqual([]);

    send(store, other);
    other.commit(deleteSequence(other.get(), seq));
    send(other, store);

    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    expect(host.player.frame).toBe(230);
    expect(said()).toEqual(['“Opening” was removed. You are back on the main timeline.']);
    stop();
  });

  it('does so from any depth, whichever compound clip on the way went', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(230));
    const stop = followSequences(host);
    enterSequence(host, seq, pic);
    const detail = compound(store, ['b'], 'Detail');
    enterSequence(host, detail.seq, detail.created[0]);
    const other = fork(store);

    // The outer one goes, with every clip that showed it; the inner one is still in the library.
    other.commit(deleteSequence(other.get(), seq));
    send(other, store);
    expect(store.get().sequences[detail.seq]).toBeDefined();
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    expect(host.player.frame).toBe(230);
    expect(said()).toEqual(['“Scene” was removed. You are back on the main timeline.']);
    stop();
  });

  it('names the inner one when that is the one that went', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(230));
    const stop = followSequences(host);
    enterSequence(host, seq, pic);
    const detail = compound(store, ['b'], 'Detail');
    enterSequence(host, detail.seq, detail.created[0]);
    store.undo();
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    expect(said()).toEqual(['“Detail” was removed. You are back on the main timeline.']);
    stop();
  });

  it('leaves the person where they are for every other change, and after the watch has ended', () => {
    const { store, seq, pic } = staged();
    const host = hostOf(store, deck(230));
    const stop = followSequences(host);
    enterSequence(host, seq, pic);
    const path = ui().seqPath;
    store.commit([{ op: 'updateClip', id: 'a', patch: { start: 90 } }]);
    store.commit([{ op: 'updateClip', id: 'b', patch: { name: 'renamed' } }]);
    expect(ui().seqPath).toBe(path);
    expect(store.looking()).toBe(seq);
    expect(said()).toEqual([]);

    stop();
    store.commit(deleteSequence(store.get(), seq));
    expect(ui().seqPath).toBe(path);
    expect(said()).toEqual([]);
  });

  it('has a sentence for a compound clip whose name was never seen', () => {
    expect(removedNotice(undefined)).toBe(
      'The compound clip was removed. You are back on the main timeline.',
    );
    expect(removedNotice('Scene')).toBe('“Scene” was removed. You are back on the main timeline.');
    expect(removedNotice('Scene', true, 'Ada')).toBe('Ada removed “Scene”.');
    expect(removedNotice(undefined, true, 'Ada')).toBe('Ada removed the compound clip.');
  });
});

describe('following someone through compound clips', () => {
  /** “Outer” on the main timeline, with “Inner” in it and “Core” in that; “Aside” beside them. */
  function three() {
    const store = staged().store;
    const [inner, core, outer, aside] = ((): ID[] => {
      const scene = Object.keys(store.get().sequences).find((id) => id !== MAIN)!;
      store.look(scene);
      const deep = compound(store, ['b'], 'Core').seq;
      store.look(MAIN);
      const halves = Object.values(store.get().clips).filter((c) => c.seqId === scene);
      const around = compound(store, [...halves.map((c) => c.id), 'cap'], 'Outer').seq;
      return [scene, deep, around, compound(store, ['a'], 'Aside').seq];
    })();
    return { store, inner, core, outer, aside, host: hostOf(store, deck(230)) };
  }
  const path = (): ID[] => ui().seqPath.map((l) => l.seq);
  const outwards = (store: Store): void => {
    // Whatever is open further in lies inside what is open further out.
    const steps = path();
    expect(store.looking()).toBe(steps.at(-1) ?? MAIN);
    steps.forEach((seq, i) => {
      for (const later of steps.slice(i + 1)) expect(reaches(store.root(), later, seq)).toBe(false);
    });
  };

  it('keeps a way back that leads outwards, wherever they go', () => {
    const { store, host, inner, core, outer, aside } = three();
    expect(goToPeer(host, { seq: inner, playhead: 210 })).toBe(true);
    expect(path()).toEqual([inner]);
    // They step out: what is open here lies inside where they are now, and is left first.
    expect(goToPeer(host, { seq: outer, playhead: 220 })).toBe(true);
    expect(path()).toEqual([outer]);
    outwards(store);
    // Further in, the way there is kept, also when a step of it is left out.
    goToPeer(host, { seq: core, playhead: 225 });
    expect(path()).toEqual([outer, core]);
    goToPeer(host, { seq: inner, playhead: 225 });
    expect(path()).toEqual([outer, inner]);
    outwards(store);
    // Into one that has nothing to do with these.
    goToPeer(host, { seq: aside, playhead: 120 });
    expect(path()).toEqual([aside]);
    goToPeer(host, { seq: core, playhead: 210 });
    expect(path()).toEqual([core]);
    outwards(store);
    leaveSequence(host);
    expect(store.looking()).toBe(MAIN);
    expect(host.player.frame).toBe(230);
  });

  it('puts right a path that has come to be upside down', () => {
    const { store, host, inner, core, outer, aside } = three();
    enterSequence(host, inner);
    enterSequence(host, aside);
    // As it can be when clips move between compound clips while they are open.
    enterSequence(host, outer);
    expect(path()).toEqual([inner, aside, outer]);
    goToPeer(host, { seq: inner, playhead: 210 });
    expect(path()).toEqual([inner]);
    outwards(store);

    // Further in still: only the step that leads there from the main timeline is kept.
    enterSequence(host, aside);
    enterSequence(host, outer);
    expect(path()).toEqual([inner, aside, outer]);
    goToPeer(host, { seq: core, playhead: 210 });
    expect(path()).toEqual([inner, core]);
    outwards(store);
  });

  it('goes on to where they are when the open one is removed, and says only what is so', () => {
    const { store, host, outer, aside } = three();
    const peers = [{ clientId: 7, seq: aside as ID | undefined, playhead: 130 }];
    const stop = followSequences({ ...host, peers: { get: () => peers } });
    ui().set({ following: 7 });
    enterSequence(host, outer);
    store.commit(deleteSequence(store.get(), outer));
    expect(store.looking()).toBe(aside);
    expect(path()).toEqual([aside]);
    expect(host.player.frame).toBe(130);
    expect(said()).toEqual(['“Outer” was removed.']);
    vi.mocked(toast).mockClear();

    // They are on the main timeline by then, which is where the person goes as well.
    peers[0] = { clientId: 7, seq: undefined, playhead: 77 };
    store.commit(deleteSequence(store.get(), aside));
    expect(store.looking()).toBe(MAIN);
    expect(host.player.frame).toBe(77);
    expect(said()).toEqual(['“Aside” was removed.']);
    stop();
    ui().set({ following: null });
  });

  it('says where someone is who followed a person that has left', () => {
    const { store, host, outer } = three();
    const stop = followSequences({ ...host, peers: { get: () => [] } });
    ui().set({ following: 7 });
    enterSequence(host, outer);
    store.commit(deleteSequence(store.get(), outer));
    expect(said()).toEqual([removedNotice('Outer')]);
    stop();
    ui().set({ following: null });
  });
});

describe('a compound clip that nothing shows any more while it is open', () => {
  const NOTICE = '“Scene” is no longer used on any timeline. What you change here is not shown.';
  const done = <T extends object>(r: T | Refused): T => {
    if (isRefused(r)) throw new Error(r.refused);
    return r;
  };

  it('is said once when someone takes apart the last clip of it', () => {
    const { store, seq, pic } = staged();
    const other = fork(store);
    const host = hostOf(store, deck(230));
    const stop = followSequences(host);
    enterSequence(host, seq, pic);
    expect(said()).toEqual([]);
    other.commit(done(takeApart(other.get(), pic)).edits);
    send(other, store);
    expect(store.looking()).toBe(seq);
    expect(said()).toEqual([NOTICE]);
    // Working on, nothing more is said of it.
    store.commit([{ op: 'updateClip', id: 'b', patch: { name: 'on and on' } }]);
    expect(said()).toEqual([NOTICE]);
    // Put to use again and taken off again, it is news once more.
    other.undo();
    send(other, store);
    expect(said()).toEqual([NOTICE]);
    other.redo();
    send(other, store);
    expect(said()).toEqual([NOTICE, NOTICE]);
    stop();
  });

  it('is said when the clip is deleted, or shows a copy of its own from then on', () => {
    for (const how of ['delete', 'copy'] as const) {
      const { store, seq, pic, snd } = staged();
      const host = hostOf(store, deck(230));
      const stop = followSequences(host);
      enterSequence(host, seq, pic);
      store.commit(
        how === 'delete'
          ? [
              { op: 'removeClip', id: pic },
              { op: 'removeClip', id: snd },
            ]
          : done(makeIndependent(viewOf(store.root(), MAIN), pic, NOW)).edits,
      );
      expect(said(), how).toEqual([NOTICE]);
      stop();
      vi.mocked(toast).mockClear();
      ui().set({ seqPath: [] });
    }
  });

  it('is said when only something that is unused itself still shows it', () => {
    const { store, seq, pic, snd } = staged();
    const outer = compound(store, [pic, snd], 'Outer');
    const host = hostOf(store, deck(230));
    const stop = followSequences(host);
    enterSequence(host, outer.seq, outer.created[0]);
    enterSequence(host, seq, pic);
    store.commit(outer.created.map((id) => ({ op: 'removeClip', id })));
    expect(said()).toEqual([NOTICE]);
    // Out one step, the one that is open now is not used either, and that has not been said.
    leaveSequence(host);
    expect(said()).toEqual([NOTICE, unusedNotice('Outer')]);
    stop();
  });

  it('is no news for one that was opened unused, until it has been in use', () => {
    const { store, seq, pic, snd } = staged();
    const off: Edit[] = [
      { op: 'removeClip', id: pic },
      { op: 'removeClip', id: snd },
    ];
    store.commit(off);
    const host = hostOf(store, deck(230));
    const stop = followSequences(host);
    enterSequence(host, seq);
    store.commit([{ op: 'updateClip', id: 'b', patch: { name: 'changed' } }]);
    expect(said()).toEqual([]);
    store.undo();
    store.undo();
    expect(store.root().clips[pic]).toBeDefined();
    store.commit(off);
    expect(said()).toEqual([NOTICE]);
    vi.mocked(toast).mockClear();

    // The same for one that was in use the last time it was open, and is opened again unused.
    store.undo();
    leaveSequence(host);
    enterSequence(host, seq, pic);
    leaveSequence(host);
    store.commit(off);
    enterSequence(host, seq);
    store.commit([{ op: 'updateClip', id: 'b', patch: { name: 'once more' } }]);
    expect(said()).toEqual([]);
    stop();
  });

  it('does not speak of changes to someone who cannot make any', () => {
    const { store, seq, pic, snd } = staged();
    const host = { ...hostOf(store, deck(230)), canEdit: false };
    const stop = followSequences(host);
    enterSequence(host, seq, pic);
    store.commit([
      { op: 'removeClip', id: pic },
      { op: 'removeClip', id: snd },
    ]);
    expect(said()).toEqual(['“Scene” is no longer used on any timeline.']);
    stop();
  });
});

describe('what is the main timeline’s while a compound clip is open', () => {
  const level = (init: Partial<SeqLevel>): SeqLevel => ({
    seq: 's',
    via: null,
    frame: 0,
    range: null,
    scrollX: 0,
    ppf: 4,
    ...init,
  });

  it('is the range that was marked on it, not the one marked inside', () => {
    const inside = { in: 5, out: 9 };
    expect(rangeOfMain([], inside)).toBe(inside);
    expect(rangeOfMain([], null)).toBeNull();
    const main = { in: 100, out: 200 };
    expect(rangeOfMain([level({ range: main }), level({ range: { in: 1, out: 2 } })], inside)).toBe(main);
    expect(rangeOfMain([level({ range: null })], inside)).toBeNull();
  });

  it('is re-timed with the project when the frame rate changes', () => {
    const path = [
      level({ frame: 300, range: { in: 30, out: 90 }, ppf: 4, scrollX: 77 }),
      level({ seq: 't', via: 'c1', frame: 15, range: null, ppf: 8 }),
    ];
    // 30 to 60 frames a second: every frame count doubles, and a frame is half as wide.
    expect(retimedPath(path, 2)).toEqual([
      level({ frame: 600, range: { in: 60, out: 180 }, ppf: 2, scrollX: 77 }),
      level({ seq: 't', via: 'c1', frame: 30, range: null, ppf: 4 }),
    ]);
    // A range never closes to nothing.
    expect(retimedPath([level({ range: { in: 10, out: 11 } })], 0.4)[0].range).toEqual({ in: 4, out: 5 });
    expect(retimedPath([], 2)).toEqual([]);
    // So does the frame the inside was opened on, by which it is told that nobody moved off it.
    expect(retimedPath([level({ entered: 200, moved: true })], 2)).toEqual([
      level({ entered: 400, moved: true, ppf: 2 }),
    ]);
  });
});

describe('a selection and the timeline that is open', () => {
  it('counts as elsewhere the clips that went into a compound clip, and no others', () => {
    const { store, seq } = staged();
    const p = store.get();
    // `b` and `c` are inside now; `a` is here; `gone` is nowhere and may come back by an undo.
    expect(selectedElsewhere(p, ['a', 'b', 'gone', 'c'])).toEqual(['b', 'c']);
    store.look(seq);
    expect(selectedElsewhere(store.get(), ['a', 'b', 'gone'])).toEqual(['a']);
  });
});

describe('whether a change is one to what the open timeline shows', () => {
  /** The stage with a second compound clip, “Aside”, made of `a` and then taken off the timeline. */
  function withAside() {
    const made = staged();
    const aside = compound(made.store, ['a'], 'Aside');
    made.store.commit(aside.created.map((id) => ({ op: 'removeClip', id }) as const));
    return { ...made, aside: aside.seq };
  }
  const change = (store: Store, work: () => void): [Project, Project] => {
    const before = store.get();
    work();
    return [before, store.get()];
  };
  const rename = (store: Store, id: ID): void =>
    store.commit([{ op: 'updateClip', id, patch: { name: `${id} again` } }]);

  it('is not for a change inside a compound clip that the timeline does not show', () => {
    const { store } = withAside();
    const [before, after] = change(store, () => rename(store, 'a'));
    expect(after).not.toBe(before);
    expect(showsTheSame(before, after)).toBe(true);
  });

  it('is for a change inside a compound clip that is on the timeline', () => {
    const { store } = withAside();
    const [before, after] = change(store, () => rename(store, 'b'));
    expect(showsTheSame(before, after)).toBe(false);
  });

  it('is for a change inside a compound clip that is reached through another', () => {
    const { store, seq } = withAside();
    store.look(seq);
    compound(store, ['b'], 'Detail');
    store.look(MAIN);
    const [before, after] = change(store, () => rename(store, 'b'));
    expect(showsTheSame(before, after)).toBe(false);
  });

  it('is not, from inside a compound clip, for a change on the main timeline', () => {
    const { store, seq } = withAside();
    store.look(seq);
    const [before, after] = change(store, () =>
      store.commit([{ op: 'updateClip', id: 'cap', patch: { start: 700 } }]),
    );
    expect(after).not.toBe(before);
    expect(showsTheSame(before, after)).toBe(true);
    // Its own clips are another matter.
    const [mine, moved] = change(store, () => rename(store, 'c'));
    expect(showsTheSame(mine, moved)).toBe(false);
  });

  it('is for the settings and the media, which every timeline shares', () => {
    const { store, seq } = withAside();
    store.look(seq);
    const [a, b] = change(store, () => store.commit([{ op: 'settings', patch: { name: 'Other' } }]));
    expect(showsTheSame(a, b)).toBe(false);
    const [c, d] = change(store, () =>
      store.commit([{ op: 'updateAsset', id: 'spare', patch: { name: 'spare-2.mp4' } }]),
    );
    expect(showsTheSame(c, d)).toBe(false);
  });

  it('is for another timeline being opened', () => {
    const { store, seq } = withAside();
    const [before, after] = change(store, () => store.look(seq));
    expect(showsTheSame(before, after)).toBe(false);
    expect(showsTheSame(after, after)).toBe(true);
  });
});
