/** Slipping and sliding by keys: how far, what is said, what one undo takes back, and who may. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEdits, clipEnd, type Edit, type ProjectStore, type Role } from '@tandem/core';
import { setCurrentSession } from '../src/session/hooks';
import { cmd, LOCKED_TRACK } from '../src/state/commands';
import { showPair } from '../src/state/pair';
import { saidIn } from '../src/state/said';
import { handleKey } from '../src/state/shortcuts';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { compound, plain, storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
const notice = (): string => String(vi.mocked(toast).mock.lastCall?.[0] ?? '');
/** The line that is read out. */
const said = { textContent: '' };
let store: ProjectStore;
let player: ReturnType<typeof open>;

/** `b` over 200–260 and `c` over 260–320 on V1, `b` a second into its file, and `s`, the sound of `b`. */
function begin(edits: Edit[] = [], role: Role = 'owner'): void {
  const linked: Edit[] = [
    { op: 'updateClip', id: 'b', patch: { sourceIn: 1, linkId: 'pair' } },
    { op: 'updateClip', id: 's', patch: { sourceIn: 1, duration: 60, linkId: 'pair' } },
  ];
  store = storeOf(applyEdits(plain(), [...linked, ...edits]));
  player = open(store, 30, role);
  Object.assign(player, { showPair: vi.fn(), onFrame: () => () => {} });
}
const clip = (id: string) => store.get().clips[id];
const where = (id: string): string =>
  `${clip(id).start}-${clipEnd(clip(id))}@${clip(id).sourceIn.toFixed(2)}`;
const select = (...ids: string[]) => useUI.setState({ selection: ids });

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(toast).mockClear();
  said.textContent = '';
  saidIn(said as unknown as HTMLElement);
  useUI.setState({ selection: [], linkedSelection: true, preview: null, sourceAsset: null });
  begin();
});
afterEach(() => {
  showPair(null);
  vi.useRealTimers();
  saidIn(null);
  setCurrentSession(null);
  useUI.setState({ selection: [] });
});

describe('slipping', () => {
  it('shows another part of the file at the same place, picture and sound together, in one step', () => {
    select('b');
    cmd.slip(-10);
    expect([where('b'), where('s')]).toEqual(['200-260@1.33', '200-260@1.33']);
    expect(said.textContent).toBe('Slip: 10 frames later in the file');
    // Neither the clips beside it nor the playhead are touched.
    expect(where('c')).toBe('260-320@2.00');
    expect(player.frame).toBe(30);
    store.undo();
    expect([where('b'), where('s')]).toEqual(['200-260@1.00', '200-260@1.00']);
    expect(toast).not.toHaveBeenCalled();
  });

  it('goes as far as the file does, says so, and leaves no step behind when there is none', () => {
    select('b');
    cmd.slip(100);
    expect(where('b')).toBe('200-260@0.00');
    expect(said.textContent).toBe('Slip: 1 s earlier in the file, as far as it goes');
    const was = store.get();
    cmd.slip(1);
    expect(store.get()).toBe(was);
    expect(notice()).toBe('There is no more of the file on that side.');
    // What was read out before is not read out again as if it had happened once more.
    expect(said.textContent).toBe('Slip: 1 s earlier in the file, as far as it goes');
    store.undo();
    expect(where('b')).toBe('200-260@1.00');
  });

  it('keeps a pair in step where the sound has less of its file left', () => {
    begin([{ op: 'updateClip', id: 's', patch: { sourceIn: 0.5 } }]);
    select('b');
    cmd.slip(30);
    expect([where('b'), where('s')]).toEqual(['200-260@0.50', '200-260@0.00']);
  });

  it('takes every selected clip, and passes over what cannot be slipped', () => {
    begin([{ op: 'updateClip', id: 'a', patch: { sourceIn: 3, freeze: true } }]);
    select('a', 'c', 't');
    cmd.slip(-30);
    expect([where('a'), where('c'), where('t')]).toEqual(['100-160@3.00', '260-320@3.00', '200-260@0.00']);
    const was = store.get();
    select('a');
    cmd.slip(-1);
    expect(notice()).toBe('A frozen frame has nothing to slip.');
    select('t');
    cmd.slip(-1);
    expect(notice()).toBe('Only a clip with a file or a compound clip can be slipped.');
    select();
    cmd.slip(-1);
    expect(notice()).toBe('Select a clip to slip it.');
    expect(store.get()).toBe(was);
  });

  it('knows a compound clip from a file', () => {
    begin([{ op: 'updateClip', id: 'b', patch: { linkId: null } }]);
    compound(store, ['b', 'c'], 'Scene');
    const scene = Object.values(store.get().clips).find((c) => c.seqId && c.type === 'video')!;
    select(scene.id);
    cmd.slip(1);
    expect(notice()).toBe('There is no more of the compound clip on that side.');
  });
});

