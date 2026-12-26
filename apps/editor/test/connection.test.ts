import { describe, expect, it } from 'vitest';
import type { Role } from '@tandem/core';
import {
  awayTip,
  backNews,
  goneNews,
  lineLabel,
  lineTip,
  type Connection,
} from '../src/features/editor/connection';

const server = { full: 'the collaboration server', short: 'the server' };
const at = (more: Partial<Connection>): Connection => ({
  line: 'connected',
  been: true,
  settled: true,
  ...more,
});
const label = (more: Partial<Connection>, role: Role = 'editor'): string => lineLabel(at(more), role, server);

describe('the words for the connection of a shared project', () => {
  it('says that everything is synced only when the server has said so', () => {
    expect(label({})).toBe('All changes synced');
    expect(label({ settled: false })).toBe('Syncing…');
    expect(label({ settled: false }, 'owner')).toBe('Syncing…');
    expect(lineTip(at({ settled: false }), 'owner', server)).toBe(
      'Your changes are on their way to the server.',
    );
    expect(lineTip(at({}), 'owner', server)).toBeNull();
  });

  it('tells the first connection from one that is made again', () => {
    expect(label({ line: 'connecting', been: false })).toBe('Connecting…');
    expect(label({ line: 'connecting' })).toBe('Reconnecting…');
  });

  it('tells a viewer and a commenter as well, with their role behind it', () => {
    expect(label({}, 'viewer')).toBe('View-only access');
    expect(label({}, 'commenter')).toBe('Comment-only access');
    expect(label({ line: 'offline' })).toBe('Offline — changes will sync');
    expect(label({ line: 'offline' }, 'viewer')).toBe('Offline, showing the last state · view only');
    expect(label({ line: 'offline' }, 'commenter')).toBe('Offline — comments will sync · comment only');
    expect(label({ line: 'connecting' }, 'viewer')).toBe('Reconnecting… · view only');
    expect(label({ line: 'waiting' })).toBe('Waiting for the server — changes will sync');
    expect(label({ line: 'waiting' }, 'viewer')).toBe('Waiting for the server · view only');
    // A viewer makes nothing that could be on its way. A commenter makes comments.
    expect(label({ settled: false }, 'viewer')).toBe('View-only access');
    expect(label({ settled: false }, 'commenter')).toBe('Syncing… · comment only');
  });

  it('promises nothing to somebody who has nothing to send', () => {
    for (const line of ['offline', 'waiting', 'connecting'] as const) {
      expect(lineTip(at({ line }), 'viewer', server)).not.toMatch(/sync|kept/);
      expect(lineTip(at({ line }), 'editor', server)).toMatch(/Your changes are kept on this device/);
      expect(lineTip(at({ line }), 'commenter', server)).toMatch(/Your comments are kept on this device/);
    }
    expect(goneNews('viewer', server, true)).toBe(
      'The collaboration server cannot be reached right now. You see the project as it was when you were last connected.',
    );
    expect(backNews('viewer')).toBe('Connected again.');
  });

  it('says who has gone: this device, or the server', () => {
    expect(goneNews('editor', server, false)).toBe(
      'You are offline. Your changes stay on this device and sync later.',
    );
    expect(goneNews('commenter', server, true)).toBe(
      'The collaboration server cannot be reached right now. Your comments stay on this device and sync later.',
    );
    // What this device does not take does not stay on it, and is said elsewhere for as long as it is so.
    expect(goneNews('editor', server, false, true)).toBe('You are offline.');
    expect(goneNews('commenter', server, true, true)).toBe(
      'The collaboration server cannot be reached right now.',
    );
    const mia = { full: 'Mia’s computer', short: 'Mia’s computer' };
    expect(awayTip(false, true, false, mia)).toBe(
      'Mia’s computer is not reachable. Your changes are kept in this browser and sent when you are connected again.',
    );
    expect(awayTip(false, true, true, mia)).toBe('Mia’s computer is not reachable.');
    expect(backNews('owner')).toBe('Connected again. Your changes are synced.');
    expect(backNews('commenter')).toBe('Connected again. Your comments are synced.');
  });
});
