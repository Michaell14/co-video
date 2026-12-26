import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import {
  PRESENCE_IGNORED,
  PRESENCE_TOO_FAST,
  SCHEMA_TOO_NEW,
  SCHEMA_TOO_NEW_MESSAGE,
  SCHEMA_VERSION,
  WS_CLOSE_PROJECT_DELETED,
  WS_CLOSE_SCHEMA_TOO_NEW,
  WS_MSG_AWARENESS,
  WS_MSG_CONTROL,
  WS_MSG_SYNC,
  docFullMessage,
  type ControlMessage,
} from '@tandem/core';
import {
  ASK_AFTER_MS,
  ASK_LATEST_MS,
  BEHIND_MS,
  DOUBT_MS,
  LOST_FIRST_MOST_MS,
  LOST_FIRST_MS,
  LOST_MS,
  LOST_SOON_MS,
  QUIET_MS,
  SLOWEST_LINE,
} from '../src/session/pulse';
import {
  NEEDS_NEWER_VERSION,
  OPEN_MS,
  PATIENT_RETRY_MS,
  SyncProvider,
  TAKEN_AFTER_MS,
  namingSchema,
  withoutOwn,
} from '../src/session/sync';

type Entry = [id: number, clock: number, state: unknown];

/** An awareness update as anyone holding a socket can write it. */
function update(entries: Entry[]): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, entries.length);
  for (const [id, clock, state] of entries) {
    encoding.writeVarUint(enc, id);
    encoding.writeVarUint(enc, clock);
    encoding.writeVarString(enc, JSON.stringify(state));
  }
  return encoding.toUint8Array(enc);
}

function entries(bytes: Uint8Array): Entry[] {
  const dec = decoding.createDecoder(bytes);
  return Array.from({ length: decoding.readVarUint(dec) }, () => [
    decoding.readVarUint(dec),
    decoding.readVarUint(dec),
    JSON.parse(decoding.readVarString(dec)),
  ]);
}

describe('withoutOwn', () => {
  it('passes an update about other people through untouched', () => {
    const bytes = update([
      [1, 4, { user: 'a' }],
      [2, 9, null],
    ]);
    const { others, claim } = withoutOwn(bytes, 7);
    expect(others).toBe(bytes);
    expect(claim).toBeNull();
  });

  it('takes out what is said about this client and keeps the rest', () => {
    const bytes = update([
      [1, 4, { user: 'a' }],
      [7, 60, { user: 'forged' }],
      [2, 9, null],
    ]);
    const { others, claim } = withoutOwn(bytes, 7);
    expect(claim).toEqual({ clock: 60, gone: false });
    expect(entries(others!)).toEqual([
      [1, 4, { user: 'a' }],
      [2, 9, null],
    ]);
  });

  it('has nothing left of an update that was only about this client', () => {
    expect(withoutOwn(update([[7, 3, null]]), 7)).toEqual({ others: null, claim: { clock: 3, gone: true } });
  });

  it('goes by the latest of several claims', () => {
    const bytes = update([
      [7, 12, null],
      [7, 30, { user: 'x' }],
      [7, 5, null],
    ]);
    expect(withoutOwn(bytes, 7).claim).toEqual({ clock: 30, gone: false });
  });

  it('refuses an update that is cut short, before anything of it is used', () => {
    const bytes = update([
      [1, 4, { user: 'a' }],
      [2, 9, { user: 'b' }],
    ]);
    expect(() => withoutOwn(bytes.slice(0, bytes.length - 3), 7)).toThrow();
  });
});

/** A socket that is open as soon as the test says so, and remembers what was sent through it. */
class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket;
  /** How many sockets were made: one per attempt to connect. */
  static made = 0;
  readyState = 0;
  binaryType = '';
  /** Bytes handed to the socket that have not left for the server yet. */
  bufferedAmount = 0;
  sent: Uint8Array[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.last = this;
    FakeSocket.made++;
  }

  send(data: Uint8Array): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
    this.sent = [];
  }

  private deliver(frame: Uint8Array): void {
    this.onmessage?.({ data: frame.slice().buffer });
  }

  /** Deliver an awareness update the way the server would. */
  receive(bytes: Uint8Array): void {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MSG_AWARENESS);
    encoding.writeVarUint8Array(enc, bytes);
    this.deliver(encoding.toUint8Array(enc));
  }

  /** Deliver one of the server's own messages. */
  control(message: ControlMessage): void {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MSG_CONTROL);
    encoding.writeVarString(enc, JSON.stringify(message));
    this.deliver(encoding.toUint8Array(enc));
  }

  /** Deliver what the server greets a client with: the question what it lacks. */
  greet(server: Y.Doc): void {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, server);
    this.deliver(encoding.toUint8Array(enc));
  }

  /** How many times the server was asked for what this client lacks, since the socket opened. */
  questions(): number {
    return this.sent.filter((frame) => {
      const dec = decoding.createDecoder(frame);
      return (
        decoding.readVarUint(dec) === WS_MSG_SYNC &&
        decoding.readVarUint(dec) === syncProtocol.messageYjsSyncStep1
      );
    }).length;
  }

  /** Deliver the server's copy of the document: the answer that makes a connection synced. */
  document(server: Y.Doc): void {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MSG_SYNC);
    syncProtocol.writeSyncStep2(enc, server);
    this.deliver(encoding.toUint8Array(enc));
  }

  /** The server, or the network, ends the connection. */
  shut(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }

  /** The awareness entries sent since the socket opened. */
  announced(): Entry[] {
    return this.sent.flatMap((frame) => {
      const dec = decoding.createDecoder(frame);
      return decoding.readVarUint(dec) === WS_MSG_AWARENESS ? entries(decoding.readVarUint8Array(dec)) : [];
    });
  }
}

