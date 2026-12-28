import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { ProjectInfo, VersionInfo } from '@tandem/core';
import {
  Api,
  SilentPeer,
  TestClient,
  awarenessFrame,
  content,
  rawGet,
  sleep,
  tempDir,
  upgradeStatus,
  useServers,
  waitFor,
} from './helpers';
import type { Project } from './helpers';

const { clients, start, connect } = useServers();

describe('tandem server', () => {
  // One server per group: keeps the groups independent (and far below the creation rate limit).
  let api: Api;
  let dataDir: string;
  const freshServer = (): void => {
    beforeAll(async () => {
      ({ api, dataDir } = await start());
    });
  };

  describe('http plumbing', () => {
    freshServer();

    it('reports health with security and CORS headers', async () => {
      const res = await api.fetch('/api/health');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        name: 'tandem',
        version: expect.stringMatching(/^\d+\.\d+\.\d+/),
        publicUrl: null,
        create: 'open',
      });
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
    });

    it('answers CORS preflights', async () => {
      const res = await api.fetch('/api/projects/whatever/media/whatever', {
        method: 'OPTIONS',
        headers: { Origin: 'https://editor.example', 'Access-Control-Request-Method': 'PUT' },
      });
      expect(res.status).toBe(204);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(res.headers.get('access-control-allow-methods')).toBe('GET,POST,PUT,HEAD,DELETE,OPTIONS');
      expect(res.headers.get('access-control-allow-headers')).toBe(
        'Authorization, Content-Type, Range, Upload-Offset, Upload-Length',
      );
      expect(res.headers.get('access-control-expose-headers')).toBe(
        'Upload-Offset, Upload-Complete, Content-Range, Accept-Ranges, Content-Length, Content-Type',
      );
      expect(res.headers.get('access-control-max-age')).toBe('86400');
    });

    it('uses JSON errors with proper status codes', async () => {
      const unknown = await api.fetch('/api/nope');
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toEqual({ error: expect.any(String) });
      expect(unknown.headers.get('access-control-allow-origin')).toBe('*');

      const wrongMethod = await api.fetch('/api/projects', { method: 'DELETE' });
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers.get('allow')).toContain('POST');

      const badJson = await api.fetch('/api/projects', { method: 'POST', body: '{nope' });
      expect(badJson.status).toBe(400);

      const tooBig = await api.fetch('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ name: 'x'.repeat(70_000) }),
      });
      expect(tooBig.status).toBe(413);

      // No static build is mounted in this server.
      expect((await api.fetch('/')).status).toBe(404);
    });
  });

  describe('auth', () => {
    freshServer();

    it('creates a project whose owner token opens it', async () => {
      const project = await api.createProject('My film');
      expect(project.id).toMatch(/^[A-Za-z0-9_-]{6,64}$/);

      const before = Date.now();
      const res = await api.fetch(`/api/projects/${project.id}`, { token: project.token });
      expect(res.status).toBe(200);
      const info = (await res.json()) as ProjectInfo;
      expect(info).toMatchObject({ id: project.id, role: 'owner' });
      expect(info.createdAt).toBeLessThanOrEqual(before);
      expect(info.updatedAt).toBeGreaterThanOrEqual(info.createdAt);

      // The token is also accepted as a query parameter.
      const viaQuery = await api.fetch(`/api/projects/${project.id}?t=${project.token}`);
      expect(viaQuery.status).toBe(200);

      const meta = JSON.parse(await readFile(join(dataDir, 'projects', project.id, 'meta.json'), 'utf8'));
      expect(meta).toMatchObject({ name: 'My film', createdAt: info.createdAt });
    });

    it('creates a project without a request body', async () => {
      const res = await api.fetch('/api/projects', { method: 'POST' });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ id: expect.any(String), token: expect.any(String) });
    });

    it('rejects missing, garbage and forged tokens with 401', async () => {
      const project = await api.createProject();
      const path = `/api/projects/${project.id}`;
      const [payload, signature] = project.token.split('.');

      expect((await api.fetch(path)).status).toBe(401);
      expect((await api.fetch(path, { token: 'garbage' })).status).toBe(401);
      expect((await api.fetch(path, { token: 'a.b.c' })).status).toBe(401);
      expect((await api.fetch(path, { token: `${payload}.` })).status).toBe(401);

      // Same payload, tampered signature.
      const flipped = signature.slice(0, -2) + (signature.endsWith('AA') ? 'BB' : 'AA');
      expect((await api.fetch(path, { token: `${payload}.${flipped}` })).status).toBe(401);

      // Self-made payload claiming ownership, signed with the wrong key / the original signature.
      const forged = Buffer.from(JSON.stringify({ p: project.id, r: 'owner', iat: 1 })).toString('base64url');
      expect((await api.fetch(path, { token: `${forged}.${signature}` })).status).toBe(401);

      const res = await api.fetch(path, { token: 'garbage' });
      expect(await res.json()).toEqual({ error: expect.any(String) });
    });

    it('accepts exactly one spelling of a token', async () => {
      const project = await api.createProject();
      const path = `/api/projects/${project.id}`;
      const [payload, signature] = project.token.split('.');
      // Node's base64url decoder would happily ignore all of these decorations.
      for (const variant of [
        `${project.token}A`,
        `${project.token}=`,
        `${project.token}!`,
        `${payload}.${signature.slice(0, -1)}`,
        `${payload}.${Buffer.from(signature, 'base64url').toString('base64')}`,
        `${payload}=.${signature}`,
        `x${project.token}`,
      ]) {
        expect((await api.fetch(`${path}?t=${encodeURIComponent(variant)}`)).status, variant).toBe(401);
      }
      expect((await api.fetch(`${path}?t=${encodeURIComponent(project.token)}`)).status).toBe(200);
    });

    it('never turns path tricks into file access', async () => {
      const project = await api.createProject();
      const t = `?t=${project.token}`;
      for (const path of [
        '/api/projects/../../secret',
        '/api/projects/..',
        `/api/projects/${project.id}/../${project.id}`,
        `/api/projects/${project.id}/media/..%2Fmeta.json${t}`,
        `/api/projects/${project.id}/media/../meta.json${t}`,
        `/api/projects/${project.id}/versions/..%2F..%2F..%2Fsecret${t}`,
        `/api/projects/${project.id}%2F..%2F..%2Fsecret${t}`,
        `/api/projects/${project.id}/media/meta.json${t}`,
        `/api//projects/${project.id}${t}`,
      ]) {
        const res = await rawGet(api.base, path);
        expect([400, 404], path).toContain(res.status);
        expect(JSON.parse(res.body), path).toEqual({ error: expect.any(String) });
      }
    });

    it('rejects a token issued for another project', async () => {
      const a = await api.createProject();
      const b = await api.createProject();
      expect((await api.fetch(`/api/projects/${b.id}`, { token: a.token })).status).toBe(401);
      expect((await api.fetch(`/api/projects/${a.id}`, { token: b.token })).status).toBe(401);
      expect((await api.fetch(`/api/projects/${a.id}`, { token: a.token })).status).toBe(200);
    });

    it('answers 404 when a genuine token points at a project that no longer exists', async () => {
      const project = await api.createProject();
      await rm(join(dataDir, 'projects', project.id), { recursive: true });
      const res = await api.fetch(`/api/projects/${project.id}`, { token: project.token });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: expect.any(String) });
      expect((await api.fetch(`/api/projects/${project.id}/versions`, { token: project.token })).status).toBe(
        404,
      );
      expect(await upgradeStatus(api.wsUrl(project.id, 'project', project.token))).toBe(404);
      // Still 401 for everybody else: the answer does not reveal which ids exist.
      expect((await api.fetch(`/api/projects/${project.id}`, { token: 'garbage' })).status).toBe(401);
    });

    it('validates project ids and does not reveal which projects exist', async () => {
      const project = await api.createProject();
      expect((await api.fetch('/api/projects/bad!id', { token: project.token })).status).toBe(400);
      expect((await api.fetch('/api/projects/abc', { token: project.token })).status).toBe(400);
      // A well-formed id that does not exist, without a token for it: indistinguishable from "wrong token".
      expect((await api.fetch('/api/projects/doesNotExist1234', { token: project.token })).status).toBe(401);
    });
  });

  describe('invites', () => {
    freshServer();

    it('lets owners and editors mint lower roles only', async () => {
      const project = await api.createProject();
      const path = `/api/projects/${project.id}`;

      const editor = await api.invite(project, 'editor');
      const commenter = await api.invite(project, 'commenter');
      const viewer = await api.invite(project, 'viewer', editor);
      const role = async (token: string) =>
        ((await (await api.fetch(path, { token })).json()) as ProjectInfo).role;
      expect(await role(editor)).toBe('editor');
      expect(await role(commenter)).toBe('commenter');
      expect(await role(viewer)).toBe('viewer');

      // Editors can invite editors, but nobody can mint an owner — not even the owner.
      expect((await api.json(`${path}/invites`, { role: 'editor' }, editor)).status).toBe(200);
      expect((await api.json(`${path}/invites`, { role: 'owner' }, editor)).status).toBe(403);
      expect((await api.json(`${path}/invites`, { role: 'owner' }, project.token)).status).toBe(403);

      // Viewers and commenters cannot mint anything.
      for (const token of [viewer, commenter]) {
        for (const wanted of ['viewer', 'commenter', 'editor', 'owner']) {
          expect((await api.json(`${path}/invites`, { role: wanted }, token)).status).toBe(403);
        }
      }

      expect((await api.json(`${path}/invites`, { role: 'admin' }, project.token)).status).toBe(400);
      expect((await api.json(`${path}/invites`, {}, project.token)).status).toBe(400);
      expect((await api.json(`${path}/invites`, { role: 'viewer' })).status).toBe(401);
    });
  });

  describe('realtime', () => {
    freshServer();

    it('refuses upgrades without a valid token, for unknown documents and for unknown projects', async () => {
      const project = await api.createProject();
      const other = await api.createProject();
      expect(await upgradeStatus(api.wsUrl(project.id, 'project', 'garbage'))).toBe(401);
      expect(await upgradeStatus(api.wsUrl(project.id, 'project', other.token))).toBe(401);
      expect(await upgradeStatus(`${api.base.replace('http', 'ws')}/ws/${project.id}/project`)).toBe(401);
      expect(await upgradeStatus(api.wsUrl(project.id, 'secrets', project.token))).toBe(404);
      expect(await upgradeStatus(api.wsUrl('bad!id', 'project', project.token))).toBe(404);
    });

    it('greets with the role and converges edits between clients', async () => {
      const project = await api.createProject();
      const editorToken = await api.invite(project, 'editor');
      const a = await connect(api, project, 'project').whenSynced();
      const b = await connect(api, project, 'project', editorToken).whenSynced();

      expect(a.controls[0]).toEqual({ type: 'hello', role: 'owner' });
      expect(b.controls[0]).toEqual({ type: 'hello', role: 'editor' });

      a.map.set('title', 'Rough cut');
      await waitFor(() => b.map.get('title') === 'Rough cut', 'a → b');
      b.map.set('fps', 24);
      a.doc.getArray<string>('clips').push(['intro', 'outro']);
      await waitFor(() => a.map.get('fps') === 24, 'b → a');
      await waitFor(() => b.doc.getArray('clips').length === 2, 'array a → b');

      // Concurrent edits to the same key resolve to the same value on both sides.
      a.map.set('contested', 'from a');
      b.map.set('contested', 'from b');
      await waitFor(
        () =>
          a.map.get('contested') === b.map.get('contested') &&
          Y.encodeStateVector(a.doc).join() === Y.encodeStateVector(b.doc).join(),
        'convergence',
      );
      expect(content(a.doc)).toEqual(content(b.doc));

      // A late joiner receives everything in the initial sync.
      const c = await connect(api, project, 'project', editorToken).whenSynced();
      expect(content(c.doc)).toEqual(content(a.doc));
      expect(content(c.doc)).toMatchObject({
        test: { title: 'Rough cut', fps: 24 },
        clips: ['intro', 'outro'],
      });
    });

    it('sends state to viewers but neither applies nor broadcasts their edits', async () => {
      const project = await api.createProject();
      const viewerToken = await api.invite(project, 'viewer');
      const owner = await connect(api, project, 'project').whenSynced();
      owner.map.set('title', 'Final');

      const viewer = await connect(api, project, 'project', viewerToken).whenSynced();
      expect(viewer.controls[0]).toEqual({ type: 'hello', role: 'viewer' });
      await waitFor(() => viewer.map.get('title') === 'Final', 'viewer receives state');
      // Answering the server's sync step 1 (with nothing new) is not an attempted write.
      expect(viewer.hasControl('readonly')).toBe(false);

      viewer.map.set('title', 'Vandalised');
      viewer.map.set('extra', true);
      // The server tells the viewer that the update was dropped…
      await waitFor(() => viewer.hasControl('readonly'), 'readonly notice');

      // …keeps relaying everyone else's edits to it…
      owner.map.set('later', 1);
      await waitFor(() => viewer.map.get('later') === 1, 'viewer still receives updates');

      // …and nobody else ever sees the viewer's change, live or after a fresh sync.
      expect(owner.map.get('title')).toBe('Final');
      expect(owner.map.has('extra')).toBe(false);
      const fresh = await connect(api, project, 'project').whenSynced();
      expect(fresh.map.toJSON()).toEqual({ title: 'Final', later: 1 });

      // Not even via the handshake: a reconnecting viewer offers its local edits in sync step 2.
      const offline = new Y.Doc();
      Y.applyUpdate(offline, Y.encodeStateAsUpdate(viewer.doc));
      const sneaky = connect(api, project, 'project', viewerToken);
      Y.applyUpdate(sneaky.doc, Y.encodeStateAsUpdate(offline), sneaky);
      await sneaky.whenSynced();
      await waitFor(() => sneaky.hasControl('readonly'), 'readonly notice for step 2');
      const verify = await connect(api, project, 'project').whenSynced();
      expect(verify.map.toJSON()).toEqual({ title: 'Final', later: 1 });
    });

    it('lets commenters write the review document but not the project document', async () => {
      const project = await api.createProject();
      const commenterToken = await api.invite(project, 'commenter');
      const viewerToken = await api.invite(project, 'viewer');

      const ownerReview = await connect(api, project, 'review').whenSynced();
      const commenterReview = await connect(api, project, 'review', commenterToken).whenSynced();
      commenterReview.map.set('comment', 'Tighten this cut');
      await waitFor(
        () => ownerReview.map.get('comment') === 'Tighten this cut',
        'commenter → owner on review',
      );

      // Viewers cannot write the review document either.
      const viewerReview = await connect(api, project, 'review', viewerToken).whenSynced();
      viewerReview.map.set('comment', 'nope');
      await waitFor(() => viewerReview.hasControl('readonly'), 'viewer readonly on review');

      const ownerProject = await connect(api, project, 'project').whenSynced();
      const commenterProject = await connect(api, project, 'project', commenterToken).whenSynced();
      ownerProject.map.set('title', 'Mine');
      await waitFor(() => commenterProject.map.get('title') === 'Mine', 'commenter reads project');
      commenterProject.map.set('title', 'Hijacked');
      await waitFor(() => commenterProject.hasControl('readonly'), 'commenter readonly on project');

      ownerProject.map.set('marker', 1);
      await waitFor(() => commenterProject.map.get('marker') === 1, 'owner → commenter');
      expect(ownerProject.map.get('title')).toBe('Mine');
      expect(ownerReview.map.get('comment')).toBe('Tighten this cut');
      // The two documents of a project are separate rooms.
      expect(ownerProject.map.has('comment')).toBe(false);
    });

    it('drops connections that send malformed frames', async () => {
      const project = await api.createProject();
      const good = await connect(api, project, 'project').whenSynced();
      const bad = await connect(api, project, 'project').whenSynced();
      good.map.set('safe', true);
      bad.send(Uint8Array.from([0, 2, 5, 1, 2])); // sync update whose payload is cut short
      await waitFor(() => bad.closed, 'bad client closed');
      expect(bad.hasControl('error')).toBe(true);

      const fresh = await connect(api, project, 'project').whenSynced();
      expect(fresh.map.toJSON()).toEqual({ safe: true });
    });

    it('relays awareness, including from viewers, and removes it on disconnect', async () => {
      const project = await api.createProject();
      const viewerToken = await api.invite(project, 'viewer');
      const a = await connect(api, project, 'project').whenSynced();
      const b = await connect(api, project, 'project').whenSynced();

      a.awareness.setLocalState({ user: { name: 'Ada' }, playhead: 12 });
      await waitFor(() => b.awareness.getStates().has(a.doc.clientID), 'a visible to b');
      // The role is the one of the token, added by the server.
      expect(b.awareness.getStates().get(a.doc.clientID)).toEqual({
        user: { name: 'Ada' },
        playhead: 12,
        role: 'owner',
      });

      a.awareness.setLocalStateField('playhead', 48);
      await waitFor(() => b.awareness.getStates().get(a.doc.clientID)?.playhead === 48, 'awareness update');

      // Someone joining later is told who is already there.
      const viewer = await connect(api, project, 'project', viewerToken).whenSynced();
      await waitFor(() => viewer.awareness.getStates().has(a.doc.clientID), 'a visible to late joiner');

      // Read-only users still show up in presence, as what they are whatever they claim to be.
      viewer.awareness.setLocalState({ user: { name: 'Vera' }, role: 'owner' });
      await waitFor(() => a.awareness.getStates().has(viewer.doc.clientID), 'viewer visible to a');
      await waitFor(() => b.awareness.getStates().has(viewer.doc.clientID), 'viewer visible to b');
      expect(a.awareness.getStates().get(viewer.doc.clientID)).toEqual({
        user: { name: 'Vera' },
        role: 'viewer',
      });

      // A socket that just disappears takes its presence with it.
      await a.close();
      await waitFor(() => !b.awareness.getStates().has(a.doc.clientID), 'a removed from b');
      await waitFor(() => !viewer.awareness.getStates().has(a.doc.clientID), 'a removed from viewer');
      expect(b.awareness.getStates().has(viewer.doc.clientID)).toBe(true);
    });

    it('refuses presence it could not relay, and keeps no part of such an update', async () => {
      const project = await api.createProject();
      const viewerToken = await api.invite(project, 'viewer');
      const owner = await connect(api, project, 'project').whenSynced();
      owner.awareness.setLocalState({ user: { name: 'Ada' } });
      const present = (client: TestClient): number[] => [...client.awareness.getStates().keys()];
      const joinAndListPresence = async (): Promise<number[]> => {
        const joiner = await connect(api, project, 'project').whenSynced();
        await waitFor(() => joiner.awareness.getStates().has(owner.doc.clientID), 'owner visible to joiner');
        return present(joiner);
      };

      // Valid JSON, but nested so deeply that writing it back out overflows the stack.
      const deep = '['.repeat(5000) + ']'.repeat(5000);
      const vandal = await connect(api, project, 'project', viewerToken).whenSynced();
      vandal.send(awarenessFrame([{ clientId: 4242, clock: 1, state: deep }]));
      await waitFor(() => vandal.closed, 'sender of a deep state closed');
      expect(vandal.hasControl('error')).toBe(true);

      // A sender that never completes the close handshake stays connected for a while. Nobody
      // who joins in the meantime may be affected by what it sent.
      const silent = new SilentPeer(api.wsUrl(project.id, 'project', viewerToken), [
        awarenessFrame([{ clientId: 4243, clock: 1, state: deep }]),
      ]);
      try {
        await waitFor(() => silent.heard('malformed message'), 'silent peer rejected');
        expect(await joinAndListPresence()).toEqual([owner.doc.clientID]);
      } finally {
        silent.destroy();
      }

      // An update is checked as a whole: a harmless entry ahead of a broken one is not kept either,
      // or it would stay behind as a presence that no connection owns.
      for (const broken of [deep, '{not json']) {
        const sneaky = await connect(api, project, 'project', viewerToken).whenSynced();
        sneaky.send(
          awarenessFrame([
            { clientId: 4244, clock: 1, state: '{"user":{"name":"Ghost"}}' },
            { clientId: 4245, clock: 1, state: broken },
          ]),
        );
        await waitFor(() => sneaky.closed, 'sender of a half-broken update closed');
        expect(await joinAndListPresence()).toEqual([owner.doc.clientID]);
      }
      expect(present(owner)).toEqual([owner.doc.clientID]);

      // Ordinary presence is untouched by the check: some nesting is fine, and brackets inside
      // strings (escaped quotes and all) are text, not structure.
      const viewer = await connect(api, project, 'project', viewerToken).whenSynced();
      const state = { user: { name: '\\"[{'.repeat(50) }, selection: [[{ ranges: [[1, 2]] }]] };
      viewer.awareness.setLocalState(state);
      await waitFor(() => owner.awareness.getStates().has(viewer.doc.clientID), 'viewer visible to owner');
      expect(owner.awareness.getStates().get(viewer.doc.clientID)).toEqual({ ...state, role: 'viewer' });

      // The limit itself: 32 levels pass, one more does not.
      const id = viewer.doc.clientID;
      const nested = (depth: number): string => `{"deep":${'['.repeat(depth - 1)}${']'.repeat(depth - 1)}}`;
      const depthSeen = (): number =>
        JSON.stringify(owner.awareness.getStates().get(id)?.deep ?? '').length / 2;
      viewer.send(awarenessFrame([{ clientId: id, clock: 100, state: nested(32) }]));
      await waitFor(() => depthSeen() === 31, '32 levels relayed');
      viewer.send(awarenessFrame([{ clientId: id, clock: 101, state: nested(33) }]));
      await waitFor(() => viewer.closed, 'sender of 33 levels closed');
      await waitFor(() => !owner.awareness.getStates().has(id), 'its presence left with it');

      // A state is an object. Anything else has no place for a name or a role.
      for (const odd of ['[]', '7', '"text"', 'true']) {
        const sender = await connect(api, project, 'project', viewerToken).whenSynced();
        sender.send(awarenessFrame([{ clientId: sender.doc.clientID, clock: 5, state: odd }]));
        await waitFor(() => sender.closed, `sender of the state ${odd} closed`);
      }
      expect(present(owner)).toEqual([owner.doc.clientID]);
    });
  });

  describe('media', () => {
    freshServer();

    const bytes = Buffer.alloc(300_000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + (i >> 8)) & 0xff;

    const put = (
      path: string,
      token: string,
      body: Uint8Array,
      offset: number,
      total: number,
      type = 'video/mp4',
    ) =>
      api.fetch(path, {
        method: 'PUT',
        token,
        headers: { 'Upload-Offset': String(offset), 'Upload-Length': String(total), 'Content-Type': type },
        body,
      });

    it('uploads in chunks, resumes from the stored offset and serves ranges', async () => {
      const project = await api.createProject();
      const editor = await api.invite(project, 'editor');
      const viewer = await api.invite(project, 'viewer');
      const path = `/api/projects/${project.id}/media/asset_0001`;

      expect((await api.fetch(path, { method: 'HEAD', token: editor })).status).toBe(404);
      // An uploader's probe gets "start at 0" instead of an error.
      const probe = await api.fetch(`${path}?probe`, { method: 'HEAD', token: editor });
      expect(probe.status).toBe(200);
      expect(probe.headers.get('upload-offset')).toBe('0');
      expect(probe.headers.get('upload-complete')).toBe('0');
      expect((await api.fetch(path, { token: editor })).status).toBe(404);

      // Chunk 1
      let res = await put(path, editor, bytes.subarray(0, 100_000), 0, bytes.length);
      expect(res.status).toBe(204);
      expect(res.headers.get('upload-offset')).toBe('100000');
      expect(res.headers.get('upload-complete')).toBe('0');

      // HEAD reports progress; the asset is not downloadable yet.
      res = await api.fetch(path, { method: 'HEAD', token: viewer });
      expect(res.status).toBe(200);
      expect(res.headers.get('upload-offset')).toBe('100000');
      expect(res.headers.get('upload-complete')).toBe('0');
      expect((await api.fetch(path, { token: editor })).status).toBe(404);

      // Wrong offsets (behind and ahead) → 409 with the offset to resume from; nothing is written.
      for (const wrong of [0, 150_000]) {
        res = await put(path, editor, bytes.subarray(wrong, wrong + 50_000), wrong, bytes.length);
        expect(res.status).toBe(409);
        expect(res.headers.get('upload-offset')).toBe('100000');
        expect(await res.json()).toEqual({ error: expect.any(String) });
      }

      // Chunk 2 and 3
      res = await put(path, editor, bytes.subarray(100_000, 250_000), 100_000, bytes.length);
      expect(res.status).toBe(204);
      expect(res.headers.get('upload-offset')).toBe('250000');
      expect(res.headers.get('upload-complete')).toBe('0');
      res = await put(path, editor, bytes.subarray(250_000), 250_000, bytes.length);
      expect(res.status).toBe(204);
      expect(res.headers.get('upload-offset')).toBe('300000');
      expect(res.headers.get('upload-complete')).toBe('1');

      // On disk: the asset and its metadata, no leftover .part
      const mediaDir = join(dataDir, 'projects', project.id, 'media');
      expect((await readdir(mediaDir)).sort()).toEqual(['asset_0001', 'asset_0001.json']);
      expect(JSON.parse(await readFile(join(mediaDir, 'asset_0001.json'), 'utf8'))).toMatchObject({
        size: 300_000,
        type: 'video/mp4',
        completedAt: expect.any(Number),
      });

      // HEAD when complete
      res = await api.fetch(path, { method: 'HEAD', token: viewer });
      expect(res.status).toBe(200);
      expect(res.headers.get('upload-offset')).toBe('300000');
      expect(res.headers.get('upload-complete')).toBe('1');
      expect(res.headers.get('content-length')).toBe('300000');
      expect(res.headers.get('content-type')).toBe('video/mp4');

      // Uploading to a complete asset confirms completion without touching the file.
      const before = await stat(join(mediaDir, 'asset_0001'));
      res = await put(path, editor, Buffer.from('different bytes'), 0, 15);
      expect(res.status).toBe(204);
      expect(res.headers.get('upload-offset')).toBe('300000');
      expect(res.headers.get('upload-complete')).toBe('1');
      const after = await stat(join(mediaDir, 'asset_0001'));
      expect(after.size).toBe(300_000);
      expect(after.mtimeMs).toBe(before.mtimeMs);

      // Full download (viewers may read; token via query string as a <video src> would)
      res = await api.fetch(`${path}?t=${viewer}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('video/mp4');
      expect(res.headers.get('content-length')).toBe('300000');
      expect(res.headers.get('accept-ranges')).toBe('bytes');
      expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);

      // bytes=a-b
      res = await api.fetch(path, { token: viewer, headers: { Range: 'bytes=1000-1999' } });
      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe('bytes 1000-1999/300000');
      expect(res.headers.get('content-length')).toBe('1000');
      expect(res.headers.get('accept-ranges')).toBe('bytes');
      expect(res.headers.get('content-type')).toBe('video/mp4');
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes.subarray(1000, 2000))).toBe(true);

      // bytes=a-
      res = await api.fetch(path, { token: viewer, headers: { Range: 'bytes=299990-' } });
      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe('bytes 299990-299999/300000');
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes.subarray(299_990))).toBe(true);

      // bytes=-n
      res = await api.fetch(path, { token: viewer, headers: { Range: 'bytes=-500' } });
      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe('bytes 299500-299999/300000');
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes.subarray(299_500))).toBe(true);

      // An end beyond the file is clamped.
      res = await api.fetch(path, { token: viewer, headers: { Range: 'bytes=299000-999999999' } });
      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe('bytes 299000-299999/300000');
      expect((await res.arrayBuffer()).byteLength).toBe(1000);

      // Unsatisfiable
      res = await api.fetch(path, { token: viewer, headers: { Range: 'bytes=300000-' } });
      expect(res.status).toBe(416);
      expect(res.headers.get('content-range')).toBe('bytes */300000');
      await res.arrayBuffer();

      // Delete (editor+)
      expect((await api.fetch(path, { method: 'DELETE', token: viewer })).status).toBe(403);
      expect((await api.fetch(path, { method: 'DELETE', token: editor })).status).toBe(204);
      expect((await api.fetch(path, { method: 'HEAD', token: editor })).status).toBe(404);
      expect(await readdir(mediaDir)).toEqual([]);
    });

    it('enforces roles, ids, required headers and the size limit', async () => {
      const project = await api.createProject();
      const viewer = await api.invite(project, 'viewer');
      const commenter = await api.invite(project, 'commenter');
      const base = `/api/projects/${project.id}/media`;
      const chunk = bytes.subarray(0, 1000);

      for (const token of [viewer, commenter]) {
        const res = await put(`${base}/asset_0002`, token, chunk, 0, 1000);
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: expect.any(String) });
      }
      expect((await api.fetch(`${base}/asset_0002`, { method: 'HEAD', token: project.token })).status).toBe(
        404,
      );
      expect((await put(`${base}/asset_0002`, '', chunk, 0, 1000)).status).toBe(401);

      // Invalid asset ids: too short, illegal characters, traversal attempts.
      for (const id of ['abc', 'has.dot.in.it', 'white%20space', '..%2F..%2Fsecret', 'x'.repeat(65)]) {
        expect((await put(`${base}/${id}`, project.token, chunk, 0, 1000)).status, id).toBe(400);
        expect((await api.fetch(`${base}/${id}`, { token: project.token })).status, id).toBe(400);
      }

      const noLength = await api.fetch(`${base}/asset_0002`, {
        method: 'PUT',
        token: project.token,
        headers: { 'Upload-Offset': '0' },
        body: chunk,
      });
      expect(noLength.status).toBe(400);
      const noOffset = await api.fetch(`${base}/asset_0002`, {
        method: 'PUT',
        token: project.token,
        headers: { 'Upload-Length': '1000' },
        body: chunk,
      });
      expect(noOffset.status).toBe(400);
      // More bytes than declared.
      expect((await put(`${base}/asset_0002`, project.token, chunk, 0, 999)).status).toBe(400);
      expect((await api.fetch(`${base}/asset_0002`, { method: 'HEAD', token: project.token })).status).toBe(
        404,
      );

      const { api: small } = await start({ maxUploadBytes: 1000 });
      const tiny = await small.createProject();
      const tinyPath = `/api/projects/${tiny.id}/media/asset_0003`;
      const tooBig = await small.fetch(tinyPath, {
        method: 'PUT',
        token: tiny.token,
        headers: { 'Upload-Offset': '0', 'Upload-Length': '1001' },
        body: chunk,
      });
      expect(tooBig.status).toBe(413);
      const fits = await small.fetch(tinyPath, {
        method: 'PUT',
        token: tiny.token,
        headers: { 'Upload-Offset': '0', 'Upload-Length': '1000' },
        body: chunk,
      });
      expect(fits.status).toBe(204);
      expect(fits.headers.get('upload-complete')).toBe('1');
    });

    it('keeps the bytes of an interrupted upload and lets a new request take over', async () => {
      const project = await api.createProject();
      const path = `/api/projects/${project.id}/media/asset_resume`;
      const offsetNow = async (): Promise<number> => {
        const res = await api.fetch(path, { method: 'HEAD', token: project.token });
        return res.status === 200 ? Number(res.headers.get('upload-offset')) : -1;
      };

      // A request that promises the whole file, delivers 40 % of it and then stalls.
      const url = new URL(api.base);
      const stalled = httpRequest({
        host: url.hostname,
        port: url.port,
        path,
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${project.token}`,
          'Upload-Offset': '0',
          'Upload-Length': String(bytes.length),
          'Content-Length': String(bytes.length),
          'Content-Type': 'video/mp4',
        },
      });
      const stalledEnded = new Promise<void>((resolve) => {
        stalled.on('error', () => resolve());
        stalled.on('close', () => resolve());
      });
      stalled.write(bytes.subarray(0, 120_000));
      // The server writes what it receives as it receives it.
      for (let i = 0; i < 300 && (await offsetNow()) !== 120_000; i++) await sleep(10);
      expect(await offsetNow()).toBe(120_000);

      // The client retries on a new connection while the old request is still open on the server.
      // The newcomer wins: the stalled request is aborted, its bytes are kept.
      let res = await put(path, project.token, bytes.subarray(120_000, 200_000), 120_000, bytes.length);
      expect(res.status).toBe(204);
      expect(res.headers.get('upload-offset')).toBe('200000');
      expect(res.headers.get('upload-complete')).toBe('0');
      await stalledEnded;

      // A connection that simply dies mid-chunk leaves a resumable prefix behind, too.
      const dying = httpRequest({
        host: url.hostname,
        port: url.port,
        path,
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${project.token}`,
          'Upload-Offset': '200000',
          'Upload-Length': String(bytes.length),
          'Content-Length': '100000',
        },
      });
      dying.on('error', () => undefined);
      dying.write(bytes.subarray(200_000, 230_000));
      for (let i = 0; i < 300 && (await offsetNow()) !== 230_000; i++) await sleep(10);
      dying.destroy();
      await sleep(30);
      expect(await offsetNow()).toBe(230_000);

      res = await put(path, project.token, bytes.subarray(230_000), 230_000, bytes.length);
      expect(res.status).toBe(204);
      expect(res.headers.get('upload-complete')).toBe('1');
      res = await api.fetch(path, { token: project.token });
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    });

    it('is not wedged by clients that hang up right after sending', async () => {
      const project = await api.createProject();
      const path = `/api/projects/${project.id}/media/asset_hangup`;
      const url = new URL(api.base);
      // Every four bytes of the chunk are their own number, so bytes that were stored twice or in
      // the wrong place show in what is served at the end. Bytes that are all alike would only
      // show a wrong length.
      const words = new Uint32Array(1024 * 1024);
      for (let i = 0; i < words.length; i++) words[i] = i;
      const big = Buffer.from(words.buffer);
      const whole = Buffer.concat([big, Buffer.alloc(10, 9)]);
      const total = whole.length;

      // Where the server says the upload stands. Until the asset is deleted at the end, nothing in
      // this test makes the server give up bytes it has stored, so it never names less than it has
      // named before.
      let named = 0;
      const standsAt = async (): Promise<number> => {
        const head = await api.fetch(path, { method: 'HEAD', token: project.token });
        // 404 means that nothing is stored yet.
        expect([200, 404]).toContain(head.status);
        const offset = head.status === 200 ? Number(head.headers.get('upload-offset')) : 0;
        expect(offset).toBeGreaterThanOrEqual(named);
        named = offset;
        return offset;
      };

      // What is left of the chunk is written in one go and the socket destroyed without waiting for
      // the response. Every one of these requests names an offset below the end of the chunk.
      let hangUps = 0;
      for (let attempt = 0; attempt < 3; attempt++) {
        const offset = await standsAt();
        if (offset >= big.length) break;
        hangUps++;
        await new Promise<void>((resolve) => {
          const socket = netConnect(Number(url.port), url.hostname, () => {
            socket.write(
              `PUT ${path} HTTP/1.1\r\nHost: ${url.host}\r\nAuthorization: Bearer ${project.token}\r\n` +
                `Upload-Offset: ${offset}\r\nUpload-Length: ${total}\r\nContent-Length: ${big.length - offset}\r\n\r\n`,
            );
            socket.write(big.subarray(offset), () => {
              socket.destroy();
              resolve();
            });
          });
          socket.on('error', () => resolve());
        });
      }

      // Whatever arrived is a clean prefix, and the asset can still be finished and deleted. The
      // test finishes it in two requests: first what is left of the chunk, which can be nothing,
      // then the last ten bytes. Before each it asks where the upload stands and sends from there,
      // and it asks again when a request did not go through. HEAD tells what is on disk at that
      // moment, and however often it gives the same answer, the requests that were hung up on may
      // not be done: one can still be waiting for its turn at the asset behind another that is
      // syncing to disk. Each of them can get in the way once, in each of two ways. It adds the
      // bytes it received after we asked, and our offset is refused with a 409 that names the new
      // one. Or it gets to the asset after our request and takes it over, as a newer PUT for an
      // asset does: ours is cut off without an answer unless the server has read it to the end, and
      // of what it carried the server keeps at most what it had read by then, which is nothing if
      // its turn at the asset had not come. (If that is still being written when we ask again, the
      // next offset is refused as well. The request that took over then finds its own offset out of
      // date and adds nothing, so there is still no more than one refusal for each hang-up.)
      //
      // An answer to a request of ours, 409 or 204, names what is stored at the end of that
      // request's turn at the asset, and every request that got to the asset before it is done by
      // then. One that was hung up on and gets there later adds nothing as long as the asset is not
      // deleted, because the asset has grown past the offset it named. So the asset is at rest from
      // an answer until we send again, and a HEAD in between has to name exactly what the answer
      // named. That is what the first request is for: its 204 says that the asset holds the chunk
      // and nothing else. Every request that was hung up on named an offset below the end of the
      // chunk, so none of them can add to an asset that holds the chunk, and HEAD, asked twice
      // before the last ten bytes go out, has to say so.
      //
      // The loop ends: a round that does not end it counts a refusal or a cut-off, or it is the one
      // round in which the first request is answered 204. One more refusal or cut-off than there
      // were hang-ups fails the test, and a request that is never answered runs into the time limit
      // of the test.
      let refused = 0;
      let cutOff = 0;
      // What the server can have at the most: the chunk, which is all that the hang-ups and our
      // first request carry, until a request with the last ten bytes is cut off. Of what that one
      // carried, any part may have been stored.
      let sent = big.length;
      // What the last answer named, as long as the asset is at rest there: -1 before the first
      // answer and after a cut-off.
      let restsAt = -1;
      // Whether the first request has had its 204.
      let chunkIn = false;
      let res: Response;
      for (;;) {
        const offset = await standsAt();
        expect(offset).toBeLessThanOrEqual(sent);
        if (restsAt >= 0) expect(offset).toBe(restsAt);
        const end = chunkIn ? total : big.length;
        const rest = whole.subarray(offset, end);
        // fetch rejects when the connection is cut before an answer came.
        const answer = await put(path, project.token, rest, offset, total).catch(() => null);
        if (answer === null) {
          expect(++cutOff).toBeLessThanOrEqual(hangUps);
          sent = end;
          restsAt = -1;
          continue;
        }
        res = answer;
        if (res.status === 409) {
          expect(++refused).toBeLessThanOrEqual(hangUps);
          restsAt = Number(res.headers.get('upload-offset'));
          expect(restsAt).toBeGreaterThan(offset);
          expect(restsAt).toBeLessThanOrEqual(sent);
          // Reading the body leaves nothing of the answer on its connection.
          expect(await res.json()).toEqual({ error: expect.any(String) });
          continue;
        }
        if (chunkIn) break;
        expect(res.status).toBe(204);
        expect(res.headers.get('upload-complete')).toBe('0');
        expect(res.headers.get('upload-offset')).toBe(String(big.length));
        restsAt = big.length;
        expect(await standsAt()).toBe(restsAt);
        chunkIn = true;
      }
      expect(res.status).toBe(204);
      expect(res.headers.get('upload-complete')).toBe('1');
      expect(res.headers.get('upload-offset')).toBe(String(total));
      const body = Buffer.from(await (await api.fetch(path, { token: project.token })).arrayBuffer());
      expect(body.equals(whole)).toBe(true);
      expect((await api.fetch(path, { method: 'DELETE', token: project.token })).status).toBe(204);
      // The finished asset is gone, and GET is the one to ask: it answers 404 as long as there is
      // no complete upload. HEAD may find a new part, because a request that was hung up on and
      // named offset 0 can get to the asset as late as this, and it rightly begins the upload anew.
      expect((await api.fetch(path, { token: project.token })).status).toBe(404);
    });

    it('stores empty assets and falls back to a safe content type', async () => {
      const project = await api.createProject();
      const path = `/api/projects/${project.id}/media/empty_asset`;
      const res = await put(path, project.token, new Uint8Array(0), 0, 0, 'text/html ;<script>');
      expect(res.status).toBe(204);
      expect(res.headers.get('upload-complete')).toBe('1');

      const get = await api.fetch(path, { token: project.token });
      expect(get.status).toBe(200);
      expect(get.headers.get('content-type')).toBe('application/octet-stream');
      expect(get.headers.get('content-length')).toBe('0');
      expect(get.headers.get('content-security-policy')).toBe('sandbox');
      expect((await get.arrayBuffer()).byteLength).toBe(0);
      expect((await api.fetch(path, { token: project.token, headers: { Range: 'bytes=0-0' } })).status).toBe(
        416,
      );
    });

    it('serves media as what it is and everything else as a file to save', async () => {
      const project = await api.createProject();
      const viewer = await api.invite(project, 'viewer');
      const page = Buffer.from(
        '<!doctype html><title>Sign in</title><a href="https://example.com">Sign in</a>',
      );
      const served = async (id: string, type: string, method = 'GET') => {
        const path = `/api/projects/${project.id}/media/${id}`;
        expect((await put(path, project.token, page, 0, page.length, type)).status).toBe(204);
        // By the query token, as a link opened in a browser tab would carry it.
        const res = await api.fetch(`${path}?t=${viewer}`, { method });
        expect(res.status).toBe(200);
        return res;
      };

      // What a browser plays or paints keeps its type, parameters and all.
      for (const type of [
        'video/mp4',
        'video/webm; codecs="vp9, opus"',
        'audio/ogg',
        'image/png',
        'image/jpeg',
        'image/webp',
        'image/avif',
        'image/gif',
      ]) {
        const res = await served(`media_${type.replace(/\W/g, '_')}`, type);
        expect(res.headers.get('content-type'), type).toBe(type);
        expect(res.headers.get('content-disposition'), type).toBeNull();
      }

      // What it would lay out as a document is a download, whatever the uploader called it.
      for (const type of [
        'text/html',
        'text/html; charset=utf-8',
        'application/xhtml+xml',
        'image/svg+xml',
        'application/pdf',
        'text/plain',
        'text/xml',
        'application/octet-stream',
        'image/pngx',
        'videox/mp4',
      ]) {
        for (const method of ['GET', 'HEAD']) {
          const res = await served(`other_${type.replace(/\W/g, '_')}`, type, method);
          expect(res.headers.get('content-type'), type).toBe('application/octet-stream');
          expect(res.headers.get('content-disposition'), type).toBe('attachment');
          expect(res.headers.get('x-content-type-options'), type).toBe('nosniff');
          if (method === 'GET') {
            expect(res.headers.get('content-security-policy'), type).toBe('sandbox');
            // The bytes are what was uploaded: the editor reads LUTs and the like from them.
            expect(Buffer.from(await res.arrayBuffer()).equals(page)).toBe(true);
          }
        }
      }
    });
  });

  describe('versions', () => {
    freshServer();

    it('creates, lists and serves versions of the project document', async () => {
      const project = await api.createProject();
      const editor = await api.invite(project, 'editor');
      const viewer = await api.invite(project, 'viewer');
      const path = `/api/projects/${project.id}/versions`;

      const client = await connect(api, project, 'project').whenSynced();
      client.map.set('title', 'v1');
      client.doc.getArray<number>('track').push([1, 2, 3]);
      const watcher = await connect(api, project, 'project', viewer).whenSynced();
      await waitFor(() => watcher.doc.getArray('track').length === 3, 'server has v1');

      expect(await (await api.fetch(path, { token: viewer })).json()).toEqual([]);

      let res = await api.json(path, { name: 'First cut', author: 'Ada' }, editor);
      expect(res.status).toBe(200);
      const first = (await res.json()) as VersionInfo;
      expect(first).toEqual({
        id: expect.stringMatching(/^[A-Za-z0-9_-]{6,64}$/),
        name: 'First cut',
        author: 'Ada',
        auto: false,
        createdAt: expect.any(Number),
      });
      const expectedState = content(client.doc);

      // Change the document, then take a second version.
      client.map.set('title', 'v2');
      await waitFor(() => watcher.map.get('title') === 'v2', 'server has v2');
      await sleep(5); // distinct createdAt
      res = await api.json(path, { name: 'Second cut' }, project.token);
      const second = (await res.json()) as VersionInfo;
      expect(second).toMatchObject({ name: 'Second cut', author: '', auto: false });

      // Newest first; readable by any role.
      const list = (await (await api.fetch(path, { token: viewer })).json()) as VersionInfo[];
      expect(list).toEqual([second, first]);

      // The binary is the document as it was when the version was taken.
      res = await api.fetch(`${path}/${first.id}`, { token: viewer });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      const restored = new Y.Doc();
      Y.applyUpdate(restored, new Uint8Array(await res.arrayBuffer()));
      expect(content(restored)).toEqual(expectedState);
      expect(expectedState).toMatchObject({ test: { title: 'v1' }, track: [1, 2, 3] });
      expect(restored.getMap('test').get('title')).toBe('v1');

      const latest = new Y.Doc();
      Y.applyUpdate(
        latest,
        new Uint8Array(await (await api.fetch(`${path}/${second.id}`, { token: viewer })).arrayBuffer()),
      );
      expect(content(latest)).toEqual(content(client.doc));
      expect(Y.encodeStateVector(latest)).toEqual(Y.encodeStateVector(client.doc));

      // Stored where the brief says.
      const dir = join(dataDir, 'projects', project.id);
      expect((await readdir(join(dir, 'versions'))).sort()).toEqual(
        [`${first.id}.bin`, `${second.id}.bin`].sort(),
      );
      expect(JSON.parse(await readFile(join(dir, 'versions.json'), 'utf8'))).toHaveLength(2);

      // Permissions and validation.
      expect((await api.json(path, { name: 'nope' }, viewer)).status).toBe(403);
      expect((await api.json(path, { name: 42 }, editor)).status).toBe(400);
      expect((await api.fetch(`${path}/unknownVersion`, { token: viewer })).status).toBe(404);
      expect((await api.fetch(`${path}/bad!id`, { token: viewer })).status).toBe(400);
      expect((await api.fetch(`${path}/${first.id}`)).status).toBe(401);
    });

    it('versions a project nobody is connected to', async () => {
      const project = await api.createProject();
      const res = await api.json(`/api/projects/${project.id}/versions`, { name: 'Empty' }, project.token);
      expect(res.status).toBe(200);
      const { id } = (await res.json()) as VersionInfo;
      const bin = await api.fetch(`/api/projects/${project.id}/versions/${id}`, { token: project.token });
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(await bin.arrayBuffer()));
      expect(Y.encodeStateAsUpdate(doc)).toEqual(Y.encodeStateAsUpdate(new Y.Doc()));
    });
  });
});

describe('automatic versions', () => {
  it('snapshots a changed project on a timer, and only when it changed', async () => {
    const { api } = await start({ autoSnapshotMs: 40 });
    const project = await api.createProject();
    const path = `/api/projects/${project.id}/versions`;
    const list = async () =>
      (await (await api.fetch(path, { token: project.token })).json()) as VersionInfo[];

    const client = await connect(api, project, 'project').whenSynced();
    await sleep(120);
    expect(await list()).toEqual([]); // nothing changed, nothing to snapshot

    client.map.set('n', 1);
    let versions: VersionInfo[] = [];
    for (let i = 0; i < 100 && versions.length === 0; i++) {
      await sleep(20);
      versions = await list();
    }
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ auto: true, name: 'Auto-save' });

    // Unchanged since the snapshot → no further versions.
    await sleep(150);
    expect(await list()).toHaveLength(1);

    const bin = await api.fetch(`${path}/${versions[0].id}`, { token: project.token });
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(await bin.arrayBuffer()));
    expect(doc.getMap('test').get('n')).toBe(1);
  });

  it('keeps at most 50 automatic versions and never prunes named ones', async () => {
    const { VersionStore, MAX_AUTO_VERSIONS } = await import('../src/versions');
    const { DiskSpace } = await import('../src/space');
    const { ProjectStore } = await import('../src/projects');
    const dataDir = await tempDir();
    await mkdir(join(dataDir, 'projects'), { recursive: true });
    const projects = new ProjectStore(dataDir);
    const versions = new VersionStore(projects, new DiskSpace(dataDir, 0, () => undefined));
    const { id } = await projects.create('p');

    const empty = { state: new Uint8Array([0, 0]), assets: [] };
    const named = await versions.create(id, { name: 'keep me', author: '', auto: false }, empty);
    const autos: VersionInfo[] = [];
    for (let i = 0; i < MAX_AUTO_VERSIONS + 5; i++) {
      autos.push(await versions.create(id, { name: 'Auto-save', author: '', auto: true }, empty));
    }
    const list = await versions.list(id);
    expect(list.filter((v) => v.auto)).toHaveLength(MAX_AUTO_VERSIONS);
    expect(list.some((v) => v.id === named.id)).toBe(true);
    // The five oldest automatic versions are gone, index entry and file.
    const kept = new Set(list.map((v) => v.id));
    expect(autos.slice(0, 5).some((v) => kept.has(v.id))).toBe(false);
    expect(autos.slice(5).every((v) => kept.has(v.id))).toBe(true);
    expect(await readdir(join(projects.dir(id), 'versions'))).toHaveLength(MAX_AUTO_VERSIONS + 1);
  });

  it('goes on keeping the newest ones after a clock that was ahead has been put right', async () => {
    const { VersionStore, MAX_AUTO_VERSIONS } = await import('../src/versions');
    const { DiskSpace } = await import('../src/space');
    const { ProjectStore } = await import('../src/projects');
    const dataDir = await tempDir();
    await mkdir(join(dataDir, 'projects'), { recursive: true });
    const projects = new ProjectStore(dataDir);
    const versions = new VersionStore(projects, new DiskSpace(dataDir, 0, () => undefined));
    const { id } = await projects.create('p');
    const empty = { state: new Uint8Array([0, 0]), assets: [] };
    const save = () => versions.create(id, { name: 'Auto-save', author: '', auto: true }, empty);

    // As many as are kept, all of them dated a year from now.
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 365 * 24 * 60 * 60 * 1000);
    const ahead: VersionInfo[] = [];
    try {
      for (let i = 0; i < MAX_AUTO_VERSIONS; i++) ahead.push(await save());
    } finally {
      clock.mockRestore();
    }

    const after = [await save(), await save(), await save()];
    const kept = (await versions.list(id)).map((version) => version.id);
    expect(kept).toHaveLength(MAX_AUTO_VERSIONS);
    expect(kept.sort()).toEqual([...ahead.slice(3), ...after].map((version) => version.id).sort());
    // Each of them is there to be restored.
    for (const version of after) expect(existsSync(versions.binPath(id, version.id))).toBe(true);

    // A list that is made anew because a part of it is damaged goes by when they were made as well.
    const path = join(projects.dir(id), 'versions.json');
    const [first, ...others] = JSON.parse(await readFile(path, 'utf8')) as VersionInfo[];
    await writeFile(path, JSON.stringify([{ id: first.id }, ...others]));
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    after.push(await save(), await save());
    expect(warned).toHaveBeenCalledTimes(1);
    warned.mockRestore();
    for (const version of after) expect(existsSync(versions.binPath(id, version.id))).toBe(true);
  });
});

describe('persistence', () => {
  it('keeps documents, tokens and media across a restart', async () => {
    const first = await start();
    const project = await first.api.createProject('Persistent');
    const viewerToken = await first.api.invite(project, 'viewer');

    const writer = await connect(first.api, project, 'project').whenSynced();
    const reviewer = await connect(first.api, project, 'review').whenSynced();
    const text = writer.doc.getText('script');
    text.insert(0, 'Hello, world');
    text.delete(5, 7); // deletions must survive too
    writer.map.set('clips', ['a', 'b']);
    reviewer.map.set('comment', 'Nice');

    // Make sure the server has seen everything before it is asked to stop.
    const observer = await connect(first.api, project, 'project', viewerToken).whenSynced();
    const reviewObserver = await connect(first.api, project, 'review', viewerToken).whenSynced();
    await waitFor(
      () => observer.doc.getText('script').toString() === 'Hello' && observer.map.has('clips'),
      'project synced',
    );
    await waitFor(() => reviewObserver.map.get('comment') === 'Nice', 'review synced');
    const expected = content(writer.doc);

    const asset = Buffer.from('not really a video');
    const mediaPath = `/api/projects/${project.id}/media/asset_keep`;
    const upload = await first.api.fetch(mediaPath, {
      method: 'PUT',
      token: project.token,
      headers: { 'Upload-Offset': '0', 'Upload-Length': String(asset.length), 'Content-Type': 'video/webm' },
      body: asset,
    });
    expect(upload.headers.get('upload-complete')).toBe('1');

    await first.server.close();
    await waitFor(() => writer.closed && observer.closed, 'clients disconnected by shutdown');

    // Shutdown compacts: a snapshot per document, nothing left in the logs.
    const dir = join(first.dataDir, 'projects', project.id);
    expect((await stat(join(dir, 'project.snapshot'))).size).toBeGreaterThan(0);
    expect((await stat(join(dir, 'review.snapshot'))).size).toBeGreaterThan(0);
    expect((await stat(join(dir, 'project.log'))).size).toBe(0);
    expect((await stat(join(dir, 'review.log'))).size).toBe(0);

    const second = await start({ dataDir: first.dataDir });
    // Same secret → the old tokens still work.
    const info = await second.api.fetch(`/api/projects/${project.id}`, { token: project.token });
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({ id: project.id, role: 'owner', name: 'Persistent' });

    const reader = await connect(second.api, project, 'project', viewerToken).whenSynced();
    expect(reader.doc.getText('script').toString()).toBe('Hello');
    expect(reader.map.get('clips')).toEqual(['a', 'b']);
    expect(content(reader.doc)).toEqual(expected);
    const reviewReader = await connect(second.api, project, 'review', viewerToken).whenSynced();
    expect(reviewReader.map.get('comment')).toBe('Nice');

    // The state at the end of the first session was captured as an automatic version on shutdown.
    const versions = (await (
      await second.api.fetch(`/api/projects/${project.id}/versions`, { token: viewerToken })
    ).json()) as VersionInfo[];
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ auto: true });
    const versionBin = await second.api.fetch(`/api/projects/${project.id}/versions/${versions[0].id}`, {
      token: viewerToken,
    });
    const versionDoc = new Y.Doc();
    Y.applyUpdate(versionDoc, new Uint8Array(await versionBin.arrayBuffer()));
    expect(content(versionDoc)).toEqual(expected);

    const download = await second.api.fetch(mediaPath, { token: viewerToken });
    expect(download.headers.get('content-type')).toBe('video/webm');
    expect(Buffer.from(await download.arrayBuffer()).equals(asset)).toBe(true);

    // And the document can keep growing from where it was.
    const editor = await connect(second.api, project, 'project').whenSynced();
    editor.doc.getText('script').insert(5, '!');
    await waitFor(() => reader.doc.getText('script').toString() === 'Hello!', 'edit after restart');
  });

  it('bumps updatedAt when a document changes', async () => {
    const { api, server, dataDir } = await start();
    const project = await api.createProject();
    const created = (
      (await (await api.fetch(`/api/projects/${project.id}`, { token: project.token })).json()) as ProjectInfo
    ).createdAt;
    await sleep(15);
    const client = await connect(api, project, 'project').whenSynced();
    client.map.set('x', 1);
    const observer = await connect(api, project, 'project').whenSynced();
    await waitFor(() => observer.map.get('x') === 1, 'synced');
    const live = (await (
      await api.fetch(`/api/projects/${project.id}`, { token: project.token })
    ).json()) as ProjectInfo;
    expect(live.updatedAt).toBeGreaterThan(created);

    await server.close();
    const meta = JSON.parse(await readFile(join(dataDir, 'projects', project.id, 'meta.json'), 'utf8'));
    expect(meta.updatedAt).toBe(live.updatedAt);
    expect(meta.createdAt).toBe(created);
  });

  it('unloads idle rooms after persisting them and reloads on demand', async () => {
    const { api, dataDir } = await start({ roomIdleMs: 50 });
    const project = await api.createProject();
    const dir = join(dataDir, 'projects', project.id);

    const writer = await connect(api, project, 'project').whenSynced();
    writer.map.set('kept', 'yes');
    const observer = await connect(api, project, 'project').whenSynced();
    await waitFor(() => observer.map.get('kept') === 'yes', 'synced');
    await writer.close();
    await observer.close();

    // Once the room is unloaded its state lives in the snapshot and the log is empty again.
    let compacted = false;
    for (let i = 0; i < 200 && !compacted; i++) {
      await sleep(10);
      const snapshot = await stat(join(dir, 'project.snapshot')).catch(() => null);
      const log = await stat(join(dir, 'project.log')).catch(() => null);
      compacted = snapshot !== null && snapshot.size > 0 && log !== null && log.size === 0;
    }
    expect(compacted).toBe(true);

    const reader = await connect(api, project, 'project').whenSynced();
    expect(reader.map.get('kept')).toBe('yes');
  });
});

describe('abandoned uploads', () => {
  it('deletes what is left of an upload nobody came back to, and nothing else', async () => {
    const first = await start();
    const project = await first.api.createProject();
    const base = `/api/projects/${project.id}/media`;
    const put = (id: string, body: Uint8Array, offset: number, total: number) =>
      first.api.fetch(`${base}/${id}`, {
        method: 'PUT',
        token: project.token,
        headers: { 'Upload-Offset': String(offset), 'Upload-Length': String(total) },
        body,
      });
    const bytes = Buffer.alloc(1000, 7);
    expect((await put('finished_asset', bytes, 0, 1000)).status).toBe(204);
    expect((await put('abandoned_upload', bytes.subarray(0, 400), 0, 1000)).status).toBe(204);
    expect((await put('recent_upload', bytes.subarray(0, 400), 0, 1000)).status).toBe(204);
    await first.server.close();

    const mediaDir = join(first.dataDir, 'projects', project.id, 'media');
    const longAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    // Old as well, and none of the sweep's business: a finished asset and a file of another kind.
    await writeFile(join(mediaDir, 'notes.part.txt'), 'kept');
    for (const name of ['abandoned_upload.part', 'finished_asset', 'finished_asset.json', 'notes.part.txt']) {
      await utimes(join(mediaDir, name), longAgo, longAgo);
    }
    const files = async (): Promise<string[]> => (await readdir(mediaDir)).sort();
    expect(await files()).toContain('abandoned_upload.part');

    // Uploads are kept for a week by default. With the sweep turned off they are kept for good.
    const keeping = await start({ dataDir: first.dataDir, uploadExpiryDays: 0 });
    await sleep(200);
    expect(await files()).toContain('abandoned_upload.part');
    await keeping.server.close();

    const { api } = await start({ dataDir: first.dataDir });
    await waitFor(() => !existsSync(join(mediaDir, 'abandoned_upload.part')), 'abandoned upload deleted');
    expect(await files()).toEqual([
      'finished_asset',
      'finished_asset.json',
      'notes.part.txt',
      'recent_upload.part',
    ]);

    // The asset is as if it had never been started, and can be uploaded from the beginning.
    const probe = await api.fetch(`${base}/abandoned_upload?probe`, { method: 'HEAD', token: project.token });
    expect(probe.headers.get('upload-offset')).toBe('0');
    const resumed = await api.fetch(`${base}/recent_upload?probe`, { method: 'HEAD', token: project.token });
    expect(resumed.headers.get('upload-offset')).toBe('400');
    const again = await api.fetch(`${base}/abandoned_upload`, {
      method: 'PUT',
      token: project.token,
      headers: { 'Upload-Offset': '0', 'Upload-Length': '1000' },
      body: bytes,
    });
    expect(again.headers.get('upload-complete')).toBe('1');
    const kept = await api.fetch(`${base}/finished_asset`, { token: project.token });
    expect(Buffer.from(await kept.arrayBuffer()).equals(bytes)).toBe(true);
  });
});

describe('shutdown', () => {
  it('closes promptly and cleanly with clients connected and an upload in flight', async () => {
    const { api, server, dataDir } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    const client = await connect(api, project, 'project').whenSynced();
    client.map.set('unsaved', 'not for long');
    // No waiting for an echo here: whatever the server has received when close() is called must be kept.
    const observer = await connect(api, project, 'project').whenSynced();
    await waitFor(() => observer.map.get('unsaved') === 'not for long', 'server received the edit');

    const url = new URL(api.base);
    const path = `/api/projects/${project.id}/media/asset_inflight`;
    const upload = httpRequest({
      host: url.hostname,
      port: url.port,
      path,
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${project.token}`,
        'Upload-Offset': '0',
        'Upload-Length': '100000',
        'Content-Length': '100000',
      },
    });
    const uploadEnded = new Promise<void>((resolve) => {
      upload.on('error', () => resolve());
      upload.on('close', () => resolve());
    });
    upload.write(Buffer.alloc(30_000, 1));
    const partPath = join(dataDir, 'projects', project.id, 'media', 'asset_inflight.part');
    for (let i = 0; i < 300; i++) {
      if (((await stat(partPath).catch(() => null))?.size ?? 0) === 30_000) break;
      await sleep(10);
    }

    const started = Date.now();
    await Promise.all([server.close(), server.close()]); // idempotent
    expect(Date.now() - started).toBeLessThan(4000);
    await uploadEnded;
    await waitFor(() => client.closed && observer.closed, 'sockets closed');

    // Nothing accepts connections any more.
    await expect(fetch(`${api.base}/api/health`)).rejects.toThrow();

    // The document is in its snapshot, the partial upload is still there to be resumed.
    const dir = join(dataDir, 'projects', project.id);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, await readFile(join(dir, 'project.snapshot')));
    expect(doc.getMap('test').get('unsaved')).toBe('not for long');
    expect((await stat(partPath)).size).toBe(30_000);
    // autoSnapshotMs: 0 switches automatic versions off entirely.
    await expect(stat(join(dir, 'versions.json'))).rejects.toThrow();
  });
});