describe('sliding', () => {
  it('moves a clip between its neighbours, which give way, in one step', () => {
    begin([{ op: 'updateClip', id: 'c', patch: { duration: 60 } }]);
    select('c');
    const before = store.get();
    cmd.slide(-5);
    expect([where('b'), where('c')]).toEqual(['200-255@1.00', '255-315@2.00']);
    expect(said.textContent).toBe('Slide: −5 frames');
    expect(player.frame).toBe(30);
    store.undo();
    expect(store.get().clips).toEqual(before.clips);
  });

  it('stops where a neighbour is down to one frame, and says so', () => {
    select('c');
    cmd.slide(-500);
    expect(where('b')).toBe('200-201@1.00');
    expect(where('c')).toBe('201-261@2.00');
    expect(said.textContent).toBe('Slide: −1 s 29 frames, as far as it goes');
    const was = store.get();
    cmd.slide(-1);
    expect(store.get()).toBe(was);
    expect(notice()).toBe('It cannot slide any further that way.');
    expect(said.textContent).toBe('Slide: −1 s 29 frames, as far as it goes');
    select();
    cmd.slide(-1);
    expect(notice()).toBe('Select a clip to slide it.');
  });
});

describe('who may, and with what', () => {
  it('leaves a locked track alone, and says why', () => {
    begin([{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    useUI.setState({ linkedSelection: false });
    const was = store.get();
    for (const act of [() => cmd.slip(-1), () => cmd.slide(-1)]) {
      select('b');
      vi.mocked(toast).mockClear();
      act();
      expect(notice()).toBe(LOCKED_TRACK);
    }
    expect(store.get()).toBe(was);
  });

  it('is nothing for somebody who may only view', () => {
    begin([], 'viewer');
    const was = store.get();
    select('b');
    cmd.slip(-1);
    cmd.slide(-1);
    expect(store.get()).toBe(was);
    expect(player.showPair).not.toHaveBeenCalled();
  });

  it('has keys: Alt with comma and full stop, Ctrl for a slide, Shift for ten frames', () => {
    const press = (code: 'Comma' | 'Period', mods: { shiftKey?: boolean; [more: string]: unknown } = {}) => {
      const key = { Comma: [',', '<'], Period: ['.', '>'] }[code][mods.shiftKey ? 1 : 0];
      const e = { key, code, target: null, repeat: false, altKey: true, preventDefault: vi.fn(), ...mods };
      return handleKey(e as unknown as KeyboardEvent);
    };
    const ten = { shiftKey: true };
    const slides = { ctrlKey: true };
    select('b');
    press('Period');
    expect(where('b')).toBe('200-260@0.97');
    press('Period', ten);
    press('Comma');
    expect(where('b')).toBe('200-260@0.67');
    press('Comma', ten);
    expect(where('b')).toBe('200-260@1.00');
    // Held down, a key goes on.
    press('Comma', { repeat: true });
    expect(where('b')).toBe('200-260@1.03');
    select('c');
    press('Comma', slides);
    press('Comma', { ...slides, ...ten });
    expect(where('c')).toBe('249-309@2.00');
    press('Period', slides);
    press('Period', { ...slides, ...ten });
    expect(where('c')).toBe('260-320@2.00');
    // They are about the timeline, which is not to be seen behind the source monitor.
    ui().set({ sourceAsset: 'inner' });
    const was = store.get();
    expect(press('Comma')).toBe(true);
    expect(press('Period', { ...slides, ...ten })).toBe(true);
    expect(store.get()).toBe(was);
  });
});