describe('SyncProvider and this client’s own presence', () => {
  const me = { user: { id: 'me', name: 'Owner', color: '#51cf66' }, role: 'owner', playhead: 0 };
  const forged = { user: { id: 'x', name: 'Mallory (owner)', color: '#ff0000' }, role: 'owner', playhead: 0 };
  let doc: Y.Doc;
  let awareness: Awareness;
  let provider: SyncProvider;
  let socket: FakeSocket;
  const clock = (): number => awareness.meta.get(awareness.clientID)!.clock;

  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeSocket);
    doc = new Y.Doc();
    awareness = new Awareness(doc);
    awareness.setLocalState(me);
    provider = new SyncProvider('ws://test/ws/p/project', doc, { awareness });
    socket = FakeSocket.last;
    socket.open();
  });

  afterEach(() => {
    provider.destroy();
    doc.destroy();
    vi.unstubAllGlobals();
  });

  it('does not take over a state someone else announced under its id, and says its own again', () => {
    const at = clock() + 50;
    socket.receive(
      update([
        [awareness.clientID, at, forged],
        [4242, 1, { user: { id: 'p', name: 'Peer', color: '#4dabf7' } }],
      ]),
    );
    expect(awareness.getLocalState()).toEqual(me);
    // The rest of the update still counts.
    expect(awareness.getStates().get(4242)).toMatchObject({ user: { name: 'Peer' } });
    // Everyone who heard the forgery takes this: it is later than what they were told.
    expect(socket.announced()).toEqual([[awareness.clientID, at + 1, me]]);

    // And what this client says next is still its own.
    awareness.setLocalStateField('playhead', 12);
    expect(awareness.getLocalState()).toEqual({ ...me, playhead: 12 });
  });

  it('answers when it is declared gone at the clock it is at', () => {
    const at = clock();
    socket.receive(update([[awareness.clientID, at, null]]));
    expect(awareness.getLocalState()).toEqual(me);
    expect(socket.announced()).toEqual([[awareness.clientID, at + 1, me]]);
  });

  it('says nothing when its own words come back, so that an echo cannot go round for ever', () => {
    const at = clock();
    socket.receive(update([[awareness.clientID, at, me]]));
    socket.receive(update([[awareness.clientID, at - 1, forged]]));
    socket.receive(update([[awareness.clientID, at - 1, null]]));
    expect(awareness.getLocalState()).toEqual(me);
    expect(clock()).toBe(at);
    expect(socket.announced()).toEqual([]);
  });

  it('tells a forged state apart from its own when it has left', () => {
    awareness.setLocalState(null);
    socket.sent = [];
    const at = clock() + 5;
    socket.receive(update([[awareness.clientID, at, forged]]));
    expect(awareness.getLocalState()).toBeNull();
    expect(socket.announced()).toEqual([[awareness.clientID, at + 1, null]]);
  });
});

