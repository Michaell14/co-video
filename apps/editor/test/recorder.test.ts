import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptureAsk, CaptureKind, CaptureNow, Recorded } from '@tandem/engine';
import type { Session } from '../src/session/session';
import { moves } from '../src/session/moves';
import { begunIn } from '../src/state/recording';
import {
  cancelRecording,
  endTakes,
  recordWithout,
  startRecording,
  stopRecording,
  whyNoRecording,
} from '../src/state/recorder';
import { recorderNow, setRecorder } from '../src/state/recorderNow';
import { useUI } from '../src/state/ui';

/** The engine only answers here, and so does the keeping: both have tests of their own. */
class Fake {
  id = 'rec';
  onNow: ((now: CaptureNow) => void) | null = null;
  onGone: ((kind: CaptureKind, said: string) => void) | null = null;
  onEnd: ((r: Recorded) => void) | null = null;
  missing: { kind: CaptureKind; said: string }[] = [];
  begun = false;
  cancelled = false;
  roomMade = vi.fn();
  constructor(readonly ask: CaptureAsk) {}
  get kinds(): CaptureKind[] {
    const all = ['screen', 'computerSound', 'camera', 'microphone'] as const;
    return all.filter((k) => this.ask[k]);
  }
  picture = (): null => null;
  begin(): void {
    this.begun = true;
  }
  stop = async (): Promise<Recorded> => EMPTY;
  cancel = async (): Promise<void> => void (this.cancelled = true);
}
const EMPTY: Recorded = { id: 'rec', seconds: 0, said: ['Nothing was recorded.'], files: [] };
let rec: Fake;
let missing: Fake['missing'] = [];
/** Resolves what the browser is asked, when a test wants to come between. */
let answer: Promise<void> | null = null;
const beside: unknown[] = [];
let can: string | null = null;
let room = true;
vi.mock('@tandem/engine', async (real) => ({
  ...(await real<typeof import('@tandem/engine')>()),
  canCapture: () => ({ screen: can, camera: can, microphone: can, computerSound: can }),
  Recording: {
    open: async (ask: CaptureAsk) => {
      await answer;
      rec = new Fake(ask);
      rec.missing = missing;
      return rec;
    },
  },
  leftBehind: async () => [],
  forgetRecording: async () => {},
  writeBeside: async (id: string, what: unknown) => void beside.push([id, what]),
  withRecording: (_: string, fn: () => unknown) => fn(),
}));
vi.mock('../src/session/roomHere', async (real) => ({
  ...(await real<typeof import('../src/session/roomHere')>()),
  makeRoom: vi.fn(async () => room),
}));
const { makeRoom } = await import('../src/session/roomHere');

const MAY = { role: 'owner', readOnly: false } as never;
const session = {
  id: 'here',
  left: false,
  canEdit: true,
  getMeta: () => MAY,
  store: {
    looking: () => 'main',
    root: () => ({ settings: { name: 'Holiday' } }),
    get: () => ({ clips: { one: {} } }),
  },
} as unknown as Session;

const now = (of: Partial<CaptureNow>): CaptureNow => ({
  ...{ seconds: 1, size: 0, left: null, slow: false, levels: { microphone: 0.2 } },
  ...of,
});
const note = (): string | null => {
  const at = recorderNow();
  return at?.step === 'running' ? at.note : null;
};
/** Everything that waits for nothing but its turn. */
const settle = () => vi.advanceTimersByTimeAsync(0);

async function running(ask: CaptureAsk = { screen: true, microphone: true }): Promise<void> {
  await startRecording(session, ask);
  await vi.advanceTimersByTimeAsync(3000);
  expect(recorderNow()?.step).toBe('running');
}

beforeEach(async () => {
  vi.useFakeTimers();
  cancelRecording();
  await settle();
  setRecorder(null);
  missing = [];
  answer = null;
  can = null;
  room = true;
  beside.length = 0;
  vi.mocked(makeRoom).mockClear();
  useUI.getState().set({ recording: null });
});

