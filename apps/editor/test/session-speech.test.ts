/** Who listens to the files for where somebody speaks: one for the whole session, and each file once. */
import { emptyProject } from '@tandem/core';
import { describe, expect, it, vi } from 'vitest';
import { Session } from '../src/session/session';

/** What is told what, in order. */
const told: string[] = [];

vi.mock('@tandem/engine', async (original) => ({
  ...(await original<object>()),
  Player: class {
    speech: unknown = null;
    onFrame(): void {}
    subscribe(): void {}
    refreshAsset = (id: string): number => told.push(`player ${id}`);
  },
}));

/** As much of a session as has a player and files. */
function open() {
  const speech = { forget: (id: string) => told.push(`speech ${id}`) };
  return Object.assign(Object.create(Session.prototype) as object, {
    speech,
    loudness: { arrived: (id: string) => told.push(`loudness ${id}`) },
    store: { get: () => emptyProject() },
    thumbs: { refresh: (id: string) => told.push(`library ${id}`), pictures: { files: null } },
    meta: { player: null },
    previewResolver: () => async () => null,
    setMeta(patch: object) {
      Object.assign(this.meta, patch);
    },
  }) as unknown as {
    speech: object;
    attachCanvas(canvas: null): { speech: object };
    refreshMedia(id: string): void;
  };
}

describe('the one who knows where somebody speaks', () => {
  it('is the same for the player as for what is drawn of it', () => {
    const session = open();
    expect(session.attachCanvas(null).speech).toBe(session.speech);
  });

  it('forgets a file that has come anew, before the player asks for it again', () => {
    const session = open();
    session.attachCanvas(null);
    told.length = 0;
    session.refreshMedia('x');
    expect(told).toEqual(['library x', 'speech x', 'loudness x', 'player x']);
  });
});