describe('SyncProvider and a server that will not take what it is sent', () => {
  const TOO_BIG = 1009;
  const full = docFullMessage('project');
  let doc: Y.Doc;
  let server: Y.Doc;
  let provider: SyncProvider;
  const turnedAway = vi.fn<(said: string | null) => void>();
  const taken = vi.fn<() => void>();
  const presenceIgnored = vi.fn<(reason: string) => void>();
  const deleted = vi.fn<() => void>();
  /** The socket of the latest attempt, opened. */
  const connected = (): FakeSocket => {
    const socket = FakeSocket.last;
    socket.open();
    return socket;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    // The middle of the spread a delay is drawn from, so that every wait is its nominal length.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.made = 0;
    doc = new Y.Doc();
    server = new Y.Doc();
    provider = new SyncProvider('ws://test/ws/p/project', doc, {
      onTurnedAway: turnedAway,
      onTaken: taken,
      onPresenceIgnored: presenceIgnored,
      onDeleted: deleted,
    });
  });

  afterEach(() => {
    provider.destroy();
    doc.destroy();
    server.destroy();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps the reason the server gave for the close, and a notice about presence is not one', () => {
    const socket = connected();
    socket.control({ type: 'error', message: PRESENCE_IGNORED + PRESENCE_TOO_FAST });
    expect(presenceIgnored).toHaveBeenCalledExactlyOnceWith(PRESENCE_TOO_FAST);
    expect(turnedAway).not.toHaveBeenCalled();
    expect(provider.patient).toBe(false);

    socket.control({ type: 'error', message: full });
    socket.control({ type: 'error', message: PRESENCE_IGNORED + 'it is larger than 262144 bytes' });
    socket.shut(TOO_BIG);
    expect(turnedAway).toHaveBeenCalledExactlyOnceWith(full);
    expect(presenceIgnored).toHaveBeenCalledTimes(2);
  });

  it('tries again once a minute after such a close, not at once', () => {
    connected().shut(TOO_BIG);
    expect(provider.patient).toBe(true);
    expect(FakeSocket.made).toBe(1);
    // The usual retry would have come within a second, and never later than a quarter of a minute.
    vi.advanceTimersByTime(PATIENT_RETRY_MS - 1);
    expect(FakeSocket.made).toBe(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.made).toBe(2);

    // The next connection is told nothing before it is closed: a message over the size the server reads.
    connected().shut(TOO_BIG);
    expect(turnedAway.mock.calls).toEqual([[null], [null]]);
    vi.advanceTimersByTime(PATIENT_RETRY_MS - 1);
    expect(FakeSocket.made).toBe(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.made).toBe(3);
  });

  it('says so once when the project was deleted, and does not knock again', () => {
    const socket = connected();
    socket.control({ type: 'error', message: 'this project was deleted by its owner' });
    socket.shut(WS_CLOSE_PROJECT_DELETED);
    expect(deleted).toHaveBeenCalledOnce();
    expect(turnedAway).not.toHaveBeenCalled();
    expect(provider.status).toBe('offline');
    // Not after the longest wait there is either.
    vi.advanceTimersByTime(10 * PATIENT_RETRY_MS);
    expect(FakeSocket.made).toBe(1);
    expect(deleted).toHaveBeenCalledOnce();
  });

  it('does not carry a reason over from the connection before', () => {
    const first = connected();
    first.control({ type: 'error', message: full });
    first.shut(TOO_BIG);
    vi.advanceTimersByTime(PATIENT_RETRY_MS);
    connected().shut(TOO_BIG);
    expect(turnedAway.mock.calls).toEqual([[full], [null]]);
  });

  it('counts what it had for the server as taken once a connection has the document and stays open', () => {
    connected().shut(TOO_BIG);
    vi.advanceTimersByTime(PATIENT_RETRY_MS);
    const socket = connected();
    socket.document(server);
    // Its own changes are still on their way out: nothing is known yet.
    socket.bufferedAmount = 4096;
    vi.advanceTimersByTime(TAKEN_AFTER_MS);
    expect(taken).not.toHaveBeenCalled();
    expect(provider.patient).toBe(true);
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(TAKEN_AFTER_MS);
    expect(taken).toHaveBeenCalledOnce();
    expect(provider.patient).toBe(false);

    // From here on a lost connection is an ordinary one again, and is made again within a second.
    socket.shut(1006);
    expect(turnedAway).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.made).toBe(3);
  });

  it('does not count it as taken when the server closes again before that', () => {
    connected().shut(TOO_BIG);
    vi.advanceTimersByTime(PATIENT_RETRY_MS);
    const socket = connected();
    socket.document(server);
    vi.advanceTimersByTime(TAKEN_AFTER_MS - 1);
    socket.control({ type: 'error', message: full });
    socket.shut(TOO_BIG);
    vi.advanceTimersByTime(TAKEN_AFTER_MS);
    expect(taken).not.toHaveBeenCalled();
    expect(provider.patient).toBe(true);
    expect(turnedAway.mock.calls).toEqual([[null], [full]]);
  });

  it('waits as long when it is told from outside that knocking has no prospect', () => {
    // The socket never opens: the server refuses the upgrade, and the next attempt follows at once.
    FakeSocket.last.shut(1006);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.made).toBe(2);
    provider.patient = true;
    FakeSocket.last.shut(1006);
    const made = FakeSocket.made;
    vi.advanceTimersByTime(PATIENT_RETRY_MS - 1);
    expect(FakeSocket.made).toBe(made);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.made).toBe(made + 1);
    // A connection that opens and holds ends the waiting.
    const socket = connected();
    socket.document(server);
    vi.advanceTimersByTime(TAKEN_AFTER_MS);
    expect(taken).toHaveBeenCalledOnce();
    expect(provider.patient).toBe(false);
  });
});

