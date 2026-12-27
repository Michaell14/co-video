/** The clock of the computer set to another time while the server runs, and what is deleted by its age. */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { ClockWatch } from '../src/clock';
import { SilentPeer, sleep, useServers, waitFor } from './helpers';

const { start, connect } = useServers();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const realNow = Date.now.bind(Date);

afterEach(() => vi.restoreAllMocks());

/** Set the clock of the computer `ms` ahead of what it really is. The time since its start goes on. */
function setClock(ms: number): void {
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ms);
}

describe('the watch over the clock', () => {
  it('sees when the clock is put forward, and takes a sleeping computer for what it is', () => {
    let now = 1_000_000;
    let up = 5000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const watch = new ClockWatch(() => up);
    const pass = (ms: number, set = 0): number => {
      up += ms;
      now += ms + set;
      return watch.trustedSince();
    };
    // An hour of work, a night of sleep, and a clock that is kept right by seconds.
    expect(pass(HOUR)).toBe(-Infinity);
    expect(pass(9 * HOUR)).toBe(-Infinity);
    expect(pass(HOUR, 20_000)).toBe(-Infinity);
    expect(pass(HOUR, -20_000)).toBe(-Infinity);

    // Put forward by two days. That stays known, whatever time passes after it.
    const forward = pass(HOUR, 2 * DAY);
    expect(forward).toBe(now);
    expect(pass(HOUR)).toBe(forward);
    // Put back before that moment, which would otherwise lie in the time to come.
    const back = pass(HOUR, -3 * DAY);
    expect(back).toBe(now);
    expect(pass(HOUR)).toBe(back);
  });

  it('has nothing to say about a clock that is only put back', () => {
    let now = 1_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const watch = new ClockWatch(() => 0);
    now -= DAY;
    expect(watch.trustedSince()).toBe(-Infinity);
  });
});

describe('a clock that is put forward while the server runs', () => {
  it('does not take the file away that somebody has only just taken out of the project', async () => {
    const { api, server, dataDir } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    const client = await connect(api, project, 'project').whenSynced();
    const media = `/api/projects/${project.id}/media/asset_one`;
    const headers = { 'Upload-Offset': '0', 'Upload-Length': '4' };
    await api.fetch(media, { method: 'PUT', token: project.token, headers, body: 'film' });
    const notes = join(dataDir, 'projects', project.id, 'unreferenced.json');
    expect(await server.sweepUnusedMedia()).toBe(0);
    expect(existsSync(notes)).toBe(true);

    // The clock was two days behind, and is put right. An undo still finds its file.
    setClock(2 * DAY);
    expect(await server.sweepUnusedMedia()).toBe(0);
    client.doc.getMap('assets').set('asset_one', new Y.Map());
    await waitFor(() => !existsSync(notes), 'the note to be forgotten');
    expect((await api.fetch(media, { token: project.token })).status).toBe(200);

    // The grace period is counted from that moment, also for a server that is started later.
    client.doc.getMap('assets').delete('asset_one');
    const watcher = await connect(api, project, 'project').whenSynced();
    await waitFor(() => !watcher.doc.getMap('assets').has('asset_one'), 'the asset to be out again');
    expect(await server.sweepUnusedMedia()).toBe(0);
    setClock(4 * DAY);
    expect(await server.sweepUnusedMedia()).toBe(0);
    const { asset_one: since } = JSON.parse(await readFile(notes, 'utf8')) as { asset_one: number };
    expect(Math.abs(since - Date.now())).toBeLessThan(HOUR);
    expect(await server.sweepUnusedMedia(since + 23 * HOUR)).toBe(0);
    expect(await server.sweepUnusedMedia(since + 25 * HOUR)).toBe(1);
  });

  it('keeps an upload that is half there', async () => {
    const every = vi.spyOn(globalThis, 'setInterval');
    const { api, dataDir } = await start({ unusedMediaExpiryHours: 0 });
    const daily = every.mock.calls.filter(([, ms]) => ms === DAY).map(([run]) => run);
    expect(daily).toHaveLength(2);
    const project = await api.createProject();
    const headers = { 'Upload-Offset': '0', 'Upload-Length': '9' };
    const media = `/api/projects/${project.id}/media/asset_one`;
    const put = await api.fetch(media, { method: 'PUT', token: project.token, headers, body: 'half' });
    expect(put.status).toBe(204);
    const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    setClock(8 * DAY);
    for (const run of daily) run();
    // Nothing shows that it has looked and left everything alone, so it is given a moment.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(join(dataDir, 'projects', project.id, 'media', 'asset_one.part'))).toBe(true);
    expect(said).not.toHaveBeenCalled();
  });
});

describe('a clock that was ahead and is put back', () => {
  it('does not keep a file for as long as it was ahead', async () => {
    const { api, server, dataDir } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    const headers = { 'Upload-Offset': '0', 'Upload-Length': '4' };
    const media = `/api/projects/${project.id}/media/asset_one`;
    await api.fetch(media, { method: 'PUT', token: project.token, headers, body: 'film' });
    const notes = join(dataDir, 'projects', project.id, 'unreferenced.json');
    await writeFile(notes, JSON.stringify({ asset_one: Date.now() + 365 * DAY }));
    expect(await server.sweepUnusedMedia()).toBe(0);
    expect(await server.sweepUnusedMedia(Date.now() + 25 * HOUR)).toBe(1);
  });
});

describe('a clock that is put back while people are connected', () => {
  it('keeps nobody from being told that their changes are not taken', async () => {
    const { api } = await start();
    const project = await api.createProject();
    const viewer = await connect(api, project, 'project', await api.invite(project, 'viewer')).whenSynced();
    const told = (): number => viewer.controls.filter(({ type }) => type === 'readonly').length;
    viewer.map.set('title', 'Mine');
    await waitFor(() => told() === 1, 'the first notice');

    setClock(-HOUR);
    // Said at most once a second.
    await sleep(1100);
    viewer.map.set('title', 'Mine after all');
    await waitFor(() => told() === 2, 'the next one');
  });

  it('does not have the server end an hour later', async () => {
    const { api, server } = await start();
    const project = await api.createProject();
    // Neither of these ends by itself: a connection that does not answer, and half a request.
    const deaf = new SilentPeer(api.wsUrl(project.id, 'project', project.token), []);
    await waitFor(() => deaf.joined, 'the connection');
    const pending = request(`${api.base}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Length': '9' },
    });
    pending.on('error', () => undefined).flushHeaders();
    await sleep(100);

    // Again and again, as each of the two is waited for by itself, one after the other.
    let hours = 0;
    const began = performance.now();
    const back = setInterval(() => setClock(--hours * HOUR), 300);
    try {
      await server.close();
    } finally {
      clearInterval(back);
    }
    // The request would be given up by itself, some time after the server has given it up.
    expect(performance.now() - began).toBeLessThan(8000);
    deaf.destroy();
  }, 20_000);
});
