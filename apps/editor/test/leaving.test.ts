/** What asks before a page or a project is left. */
import { afterEach, describe, expect, it } from 'vitest';
import { whyStay } from '../src/features/editor/leaveProject';
import { atStake, guardLeaving, type Stake } from '../src/session/leaving';
import { isUnkept, type SessionMeta } from '../src/session/session';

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
      ...m,
    }) as SessionMeta;
  const connected = { shared: true, synced: true, status: 'connected' } as const;

  it('is a project that this device does not take', () => {
    expect(isUnkept(meta({}))).toBe(true);
    expect(isUnkept(meta({ kept: 'saving' }))).toBe(false);
    expect(isUnkept(meta({ kept: 'saved' }))).toBe(false);
  });

  it('is not one that a server has, for as long as it does take it', () => {
    expect(isUnkept(meta(connected))).toBe(false);
    expect(isUnkept(meta({ ...connected, status: 'offline' }))).toBe(true);
    expect(isUnkept(meta({ ...connected, synced: false }))).toBe(true);
    expect(isUnkept(meta({ ...connected, notSaving: 'It is full.' }))).toBe(true);
  });

  it('is a shared project that was deleted from this device, while its server is out of reach', () => {
    const left = { kept: 'saved', leftDevice: true } as const;
    expect(isUnkept(meta({ ...connected, ...left }))).toBe(false);
    expect(isUnkept(meta({ ...connected, ...left, status: 'offline' }))).toBe(true);
  });

  it('is nothing of somebody who can only look, nor of a project that is not on the screen', () => {
    expect(isUnkept(meta({ shared: true, role: 'viewer' }))).toBe(false);
    expect(isUnkept(meta({ shared: true, role: 'commenter' }))).toBe(true);
    expect(isUnkept(meta({ unread: 'unread' }))).toBe(false);
    expect(isUnkept(meta({ offDevice: true }))).toBe(false);
    expect(isUnkept(meta({ denied: true }))).toBe(false);
    expect(isUnkept(meta({ movedTo: 'new' }))).toBe(false);
  });
});