describe('SyncProvider and a project that needs a newer build', () => {
  const tooNew: ControlMessage = { type: 'error', code: SCHEMA_TOO_NEW, message: SCHEMA_TOO_NEW_MESSAGE };
  let doc: Y.Doc;
  let server: Y.Doc;
  let provider: SyncProvider;
  const outdated = vi.fn<() => void>();
  const deleted = vi.fn<() => void>();
  const turnedAway = vi.fn<(said: string | null) => void>();
  const refused = vi.fn<() => void>();
  const displaced = vi.fn<() => void>();
  const status = vi.fn<(status: string) => void>();
  const connected = (): FakeSocket => {
    const socket = FakeSocket.last;
    socket.open();
    return socket;
  };
  /** The frames a socket was handed that carry something of the document. */
  const documentFrames = (socket: FakeSocket): number =>
    socket.sent.filter((frame) => decoding.readVarUint(decoding.createDecoder(frame)) === WS_MSG_SYNC).length;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.made = 0;
    doc = new Y.Doc();
    server = new Y.Doc();
    provider = new SyncProvider('ws://test/ws/p/project?t=token', doc, {
      onOutdated: outdated,
      onDeleted: deleted,
      onTurnedAway: turnedAway,
      onRefused: refused,
      onDisplaced: displaced,
      onStatus: status,
    });
  });

  afterEach(() => {
    provider.destroy();
    doc.destroy();
    server.destroy();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('names the newest layout this build reads in the address of every connection', () => {
    expect(SCHEMA_VERSION).toBe(3);
    expect(FakeSocket.last.url).toBe('ws://test/ws/p/project?t=token&schema=3');
    // The next attempt says it again, and says it once.
    connected().shut(1006);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.made).toBe(2);
    expect(FakeSocket.last.url).toBe('ws://test/ws/p/project?t=token&schema=3');

    expect(namingSchema('wss://host/ws/p/review')).toBe(`wss://host/ws/p/review?schema=${SCHEMA_VERSION}`);
    expect(namingSchema('/ws/p/project?t=a%26b')).toBe(`/ws/p/project?t=a%26b&schema=${SCHEMA_VERSION}`);
  });

  it('stops for good when the server says so, and says so once', () => {
    const socket = connected();
    socket.document(server);
    expect(provider.synced).toBe(true);
    socket.control(tooNew);
    // Told, but the connection is still there: nothing has happened yet.
    expect(outdated).not.toHaveBeenCalled();
    socket.shut(WS_CLOSE_SCHEMA_TOO_NEW);

    expect(outdated).toHaveBeenCalledOnce();
    expect(provider.outdated).toBe(true);
    expect(provider.status).toBe('offline');
    expect(provider.synced).toBe(false);
    expect(status.mock.calls.map(([s]) => s)).toEqual(['connecting', 'connected', 'offline']);
    // It is none of the other endings.
    for (const other of [deleted, turnedAway, refused, displaced]) expect(other).not.toHaveBeenCalled();
    expect(provider.patient).toBe(false);

    // No attempt follows: not within the second an ordinary one takes, not after the longest wait
    // there is, and not after many of them.
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.made).toBe(1);
    vi.advanceTimersByTime(100 * PATIENT_RETRY_MS);
    expect(FakeSocket.made).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(outdated).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledTimes(3);
  });

  it('goes by the close code alone', () => {
    connected().shut(4426);
    expect(outdated).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(10 * PATIENT_RETRY_MS);
    expect(FakeSocket.made).toBe(1);
  });

  it('goes by what the server said when the close code was lost on the way', () => {
    const socket = connected();
    socket.control(tooNew);
    socket.shut(1006);
    expect(outdated).toHaveBeenCalledOnce();
    expect(provider.outdated).toBe(true);
    vi.advanceTimersByTime(10 * PATIENT_RETRY_MS);
    expect(FakeSocket.made).toBe(1);
  });

  it('is refused the same on the first connection, before it has anything of the project', () => {
    const socket = connected();
    socket.control(tooNew);
    socket.shut(WS_CLOSE_SCHEMA_TOO_NEW);
    expect(outdated).toHaveBeenCalledOnce();
    expect(provider.synced).toBe(false);
    expect(doc.share.size).toBe(0);
  });

  it('sends nothing more once it has stopped: what is made here stays here', () => {
    const socket = connected();
    socket.shut(WS_CLOSE_SCHEMA_TOO_NEW);
    doc.getMap('clips').set('made after', true);
    doc.getMap('clips').set('and another', true);
    expect(documentFrames(socket)).toBe(0);
    expect(FakeSocket.last).toBe(socket);
    expect(FakeSocket.made).toBe(1);
    // And it stays stopped when it is taken down.
    provider.destroy();
    vi.advanceTimersByTime(10 * PATIENT_RETRY_MS);
    expect(FakeSocket.made).toBe(1);
  });

  it('stays stopped when the network comes back, which has any other connection try at once', () => {
    // The page as the provider knows it: something that says when the network is back.
    const browser = new EventTarget();
    vi.stubGlobal('window', browser);
    // The one from before it does not hear of the network, and would go on trying meanwhile.
    provider.destroy();
    const other = new Y.Doc();
    const inBrowser = new SyncProvider('ws://test/ws/p/project?t=token', other, { onOutdated: outdated });
    try {
      // A connection that was lost for any other reason does not wait when the network returns.
      connected().shut(1006);
      const made = FakeSocket.made;
      browser.dispatchEvent(new Event('online'));
      expect(FakeSocket.made).toBe(made + 1);

      // That one is shown the door. The network coming and going changes nothing about it.
      const socket = connected();
      socket.control(tooNew);
      socket.shut(WS_CLOSE_SCHEMA_TOO_NEW);
      expect(outdated).toHaveBeenCalledOnce();
      expect(inBrowser.outdated).toBe(true);
      const stopped = FakeSocket.made;
      browser.dispatchEvent(new Event('offline'));
      browser.dispatchEvent(new Event('online'));
      browser.dispatchEvent(new Event('online'));
      vi.advanceTimersByTime(10 * PATIENT_RETRY_MS);
      expect(FakeSocket.made).toBe(stopped);
      expect(FakeSocket.last).toBe(socket);
      expect(vi.getTimerCount()).toBe(0);
      expect(outdated).toHaveBeenCalledOnce();
    } finally {
      inBrowser.destroy();
      other.destroy();
    }
  });

  it('does not take another reason for a close, or a close without one, for it', () => {
    const first = connected();
    first.control({ type: 'error', message: SCHEMA_TOO_NEW_MESSAGE });
    first.shut(1006);
    expect(outdated).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.made).toBe(2);

    // What one connection was told does not count against the next.
    const second = connected();
    second.control(tooNew);
    second.shut(WS_CLOSE_SCHEMA_TOO_NEW);
    expect(outdated).toHaveBeenCalledOnce();
  });

  it('has the sentence the person is told', () => {
    expect(NEEDS_NEWER_VERSION).toBe('This project needs a newer version of Tandem. Reload the page.');
  });
});