describe('project creation policy', () => {
  it('refuses to create projects when openCreate is off', async () => {
    const { api } = await start({ openCreate: false });
    const res = await api.json('/api/projects', { name: 'x' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: expect.any(String) });
  });

  it('rate limits project creation per address', async () => {
    const { api } = await start();
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await api.json('/api/projects', {})).status);
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
    const limited = await api.json('/api/projects', {});
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // Other endpoints are unaffected.
    expect((await api.fetch('/api/health')).status).toBe(200);
  });

  it('rate limits by the address the proxy reports when trustProxy is on', async () => {
    const { api } = await start({ trustProxy: true });
    const create = (forwardedFor: string): Promise<number> =>
      api
        .fetch('/api/projects', { method: 'POST', headers: { 'X-Forwarded-For': forwardedFor } })
        .then((res) => res.status);
    for (let i = 0; i < 30; i++) expect(await create('203.0.113.9')).toBe(200);
    expect(await create('203.0.113.9')).toBe(429);
    // Only the entry appended by the proxy counts; a forged prefix does not buy a fresh quota.
    expect(await create('198.51.100.1, 203.0.113.9')).toBe(429);
    expect(await create('203.0.113.9, 198.51.100.1')).toBe(200);
    expect(await create('203.0.113.10')).toBe(200);
  });

  it('rate limits invites per address', async () => {
    const { api } = await start();
    const project = await api.createProject();
    const path = `/api/projects/${project.id}/invites`;
    const statuses = await Promise.all(
      Array.from({ length: 125 }, () =>
        api.json(path, { role: 'viewer' }, project.token).then((r) => r.status),
      ),
    );
    expect(statuses.filter((status) => status === 200)).toHaveLength(120);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);
    // Rejected attempts by roles that cannot invite do not count, and reads are not limited.
    expect((await api.fetch(`/api/projects/${project.id}`, { token: project.token })).status).toBe(200);
  });

  it('honours a configured CORS origin', async () => {
    const { api } = await start({ corsOrigin: 'https://tandem.example' });
    const res = await api.fetch('/api/health');
    expect(res.headers.get('access-control-allow-origin')).toBe('https://tandem.example');
  });
});