describe('from the press on “Start” until it runs', () => {
  it('counts to three, and only then begins, at the project it is made for', async () => {
    void startRecording(session, { screen: true });
    expect(recorderNow()).toEqual({ step: 'asking' });
    await settle();
    expect(recorderNow()).toEqual({ step: 'counting', left: 3, kinds: ['screen'] });
    await vi.advanceTimersByTimeAsync(2500);
    expect(recorderNow()).toEqual({ step: 'counting', left: 1, kinds: ['screen'] });
    expect(rec.begun).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(rec.begun).toBe(true);
    // Without a sound in it there is no level.
    expect(recorderNow()).toEqual({ step: 'running', seconds: 0, level: null, note: null });
    expect(beside).toEqual([['rec', { project: 'here', name: 'Holiday', seq: 'main', frame: 0 }]]);
  });

  it('waits for a word when something is missing', async () => {
    missing = [{ kind: 'camera', said: 'No camera was found.' }];
    await startRecording(session, { screen: true, camera: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(recorderNow()).toEqual({ step: 'without', missing: ['No camera was found.'] });
    recordWithout();
    expect(recorderNow()?.step).toBe('counting');
  });

  it('is given up while the browser still asks, and lets go of what it was given then', async () => {
    let give!: () => void;
    answer = new Promise((r) => (give = r));
    const first = startRecording(session, { screen: true });
    cancelRecording();
    expect(recorderNow()).toBeNull();
    give();
    expect(await first).toBeNull();
    await settle();
    expect(rec.cancelled).toBe(true);
    expect(recorderNow()).toBeNull();
  });

  it('is given up while it is counted, and does not begin afterwards', async () => {
    await startRecording(session, { screen: true });
    await vi.advanceTimersByTimeAsync(1500);
    cancelRecording();
    await vi.advanceTimersByTimeAsync(5000);
    expect([rec.begun, rec.cancelled, recorderNow()]).toEqual([false, true, null]);
  });

  it('is one at a time', async () => {
    await running();
    expect(await startRecording(session, { screen: true })).toBe('Something is being recorded already.');
    expect(whyNoRecording(MAY)).toBe('Something is being recorded already.');
  });
});

describe('the line under the bar', () => {
  it('says that nothing is heard, until something is', async () => {
    await running();
    rec.onNow!(now({ seconds: 3, levels: { microphone: 0 } }));
    expect(note()).toBeNull();
    rec.onNow!(now({ seconds: 5, levels: { microphone: 0 } }));
    expect(note()).toBe('Nothing is heard from the microphone. Is it switched on?');
    rec.onNow!(now({ seconds: 6 }));
    expect(note()).toBeNull();
    // Whoever only pauses is not asked.
    rec.onNow!(now({ seconds: 60, levels: { microphone: 0 } }));
    expect(note()).toBeNull();
  });

  it('takes a microphone that gives nothing at all for a silent one, and none for none', async () => {
    await running();
    rec.onNow!(now({ seconds: 5, levels: {} }));
    expect(note()).toBe('Nothing is heard from the microphone. Is it switched on?');
    await stopRecording();
    await settle();
    await running({ screen: true });
    rec.onNow!(now({ seconds: 5, levels: {} }));
    expect(note()).toBeNull();
  });

  it('keeps for a while that the computer cannot keep up, and until the end what went away', async () => {
    await running();
    rec.onNow!(now({ slow: true }));
    await vi.advanceTimersByTimeAsync(3000);
    rec.onNow!(now({ seconds: 4 }));
    expect(note()).toMatch(/^This computer cannot keep up\./);
    await vi.advanceTimersByTimeAsync(6000);
    rec.onNow!(now({ seconds: 10 }));
    expect(note()).toBeNull();
    rec.onGone!('camera', 'The camera is gone.');
    rec.onNow!(now({ seconds: 11, slow: true }));
    await vi.advanceTimersByTimeAsync(60_000);
    rec.onNow!(now({ seconds: 71 }));
    expect(note()).toBe('The camera is gone.');
  });

  it('says how long there is room for before anything else, and makes some at the end of it', async () => {
    await running();
    rec.onGone!('camera', 'The camera is gone.');
    rec.onNow!(now({ left: 540 }));
    expect(note()).toBe('This device has room for about 9 minutes more.');
    rec.onNow!(now({ left: 700 }));
    expect(note()).toBe('The camera is gone.');
    expect(makeRoom).not.toHaveBeenCalled();
    rec.onNow!(now({ seconds: 20, left: 60 }));
    rec.onNow!(now({ seconds: 21, left: 59 }));
    expect(note()).toBe('This device has room for about a minute more.');
    await settle();
    expect(makeRoom).toHaveBeenCalledTimes(1);
    expect(rec.roomMade).toHaveBeenCalledTimes(1);
    // That was not enough. There is nothing more to be had, and it is not said that there was.
    room = false;
    rec.onNow!(now({ seconds: 26, left: 58 }));
    await settle();
    expect(makeRoom).toHaveBeenCalledTimes(2);
    expect(rec.roomMade).toHaveBeenCalledTimes(1);
  });
});

describe('the end of it', () => {
  it('frees the buttons once it is kept, also when it ended by itself', async () => {
    await running();
    rec.onEnd!(EMPTY);
    expect(recorderNow()).toEqual({ step: 'keeping' });
    expect(whyNoRecording(MAY)).toBe('The last recording is still being saved.');
    await settle();
    expect(recorderNow()).toBeNull();
    expect(whyNoRecording(MAY)).toBeNull();
  });

  it('comes with leaving the project, which waits until it is kept', async () => {
    expect(endTakes()).toBeNull();
    await running();
    let done = false;
    void endTakes()!.then(() => (done = true));
    expect(recorderNow()?.step).toBe('keeping');
    await settle();
    expect(done).toBe(true);
    // One that is only counted is not begun any more.
    await startRecording(session, { screen: true });
    expect(endTakes()).toBeNull();
    expect(rec.cancelled).toBe(true);
    await stopRecording();
    expect(recorderNow()).toBeNull();
  });
});

describe('why nothing can be recorded', () => {
  it('is said by what stands in the way first', () => {
    useUI.getState().set({ recording: { startFrame: 0, startedAt: 0 } });
    expect(whyNoRecording(MAY)).toBe('A voiceover is being recorded.');
    can = 'This browser cannot do that.';
    expect(whyNoRecording(MAY)).toBe('This browser cannot do that.');
  });
});

describe('where a recording was begun', () => {
  const whole = { project: 'p', name: 'Holiday', seq: 'main', frame: 45 };
  it('is known only when all of it was written down', () => {
    expect(begunIn({ beside: whole })).toEqual(whole);
    for (const wrong of [
      null,
      'text',
      [],
      {},
      { ...whole, frame: -1 },
      { ...whole, frame: 0.5 },
      { ...whole, name: 3 },
    ])
      expect(begunIn({ beside: wrong })).toBeNull();
  });

  it('goes along with a project that has another id since it was shared', () => {
    moves.leave('p', 'shared');
    expect(begunIn({ beside: whole })).toEqual({ ...whole, project: 'shared' });
    moves.forget('p');
  });
});
