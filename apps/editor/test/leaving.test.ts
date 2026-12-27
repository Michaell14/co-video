/** What asks before a page or a project is left. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mayLeave, whyStay } from '../src/features/editor/leaveProject';
import { atStake, guardLeaving, type Stake } from '../src/session/leaving';
import { isUnkept, type SessionMeta } from '../src/session/session';
import { confirm } from '../src/ui/confirm';

vi.mock('../src/ui/confirm', () => ({ confirm: vi.fn(() => Promise.resolve(false)) }));

const offs: (() => void)[] = [];
const say = (stake: Stake | null): void => void offs.push(guardLeaving(() => stake));
afterEach(() => {
  for (const off of offs.splice(0)) off();
});

describe('leaving', () => {
  it('knows everything that is under way, once each, until it is over', () => {
    expect(atStake()).toEqual([]);
    say('import');
    say(null);
    say('export');
    say('import');
    expect(atStake()).toEqual(['import', 'export']);
    offs.splice(0).forEach((off) => off());
    expect(atStake()).toEqual([]);
  });

  it('a project asks only for what that takes with it', () => {
    // These go on, or are ended and kept, when another screen is shown.
    for (const stake of ['saving', 'import', 'recording', 'upload'] as const) say(stake);
    expect(whyStay()).toBeNull();
    say('export');
    expect(whyStay()).toMatchObject({ title: 'Stop the export?', danger: true });
    // What was done cannot be done again as an export can.
    say('unsaved');
    expect(whyStay()).toMatchObject({ title: 'Leave without your last changes?', danger: true });
    // A project file does not hold comments, and is no way to keep them.
    say('comments');
    expect(whyStay()).toMatchObject({ title: 'Leave without your last comments?', danger: true });
    expect(whyStay()?.message).not.toContain('project file');
  });
});

describe('a change that was made a moment before the project is left', () => {
  const { signal } = new AbortController();
  /** Something unsaved that has a moment to be over, and what ends that moment. */
  const unsaved = (isSaved: boolean): (() => void) => {
    let stake: Stake | null = 'unsaved';
    let end = (): void => {};
    const moment = new Promise<void>((resolve) => (end = resolve));
    offs.push(
      guardLeaving(
        () => stake,
        () => moment,
      ),
    );
    return () => {
      if (isSaved) stake = null;
      end();
    };
  };

  it('is not asked about when it is safe by then', async () => {
    const end = unsaved(true);
    const answer = mayLeave(signal);
    expect(answer).not.toBe(true);
    end();
    expect(await answer).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(mayLeave(signal)).toBe(true);
  });

  it('is asked about when it is not', async () => {
    const end = unsaved(false);
    const answer = mayLeave(signal);
    expect(confirm).not.toHaveBeenCalled();
    end();
    expect(await answer).toBe(false);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Leave without your last changes?', signal }),
    );
  });

  it('is not asked about any more when the person has gone somewhere else meanwhile', async () => {
    vi.mocked(confirm).mockClear();
    const gone = new AbortController();
    const end = unsaved(false);
    const answer = mayLeave(gone.signal);
    gone.abort();
    end();
    expect(await answer).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('what was done and is stored nowhere', () => {
  const meta = (m: Partial<SessionMeta>): SessionMeta =>
    ({
      role: 'owner',
      kept: 'failed',
      leftDevice: false,
      shared: false,
      notSaving: null,
      unwritten: false,
      ...m,
    }) as SessionMeta;
  const has = { shared: true, status: 'connected', behind: false } as const;

  it('is a project that this device does not take', () => {
    expect(isUnkept(meta({}))).toBe(true);
    expect(isUnkept(meta({ kept: 'saving' }))).toBe(false);
    expect(isUnkept(meta({ kept: 'saved' }))).toBe(false);
  });

  it('is not one that a server has, for as long as it does take it', () => {
    expect(isUnkept(meta(has))).toBe(false);
    // A line that looks open says nothing: what counts is what the server has said.
    expect(isUnkept(meta({ ...has, synced: true, behind: true }))).toBe(true);
    expect(isUnkept(meta({ ...has, status: 'offline' }))).toBe(true);
    expect(isUnkept(meta({ ...has, notSaving: 'It is full.' }))).toBe(true);
    expect(isUnkept(meta({ ...has, unwritten: true }))).toBe(true);
    // Nor does a server that a project was on once.
    expect(isUnkept(meta({ ...has, shared: false }))).toBe(true);
  });

  it('is a shared project that was deleted from this device, while its server is out of reach', () => {
    const left = { kept: 'saved', leftDevice: true } as const;
    expect(isUnkept(meta({ ...has, ...left }))).toBe(false);
    expect(isUnkept(meta({ ...has, ...left, behind: true }))).toBe(true);
  });

  it('is nothing of somebody who can only look, nor of a project that is not on the screen', () => {
    expect(isUnkept(meta({ shared: true, behind: true, role: 'viewer' }))).toBe(false);
    expect(isUnkept(meta({ shared: true, behind: true, role: 'commenter' }))).toBe(true);
    expect(isUnkept(meta({ unread: 'unread' }))).toBe(false);
    expect(isUnkept(meta({ offDevice: true }))).toBe(false);
    expect(isUnkept(meta({ denied: true }))).toBe(false);
    expect(isUnkept(meta({ movedTo: 'new' }))).toBe(false);
  });
});