describe('connection limits', () => {
  /** Connect, retrying while the server has not yet noticed that an earlier socket is gone. */
  async function connectEventually(api: Api, project: Project, token = project.token): Promise<TestClient> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await connect(api, project, 'project', token).whenSynced();
      } catch (err) {
        if (attempt === 100) throw err;
        await sleep(10);
      }
    }
  }

  const accepted = (results: PromiseSettledResult<unknown>[]): number =>
    results.filter((result) => result.status === 'fulfilled').length;

  it('caps the open sockets of one address, counting upgrades that are still in progress', async () => {
    const { api } = await start({ maxConnectionsPerIp: 3 });
    const project = await api.createProject();

    // All at once, against a room that still has to be loaded from disk.
    const burst = await Promise.allSettled(
      Array.from({ length: 8 }, () => connect(api, project, 'project').whenSynced()),
    );
    expect(accepted(burst)).toBe(3);
    expect(await upgradeStatus(api.wsUrl(project.id, 'project', project.token))).toBe(429);
    // The limit is per address, whichever room the socket is for, and it only concerns WebSockets.
    expect(await upgradeStatus(api.wsUrl(project.id, 'review', project.token))).toBe(429);
    expect((await api.fetch(`/api/projects/${project.id}`, { token: project.token })).status).toBe(200);

    // Every socket that goes away frees its place, and so do upgrades that were refused.
    await Promise.all(clients.splice(0).map((client) => client.close()));
    for (let i = 0; i < 10; i++) {
      expect(await upgradeStatus(api.wsUrl(project.id, 'project', 'garbage'))).toBe(401);
    }
    for (let i = 0; i < 3; i++) await connectEventually(api, project);
    expect(await upgradeStatus(api.wsUrl(project.id, 'project', project.token))).toBe(429);
  });

  it('counts sockets by the address the proxy reports when trustProxy is on', async () => {
    const { api } = await start({ trustProxy: true, maxConnectionsPerIp: 1 });
    const project = await api.createProject();
    const url = api.wsUrl(project.id, 'project', project.token);
    const from = (forwardedFor: string): TestClient => {
      const client = new TestClient(url, { 'X-Forwarded-For': forwardedFor });
      clients.push(client);
      return client;
    };

    await from('203.0.113.9').whenSynced();
    expect(await upgradeStatus(url, { 'X-Forwarded-For': '203.0.113.9' })).toBe(429);
    expect(await upgradeStatus(url, { 'X-Forwarded-For': '198.51.100.1, 203.0.113.9' })).toBe(429);
    await from('203.0.113.10').whenSynced();
    await from('203.0.113.9, 198.51.100.1').whenSynced();
  });

  it('caps the sockets of one room', async () => {
    const { api } = await start({ maxConnectionsPerRoom: 2 });
    const project = await api.createProject();
    const viewerToken = await api.invite(project, 'viewer');

    const burst = Array.from({ length: 6 }, () => connect(api, project, 'project', viewerToken));
    expect(accepted(await Promise.allSettled(burst.map((client) => client.whenSynced())))).toBe(2);
    expect(await upgradeStatus(api.wsUrl(project.id, 'project', viewerToken))).toBe(503);

    // The project's other document is a room of its own, and so is every other project.
    await connect(api, project, 'review', viewerToken).whenSynced();
    await connect(api, await api.createProject(), 'project').whenSynced();

    // A place is free again as soon as someone leaves.
    await burst.find((client) => client.synced)?.close();
    await connectEventually(api, project, viewerToken);
    expect(await upgradeStatus(api.wsUrl(project.id, 'project', viewerToken))).toBe(503);
  });

  it('does not let connections of a lesser role keep anyone out of a full room', async () => {
    const { api } = await start({ maxConnectionsPerRoom: 2 });
    const project = await api.createProject();
    const editorToken = await api.invite(project, 'editor');
    const commenterToken = await api.invite(project, 'commenter');
    const viewerToken = await api.invite(project, 'viewer');

    const early = await connect(api, project, 'project', viewerToken).whenSynced();
    const late = await connect(api, project, 'project', viewerToken).whenSynced();
    late.awareness.setLocalState({ user: { name: 'Vera' } });
    await waitFor(() => early.awareness.getStates().has(late.doc.clientID), 'late viewer visible');

    // The most recent connection of the lowest role makes way, and its presence goes with it.
    const editor = await connect(api, project, 'project', editorToken).whenSynced();
    await waitFor(() => late.closed, 'late viewer displaced');
    expect(late.closeCode).toBe(1013);
    await waitFor(() => !early.awareness.getStates().has(late.doc.clientID), 'displaced presence removed');
    expect(early.closed).toBe(false);
    expect(await upgradeStatus(api.wsUrl(project.id, 'project', viewerToken))).toBe(503);

    const second = await connect(api, project, 'project', editorToken).whenSynced();
    await waitFor(() => early.closed, 'early viewer displaced');
    editor.map.set('title', 'Still editable');
    await waitFor(() => second.map.get('title') === 'Still editable', 'editor → editor');

    // Equals do not displace each other, and nobody displaces someone above them.
    expect(await upgradeStatus(api.wsUrl(project.id, 'project', editorToken))).toBe(503);
    expect(await upgradeStatus(api.wsUrl(project.id, 'project', commenterToken))).toBe(503);
    expect(editor.closed).toBe(false);
    expect(second.closed).toBe(false);

    // The owner is above everyone: the project is theirs to get into.
    await connect(api, project, 'project').whenSynced();
    await waitFor(() => second.closed, 'the more recent editor displaced by the owner');
    expect(editor.closed).toBe(false);
  });

  it('does not let a comment link keep the owner and the editors out of the review', async () => {
    const { api } = await start({ maxConnectionsPerRoom: 3 });
    const project = await api.createProject();
    const editorToken = await api.invite(project, 'editor');
    const commenterToken = await api.invite(project, 'commenter');
    const viewerToken = await api.invite(project, 'viewer');

    // Commenters write the review document, and still they rank below those who own the project.
    const viewer = await connect(api, project, 'review', viewerToken).whenSynced();
    const commenters = [
      await connect(api, project, 'review', commenterToken).whenSynced(),
      await connect(api, project, 'review', commenterToken).whenSynced(),
    ];
    // A commenter takes the place of a viewer before that of anyone else.
    commenters.push(await connect(api, project, 'review', commenterToken).whenSynced());
    await waitFor(() => viewer.closed, 'viewer displaced by a commenter');
    expect(await upgradeStatus(api.wsUrl(project.id, 'review', commenterToken))).toBe(503);
    expect(await upgradeStatus(api.wsUrl(project.id, 'review', viewerToken))).toBe(503);

    const owner = await connect(api, project, 'review').whenSynced();
    await waitFor(() => commenters[2].closed, 'most recent commenter displaced by the owner');
    const editor = await connect(api, project, 'review', editorToken).whenSynced();
    await waitFor(() => commenters[1].closed, 'next commenter displaced by an editor');
    expect(commenters[0].closed).toBe(false);

    commenters[0].map.set('comment', 'Still here');
    await waitFor(() => owner.map.get('comment') === 'Still here', 'commenter → owner');
    await waitFor(() => editor.map.get('comment') === 'Still here', 'commenter → editor');
  });

  it('displaces nobody for a connection that does not get as far as joining', async () => {
    const { api } = await start({ maxConnectionsPerRoom: 1 });
    const project = await api.createProject();
    const viewerToken = await api.invite(project, 'viewer');
    const viewer = await connect(api, project, 'project', viewerToken).whenSynced();

    // The owner's token, but a handshake that is turned down after the room was found to have a
    // place to give: a list of subprotocols with nothing in it.
    const ownerUrl = api.wsUrl(project.id, 'project', project.token);
    expect(await upgradeStatus(ownerUrl, { 'Sec-WebSocket-Protocol': ',' })).toBe(400);
    // The room's one place is still the viewer's.
    expect(await upgradeStatus(api.wsUrl(project.id, 'project', viewerToken))).toBe(503);
    expect(viewer.closed).toBe(false);

    await connect(api, project, 'project').whenSynced();
    await waitFor(() => viewer.closed, 'viewer displaced by the owner who did join');
  });
});

