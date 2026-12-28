/**
 * The schema gate: a client that reads an older layout of the project document than the document
 * is written in never gets the document and never writes to it, and nobody else notices the gate.
 */
import { writeFile } from 'node:fs/promises';
import { join as pathJoin } from 'node:path';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import {
  DEFAULT_GRADE,
  DEFAULT_MASK,
  ProjectStore as ProjectDocument,
  SCHEMA_TOO_NEW,
  SCHEMA_TOO_NEW_MESSAGE,
  SCHEMA_VERSION,
  SETTINGS_SCHEMA,
  WS_CLOSE_SCHEMA_TOO_NEW,
  WS_CLOSE_TRY_AGAIN_LATER,
  WS_MSG_AWARENESS,
  WS_MSG_CONTROL,
  WS_MSG_SYNC,
  isRefused,
  makeClip,
  makeCompound,
  makeEffect,
  parseProjectFile,
  serializeProject,
  takeApart,
  tracksOf,
} from '@tandem/core';
import type { Clip, ControlMessage, Edit } from '@tandem/core';
import { OLDEST_SCHEMA, clientSchema, documentSchema } from '../src/schema';
import { SilentPeer, TestClient, awarenessFrame, sleep, upgradeStatus, useServers, waitFor } from './helpers';
import type { Api, Project } from './helpers';

const { clients, start } = useServers();

const MIB = 1024 * 1024;
/** What a build of today names. */
const CURRENT = String(SCHEMA_VERSION);
/** What a build names that is newer than the server. */
const NEWER = String(SCHEMA_VERSION + 1);
/** What the build named before settings had keys of their own: it reads compound clips and not those. */
const BEFORE_SETTINGS = '2';
/** What the build names that reads all of that, and nothing of what came with layout 4. */
const BEFORE_LOOKS = String(SETTINGS_SCHEMA);
/** The layout of the looks and of the sound of the whole project. */
const LOOKS = 4;
/** What the build names that reads those too, and nothing newer: a mask that moves, or Clear voice. */
const BEFORE_MOVING = String(LOOKS);
/** What the upgrade of a client that names nothing is refused with. */
const UPGRADE_REQUIRED = 426;
/** The names of the two clips of a laid-out project: text that is in the document and nowhere else. */
const ALPHA = 'clip-alpha';
const BETA = 'clip-beta';

/**
 * The address of a document's socket. `schema` goes into the query exactly as it is written here,
 * so that it can be anything; `null` leaves the parameter out, as every build from before it does.
 */
function urlOf(api: Api, project: Project, schema: string | null, doc = 'project', token = project.token) {
  return api.wsUrl(project.id, doc, token) + (schema === null ? '' : `&schema=${schema}`);
}

/** A client of the project that is closed when the test is over. */
function join(api: Api, project: Project, schema: string | null, doc = 'project', token = project.token) {
  const client = new TestClient(urlOf(api, project, schema, doc, token));
  clients.push(client);
  return client;
}

/** Lay out a small project in a client's document the way the editor does: starter tracks and two clips. */
function layOut(client: { doc: Y.Doc }): ProjectDocument {
  const store = new ProjectDocument(client.doc);
  store.initIfEmpty({});
  const [v1] = tracksOf(store.get()).video;
  store.commit([
    { op: 'addClip', clip: makeClip('video', v1.id, { id: ALPHA, start: 0, duration: 30, name: ALPHA }) },
    { op: 'addClip', clip: makeClip('video', v1.id, { id: BETA, start: 30, duration: 30, name: BETA }) },
  ]);
  return store;
}

/** Make a compound clip of one clip, with the editor's own operation. Returns the id of its sequence. */
function group(store: ProjectDocument, clipId = ALPHA): string {
  const made = makeCompound(store.get(), [clipId], { now: 1 });
  if (isRefused(made)) throw new Error(made.refused);
  store.commit(made.edits);
  return made.seq;
}

/** Whether a document holds anything of a compound clip. */
function holdsCompound(doc: Y.Doc): boolean {
  if (doc.getMap('sequences').size > 0 || doc.getMap('seqTracks').size > 0) return true;
  let shows = false;
  doc.getMap('clips').forEach((clip) => {
    if (clip instanceof Y.Map && clip.get('seqId') != null) shows = true;
  });
  return shows;
}

const schemaIn = (doc: Y.Doc): unknown => doc.getMap('meta').get('schema');

/** Whether a document holds something it could not place. */
const setAside = (doc: Y.Doc): boolean => doc.store.pendingStructs !== null || doc.store.pendingDs !== null;

/** A project on `api` that an author has laid out, and that the server holds. */
async function laidOut(api: Api): Promise<{ project: Project; author: TestClient; store: ProjectDocument }> {
  const project = await api.createProject();
  const author = await join(api, project, CURRENT).whenSynced();
  const store = layOut(author);
  await stored(api, project, (doc) => doc.getMap('clips').has(BETA));
  return { project, author, store };
}

/** The same with a first compound clip in it. */
async function withCompound(api: Api) {
  const made = await laidOut(api);
  const seq = group(made.store);
  await stored(api, made.project, (doc) => doc.getMap('sequences').has(seq));
  return { ...made, seq };
}

/**
 * Another server over the files of `server`, which is closed first, where the document of `project`
 * is `doc` with the layout `schema` written in it.
 */
async function writtenAs(
  { server, dataDir }: Awaited<ReturnType<typeof start>>,
  project: Project,
  schema: number,
  doc: Y.Doc,
) {
  await server.close();
  const written = new Y.Doc();
  Y.applyUpdate(written, Y.encodeStateAsUpdate(doc));
  written.getMap('meta').set('schema', schema);
  await writeFile(
    pathJoin(dataDir, 'projects', project.id, 'project.snapshot'),
    Y.encodeStateAsUpdate(written),
  );
  return start({ dataDir });
}

/** Wait until the server hands a client of today a document for which `holds` is true. */
async function stored(api: Api, project: Project, holds: (doc: Y.Doc) => boolean): Promise<void> {
  const probe = await join(api, project, CURRENT).whenSynced();
  await waitFor(() => holds(probe.doc), 'the server to have the document');
  await probe.close();
}

// ─────────────────────────────────────────────────────────────── frames ──

function controlFrame(message: ControlMessage): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, WS_MSG_CONTROL);
  encoding.writeVarString(encoder, JSON.stringify(message));
  return encoding.toUint8Array(encoder);
}

function stateVectorFrame(doc: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, WS_MSG_SYNC);
  syncProtocol.writeSyncStep1(encoder, doc);
  return encoding.toUint8Array(encoder);
}

function documentFrame(doc: Y.Doc, stateVector?: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, WS_MSG_SYNC);
  syncProtocol.writeSyncStep2(encoder, doc, stateVector);
  return encoding.toUint8Array(encoder);
}

function updateFrame(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, WS_MSG_SYNC);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

/** A frame of the server as it is on the wire: one unmasked binary frame. */
function onTheWire(payload: Uint8Array): Buffer {
  if (payload.length > 0xffff) throw new Error('frame too large for this helper');
  const header =
    payload.length < 126 ? [0x82, payload.length] : [0x82, 126, payload.length >> 8, payload.length & 0xff];
  return Buffer.concat([Buffer.from(header), payload]);
}

/** The server's close frame for `code` and `reason`, as it is on the wire. */
function closeOnTheWire(code: number, reason: string): Buffer {
  const text = Buffer.from(reason, 'utf8');
  return Buffer.concat([Buffer.from([0x88, 2 + text.length, code >> 8, code & 0xff]), text]);
}

/** The error a client that is behind is told before it is closed. */
const TOO_NEW: ControlMessage = { type: 'error', message: SCHEMA_TOO_NEW_MESSAGE, code: SCHEMA_TOO_NEW };

/** What kind of frame the server sent. */
function kindOf(frame: Uint8Array): 'sync' | 'presence' | 'control' | 'other' {
  const type = decoding.readVarUint(decoding.createDecoder(frame));
  if (type === WS_MSG_SYNC) return 'sync';
  if (type === WS_MSG_AWARENESS) return 'presence';
  return type === WS_MSG_CONTROL ? 'control' : 'other';
}

/** The control message a frame carries. */
function controlIn(frame: Uint8Array): ControlMessage {
  const decoder = decoding.createDecoder(frame);
  decoding.readVarUint(decoder);
  return JSON.parse(decoding.readVarString(decoder)) as ControlMessage;
}

/**
 * A socket that keeps every frame the server sends as it came and answers nothing by itself: what
 * it sends is what the test has it send.
 */
class Recorder {
  readonly frames: Uint8Array[] = [];
  /** The code the server closed the connection with, once it has. */
  closeCode: number | null = null;
  opened = false;
  /** How a refused upgrade was answered. */
  refusal: { status: number; body: string } | null = null;
  private readonly ws: WebSocket;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('open', () => (this.opened = true));
    this.ws.on('message', (data: Buffer) => this.frames.push(new Uint8Array(data)));
    this.ws.on('close', (code) => (this.closeCode = code));
    this.ws.on('unexpected-response', (_req, res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        this.refusal = { status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') };
        this.ws.terminate();
      });
    });
    this.ws.on('error', () => undefined);
    recorders.push(this);
  }

  send(frame: Uint8Array): void {
    this.ws.send(frame);
  }

  /** Wait for the server to have sent `count` frames. */
  async has(count: number): Promise<void> {
    await waitFor(() => this.frames.length >= count || this.closeCode !== null, `${count} frames`);
    expect(this.frames.length).toBeGreaterThanOrEqual(count);
  }

  /** Wait for the connection to be over, whichever way. */
  async over(): Promise<this> {
    await waitFor(() => this.closeCode !== null || this.refusal !== null, 'the connection to end');
    return this;
  }

  close(): void {
    this.ws.terminate();
  }
}

const recorders: Recorder[] = [];
const peers: SilentPeer[] = [];
afterEach(() => {
  for (const recorder of recorders.splice(0)) recorder.close();
  for (const peer of peers.splice(0)) peer.destroy();
});

/** A peer on a bare socket: it sends `frames` and what it is told to, and answers nothing. */
function silent(url: string, frames: Uint8Array[] = []): SilentPeer {
  const peer = new SilentPeer(url, frames);
  peers.push(peer);
  return peer;
}

/** An update that writes `key` into the map the tests keep for themselves, by a client of its own. */
function writing(key: string, value: unknown = true): Uint8Array {
  const doc = new Y.Doc();
  doc.getMap('test').set(key, value);
  return Y.encodeStateAsUpdate(doc);
}

// ──────────────────────────────────────────────────────── what is read ──