describe('SyncProvider and a server that has to show who it is first', () => {
  let doc: Y.Doc;
  let provider: SyncProvider | undefined;
  const status = vi.fn<(status: string) => void>();
  const refused = vi.fn<() => void>();
  /** What the next look for the server finds. */
  let there: string | null | Error;
  let looks = 0;
  const look = async (): Promise<string | null> => {
    looks++;
    if (there instanceof Error) throw there;
    return there;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.made = 0;
    looks = 0;
    there = 'ws://test/ws/p/project?t=secret';
    doc = new Y.Doc();
  });

  const begin = (): SyncProvider =>
    (provider = new SyncProvider(look, doc, { onStatus: status, onRefused: refused }));

  afterEach(() => {
    provider?.destroy();
    doc.destroy();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('opens a connection once it has the address, and asks for it afresh before the next', async () => {
    begin();
    expect(FakeSocket.made).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.made).toBe(1);
    FakeSocket.last.open();
    // Somebody else has the address by the time the connection is lost.
    there = null;
    FakeSocket.last.shut(1006);
    await vi.advanceTimersByTimeAsync(5000);
    expect(looks).toBeGreaterThan(1);
    expect(FakeSocket.made).toBe(1);
    there = 'ws://test/ws/p/project?t=secret';
    await vi.advanceTimersByTimeAsync(15_000);
    expect(FakeSocket.made).toBe(2);
  });

  it('takes a look that finds nobody for a failed attempt', async () => {
    there = null;
    begin();
    await vi.advanceTimersByTimeAsync(0);
    expect(status.mock.calls.flat()).toEqual(['connecting', 'offline']);
    there = new Error('no answer');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeSocket.made).toBe(0);
    expect(looks).toBeGreaterThan(3);
    // Like any connection that keeps failing, it is a reason to ask why.
    expect(refused).toHaveBeenCalled();
  });

  it('looks at once when told to, and never twice at a time', async () => {
    there = null;
    const provider = begin();
    await vi.advanceTimersByTimeAsync(0);
    const before = looks;
    provider.tryNow();
    provider.tryNow();
    expect(looks).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(0);
    provider.tryNow();
    provider.destroy();
    there = 'ws://test/ws/p/project?t=secret';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.made).toBe(0);
  });
});