describe('static hosting', () => {
  it('serves the site at / and the editor at /app/ with SPA fallback', async () => {
    const root = await tempDir();
    const siteDist = join(root, 'site');
    const editorDist = join(root, 'editor');
    await mkdir(join(siteDist, 'assets'), { recursive: true });
    await mkdir(join(editorDist, 'assets'), { recursive: true });
    await writeFile(join(siteDist, 'index.html'), '<h1>site</h1>');
    await writeFile(join(siteDist, 'assets', 'site-abc123.css'), 'body{}');
    await writeFile(join(siteDist, 'robots.txt'), 'User-agent: *');
    await writeFile(join(editorDist, 'index.html'), '<div id="app">editor</div>');
    await writeFile(join(editorDist, 'assets', 'index-abc123.js'), 'console.log(1)');
    await writeFile(join(editorDist, 'sw.js'), '// service worker');
    await writeFile(join(editorDist, 'manifest.webmanifest'), '{}');
    await writeFile(join(editorDist, '.env'), 'SECRET=1');
    await writeFile(join(root, 'secret.txt'), 'top secret');

    const { api, server } = await start({ siteDist, editorDist });

    let res = await api.fetch('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    // Without the first three the editor could record nothing, whatever the person allows.
    expect(res.headers.get('permissions-policy')?.split(', ')).toEqual([
      'camera=(self)',
      'microphone=(self)',
      'display-capture=(self)',
      'geolocation=()',
      'payment=()',
      'usb=()',
    ]);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // Documents are locked to their own origin and may not be framed.
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/connect-src 'self' data: blob: ws:\/\/[\w.:-]+ wss:\/\/[\w.:-]+/);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(await res.text()).toBe('<h1>site</h1>');

    res = await api.fetch('/assets/site-abc123.css');
    expect(res.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('content-security-policy')).toBeNull(); // documents only

    res = await api.fetch('/robots.txt');
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect((await api.fetch('/missing')).status).toBe(404);

    // Editor
    res = await api.fetch('/app', { redirect: 'manual' });
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('/app/');
    res = await api.fetch('/app/');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<div id="app">editor</div>');
    expect(res.headers.get('cache-control')).toBe('no-cache');

    res = await api.fetch('/app/assets/index-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await res.text()).toBe('console.log(1)');

    // The service worker and manifest describe the current build, so they are always revalidated.
    res = await api.fetch('/app/sw.js');
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    res = await api.fetch('/app/manifest.webmanifest');
    expect(res.headers.get('content-type')).toBe('application/manifest+json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache');

    // Client-side routes get the app shell; missing files do not.
    res = await api.fetch('/app/p/someProjectId123?t=token');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await res.text()).toBe('<div id="app">editor</div>');
    expect((await api.fetch('/app/assets/missing-000.js')).status).toBe(404);

    // Conditional requests and HEAD
    const etag = res.headers.get('etag') ?? '';
    expect(etag).not.toBe('');
    res = await api.fetch('/app/', { headers: { 'If-None-Match': etag } });
    expect(res.status).toBe(304);
    res = await api.fetch('/app/', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe(String('<div id="app">editor</div>'.length));
    expect((await api.fetch('/app/', { method: 'POST' })).status).toBe(405);

    // Nothing outside the build directories, and no dotfiles.
    for (const path of [
      '/app/../../secret.txt',
      '/app/..%2F..%2Fsecret.txt',
      '/app/%2e%2e/%2e%2e/secret.txt',
      '/../secret.txt',
      '/..%2Fsecret.txt',
      '/app/.env',
      '/app/assets/../../secret.txt',
      '/app/%00',
      '/app/%zz',
    ]) {
      const raw = await rawGet(server.url, path);
      expect([400, 404], path).toContain(raw.status);
      expect(raw.body, path).not.toContain('top secret');
      expect(raw.body, path).not.toContain('SECRET');
    }

    // The API keeps working next to the static mounts.
    expect((await api.fetch('/api/health')).status).toBe(200);
  });
});