describe('what a client says it reads', () => {
  const reads = (query: string) => clientSchema(new URLSearchParams(query));

  it('is the oldest layout when it says nothing, as every build from before it could say', () => {
    expect(reads('')).toEqual({ reads: OLDEST_SCHEMA, named: false });
    expect(reads('?t=abc')).toEqual({ reads: 1, named: false });
    // Another parameter that looks like it is not it.
    expect(reads('?Schema=2&schemas=2&schema%5B%5D=2')).toEqual({ reads: 1, named: false });
  });

  it('is the number it names', () => {
    expect(reads('?t=abc&schema=1')).toEqual({ reads: 1, named: true });
    expect(reads('?schema=2')).toEqual({ reads: 2, named: true });
    expect(reads('?schema=37')).toEqual({ reads: 37, named: true });
    expect(reads('?schema=002')).toEqual({ reads: 2, named: true });
    expect(reads('?schema=%32')).toEqual({ reads: 2, named: true });
  });

  it('is the oldest layout for anything that is not a number of a layout', () => {
    const nothing = ['', ' ', 'abc', 'two', 'NaN', 'null', 'undefined', 'true', '-1', '-2', '-0', '0', '0.9'];
    const almost = ['+2', ' 2', '2 ', '2e0', '1e3', '0x2', '0b10', '2,0', '2.', '.2', '２', '2\u0000', '2;3'];
    const more = ['Infinity', '-Infinity', '1e999', '[2]', '{"schema":2}', '%', '%zz', '💥', '../2'];
    for (const value of [...nothing, ...almost, ...more]) {
      expect(reads(`?schema=${encodeURIComponent(value)}`), JSON.stringify(value)).toEqual({
        reads: 1,
        named: true,
      });
    }
    // Written into the query as it is, without anyone encoding it first.
    for (const raw of [
      'schema',
      'schema=',
      'schema=%',
      'schema=%zz',
      'schema=%00',
      'schema==2',
      'schema=2=2',
    ]) {
      expect(reads(`?${raw}`), raw).toEqual({ reads: 1, named: true });
    }
  });

  it('is the whole layouts of a fraction, which are the ones such a client reads all of', () => {
    expect(reads('?schema=1.5').reads).toBe(1);
    expect(reads('?schema=1.999999999999').reads).toBe(1);
    expect(reads('?schema=2.0').reads).toBe(2);
    expect(reads('?schema=2.9').reads).toBe(2);
  });

  it('is a number that can be counted in, however long the one it names', () => {
    expect(reads('?schema=9007199254740993').reads).toBe(Number.MAX_SAFE_INTEGER);
    expect(reads(`?schema=${'9'.repeat(40)}`).reads).toBe(Number.MAX_SAFE_INTEGER);
    // More digits than a number holds at all.
    expect(reads(`?schema=${'9'.repeat(400)}`).reads).toBe(Number.MAX_SAFE_INTEGER);
    expect(reads(`?schema=${'9'.repeat(400)}.${'9'.repeat(400)}`).reads).toBe(Number.MAX_SAFE_INTEGER);
    expect(reads(`?schema=${'0'.repeat(5000)}2`).reads).toBe(2);
  });

  it('is the lowest of what it names when it names more than one', () => {
    expect(reads('?schema=2&schema=1')).toEqual({ reads: 1, named: true });
    expect(reads('?schema=1&schema=2').reads).toBe(1);
    expect(reads('?schema=3&schema=2&schema=5').reads).toBe(2);
    expect(reads('?schema=2&schema=').reads).toBe(1);
    expect(reads('?schema=2&schema=abc&schema=2').reads).toBe(1);
    expect(reads('?schema=2&schema=2').reads).toBe(2);
  });
});

describe('the layout a document is written in', () => {
  const holding = (schema: unknown): Y.Doc => {
    const doc = new Y.Doc();
    doc.getMap('meta').set('schema', schema);
    return doc;
  };

  it('is the oldest for a document that says nothing, and the number it says otherwise', () => {
    expect(documentSchema(new Y.Doc())).toBe(1);
    expect(documentSchema(holding(1))).toBe(1);
    expect(documentSchema(holding(2))).toBe(2);
  });

  it('is never more than this server knows of', () => {
    expect(SCHEMA_VERSION).toBe(5);
    for (const schema of [6, 7, 5.5, 1e9, Number.MAX_VALUE, Infinity]) {
      expect(documentSchema(holding(schema)), String(schema)).toBe(SCHEMA_VERSION);
    }
  });

  it('is the oldest for anything that is not a number above it', () => {
    const odd = [0, -1, -Infinity, NaN, 0.5, '2', '', 'two', true, null, [2], { schema: 2 }, new Y.Map()];
    for (const schema of odd) expect(documentSchema(holding(schema)), String(schema)).toBe(1);
  });

  it('is the oldest when `meta` is not a map at all', () => {
    const written = new Y.Doc();
    written.getArray('meta').push([2, 'schema', 2]);
    written.getMap('settings').set('name', 'odd');
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(written));
    expect(documentSchema(doc)).toBe(1);
    // Asking changed nothing of the document.
    expect(Y.encodeStateAsUpdate(doc)).toEqual(Y.encodeStateAsUpdate(written));
  });

  it('is what the editor writes: 1 for a new project, 3 from the change that first holds a compound clip', () => {
    const doc = new Y.Doc();
    const store = new ProjectDocument(doc);
    // What the server holds after each change the editor sends, one change at a time.
    const server = new Y.Doc();
    const seen: { schema: number; compound: boolean }[] = [];
    doc.on('update', (update: Uint8Array) => {
      Y.applyUpdate(server, update);
      seen.push({ schema: documentSchema(server), compound: holdsCompound(server) });
    });

    store.initIfEmpty({});
    const [v1] = tracksOf(store.get()).video;
    store.commit([
      { op: 'addClip', clip: makeClip('video', v1.id, { id: ALPHA, start: 0, duration: 30, name: ALPHA }) },
      { op: 'addClip', clip: makeClip('video', v1.id, { id: BETA, start: 30, duration: 30, name: BETA }) },
    ]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((at) => at.schema === 1 && !at.compound)).toBe(true);

    const plain = seen.length;
    group(store);
    // The first change that holds anything of a compound clip is one that says so as well.
    expect(seen.length).toBeGreaterThan(plain);
    expect(seen[plain]).toEqual({ schema: SETTINGS_SCHEMA, compound: true });

    // And it stays: undone, done again, taken apart, the last compound clip deleted.
    store.undo();
    store.redo();
    const picture = Object.values(store.get().clips).find((clip) => clip.seqId != null);
    const apart = takeApart(store.get(), picture!.id);
    if (isRefused(apart)) throw new Error(apart.refused);
    store.commit(apart.edits);
    for (const id of Object.keys(store.root().sequences)) store.commit([{ op: 'removeSequence', id }]);
    expect(holdsCompound(doc)).toBe(false);
    for (const at of seen.slice(plain)) expect(at.schema).toBe(SETTINGS_SCHEMA);
    for (const at of seen) if (at.compound) expect(at.schema).toBe(SETTINGS_SCHEMA);

    // A project written whole (a restored version, a project file) says so in the same change too.
    const other = new Y.Doc();
    const target = new Y.Doc();
    const states: { schema: number; compound: boolean }[] = [];
    other.on('update', (update: Uint8Array) => {
      Y.applyUpdate(target, update);
      states.push({ schema: documentSchema(target), compound: holdsCompound(target) });
    });
    const copy = new ProjectDocument(other);
    copy.initIfEmpty({});
    store.undo(); // the compound clip is back
    expect(holdsCompound(doc)).toBe(true);
    copy.replaceAll(store.root());
    expect(holdsCompound(target)).toBe(true);
    for (const at of states) if (at.compound) expect(at.schema).toBe(SETTINGS_SCHEMA);
  });
});

// ──────────────────────────────────────────────────────── a plain project ──

describe('a project without compound clips', () => {
  it('takes a client that names no schema as it always did, byte for byte', async () => {
    const { api } = await start();
    const project = await api.createProject();
    const editorToken = await api.invite(project, 'editor');

    // A document of our own that is given what the server's is given, in the same order. It then
    // holds the same structs as the server's and encodes as the server's does, and what it reports
    // as changed is what the server passes on.
    const mirror = new Y.Doc({ gc: true });
    const passedOn: Uint8Array[] = [];
    mirror.on('update', (update: Uint8Array) => passedOn.push(update));
    const author = await join(api, project, CURRENT).whenSynced();
    author.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== author) Y.applyUpdate(mirror, update);
    });
    const store = layOut(author);
    author.awareness.setLocalState({ user: { id: 'author', name: 'Author', color: '#51cf66' } });
    await stored(api, project, (doc) => doc.getMap('clips').has(BETA));
    expect(schemaIn(mirror)).toBe(1);

    // Four clients go through the same exchange: one that names nothing, as every build before the
    // gate, and three that name a schema.
    const named: (string | null)[] = [null, '1', CURRENT, '999'];
    const all = named.map((schema) => new Recorder(urlOf(api, project, schema, 'project', editorToken)));
    const [old, ...others] = all;

    // The greeting, and the server asking for what the client has.
    await Promise.all(all.map((recorder) => recorder.has(2)));
    const greeting = [controlFrame({ type: 'hello', role: 'editor' }), stateVectorFrame(mirror)];
    for (const recorder of all) expect(recorder.frames).toEqual(greeting);

    // The client asks for the document, and gets it, and then who else is here.
    const everything = documentFrame(mirror);
    for (const recorder of all) recorder.send(stateVectorFrame(new Y.Doc()));
    await Promise.all(all.map((recorder) => recorder.has(4)));
    for (const recorder of all) {
      expect(recorder.frames[2]).toEqual(everything);
      expect(kindOf(recorder.frames[3])).toBe('presence');
      expect(recorder.frames[3]).toEqual(old.frames[3]);
    }
    expect(Buffer.from(old.frames[3]).includes('"name":"Author"')).toBe(true);

    // A change by someone else is passed on.
    store.commit([{ op: 'updateClip', id: ALPHA, patch: { name: 'renamed' } }]);
    await Promise.all(all.map((recorder) => recorder.has(5)));
    for (const recorder of all) expect(recorder.frames[4]).toEqual(updateFrame(passedOn.at(-1)!));

    // And a change of the client that names nothing is taken, and passed on to everyone else.
    const change = writing('from an old build', 1);
    old.send(updateFrame(change));
    Y.applyUpdate(mirror, change);
    await waitFor(() => author.map.get('from an old build') === 1, 'the change of the old client');
    await Promise.all(others.map((recorder) => recorder.has(6)));
    for (const recorder of others) expect(recorder.frames[5]).toEqual(updateFrame(passedOn.at(-1)!));

    await sleep(100);
    expect(old.frames).toHaveLength(5);
    for (const recorder of all) {
      expect(recorder.closeCode).toBeNull();
      expect(recorder.frames.length).toBe(recorder === old ? 5 : 6);
      // Nothing was said to anyone beyond the greeting.
      expect(recorder.frames.filter((frame) => kindOf(frame) === 'control')).toHaveLength(1);
    }
    store.destroy();
  });

  it('takes every reading of the parameter, however odd', async () => {
    const { api } = await start();
    const { project, author } = await laidOut(api);
    const odd = ['', 'abc', '-1', '0', '1', '1.5', '2', '3', '9'.repeat(400), '1e3', '2&schema=1', '%zz'];
    const joined = await Promise.all([null, ...odd].map((schema) => join(api, project, schema).whenSynced()));
    for (const client of joined) {
      expect(client.doc.getMap('clips').has(BETA)).toBe(true);
      expect(client.controls).toEqual([{ type: 'hello', role: 'owner' }]);
    }
    // Each of them writes as well as reads.
    joined.forEach((client, i) => client.map.set(`client ${i}`, i));
    await waitFor(() => author.map.size === joined.length, 'the changes of all of them');
    for (const client of joined) expect(client.closed).toBe(false);
  });
});

// ────────────────────────────────────────────────────────── at connect ──