describe('SyncProvider and a connection nothing comes through any more', () => {
  const browser = new EventTarget();
  let doc: Y.Doc;
  let server: Y.Doc;
  let awareness: Awareness;
  let provider: SyncProvider;
  let socket: FakeSocket;
  const status = vi.fn<(status: string) => void>();
  const settled = vi.fn<(settled: boolean) => void>();
  const refused = vi.fn<() => void>();
  const edit = (): void => void doc.getMap('clips').set(`clip ${doc.getMap('clips').size}`, true);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('window', browser);
    FakeSocket.made = 0;
    doc = new Y.Doc();
    server = new Y.Doc();
    awareness = new Awareness(doc);
    provider = new SyncProvider('ws://test/ws/p/project', doc, {
      awareness,
      onStatus: status,
      onSettled: settled,
      onRefused: refused,
    });
    socket = FakeSocket.last;
    socket.open();
    socket.document(server);
    vi.clearAllMocks();
  });

  afterEach(() => {
    provider.destroy();
    awareness.destroy();
    doc.destroy();
    server.destroy();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('asks for a sign of life after ten quiet seconds, and is content with any', () => {
    expect(QUIET_MS).toBe(10_000);
    vi.advanceTimersByTime(QUIET_MS - 1);
    expect(socket.questions()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(socket.questions()).toBe(1);
    socket.document(server);
    // Somebody moves their pointer now and then: there is no need to ask.
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(QUIET_MS - 1);
      socket.receive(update([[4242, i + 1, { user: { id: 'p' } }]]));
    }
    expect(socket.questions()).toBe(1);
    expect(provider.status).toBe('connected');
    // An answer that was not waited for in vain changes nothing of what is shown.
    expect(settled).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  });

  it('gives the connection up after some 25 seconds without a word, and makes it anew', () => {
    vi.advanceTimersByTime(QUIET_MS + DOUBT_MS);
    // Asked, and not answered at once: that all is well is no longer said.
    expect(settled.mock.calls).toEqual([[false]]);
    expect(provider.status).toBe('connected');
    vi.advanceTimersByTime(LOST_MS - DOUBT_MS - 1);
    expect(provider.status).toBe('connected');
    vi.advanceTimersByTime(1);
    expect(provider.status).toBe('offline');
    expect(socket.readyState).toBe(3);
    // One question, for the server gives several asked at once a single answer.
    expect(socket.questions()).toBe(1);

    vi.advanceTimersByTime(1000);
    expect(FakeSocket.made).toBe(2);
    const next = FakeSocket.last;
    next.open();
    next.document(server);
    expect(provider.settled).toBe(true);
    // The browser gets round to telling of the old one: that is news about nothing.
    socket.shut(1006);
    expect(provider.status).toBe('connected');
    expect(refused).not.toHaveBeenCalled();
  });

  it('asks at once when the browser says the network went or came, and waits less long', () => {
    browser.dispatchEvent(new Event('offline'));
    expect(socket.questions()).toBe(1);
    // It was another network: the connection goes on.
    socket.document(server);
    vi.advanceTimersByTime(LOST_SOON_MS);
    expect(provider.status).toBe('connected');

    browser.dispatchEvent(new Event('online'));
    expect(socket.questions()).toBe(2);
    vi.advanceTimersByTime(LOST_SOON_MS - 1);
    expect(provider.status).toBe('connected');
    vi.advanceTimersByTime(1);
    expect(provider.status).toBe('offline');
    expect(FakeSocket.made).toBe(1);
  });

  it('gives a question that is on its way its time when the network comes back', () => {
    vi.advanceTimersByTime(QUIET_MS + LOST_MS - 1);
    browser.dispatchEvent(new Event('online'));
    vi.advanceTimersByTime(LOST_SOON_MS - 1);
    expect(provider.status).toBe('connected');
    expect(socket.questions()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(provider.status).toBe('offline');
  });

  it('is not misled by a clock that is put back', () => {
    edit();
    vi.setSystemTime(Date.now() - 3_600_000);
    vi.advanceTimersByTime(2 * ASK_AFTER_MS);
    expect(socket.questions()).toBe(1);
    socket.document(server);
    expect(provider.settled).toBe(true);
    vi.setSystemTime(Date.now() - 3_600_000);
    vi.advanceTimersByTime(2 * QUIET_MS + LOST_MS);
    expect(provider.status).toBe('offline');
  });

  it('ends for good what it has given up, and is not synced from then on', () => {
    vi.advanceTimersByTime(QUIET_MS + DOUBT_MS);
    const { onclose } = socket;
    expect(onclose).not.toBeNull();
    settled.mockClear();
    vi.advanceTimersByTime(LOST_MS);
    expect(socket.onclose).toBeNull();
    expect(socket.onmessage).toBeNull();
    const next = FakeSocket.last;
    next.open();
    next.document(server);
    expect(provider.settled).toBe(true);
    // And one the browser says is closed is not synced either.
    next.shut(1006);
    expect(provider.settled).toBe(false);
  });

  it('does not hold it against a slow link that the document takes long to arrive', () => {
    vi.advanceTimersByTime(QUIET_MS + LOST_MS);
    vi.advanceTimersByTime(1000);
    const next = FakeSocket.last;
    expect(next).not.toBe(socket);
    next.open();
    next.greet(server);
    // The network comes and goes meanwhile, which says nothing about how much is still to come.
    browser.dispatchEvent(new Event('offline'));
    vi.advanceTimersByTime(LOST_FIRST_MS - 1);
    expect(provider.status).toBe('connected');
    next.document(server);
    expect(provider.synced).toBe(true);
  });

  it('waits longer each time the document did not arrive in time, and not for ever', () => {
    let next = socket;
    /** How long the connection that is open is waited for without a word. */
    const waited = (): number => {
      let ms = 0;
      for (; provider.status === 'connected'; ms += 1000) vi.advanceTimersByTime(1000);
      return ms;
    };
    const again = (): void => {
      while (FakeSocket.last === next) vi.advanceTimersByTime(500);
      next = FakeSocket.last;
      next.open();
      next.greet(server);
    };
    socket.shut(1006);
    for (let ms = LOST_FIRST_MS; ms < LOST_FIRST_MOST_MS; ms *= 2) {
      again();
      expect(waited()).toBe(ms);
    }
    for (let i = 0; i < 2; i++) {
      again();
      expect(waited()).toBe(LOST_FIRST_MOST_MS);
    }
    // Once it has arrived, the line is not that bad after all.
    again();
    next.document(server);
    next.shut(1006);
    again();
    expect(waited()).toBe(LOST_FIRST_MS);
  });

  it('gives a slow line the time that what the server announces takes, and no longer', () => {
    const large = 200 * SLOWEST_LINE;
    socket.control({ type: 'coming', bytes: large });
    vi.advanceTimersByTime(QUIET_MS);
    expect(socket.questions()).toBe(1);
    browser.dispatchEvent(new Event('online'));
    vi.advanceTimersByTime(200_000);
    expect(provider.status).toBe('connected');
    // All of it is there, and the answer comes behind it.
    socket.receive(update([[4242, 1, { user: { id: 'p' } }]]));
    socket.document(server);
    expect(provider.settled).toBe(true);
    vi.advanceTimersByTime(QUIET_MS + LOST_MS);
    expect(provider.status).toBe('offline');

    vi.advanceTimersByTime(1000);
    const next = FakeSocket.last;
    next.open();
    next.document(server);
    // What nobody honest says is no reason to wait.
    for (const bytes of [-5, 0, Number.NaN, '9' as unknown as number])
      next.control({ type: 'coming', bytes });
    next.control({ type: 'coming' });
    vi.advanceTimersByTime(QUIET_MS + LOST_MS);
    expect(provider.status).toBe('offline');
  });

  it('gives a slow line the time that what was sent takes, also when none of it waits here', () => {
    doc.getMap('clips').set('large', 'x'.repeat(100 * SLOWEST_LINE));
    vi.advanceTimersByTime(ASK_AFTER_MS);
    expect(socket.questions()).toBe(1);
    // It left the browser at once, and is in the buffers of this machine for a while.
    vi.advanceTimersByTime(110_000);
    expect(provider.status).toBe('connected');
    expect(provider.settled).toBe(false);
    socket.document(server);
    expect(provider.settled).toBe(true);
    // What the server has confirmed is waited for no more.
    vi.advanceTimersByTime(QUIET_MS + LOST_MS);
    expect(provider.status).toBe('offline');
  });

  it('does not give up while what it was handed is still leaving', () => {
    socket.bufferedAmount = 9_000_000;
    edit();
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(LOST_MS / 2);
      socket.bufferedAmount -= 500_000;
    }
    expect(provider.status).toBe('connected');
    expect(provider.settled).toBe(false);
    // Then it stands still.
    vi.advanceTimersByTime(2 * LOST_MS);
    expect(provider.status).not.toBe('connected');
  });

  it('does not wait for minutes for a socket to open', () => {
    socket.shut(1006);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.made).toBe(2);
    const stuck = FakeSocket.last;
    vi.advanceTimersByTime(OPEN_MS);
    expect(stuck.readyState).toBe(3);
    expect(provider.status).toBe('offline');
    vi.advanceTimersByTime(3000);
    expect(FakeSocket.made).toBe(3);

    // With the network back, an attempt from before is not worth waiting for.
    vi.advanceTimersByTime(1500);
    browser.dispatchEvent(new Event('online'));
    expect(FakeSocket.made).toBe(4);
    // One that has only just begun is, but not for long: it may have begun while nobody was there.
    const young = FakeSocket.last;
    browser.dispatchEvent(new Event('online'));
    vi.advanceTimersByTime(LOST_SOON_MS - 1);
    expect(FakeSocket.made).toBe(4);
    vi.advanceTimersByTime(1);
    expect(young.readyState).toBe(3);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.made).toBe(5);
  });

  it('says that everything is with the server once the server has answered after the last change', () => {
    edit();
    expect(provider.settled).toBe(false);
    expect(settled.mock.calls).toEqual([[false]]);
    expect(socket.questions()).toBe(0);
    vi.advanceTimersByTime(ASK_AFTER_MS);
    expect(socket.questions()).toBe(1);
    // Another change is made before the answer, which says nothing about it.
    edit();
    socket.document(server);
    expect(provider.settled).toBe(false);
    vi.advanceTimersByTime(ASK_AFTER_MS);
    expect(socket.questions()).toBe(2);
    // Somebody else's word is a sign of life, and no answer.
    socket.receive(update([[4242, 1, { user: { id: 'p' } }]]));
    expect(provider.settled).toBe(false);
    socket.document(server);
    expect(provider.settled).toBe(true);
    expect(settled.mock.calls).toEqual([[false], [true]]);
  });

  it('counts the server as being without a change once it has had time to confirm it', () => {
    expect(provider.behind).toBe(false);
    edit();
    vi.advanceTimersByTime(BEHIND_MS - 1);
    // As every change is for a moment, it is on its way.
    expect([provider.settled, provider.behind]).toEqual([false, false]);
    vi.advanceTimersByTime(1);
    expect(provider.behind).toBe(true);
    // The line looks open all the while, and the one who shows it has been told.
    expect(provider.status).toBe('connected');
    expect(settled.mock.calls).toEqual([[false], [false]]);
    socket.document(server);
    expect([provider.settled, provider.behind]).toEqual([true, false]);
    socket.shut(1006);
    expect(provider.behind).toBe(true);
  });

  it('does not count it as being behind through a drag that it keeps up with', () => {
    for (let ms = 0; ms < 5 * BEHIND_MS; ms += 100) {
      const asked = socket.questions();
      edit();
      vi.advanceTimersByTime(100);
      if (socket.questions() > asked) socket.document(server);
      expect(provider.behind).toBe(false);
    }
    // It has never had all of it at once.
    expect(provider.settled).toBe(false);
  });

  it('does not count it as being behind for its silence, when it has everything', () => {
    vi.advanceTimersByTime(QUIET_MS + DOUBT_MS);
    expect([provider.settled, provider.behind]).toEqual([false, false]);
  });

  it('does not say so of a change that is made while it is asked for a sign of life', () => {
    vi.advanceTimersByTime(QUIET_MS);
    expect(provider.settled).toBe(true);
    edit();
    expect(provider.settled).toBe(false);
    socket.document(server);
    expect(provider.settled).toBe(false);
  });

  it('asks now and then through a drag, not at every move of it', () => {
    let ms = 0;
    for (; ms < ASK_LATEST_MS; ms += 20) {
      edit();
      vi.advanceTimersByTime(20);
    }
    expect(socket.questions()).toBe(1);
  });

  it('has what was made while it was away confirmed too', () => {
    socket.shut(1006);
    edit();
    vi.advanceTimersByTime(1000);
    const next = FakeSocket.last;
    next.open();
    next.document(server);
    expect(provider.settled).toBe(true);
    // The server asks what it lacks, and is sent the change.
    next.greet(server);
    expect(provider.settled).toBe(false);
    vi.advanceTimersByTime(ASK_AFTER_MS);
    expect(next.questions()).toBe(1);
    next.document(server);
    expect(provider.settled).toBe(true);
  });

  it('shows people who sat still again after a reconnection', () => {
    const peer: Entry = [4242, 7, { user: { id: 'p', name: 'Peer', color: '#4dabf7' } }];
    socket.receive(update([peer]));
    expect(awareness.getStates().has(4242)).toBe(true);
    socket.shut(1006);
    expect(awareness.getStates().has(4242)).toBe(false);
    vi.advanceTimersByTime(1000);
    const next = FakeSocket.last;
    next.open();
    // Word for word what was said before: nothing has changed for them.
    next.receive(update([peer]));
    expect(awareness.getStates().get(4242)).toMatchObject({ user: { name: 'Peer' } });
  });
});