describe('a client that reads less than the document is written in', () => {
  it('is refused when it connects, before a byte of the document is sent to it', async () => {
    const { api } = await start();
    const { project, author, seq } = await withCompound(api);
    expect(schemaIn(author.doc)).toBe(SETTINGS_SCHEMA);

    // One that says what it reads is told on the socket, and that is all it is told.
    const named = await new Recorder(urlOf(api, project, '1')).over();
    expect(named.opened).toBe(true);
    expect(named.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    expect(named.closeCode).toBe(4426);
    expect(named.frames).toEqual([controlFrame(TOO_NEW)]);
    expect(controlIn(named.frames[0])).toEqual({
      type: 'error',
      code: 'SCHEMA_TOO_NEW',
      message: 'this project needs a newer version of Tandem: reload the page',
    });

    // One that names nothing is a build from before there was such a code: its socket never opens.
    const unnamed = await new Recorder(urlOf(api, project, null)).over();
    expect(unnamed.opened).toBe(false);
    expect(unnamed.frames).toEqual([]);
    expect(unnamed.refusal?.status).toBe(UPGRADE_REQUIRED);
    expect(JSON.parse(unnamed.refusal!.body)).toEqual({ error: SCHEMA_TOO_NEW_MESSAGE });

    // The same, seen from a socket that shows every byte: the error, the close, and nothing else.
    // No greeting, no question about what the client has, nothing of who is here.
    author.awareness.setLocalState({ user: { id: 'author', name: 'Author', color: '#51cf66' } });
    const peer = silent(urlOf(api, project, '1'), [
      stateVectorFrame(new Y.Doc()),
      updateFrame(writing('intruder')),
      awarenessFrame([{ clientId: 4711, clock: 1, state: JSON.stringify({ user: { name: 'Intruder' } }) }]),
    ]);
    const told = Buffer.concat([
      onTheWire(controlFrame(TOO_NEW)),
      closeOnTheWire(WS_CLOSE_SCHEMA_TOO_NEW, SCHEMA_TOO_NEW_MESSAGE),
    ]);
    await waitFor(() => peer.frames.length >= told.length, 'the refusal');
    // What it sent in the meantime (a request for the document, a change, a presence entry) and
    // sends now is not looked at.
    peer.send(stateVectorFrame(new Y.Doc()));
    peer.send(updateFrame(writing('intruder again')));
    author.map.set('round trip', 1);
    const reader = await join(api, project, CURRENT).whenSynced();
    await waitFor(() => reader.map.get('round trip') === 1, 'a change after the refusal');
    await sleep(150);
    expect(peer.frames).toEqual(told);
    for (const text of [ALPHA, BETA, seq, 'Compound 1', 'hello', 'Author']) {
      expect(peer.frames.includes(text), text).toBe(false);
    }
    await waitFor(() => reader.awareness.getStates().size === 1, 'the presence of the author');
    for (const client of [author, reader]) {
      expect([...client.map.keys()]).toEqual(['round trip']);
      expect(client.awareness.getStates().has(4711)).toBe(false);
      expect(client.closed).toBe(false);
    }
  });

  it('is refused the same by a server that has only just read the document from its files', async () => {
    const first = await start();
    const { project, author, seq } = await withCompound(first.api);
    await author.close();
    await first.server.close();

    // Nobody has the project open: the first to knock is the one that is behind.
    const { api } = await start({ dataDir: first.dataDir, roomIdleMs: 20 });
    const unnamed = await new Recorder(urlOf(api, project, null)).over();
    expect(unnamed.refusal?.status).toBe(UPGRADE_REQUIRED);
    const named = await new Recorder(urlOf(api, project, '1')).over();
    expect(named.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    expect(named.frames).toEqual([controlFrame(TOO_NEW)]);

    // The room has been put away again in between, and loaded again for each of these.
    await sleep(120);
    expect((await new Recorder(urlOf(api, project, '1')).over()).closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    await sleep(120);
    const current = await join(api, project, CURRENT).whenSynced();
    expect(current.doc.getMap('sequences').has(seq)).toBe(true);
    expect(schemaIn(current.doc)).toBe(SETTINGS_SCHEMA);
    expect(Object.keys(new ProjectDocument(current.doc).root().sequences).sort()).toEqual(
      [seq, 'main'].sort(),
    );
  });

  it('is let in when what it names is more than the server knows, and when the document claims more', async () => {
    const first = await start();
    const { project, author, seq } = await withCompound(first.api);
    for (const schema of [CURRENT, NEWER, `${CURRENT}.9`, '9'.repeat(400)]) {
      const client = await join(first.api, project, schema).whenSynced();
      expect(client.doc.getMap('sequences').has(seq), schema).toBe(true);
    }
    // A document that says it is newer than anything this server knows, as its files have it, is
    // still handed to a client that reads all the server knows, and to no client that reads less.
    const { api } = await writtenAs(first, project, 7, author.doc);
    await stored(api, project, (doc) => schemaIn(doc) === 7);
    const reader = await join(api, project, CURRENT).whenSynced();
    expect(schemaIn(reader.doc)).toBe(7);
    expect((await new Recorder(urlOf(api, project, '1')).over()).closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    expect((await new Recorder(urlOf(api, project, null)).over()).refusal?.status).toBe(UPGRADE_REQUIRED);
  });

  it('is told apart from one that is not by every odd value of the parameter, and nothing breaks', async () => {
    const { api } = await start();
    const { project, author } = await withCompound(api);
    const refused = [
      ...[
        '',
        'abc',
        'NaN',
        'Infinity',
        '-Infinity',
        '-1',
        '-3',
        '-0',
        '0',
        '1',
        '1.5',
        '2',
        '2.99999999',
        '02',
      ],
      ...['%2B3', '%203', '3%20', '3e0', '1e3', '0x3', '3.', '.3', '%EF%BC%93', '3%00', '%', '%zz', '=3'],
      ...['3&schema=1', '2&schema=3', '3&schema=', '3&schema=abc', '4&schema=3&schema=2.9', '%F0%9F%92%A5'],
    ];
    const taken = ['3', '3.0', '3.9', '003', '%33', '4', '3&schema=3', '5&schema=3', '9'.repeat(30)];

    const turnedAway = await Promise.all(
      refused.map((schema) => new Recorder(urlOf(api, project, schema)).over()),
    );
    turnedAway.forEach((recorder, i) => {
      expect(recorder.closeCode, refused[i]).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
      expect(recorder.frames, refused[i]).toEqual([controlFrame(TOO_NEW)]);
    });
    const joined = await Promise.all(taken.map((schema) => join(api, project, schema).whenSynced()));
    joined.forEach((client, i) => {
      expect(holdsCompound(client.doc), taken[i]).toBe(true);
      expect(client.closed, taken[i]).toBe(false);
    });

    // Longer than a request line may be: refused by the HTTP parser before anyone reads a schema.
    const endless = await new Recorder(urlOf(api, project, '9'.repeat(40_000))).over();
    expect(endless.opened).toBe(false);

    // The server is as it was.
    expect((await api.fetch('/api/health')).status).toBe(200);
    author.map.set('still here', true);
    await waitFor(() => joined.every((client) => client.map.get('still here') === true), 'a change');
  });

  it('is not kept on the books when it never answers the close: it goes at the heartbeat', async () => {
    const { api } = await start({ heartbeatMs: 80 });
    const { project } = await withCompound(api);
    const peer = silent(urlOf(api, project, '1'));
    const told = Buffer.concat([
      onTheWire(controlFrame(TOO_NEW)),
      closeOnTheWire(WS_CLOSE_SCHEMA_TOO_NEW, SCHEMA_TOO_NEW_MESSAGE),
    ]);
    await waitFor(() => peer.frames.length >= told.length, 'the refusal');
    expect(peer.ended).toBe(false);
    // Left to itself the socket would stay for as long as a close may take to be answered.
    await waitFor(() => peer.ended, 'the server to drop the peer', 3000);
    expect(peer.frames).toEqual(told);
  });

  it('takes nobody’s place and costs nobody theirs', async () => {
    const { api } = await start({ maxConnectionsPerRoom: 3 });
    const { project, author } = await withCompound(api);
    const viewerToken = await api.invite(project, 'viewer');
    const viewers = await Promise.all(
      [0, 1].map(() => join(api, project, CURRENT, 'project', viewerToken).whenSynced()),
    );

    // The room is full. An owner's link outranks the viewers: let in, it would take the place of
    // one. It is not let in, so it does not.
    const named = await new Recorder(urlOf(api, project, '1')).over();
    expect(named.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    const unnamed = await new Recorder(urlOf(api, project, null)).over();
    expect(unnamed.refusal?.status).toBe(UPGRADE_REQUIRED);
    // A viewer that is behind hears the reason too, not that the room is full.
    const lesser = await new Recorder(urlOf(api, project, '1', 'project', viewerToken)).over();
    expect(lesser.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    await sleep(150);
    for (const client of [author, ...viewers]) expect(client.closed).toBe(false);

    // An owner that reads the document does take a viewer's place.
    const owner = await join(api, project, CURRENT).whenSynced();
    await waitFor(() => viewers.some((viewer) => viewer.closed), 'a viewer to make way');
    expect(viewers.filter((viewer) => viewer.closed).map((viewer) => viewer.closeCode)).toEqual([
      WS_CLOSE_TRY_AGAIN_LATER,
    ]);
    expect(owner.closed).toBe(false);
  });
});

// ─────────────────────────────────────────────────── while it is connected ──

describe('a client that is connected when the first compound clip is made', () => {
  it('is closed with the code and never sent the change, while everyone who reads it carries on', async () => {
    const { api } = await start();
    const { project, author, store } = await laidOut(api);

    const unnamed = await join(api, project, null).whenSynced();
    const named = await join(api, project, '1').whenSynced();
    const fellow = await join(api, project, CURRENT).whenSynced();
    const newer = await join(api, project, NEWER).whenSynced();
    const peer = silent(urlOf(api, project, null), [stateVectorFrame(new Y.Doc())]);
    await waitFor(() => peer.heard(BETA), 'the document at the silent peer');
    unnamed.awareness.setLocalState({ user: { id: 'old', name: 'Old build', color: '#4dabf7' } });
    fellow.awareness.setLocalState({ user: { id: 'fellow', name: 'Fellow', color: '#51cf66' } });
    await waitFor(() => author.awareness.getStates().size === 2, 'both presence entries');
    // The old clients are members like any other until then: what they write is taken.
    unnamed.map.set('before', 1);
    await waitFor(
      () => fellow.map.get('before') === 1 && named.map.get('before') === 1,
      'an old client’s change',
    );
    const before = [unnamed, named].map((client) => Y.encodeStateAsUpdate(client.doc));
    // The peer on the bare socket has been sent all of that as well.
    await waitFor(
      () => ['before', 'Old build', 'Fellow'].every((text) => peer.heard(text)),
      'the peer to catch up',
    );
    await sleep(150);
    const heardBefore = peer.frames.length;

    const seq = group(store);

    await waitFor(() => unnamed.closed && named.closed, 'the old clients to be closed');
    for (const client of [unnamed, named]) {
      expect(client.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
      expect(client.controls).toEqual([{ type: 'hello', role: 'owner' }, TOO_NEW]);
    }
    // What they hold is the project as it was, to the byte.
    expect([unnamed, named].map((client) => Y.encodeStateAsUpdate(client.doc))).toEqual(before);
    for (const client of [unnamed, named]) {
      expect(holdsCompound(client.doc)).toBe(false);
      expect(schemaIn(client.doc)).toBe(1);
    }
    // On the wire: after what it had been sent, the error and the close, and not the change.
    const told = Buffer.concat([
      onTheWire(controlFrame(TOO_NEW)),
      closeOnTheWire(WS_CLOSE_SCHEMA_TOO_NEW, SCHEMA_TOO_NEW_MESSAGE),
    ]);
    await waitFor(() => peer.frames.length >= heardBefore + told.length, 'the refusal at the silent peer');
    expect(peer.frames.subarray(heardBefore)).toEqual(told);

    // Those who read it have it, and go on working together.
    for (const client of [fellow, newer]) {
      await waitFor(() => client.doc.getMap('sequences').has(seq), 'the compound clip');
      expect(schemaIn(client.doc)).toBe(SETTINGS_SCHEMA);
    }
    const theirs = new ProjectDocument(fellow.doc);
    expect(theirs.root().sequences[seq].name).toBe('Compound 1');
    theirs.commit([{ op: 'updateSequence', id: seq, patch: { name: 'Opening' } }]);
    await waitFor(() => store.root().sequences[seq]?.name === 'Opening', 'a change by the fellow');
    store.commit([{ op: 'updateClip', id: BETA, patch: { name: 'later' } }]);
    await waitFor(() => theirs.root().clips[BETA]?.name === 'later', 'a change by the author');

    // The old clients' presence went with them; nobody else's did.
    await waitFor(() => !author.awareness.getStates().has(unnamed.doc.clientID), 'the old presence to go');
    expect(author.awareness.getStates().has(fellow.doc.clientID)).toBe(true);

    // Nothing the peer on the bare socket sends from here on is looked at, and nothing more is sent to it.
    peer.send(updateFrame(writing('intruder')));
    peer.send(stateVectorFrame(new Y.Doc()));
    author.map.set('round trip', 1);
    await waitFor(() => newer.map.get('round trip') === 1, 'a change after the refusal');
    await sleep(150);
    expect(peer.frames.length).toBe(heardBefore + told.length);
    expect(peer.heard('Compound 1')).toBe(false);
    expect(peer.heard(seq)).toBe(false);
    for (const client of [author, fellow, newer]) {
      expect([...client.map.keys()].sort()).toEqual(['before', 'round trip']);
      expect(client.closed).toBe(false);
      expect(client.controls).toEqual([{ type: 'hello', role: 'owner' }]);
    }

    // Coming back changes nothing for them.
    expect((await new Recorder(urlOf(api, project, null)).over()).refusal?.status).toBe(UPGRADE_REQUIRED);
    expect((await new Recorder(urlOf(api, project, '1')).over()).frames).toEqual([controlFrame(TOO_NEW)]);
    theirs.destroy();
  });

  it('is closed as well when it reads compound clips, by the first setting that has a key of its own', async () => {
    const { api } = await start();
    const { project, author, store } = await laidOut(api);
    const before = await join(api, project, BEFORE_SETTINGS).whenSynced();
    const fellow = await join(api, project, CURRENT).whenSynced();
    const had = Y.encodeStateAsUpdate(before.doc);
    // A mask is written whole when it is made, which every build reads.
    store.commit([{ op: 'updateClip', id: ALPHA, patch: { mask: { ...DEFAULT_MASK } } }]);
    const of = (client: TestClient) => new ProjectDocument(client.doc).get().clips[ALPHA];
    await waitFor(() => of(before).mask !== null, 'the mask at a client of the build before');
    expect(schemaIn(before.doc)).toBe(1);
    const masked = Y.encodeStateAsUpdate(before.doc);
    expect(masked).not.toEqual(had);
    store.commit([{ op: 'updateClip', id: ALPHA, patch: { grade: { ...DEFAULT_GRADE, exposure: 0.5 } } }]);
    await waitFor(() => before.closed, 'the client of the build before to be closed');
    expect(before.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    expect(Y.encodeStateAsUpdate(before.doc)).toEqual(masked);
    await waitFor(() => of(fellow).grade !== null, 'the grade at a client of today');
    expect(of(fellow).grade).toEqual({ ...DEFAULT_GRADE, exposure: 0.5 });
    expect(schemaIn(author.doc)).toBe(SETTINGS_SCHEMA);
    // It finds the door closed from now on, also at a server that reads the project from its files.
    expect((await new Recorder(urlOf(api, project, BEFORE_SETTINGS)).over()).frames).toEqual([
      controlFrame(TOO_NEW),
    ]);
    expect(author.closed || fellow.closed).toBe(false);
  });

  it('is closed all the same when it is the one that sent the change', async () => {
    const { api } = await start();
    const { project, author } = await laidOut(api);
    const odd = await join(api, project, '1').whenSynced();
    // Not something an old build does: it says it reads the old layout and writes the new one.
    odd.doc.getMap('meta').set('schema', SCHEMA_VERSION);
    await waitFor(() => odd.closed, 'the client to be closed');
    expect(odd.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    await waitFor(() => schemaIn(author.doc) === SCHEMA_VERSION, 'the change at those who read it');
    expect(author.closed).toBe(false);
  });

  it('goes by the document as it stands: when it says less again, and then more again', async () => {
    const { api } = await start();
    const { project, author, store } = await laidOut(api);
    const first = await join(api, project, '1').whenSynced();
    group(store);
    await waitFor(() => first.closed, 'the first old client to be closed');

    // The editor never writes this. Written by hand, the document says what an old build reads.
    author.doc.getMap('meta').set('schema', 1);
    await stored(api, project, (doc) => schemaIn(doc) === 1);
    const second = await join(api, project, '1').whenSynced();
    const unnamed = await join(api, project, null).whenSynced();
    expect(second.closed || unnamed.closed).toBe(false);
    author.doc.getMap('meta').set('schema', SCHEMA_VERSION);
    await waitFor(() => second.closed && unnamed.closed, 'the old clients to be closed');
    expect([second.closeCode, unnamed.closeCode]).toEqual([WS_CLOSE_SCHEMA_TOO_NEW, WS_CLOSE_SCHEMA_TOO_NEW]);
    expect(schemaIn(second.doc)).toBe(1);
    expect(author.closed).toBe(false);
  });

  it('is closed when the document moves straight to a layout beyond what the server knows', async () => {
    const { api } = await start();
    const { project, author } = await laidOut(api);
    const old = await Promise.all([null, '1'].map((schema) => join(api, project, schema).whenSynced()));
    const fellow = await join(api, project, CURRENT).whenSynced();
    const before = old.map((client) => Y.encodeStateAsUpdate(client.doc));
    author.doc.getMap('meta').set('schema', SCHEMA_VERSION + 5);
    await waitFor(() => old.every((client) => client.closed), 'the old clients to be closed');
    expect(old.map((client) => client.closeCode)).toEqual([WS_CLOSE_SCHEMA_TOO_NEW, WS_CLOSE_SCHEMA_TOO_NEW]);
    expect(old.map((client) => Y.encodeStateAsUpdate(client.doc))).toEqual(before);
    // Whoever reads all the server knows stays, and is told nothing.
    await waitFor(() => schemaIn(fellow.doc) === SCHEMA_VERSION, 'the change at a client of today');
    await sleep(100);
    expect(fellow.closed || author.closed).toBe(false);
    expect(fellow.controls).toEqual([{ type: 'hello', role: 'owner' }]);
  });

  it('is closed when a project with compound clips is written over a plain one, as from a project file', async () => {
    const { api } = await start();
    const { project, author, store } = await laidOut(api);
    const old = await Promise.all([null, '1'].map((schema) => join(api, project, schema).whenSynced()));
    const fellow = await join(api, project, CURRENT).whenSynced();
    const peer = silent(urlOf(api, project, null), [stateVectorFrame(new Y.Doc())]);
    await waitFor(() => peer.heard(BETA), 'the document at the silent peer');
    await sleep(100);
    const heardBefore = peer.frames.length;
    const before = old.map((client) => Y.encodeStateAsUpdate(client.doc));

    // Another project, made elsewhere, with a compound clip in it, and saved as a file.
    const elsewhere = new ProjectDocument(new Y.Doc());
    elsewhere.initIfEmpty({});
    const [v1] = tracksOf(elsewhere.get()).video;
    elsewhere.commit([
      {
        op: 'addClip',
        clip: makeClip('video', v1.id, { id: 'gamma', start: 0, duration: 30, name: 'gamma' }),
      },
    ]);
    const seq = group(elsewhere, 'gamma');
    const file = serializeProject(elsewhere.root());
    elsewhere.destroy();

    // The whole project is replaced in one change, which is the one that says the number.
    const read = parseProjectFile(file);
    expect(Object.keys(read!.sequences).sort()).toEqual([seq, 'main'].sort());
    store.replaceAll(read!);
    await waitFor(() => old.every((client) => client.closed), 'the old clients to be closed');
    expect(old.map((client) => client.closeCode)).toEqual([WS_CLOSE_SCHEMA_TOO_NEW, WS_CLOSE_SCHEMA_TOO_NEW]);
    // They keep the project as it was before it was replaced: nothing of the replacement reached them.
    expect(old.map((client) => Y.encodeStateAsUpdate(client.doc))).toEqual(before);
    for (const client of old) expect(client.doc.getMap('clips').has(ALPHA)).toBe(true);
    const told = Buffer.concat([
      onTheWire(controlFrame(TOO_NEW)),
      closeOnTheWire(WS_CLOSE_SCHEMA_TOO_NEW, SCHEMA_TOO_NEW_MESSAGE),
    ]);
    await waitFor(() => peer.frames.length >= heardBefore + told.length, 'the refusal at the silent peer');
    await sleep(100);
    expect(peer.frames.subarray(heardBefore)).toEqual(told);
    expect(peer.heard('gamma') || peer.heard(seq)).toBe(false);

    await waitFor(() => fellow.doc.getMap('sequences').has(seq), 'the replacement at a client of today');
    expect(fellow.doc.getMap('clips').has(ALPHA)).toBe(false);
    expect(schemaIn(fellow.doc)).toBe(SETTINGS_SCHEMA);
    expect(fellow.closed || author.closed).toBe(false);
  });

  it('gives up its place at once, also when it never answers the close', async () => {
    const { api } = await start({ maxConnectionsPerRoom: 2 });
    const { project, author, store } = await laidOut(api);
    // A build from before on a bare socket, with a presence entry: it will answer nothing.
    const peer = silent(urlOf(api, project, null), [
      stateVectorFrame(new Y.Doc()),
      awarenessFrame([{ clientId: 4711, clock: 1, state: JSON.stringify({ user: { name: 'Old build' } }) }]),
    ]);
    await waitFor(() => author.awareness.getStates().has(4711), 'the presence of the old build');
    // The room is full: someone of the same rank finds no place.
    expect(await upgradeStatus(urlOf(api, project, CURRENT))).toBe(503);

    const seq = group(store);
    await waitFor(() => !author.awareness.getStates().has(4711), 'the old presence to go', 5000);
    // Its socket is still there, and will be until the server gives up waiting for an answer.
    expect(peer.ended).toBe(false);
    const fellow = await join(api, project, CURRENT).whenSynced();
    expect(fellow.doc.getMap('sequences').has(seq)).toBe(true);
    expect(fellow.awareness.getStates().has(4711)).toBe(false);
    expect(peer.heard(seq) || peer.heard('Compound 1')).toBe(false);
  });

  it('is not sent a copy of the document it was still waiting for', async () => {
    // A document too large to disappear into the socket buffers of the machine, so that a copy of
    // it on its way to a client that does not read keeps the next client waiting for its own.
    const made = await start({ maxOpenDocBytes: 256 * MIB });
    const project = await made.api.createProject();
    const viewerToken = await made.api.invite(project, 'viewer');
    const writer = await join(made.api, project, CURRENT).whenSynced();
    writer.map.set('blob', 'x'.repeat(24 * MIB));
    await stored(made.api, project, (doc) => doc.getMap('test').has('blob'));
    await writer.close();
    await made.server.close();
    const { api } = await start({
      maxOpenDocBytes: 256 * MIB,
      maxSyncBacklogBytes: 32 * MIB,
      dataDir: made.dataDir,
    });

    const stalled = join(api, project, CURRENT, 'project', viewerToken);
    await stalled.whenOpen();
    stalled.stall();
    await sleep(300);
    const waiting = [join(api, project, null), join(api, project, '1')];
    const current = join(api, project, CURRENT);
    await Promise.all([...waiting, current].map((client) => client.whenOpen()));
    await sleep(500);
    expect([...waiting, current].map((client) => client.synced)).toEqual([false, false, false]);

    // The document moves on while they wait: by someone who needs no copy of it to write to it.
    current.doc.getMap('meta').set('schema', SCHEMA_VERSION);
    await waitFor(() => waiting.every((client) => client.closed), 'the waiting old clients to be closed');
    expect(waiting.map((client) => client.closeCode)).toEqual([4426, 4426]);

    // The copy in the way is gone: the next in line is served, and it is not one of them.
    stalled.drop();
    await waitFor(() => current.synced, 'the next in line to be served', 30_000);
    expect((current.map.get('blob') as string).length).toBe(24 * MIB);
    for (const client of waiting) {
      expect(client.synced).toBe(false);
      expect(client.answers).toBe(0);
      expect(client.map.size).toBe(0);
    }
  });

  it('holds for many of them at once, connected and knocking', async () => {
    const { api } = await start({ maxConnectionsPerRoom: 80 });
    const { project, author, store } = await laidOut(api);
    const old = await Promise.all(
      Array.from({ length: 60 }, (_, i) => join(api, project, [null, '1', '0', 'abc'][i % 4]).whenSynced()),
    );
    const current = await Promise.all(
      Array.from({ length: 6 }, (_, i) => join(api, project, i % 2 ? CURRENT : NEWER).whenSynced()),
    );
    old.forEach((client, i) => client.awareness.setLocalState({ user: { id: `old-${i}` } }));
    await waitFor(() => author.awareness.getStates().size === old.length, 'the presence of all of them');
    const before = old.map((client) => Y.encodeStateAsUpdate(client.doc));

    const seq = group(store);
    await waitFor(() => old.every((client) => client.closed), 'all old clients to be closed');
    expect(new Set(old.map((client) => client.closeCode))).toEqual(new Set([WS_CLOSE_SCHEMA_TOO_NEW]));
    for (const client of old) expect(client.controls.at(-1)).toEqual(TOO_NEW);
    expect(old.map((client) => Y.encodeStateAsUpdate(client.doc))).toEqual(before);
    for (const client of current) {
      await waitFor(() => client.doc.getMap('sequences').has(seq), 'the compound clip');
      expect(client.closed).toBe(false);
    }
    await waitFor(() => author.awareness.getStates().size === 0, 'their presence to go');

    // All of them come back at once, again and again, and get nowhere.
    for (let round = 0; round < 3; round++) {
      const back = await Promise.all(
        Array.from({ length: 60 }, (_, i) =>
          new Recorder(urlOf(api, project, [null, '1', '0', 'abc'][i % 4])).over(),
        ),
      );
      back.forEach((recorder, i) => {
        if (i % 4 === 0) expect(recorder.refusal?.status).toBe(UPGRADE_REQUIRED);
        else expect(recorder.frames).toEqual([controlFrame(TOO_NEW)]);
        expect(recorder.frames.some((frame) => kindOf(frame) === 'sync')).toBe(false);
      });
    }
    // Their places are free: as many clients of today fit in as the room has room for.
    const more = await Promise.all(
      Array.from({ length: 60 }, () => join(api, project, CURRENT).whenSynced()),
    );
    for (const client of more) expect(client.doc.getMap('sequences').has(seq)).toBe(true);
    store.commit([{ op: 'updateSequence', id: seq, patch: { name: 'For everyone' } }]);
    const names = (client: TestClient): unknown =>
      (client.doc.getMap('sequences').get(seq) as Y.Map<unknown> | undefined)?.get('name');
    await waitFor(
      () => [...current, ...more].every((client) => names(client) === 'For everyone'),
      'a change',
    );
    for (const client of [author, ...current, ...more]) expect(client.closed).toBe(false);
  });
});

// ─────────────────────────────────────────── what the gate does not look at ──

describe('a client that reads settings with keys of their own, and nothing newer', () => {
  const exposure = (value: number): Edit => ({
    op: 'updateClip',
    id: ALPHA,
    patch: { grade: { ...DEFAULT_GRADE, exposure: value } },
  });
  /** A clip on a blurred copy of itself, which such a client shows with black bars. */
  const blurred: Edit = { op: 'updateClip', id: BETA, patch: { fit: 'blur' } };
  const fitIn = (doc: Y.Doc): unknown => (doc.getMap('clips').get(BETA) as Y.Map<unknown>).get('fit');

  it('stays through everything it reads, and is closed by the first thing it does not, without being sent it', async () => {
    const { api } = await start();
    const { project, author, store } = await laidOut(api);
    const before = await join(api, project, BEFORE_LOOKS).whenSynced();
    const fellow = await join(api, project, CURRENT).whenSynced();
    const peer = silent(urlOf(api, project, BEFORE_LOOKS), [stateVectorFrame(new Y.Doc())]);
    await waitFor(() => peer.heard(BETA), 'the document at the silent peer');

    // The document moves on under it as far as it reads: settings, compound clips, undo and redo.
    store.commit([exposure(0.5)]);
    const seq = group(store);
    store.undo();
    store.redo();
    store.commit([{ op: 'updateClip', id: BETA, patch: { fit: 'cover' } }]);
    await waitFor(
      () => fitIn(before.doc) === 'cover' && peer.heard('cover'),
      'the edits at the client from before',
    );
    expect(before.doc.getMap('sequences').has(seq)).toBe(true);
    expect(schemaIn(before.doc)).toBe(SETTINGS_SCHEMA);
    // It works along with the others.
    const theirs = new ProjectDocument(before.doc);
    theirs.commit([exposure(0.7), { op: 'updateClip', id: BETA, patch: { name: 'Named by it' } }]);
    await waitFor(() => store.get().clips[BETA].name === 'Named by it', 'what it writes, at the author');
    expect(schemaIn(author.doc)).toBe(SETTINGS_SCHEMA);
    await sleep(100);
    const had = Y.encodeStateAsUpdate(before.doc);

    store.commit([blurred]);
    await waitFor(() => before.closed, 'the client from before to be closed');
    expect(before.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    expect(before.controls).toEqual([{ type: 'hello', role: 'owner' }, TOO_NEW]);
    expect(Y.encodeStateAsUpdate(before.doc)).toEqual(had);
    await waitFor(() => fitIn(fellow.doc) === 'blur', 'the change at a client of today');
    expect(schemaIn(fellow.doc)).toBe(LOOKS);
    await waitFor(() => peer.heard(SCHEMA_TOO_NEW), 'the refusal at the silent peer');
    await sleep(100);
    expect(peer.heard('blur')).toBe(false);
    expect(author.closed || fellow.closed).toBe(false);

    // The door stays closed to it when the change is taken back, and is open to everyone else.
    store.undo();
    await stored(api, project, (doc) => fitIn(doc) === 'cover');
    expect((await new Recorder(urlOf(api, project, BEFORE_LOOKS)).over()).frames).toEqual([
      controlFrame(TOO_NEW),
    ]);
    theirs.destroy();
  });

  /** What somebody with the document `doc` who is not connected does to it, written under `client`. */
  function away(doc: Y.Doc, client: number, edit: Edit): Uint8Array {
    const own = new Y.Doc();
    own.clientID = client;
    Y.applyUpdate(own, Y.encodeStateAsUpdate(doc));
    const before = Y.encodeStateVector(own);
    const store = new ProjectDocument(own);
    store.commit([edit]);
    store.destroy();
    return Y.encodeStateAsUpdate(own, before);
  }

  // Which of two numbers stays goes by the client ids, whichever arrives first.
  for (const [look, slider] of [
    [0x7ffffff0, 0x7ffffff1],
    [0x7ffffff1, 0x7ffffff0],
  ]) {
    const stays = look > slider ? 'the higher' : 'the lower';
    for (const order of ['first', 'last', 'together with the other']) {
      it(`is closed when two people who had not heard of each other say two numbers: ${stays} would stay, and the higher comes ${order}`, async () => {
        const { api } = await start();
        const { project, author, store } = await laidOut(api);
        const high = away(author.doc, look, blurred);
        const low = away(author.doc, slider, exposure(0.5));
        // On its own each of them says what it takes, and of the two one is left.
        const both = new Y.Doc();
        for (const update of [Y.encodeStateAsUpdate(author.doc), high, low]) Y.applyUpdate(both, update);
        expect(schemaIn(both)).toBe(look > slider ? LOOKS : SETTINGS_SCHEMA);

        const before = await join(api, project, BEFORE_LOOKS).whenSynced();
        const fellow = await join(api, project, CURRENT).whenSynced();
        const peer = silent(urlOf(api, project, BEFORE_LOOKS), [stateVectorFrame(new Y.Doc())]);
        await waitFor(() => peer.heard(BETA), 'the document at the silent peer');
        const sender = new Recorder(urlOf(api, project, CURRENT));
        await sender.has(2);
        const sent = { first: [high, low], last: [low, high] }[order] ?? [Y.mergeUpdates([low, high])];
        for (const update of sent) sender.send(updateFrame(update));

        await waitFor(() => before.closed && peer.heard(SCHEMA_TOO_NEW), 'those from before to be closed');
        expect(before.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
        await waitFor(
          () =>
            [author, fellow].every(({ doc }) => fitIn(doc) === 'blur' && schemaIn(doc) === LOOKS) &&
            store.get().clips[ALPHA].grade?.exposure === 0.5,
          'both edits and the higher number at everyone else',
        );
        await sleep(100);
        expect(fitIn(before.doc)).not.toBe('blur');
        expect(peer.heard('blur')).toBe(false);
        // The number is what the server holds and keeps.
        await stored(api, project, (doc) => schemaIn(doc) === LOOKS);
        expect((await new Recorder(urlOf(api, project, BEFORE_LOOKS)).over()).frames).toEqual([
          controlFrame(TOO_NEW),
        ]);
        expect(author.closed || fellow.closed).toBe(false);
      });
    }
  }

  it('keeps the number that is there while the change that raises it waits for another', async () => {
    const { api } = await start();
    const { project, author, seq } = await withCompound(api);
    await waitFor(() => schemaIn(author.doc) === SETTINGS_SCHEMA, 'the compound clip');
    // Two changes made offline by one person, of which the later one arrives alone. What it deletes
    // goes at once, and that is the number it puts another one in the place of.
    const own = new Y.Doc();
    Y.applyUpdate(own, Y.encodeStateAsUpdate(author.doc));
    const made: Uint8Array[] = [];
    own.on('update', (update: Uint8Array) => made.push(update));
    const away = new ProjectDocument(own);
    away.commit([{ op: 'updateClip', id: ALPHA, patch: { opacity: 0.5 } }]);
    away.commit([blurred]);
    expect(made).toHaveLength(2);
    const waiting = new Y.Doc();
    for (const update of [Y.encodeStateAsUpdate(author.doc), made[1]]) Y.applyUpdate(waiting, update);
    expect(waiting.getMap('sequences').has(seq)).toBe(true);
    expect(schemaIn(waiting)).toBeUndefined();

    const before = await join(api, project, BEFORE_LOOKS).whenSynced();
    const sender = new Recorder(urlOf(api, project, CURRENT));
    await sender.has(2);
    sender.send(updateFrame(made[1]));
    await stored(api, project, setAside);
    // The compound clip is here, so whoever does not read it is still kept out.
    expect((await new Recorder(urlOf(api, project, BEFORE_SETTINGS)).over()).frames).toEqual([
      controlFrame(TOO_NEW),
    ]);
    await waitFor(() => schemaIn(author.doc) === SETTINGS_SCHEMA, 'the number to be put back');
    expect(before.closed).toBe(false);
    // Those who read it stay until the change is placed.
    sender.send(updateFrame(made[0]));
    await waitFor(() => before.closed, 'the client from before to be closed');
    expect(fitIn(before.doc)).not.toBe('blur');
    await waitFor(() => fitIn(author.doc) === 'blur' && schemaIn(author.doc) === LOOKS, 'both');
    await stored(api, project, (doc) => schemaIn(doc) === LOOKS);
    away.destroy();
  });

  it('is let in again when somebody who has the higher number writes the lower in its place', async () => {
    const { api } = await start();
    const { project, author, store } = await laidOut(api);
    store.commit([blurred]);
    await stored(api, project, (doc) => schemaIn(doc) === LOOKS);
    // No editor does this, and what is written by hand is meant.
    author.doc.getMap('meta').set('schema', SETTINGS_SCHEMA);
    await stored(api, project, (doc) => schemaIn(doc) === SETTINGS_SCHEMA);
    const before = await join(api, project, BEFORE_LOOKS).whenSynced();
    await sleep(100);
    expect(before.closed).toBe(false);
    expect(schemaIn(author.doc)).toBe(SETTINGS_SCHEMA);
  });
});

describe('a client that reads the looks, and nothing newer', () => {
  it('stays through a look and a blurred copy, and is closed by the first voice that is made clear', async () => {
    const { api } = await start();
    const { project, author, store } = await laidOut(api);
    const before = await join(api, project, BEFORE_MOVING).whenSynced();
    const fellow = await join(api, project, CURRENT).whenSynced();
    const of = (doc: Y.Doc, key: string): unknown =>
      (doc.getMap('clips').get(BETA) as Y.Map<unknown>).get(key);
    store.commit([{ op: 'updateClip', id: BETA, patch: { fit: 'blur' } }]);
    await waitFor(() => of(before.doc, 'fit') === 'blur', 'the blurred copy at the client from before');
    expect(schemaIn(before.doc)).toBe(LOOKS);
    store.commit([{ op: 'updateClip', id: BETA, patch: { clearVoice: 60 } }]);
    await waitFor(() => before.closed, 'the client from before to be closed');
    expect(before.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    expect(of(before.doc, 'clearVoice')).toBeUndefined();
    await waitFor(() => of(fellow.doc, 'clearVoice') === 60, 'the change at a client of today');
    expect(schemaIn(fellow.doc)).toBe(SCHEMA_VERSION);
    expect(author.closed || fellow.closed).toBe(false);
    expect((await new Recorder(urlOf(api, project, BEFORE_MOVING)).over()).frames).toEqual([
      controlFrame(TOO_NEW),
    ]);
  });

  const keyframes = {
    'mask:x': [
      { t: 0, v: 0.2, e: 'linear' as const },
      { t: 9, v: 0.8, e: 'linear' as const },
    ],
  };
  const change = (patch: Partial<Clip>): Edit => ({ op: 'updateClip', id: BETA, patch });

  for (const [what, needs, told] of [
    ['a mask that moves', (): Partial<Clip> => ({ keyframes }), 'mask:x'],
    ['an area that is hidden', (): Partial<Clip> => ({ effects: [makeEffect('hideArea')!] }), 'hideArea'],
  ] as const) {
    it(`is closed by ${what}, without being sent it, and stays through everything else`, async () => {
      const { api } = await start();
      const { project, author, store } = await laidOut(api);
      const before = await join(api, project, BEFORE_MOVING).whenSynced();
      const fellow = await join(api, project, CURRENT).whenSynced();
      const peer = silent(urlOf(api, project, BEFORE_MOVING), [stateVectorFrame(new Y.Doc())]);
      await waitFor(() => peer.heard(BETA), 'the document at the silent peer');
      store.commit([change({ fit: 'blur', mask: { ...DEFAULT_MASK } })]);
      const theirs = new ProjectDocument(before.doc);
      await waitFor(() => theirs.get().clips[BETA].mask !== null, 'the mask at the client from before');
      expect(schemaIn(before.doc)).toBe(LOOKS);
      const had = Y.encodeStateAsUpdate(before.doc);

      store.commit([change(needs())]);
      await waitFor(() => before.closed, 'the client from before to be closed');
      expect(before.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
      expect(before.controls).toEqual([{ type: 'hello', role: 'owner' }, TOO_NEW]);
      expect(Y.encodeStateAsUpdate(before.doc)).toEqual(had);
      await waitFor(() => schemaIn(fellow.doc) === SCHEMA_VERSION, 'the change at a client of today');
      expect(new ProjectDocument(fellow.doc).get().clips[BETA]).toEqual(store.get().clips[BETA]);
      await waitFor(() => peer.heard(SCHEMA_TOO_NEW), 'the refusal at the silent peer');
      await sleep(100);
      expect(peer.heard(told)).toBe(false);
      expect((await new Recorder(urlOf(api, project, BEFORE_MOVING)).over()).frames).toEqual([
        controlFrame(TOO_NEW),
      ]);
      expect(author.closed || fellow.closed).toBe(false);
      theirs.destroy();
    });
  }
});

describe('a number beyond the layouts this server knows', () => {
  const NEXT = SCHEMA_VERSION + 1;
  /** What a client can say that no editor of this server says. */
  const UNKNOWN = [999, NEXT, NEXT - 0.5, Infinity];
  const say = (client: { doc: Y.Doc }, schema: unknown): void =>
    void client.doc.getMap('meta').set('schema', schema);

  it('is put back at once for everyone, whoever wrote it, and everyone goes on editing', async () => {
    const { api, dataDir, server } = await start();
    const { project, author, store } = await laidOut(api);
    const fellow = await join(api, project, CURRENT).whenSynced();
    const theirs = new ProjectDocument(fellow.doc);
    const odd = await join(api, project, CURRENT).whenSynced();
    const own = new ProjectDocument(odd.doc);
    const everyone = [store, theirs, own];
    const nameOf = (s: ProjectDocument): string => s.get().clips[ALPHA].name;

    store.commit([{ op: 'updateClip', id: ALPHA, patch: { name: 'Named by the author' } }]);
    await waitFor(
      () => nameOf(theirs) === 'Named by the author' && nameOf(own) === nameOf(theirs),
      'the name',
    );
    for (const schema of UNKNOWN) {
      say(odd, schema);
      expect(own.newer, String(schema)).toBe(true);
      await waitFor(
        () => everyone.every((s) => schemaIn(s.doc) === SCHEMA_VERSION),
        `${schema} to be put back`,
      );
      expect(everyone.map((s) => s.newer)).toEqual([false, false, false]);
    }

    // What was done before can be taken back, and made again, and others can go on as well.
    expect(store.undo()).toEqual({ changed: true, dropped: 0 });
    await waitFor(() => everyone.every((s) => nameOf(s) === ALPHA), 'the undo at everyone');
    expect(store.redo()).toEqual({ changed: true, dropped: 0 });
    own.commit([{ op: 'updateClip', id: BETA, patch: { name: 'Named by the odd one' } }]);
    await waitFor(
      () => everyone.every((s) => s.get().clips[BETA].name === 'Named by the odd one' && nameOf(s) !== ALPHA),
      'both edits at everyone',
    );
    expect([author.closed, fellow.closed, odd.closed]).toEqual([false, false, false]);

    // It is what the server holds and keeps.
    await Promise.all([author.close(), fellow.close(), odd.close()]);
    await server.close();
    const again = await start({ dataDir });
    const later = await join(again.api, project, CURRENT).whenSynced();
    expect(schemaIn(later.doc)).toBe(SCHEMA_VERSION);
  });

  it('is put back when it comes with the first of the document, and with an edit made offline', async () => {
    const { api } = await start();
    const project = await api.createProject();
    const offline = new Y.Doc();
    layOut({ doc: offline });
    offline.getMap('meta').set('schema', 12);
    const client = join(api, project, CURRENT);
    Y.applyUpdate(client.doc, Y.encodeStateAsUpdate(offline));
    await client.whenSynced();
    await waitFor(() => schemaIn(client.doc) === SCHEMA_VERSION, 'the number to be put back');
    await stored(api, project, (doc) => schemaIn(doc) === SCHEMA_VERSION && doc.getMap('clips').has(BETA));
  });

  it('is answered once each time it is said, and by nobody but the server', async () => {
    const { api } = await start();
    const { project } = await laidOut(api);
    const watching = await new Recorder(urlOf(api, project, CURRENT));
    await watching.has(2);
    watching.send(stateVectorFrame(new Y.Doc()));
    await watching.has(3);
    await sleep(100);
    const before = watching.frames.length;

    // One that says it again whenever it is put back, as long as it can.
    const TIMES = 40;
    const odd = await join(api, project, CURRENT).whenSynced();
    let said = 0;
    const again = (): void => {
      if (schemaIn(odd.doc) !== 999 && said < TIMES) {
        said++;
        say(odd, 999);
      }
    };
    odd.doc.getMap('meta').observe(() => queueMicrotask(again));
    again();
    await waitFor(() => said === TIMES && schemaIn(odd.doc) === SCHEMA_VERSION, 'the last answer');
    await sleep(150);
    // Each time the number itself and the answer to it, and then nothing more.
    const changes = watching.frames.slice(before).filter((frame) => kindOf(frame) === 'sync');
    expect(changes).toHaveLength(2 * TIMES);
    expect(schemaIn(odd.doc)).toBe(SCHEMA_VERSION);
    await stored(api, project, (doc) => schemaIn(doc) === SCHEMA_VERSION);
  });

  it('ends the same when two say it at once and a project is written over the one that is there', async () => {
    const { api } = await start();
    const { project, author, store, seq } = await withCompound(api);
    const [one, two] = await Promise.all([1, 2].map(() => join(api, project, CURRENT).whenSynced()));
    const restored = parseProjectFile(serializeProject(store.root()))!;
    store.commit([{ op: 'removeClip', id: BETA }]);
    for (let round = 0; round < 10; round++) {
      say(one, 999);
      say(two, 1000 + round);
      // As a version is restored: all of the project replaced in one change.
      store.replaceAll(restored);
    }
    await waitFor(
      () => [author, one, two].every((c) => schemaIn(c.doc) === SCHEMA_VERSION),
      'one number at everyone',
    );
    await waitFor(() => !store.newer, 'the author to edit again');
    store.replaceAll(restored);
    await waitFor(() => [one, two].every((c) => c.doc.getMap('clips').has(BETA)), 'the restored project');
    expect(Object.keys(new ProjectDocument(two.doc).root().sequences).sort()).toEqual([seq, 'main'].sort());
    expect([author, one, two].map((c) => schemaIn(c.doc))).toEqual([
      SCHEMA_VERSION,
      SCHEMA_VERSION,
      SCHEMA_VERSION,
    ]);
  });

  it('is put back when it had to wait for a change it builds on, whoever brings that one', async () => {
    const { api } = await start();
    const { project, author } = await laidOut(api);
    const away = new Y.Doc();
    Y.applyUpdate(away, Y.encodeStateAsUpdate(author.doc));
    const made: Uint8Array[] = [];
    away.on('update', (update: Uint8Array) => made.push(update));
    away.getMap('meta').set('note', 'first');
    away.getMap('meta').set('schema', 999);
    expect(made).toHaveLength(2);

    const odd = await join(api, project, CURRENT).whenSynced();
    odd.send(updateFrame(made[1]));
    await sleep(100);
    expect(schemaIn(author.doc)).not.toBe(999);
    const other = await join(api, project, CURRENT).whenSynced();
    other.send(updateFrame(made[0]));
    await waitFor(() => author.doc.getMap('meta').get('note') === 'first', 'the change that was missing');
    await waitFor(() => schemaIn(author.doc) === SCHEMA_VERSION, 'the number to be put back');
    await stored(api, project, (doc) => schemaIn(doc) === SCHEMA_VERSION);
  });

  it('is put back when the rest of the message it came in cannot be taken', async () => {
    const { api } = await start();
    const { project, author, store } = await laidOut(api);
    const odd = await join(api, project, CURRENT).whenSynced();
    const encoder = encoding.createEncoder();
    const client = 0xfffffff0;
    // One client, two structs from clock 0 on: the number, and one whose left neighbour is a
    // struct of the same client that comes later, which Yjs finds out when it is at it.
    for (const n of [1, 2, client, 0]) encoding.writeVarUint(encoder, n);
    encoding.writeUint8(encoder, 0x20 | 8);
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarString(encoder, 'meta');
    encoding.writeVarString(encoder, 'schema');
    encoding.writeVarUint(encoder, 1);
    encoding.writeAny(encoder, 999);
    encoding.writeUint8(encoder, 0x80 | 8);
    encoding.writeVarUint(encoder, client);
    encoding.writeVarUint(encoder, 50);
    encoding.writeVarUint(encoder, 1);
    encoding.writeAny(encoder, 1);
    encoding.writeVarUint(encoder, 0);
    odd.send(updateFrame(encoding.toUint8Array(encoder)));
    await waitFor(() => odd.closed, 'the connection to be closed');
    await waitFor(() => schemaIn(author.doc) === SCHEMA_VERSION, 'the number to be put back');
    await stored(api, project, (doc) => schemaIn(doc) === SCHEMA_VERSION);
    expect(store.newer).toBe(false);
  });

  it('is left alone in a document whose files say so, until it says less', async () => {
    const first = await start();
    const { project, author } = await laidOut(first.api);
    const { api } = await writtenAs(first, project, NEXT, author.doc);
    const [one, two] = await Promise.all([1, 2].map(() => join(api, project, CURRENT).whenSynced()));
    expect([one, two].map((c) => schemaIn(c.doc))).toEqual([NEXT, NEXT]);
    expect(new ProjectDocument(two.doc).newer).toBe(true);
    // A change that leaves the number alone, and one that writes another such number.
    one.doc.getMap('clips').delete(BETA);
    say(one, NEXT + 1);
    await waitFor(() => schemaIn(two.doc) === NEXT + 1, 'the other number');
    await sleep(100);
    expect([one, two].map((c) => schemaIn(c.doc))).toEqual([NEXT + 1, NEXT + 1]);
    // Once it says what the server knows, it is a document like any other.
    say(one, SCHEMA_VERSION);
    await waitFor(() => schemaIn(two.doc) === SCHEMA_VERSION, 'the number the server knows');
    say(two, NEXT + 2);
    await waitFor(
      () => [one, two].every((c) => schemaIn(c.doc) === SCHEMA_VERSION),
      'the number to be put back',
    );
    await stored(api, project, (doc) => schemaIn(doc) === SCHEMA_VERSION);
  });

  it('is nothing the server looks for in the review document, or in what is no number', async () => {
    const { api } = await start();
    const { project, author } = await laidOut(api);
    const review = await join(api, project, CURRENT, 'review').whenSynced();
    const reader = await join(api, project, CURRENT, 'review').whenSynced();
    say(review, 999);
    await waitFor(() => schemaIn(reader.doc) === 999, 'the change in the review document');
    for (const odd of ['999', true, null, NaN, -5]) {
      say(author, odd);
      await stored(api, project, (doc) => Object.is(schemaIn(doc), odd));
    }
    await sleep(50);
    expect([schemaIn(author.doc), schemaIn(reader.doc)]).toEqual([-5, 999]);
  });
});

describe('the review document and presence', () => {
  it('lets every client into the review document of a project with compound clips', async () => {
    const { api } = await start();
    const { project, store } = await withCompound(api);
    const commenterToken = await api.invite(project, 'commenter');
    const reviewer = await join(api, project, CURRENT, 'review').whenSynced();
    reviewer.map.set('first comment', 'by the owner');

    const old = await Promise.all(
      [null, '1', '0', 'abc'].map((schema) =>
        join(api, project, schema, 'review', commenterToken).whenSynced(),
      ),
    );
    for (const client of old) {
      await waitFor(() => client.map.get('first comment') === 'by the owner', 'the comments');
      expect(client.controls).toEqual([{ type: 'hello', role: 'commenter' }]);
    }
    old.forEach((client, i) => client.map.set(`comment ${i}`, 'by an old build'));
    await waitFor(() => reviewer.map.size === 1 + old.length, 'the comments of the old clients');

    // The project goes on changing meanwhile, and none of it touches them.
    group(store, BETA);
    reviewer.map.set('second comment', 'later');
    for (const client of old) {
      await waitFor(() => client.map.get('second comment') === 'later', 'a later comment');
      expect(client.closed).toBe(false);
    }
    // A review document that says something about a schema is not a project document.
    reviewer.doc.getMap('meta').set('schema', SCHEMA_VERSION);
    old[0].map.set('after', true);
    await waitFor(() => reviewer.map.get('after') === true, 'a comment after that');
    await sleep(100);
    for (const client of old) expect(client.closed).toBe(false);
    const late = await join(api, project, null, 'review', commenterToken).whenSynced();
    expect(late.map.get('after')).toBe(true);
  });

  it('leaves presence as it was: nothing in it moves the gate, and the gate takes none of it away', async () => {
    const { api } = await start();
    const { project, author, store } = await laidOut(api);
    const old = await join(api, project, null).whenSynced();
    const fellow = await join(api, project, CURRENT).whenSynced();
    // What a client says about itself says nothing about the document, whatever it says.
    old.awareness.setLocalState({ user: { id: 'old', name: 'Old' }, schema: 1, seq: 'main' });
    fellow.awareness.setLocalState({
      user: { id: 'fellow', name: 'Fellow' },
      schema: 99,
      seq: 'inner',
      meta: { schema: SCHEMA_VERSION },
    });
    author.awareness.setLocalState({ user: { id: 'author', name: 'Author' }, schema: SCHEMA_VERSION });
    for (const client of [author, old, fellow]) {
      await waitFor(() => client.awareness.getStates().size === 3, 'everyone’s presence');
    }
    const name = (client: TestClient, of: TestClient): unknown =>
      (client.awareness.getStates().get(of.doc.clientID) as { user?: { name?: string } } | undefined)?.user
        ?.name;
    expect([name(old, fellow), name(old, author), name(fellow, old)]).toEqual(['Fellow', 'Author', 'Old']);
    await sleep(100);
    expect(old.closed).toBe(false);

    // The old client goes when the document moves on. Its entry goes with it, and only its entry.
    group(store);
    await waitFor(() => old.closed, 'the old client to be closed');
    for (const client of [author, fellow]) {
      await waitFor(() => !client.awareness.getStates().has(old.doc.clientID), 'the old entry to go');
    }
    expect(name(author, fellow)).toBe('Fellow');
    expect(name(fellow, author)).toBe('Author');
    fellow.awareness.setLocalStateField('playhead', 12);
    await waitFor(
      () => (author.awareness.getStates().get(fellow.doc.clientID) as { playhead?: number })?.playhead === 12,
      'presence after the gate closed',
    );
    // Someone who joins now is told who is here, as ever.
    const late = await join(api, project, NEWER).whenSynced();
    await waitFor(() => late.awareness.getStates().size === 2, 'presence for a late joiner');
    expect(late.presenceBeforeSync).toBe(0);
  });
});

// ───────────────────────────────────────────── what the document sets aside ──

describe('a change the server cannot place yet', () => {
  /**
   * Two changes in a row by someone whose copy of the project the server has not heard from since
   * `from`: a plain one, and then `second`. The second names what the first wrote, so a document
   * that is given it alone sets it aside until the first arrives.
   */
  function twoChanges(from: Y.Doc, second: (store: ProjectDocument) => void): [Uint8Array, Uint8Array] {
    const away = new Y.Doc();
    Y.applyUpdate(away, Y.encodeStateAsUpdate(from));
    const changes: Uint8Array[] = [];
    away.on('update', (update: Uint8Array) => changes.push(update));
    const store = new ProjectDocument(away);
    store.commit([{ op: 'updateClip', id: BETA, patch: { name: 'first' } }]);
    second(store);
    store.destroy();
    expect(changes).toHaveLength(2);
    return [changes[0], changes[1]];
  }

  /**
   * The same after the page has been loaded again in between: each of `changes` is made under a
   * client id of its own by a copy of the project that has what came before, `from` first of all. A
   * document that is given a later one alone places what does not name anything it lacks.
   */
  function changesAcrossReloads(from: Y.Doc, changes: ((store: ProjectDocument) => void)[]): Uint8Array[] {
    let kept = Y.encodeStateAsUpdate(from);
    return changes.map((change) => {
      const page = new Y.Doc();
      Y.applyUpdate(page, kept);
      const made: Uint8Array[] = [];
      page.on('update', (update: Uint8Array) => made.push(update));
      const store = new ProjectDocument(page);
      change(store);
      store.destroy();
      expect(made).toHaveLength(1);
      kept = Y.encodeStateAsUpdate(page);
      return made[0];
    });
  }

  /** The document a frame of the server carries, in a document of its own. */
  function documentIn(frame: Uint8Array): Y.Doc {
    const doc = new Y.Doc();
    const decoder = decoding.createDecoder(frame);
    expect(decoding.readVarUint(decoder)).toBe(WS_MSG_SYNC);
    expect(syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), doc, null)).toBe(
      syncProtocol.messageYjsSyncStep2,
    );
    return doc;
  }

  /** Everything of the document the server sent on a connection, in a document of its own. */
  function documentOf(frames: Uint8Array[]): Y.Doc {
    const doc = new Y.Doc();
    for (const frame of frames.filter((sent) => kindOf(sent) === 'sync')) {
      const decoder = decoding.createDecoder(frame);
      decoding.readVarUint(decoder);
      syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), doc, null);
    }
    return doc;
  }

  it('is not handed to a client that is behind while it waits: it may be the first compound clip', async () => {
    const { api } = await start();
    const { project, author } = await laidOut(api);
    let seq = '';
    const [first, compound] = twoChanges(author.doc, (store) => (seq = group(store)));
    for (const text of ['Compound 1', seq]) expect(Buffer.from(compound).includes(text), text).toBe(true);
    // One client that is behind is in the room all along, and has the document.
    const early = new Recorder(urlOf(api, project, '1'));
    await early.has(2);
    early.send(stateVectorFrame(new Y.Doc()));
    await early.has(3);

    // The later change arrives alone: its sender made it before the server had asked for the rest.
    const sender = new Recorder(urlOf(api, project, CURRENT));
    await sender.has(2);
    sender.send(updateFrame(compound));
    await stored(api, project, setAside);
    // The document is still written as it was: nothing the change puts in is in it.
    expect(schemaIn(author.doc)).not.toBe(SETTINGS_SCHEMA);
    expect(holdsCompound(author.doc)).toBe(false);

    // A client that is behind is let in, and asks for the document. It gets what the document
    // holds, and nothing of what is waiting to get into it.
    const old = new Recorder(urlOf(api, project, '1'));
    await old.has(2);
    old.send(stateVectorFrame(new Y.Doc()));
    await old.has(3);
    const handed = documentIn(old.frames[2]);
    expect(handed.getMap('clips').has(BETA)).toBe(true);
    expect(setAside(handed)).toBe(false);
    for (const text of ['Compound 1', seq, 'seqId']) {
      expect(Buffer.from(old.frames[2]).includes(text), text).toBe(false);
    }
    const unnamed = await join(api, project, null).whenSynced();
    expect(setAside(unnamed.doc)).toBe(false);
    // One that reads all this server knows is handed it as it always was.
    const fellow = await join(api, project, CURRENT).whenSynced();
    expect(setAside(fellow.doc)).toBe(true);
    const before = Y.encodeStateAsUpdate(unnamed.doc);

    // The change it waited for arrives: the document moves on, and they are shown the door.
    sender.send(updateFrame(first));
    await old.over();
    await waitFor(() => unnamed.closed, 'the old client to be closed');
    expect([old.closeCode, unnamed.closeCode]).toEqual([WS_CLOSE_SCHEMA_TOO_NEW, WS_CLOSE_SCHEMA_TOO_NEW]);
    expect(old.frames.at(-1)).toEqual(controlFrame(TOO_NEW));
    expect(old.frames.filter((frame) => kindOf(frame) === 'sync')).toHaveLength(2);
    for (const frame of old.frames) {
      for (const text of ['Compound 1', seq, 'seqId', 'first']) {
        expect(Buffer.from(frame).includes(text), text).toBe(false);
      }
    }
    expect(Y.encodeStateAsUpdate(unnamed.doc)).toEqual(before);
    // The same for the one that was in the room when the change arrived alone. What a change takes
    // out of a document Yjs takes out at once, and that much it was told; of what the change puts
    // in, nothing.
    expect((await early.over()).closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    expect(early.frames.at(-1)).toEqual(controlFrame(TOO_NEW));
    for (const frame of early.frames) {
      for (const text of ['Compound 1', seq, 'seqId', 'first']) {
        expect(Buffer.from(frame).includes(text), text).toBe(false);
      }
    }
    const kept = documentOf(early.frames);
    expect(kept.getMap('clips').has(ALPHA) && kept.getMap('clips').has(BETA)).toBe(true);
    expect(holdsCompound(kept) || setAside(kept)).toBe(false);
    expect(schemaIn(kept)).not.toBe(SETTINGS_SCHEMA);
    await waitFor(() => fellow.doc.getMap('sequences').has(seq), 'the compound clip');
    expect(setAside(fellow.doc)).toBe(false);
    expect(schemaIn(fellow.doc)).toBe(SETTINGS_SCHEMA);
    expect(fellow.closed || author.closed).toBe(false);
  });

  /** The id and the name of a clip that shows a sequence: text that is in the document nowhere else. */
  const SHOWS = 'clip-shows';
  /** A clip that shows the sequence `seqId`, on the second picture track of the project. */
  const showing = (store: ProjectDocument, seqId: string) =>
    makeClip('video', tracksOf(store.get()).video[1].id, {
      id: SHOWS,
      name: SHOWS,
      seqId,
      start: 200,
      duration: 30,
    });
  const firstOnes: Record<string, (store: ProjectDocument) => void> = {
    'the first compound clip': (store) => void group(store),
    'a project written over it that has one': (store) => {
      const other = layOut({ doc: new Y.Doc() });
      group(other);
      store.replaceAll(other.get());
    },
    'a project written over it with a clip whose compound clip is gone': (store) => {
      const other = layOut({ doc: new Y.Doc() });
      other.commit([{ op: 'addClip', clip: showing(other, 'gone') }]);
      store.replaceAll(other.get());
    },
    'a clip whose compound clip is gone': (store) =>
      store.commit([{ op: 'addClip', clip: showing(store, 'gone') }]),
  };
  for (const [what, make] of Object.entries(firstOnes)) {
    it(`is not passed on in part to a client that is behind, when it is ${what} and the project has not arrived`, async () => {
      const { api } = await start();
      const project = await api.createProject();
      // Made and gone on with while the server was away, with the page loaded again in between.
      const begun = new Y.Doc();
      layOut({ doc: begun }).destroy();
      const [compound] = changesAcrossReloads(begun, [make]);
      const texts = ['Compound 1', SHOWS, 'seqId'].filter((text) => Buffer.from(compound).includes(text));
      expect(texts).toContain('seqId');
      const whole = new Y.Doc();
      Y.applyUpdate(whole, Y.encodeStateAsUpdate(begun));
      Y.applyUpdate(whole, compound);
      texts.push(...whole.getMap('sequences').keys());

      const old = new Recorder(urlOf(api, project, '1'));
      await old.has(2);
      old.send(stateVectorFrame(new Y.Doc()));
      await old.has(3);
      const sender = new Recorder(urlOf(api, project, CURRENT));
      await sender.has(2);
      sender.send(updateFrame(compound));
      await stored(api, project, setAside);
      // Nothing of it is placed, and the client that is behind has been sent nothing.
      const now = await join(api, project, CURRENT).whenSynced();
      expect(holdsCompound(now.doc)).toBe(false);
      expect(now.doc.getMap('clips').size).toBe(0);
      expect(old.frames.slice(3).filter((frame) => kindOf(frame) === 'sync')).toEqual([]);
      expect(old.closeCode).toBeNull();

      // The start of the project arrives, and with it all of the other change.
      sender.send(updateFrame(Y.encodeStateAsUpdate(begun)));
      expect((await old.over()).closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
      await waitFor(() => holdsCompound(now.doc), 'the change that waited');
      expect(schemaIn(now.doc)).toBe(SETTINGS_SCHEMA);
      for (const frame of old.frames) {
        for (const text of [...texts, ALPHA]) expect(Buffer.from(frame).includes(text), text).toBe(false);
      }
    });
  }

  it('is not passed on in part to a client that is behind, when it is a setting that has a key of its own and the project has not arrived', async () => {
    const { api } = await start();
    const project = await api.createProject();
    const begun = new Y.Doc();
    layOut({ doc: begun }).destroy();
    const [graded] = changesAcrossReloads(begun, [
      (store) =>
        store.commit([
          { op: 'updateClip', id: ALPHA, patch: { grade: { ...DEFAULT_GRADE, exposure: 0.5 } } },
        ]),
    ]);
    const KEY = 'grade.exposure';
    expect(Buffer.from(graded).includes(KEY)).toBe(true);
    const old = new Recorder(urlOf(api, project, BEFORE_SETTINGS));
    await old.has(2);
    old.send(stateVectorFrame(new Y.Doc()));
    await old.has(3);
    const sender = new Recorder(urlOf(api, project, CURRENT));
    await sender.has(2);
    sender.send(updateFrame(graded));
    await stored(api, project, setAside);
    sender.send(updateFrame(Y.encodeStateAsUpdate(begun)));
    expect((await old.over()).closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    for (const frame of old.frames) expect(Buffer.from(frame).includes(KEY)).toBe(false);
    const now = await join(api, project, CURRENT).whenSynced();
    expect(new ProjectDocument(now.doc).get().clips[ALPHA].grade?.exposure).toBe(0.5);
    expect(schemaIn(now.doc)).toBe(SETTINGS_SCHEMA);
  });

  it('is not passed on to a client that is behind when it is the second compound clip, and the first has not arrived', async () => {
    const { api } = await start();
    const { project, author } = await laidOut(api);
    // Two compound clips made while the server was away, the page loaded again in between.
    const seqs: string[] = [];
    const [first, second] = changesAcrossReloads(author.doc, [
      (store) => void seqs.push(group(store, ALPHA)),
      (store) => void seqs.push(group(store, BETA)),
    ]);
    const old = new Recorder(urlOf(api, project, '1'));
    await old.has(2);
    old.send(stateVectorFrame(new Y.Doc()));
    await old.has(3);
    const sender = new Recorder(urlOf(api, project, CURRENT));
    await sender.has(2);
    sender.send(updateFrame(second));
    await stored(api, project, setAside);
    expect(holdsCompound(author.doc)).toBe(false);
    expect(schemaIn(author.doc)).toBe(1);
    sender.send(updateFrame(first));
    expect((await old.over()).closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    await waitFor(() => seqs.every((seq) => author.doc.getMap('sequences').has(seq)), 'both compound clips');
    for (const frame of old.frames) {
      for (const text of ['Compound 1', 'Compound 2', 'seqId', ...seqs]) {
        expect(Buffer.from(frame).includes(text), text).toBe(false);
      }
    }
  });

  it('leaves the compound clips that are there closed to a client that is behind, while a change to one waits', async () => {
    const { api } = await start();
    const { project, author, seq } = await withCompound(api);
    // Somebody else on the project does two things, and the server is sent the second one only.
    const page = new Y.Doc();
    Y.applyUpdate(page, Y.encodeStateAsUpdate(author.doc));
    const made: Uint8Array[] = [];
    page.on('update', (update: Uint8Array) => made.push(update));
    const store = new ProjectDocument(page);
    store.commit([{ op: 'updateClip', id: BETA, patch: { opacity: 0.5 } }]);
    store.commit([{ op: 'updateSequence', id: seq, patch: { name: 'Opening' } }]);
    store.destroy();
    expect(made).toHaveLength(2);
    const sender = new Recorder(urlOf(api, project, CURRENT));
    await sender.has(2);
    sender.send(updateFrame(made[1]));
    await stored(api, project, setAside);
    // What it takes away is gone already. The number that shuts out who cannot read this is not.
    const now = await join(api, project, CURRENT).whenSynced();
    expect(holdsCompound(now.doc)).toBe(true);
    expect(schemaIn(now.doc)).toBe(SETTINGS_SCHEMA);
    const old = await new Recorder(urlOf(api, project, '1')).over();
    expect(old.closeCode).toBe(WS_CLOSE_SCHEMA_TOO_NEW);
    expect(old.frames.map(kindOf)).toEqual(['control']);
    expect((await new Recorder(urlOf(api, project, null)).over()).refusal?.status).toBe(UPGRADE_REQUIRED);
    sender.send(updateFrame(made[0]));
    await waitFor(
      () =>
        !setAside(now.doc) &&
        (now.doc.getMap('sequences').get(seq) as Y.Map<unknown>)?.get('name') === 'Opening',
      'both changes',
    );
    expect(schemaIn(now.doc)).toBe(SETTINGS_SCHEMA);
  });

  it('reaches a client that is behind whole once it is placed, when it is a plain change', async () => {
    const { api } = await start();
    const { project, author } = await laidOut(api);
    const [first, second] = twoChanges(author.doc, (store) =>
      store.commit([
        { op: 'updateClip', id: ALPHA, patch: { name: 'second' } },
        { op: 'removeClip', id: BETA },
      ]),
    );
    const sender = new Recorder(urlOf(api, project, CURRENT));
    await sender.has(2);
    sender.send(updateFrame(second));
    await stored(api, project, setAside);

    const old = await Promise.all([null, '1'].map((schema) => join(api, project, schema).whenSynced()));
    for (const client of old) expect(setAside(client.doc)).toBe(false);
    sender.send(updateFrame(first));
    const name = (doc: Y.Doc): unknown => (doc.getMap('clips').get(ALPHA) as Y.Map<unknown>).get('name');
    for (const client of [...old, author]) {
      await waitFor(() => name(client.doc) === 'second', 'the change that waited');
      expect(client.doc.getMap('clips').has(BETA)).toBe(false);
    }
    // They hold what everyone holds, and go on as members of the room.
    await sleep(100);
    const whole = Y.encodeStateVector(author.doc);
    for (const client of old) {
      expect(Y.encodeStateVector(client.doc)).toEqual(whole);
      expect(setAside(client.doc)).toBe(false);
      expect(client.closed).toBe(false);
      expect(client.controls).toEqual([{ type: 'hello', role: 'owner' }]);
    }
    old[0].map.set('from an old build', 1);
    await waitFor(() => author.map.get('from an old build') === 1, 'a change of the old client');
  });
});
