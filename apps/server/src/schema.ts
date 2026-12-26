/**
 * Which layout of the project document a client reads, which one a document is written in, and so
 * whether the one may be handed the other (see "schema" in packages/core/src/protocol.ts).
 *
 * The editor raises `meta.schema` in the same change that first writes something an older build
 * does not understand, and never lowers it. The server reads nothing else of it: a client that is
 * behind is kept away from the whole document, not from parts of it.
 *
 * No editor writes in a document that says it is newer than what that editor knows. The editor
 * comes from the server, so in a project of this server a number above the server's own is no
 * work of an editor, and left there it would take the project from everyone who works in it. The
 * server therefore takes such a number out of what clients send (see `Room.keepSchema`).
 *
 * An editor says no more than what it writes needs, so two people can say two numbers at the same
 * moment, 3 for a slider and 4 for a look. The document keeps one of them, whichever Yjs puts last,
 * and has both the slider and the look in it. And of a change that cannot be placed yet, because one
 * it builds on is missing, Yjs takes in at once what the change deletes: the 3 that its 4 was to
 * replace is gone, and the 4 is not there. In both cases the server puts the number back that has
 * been lost (`lostSchema`): it hears of all of them, and it is the one that goes by them.
 */
import * as Y from 'yjs';
import { SCHEMA_VERSION, WS_SCHEMA_PARAM } from '@tandem/core';

/** The layout every build reads, and the one a client that names none is taken to read. */
export const OLDEST_SCHEMA = 1;

export interface ClientSchema {
  /** The newest layout the client reads: a whole number, `OLDEST_SCHEMA` at the least. */
  reads: number;
  /** Whether the client said so itself. One that did not is a build from before it could. */
  named: boolean;
}

/**
 * What one value of the parameter says. Only digits count, with or without a fraction, which is
 * dropped; whatever else it is (empty, a sign, an exponent, words) says nothing, and a client that
 * says nothing reads the oldest layout. A number beyond what can be counted in is as large as one
 * can be: such a client reads more than any server knows.
 */
function reading(value: string): number {
  if (!/^\d+(\.\d+)?$/.test(value)) return OLDEST_SCHEMA;
  return Math.max(OLDEST_SCHEMA, Math.min(Math.floor(Number(value)), Number.MAX_SAFE_INTEGER));
}

/** The schema a client names in the query of its WebSocket URL. Given more than once, the lowest counts. */
export function clientSchema(query: URLSearchParams): ClientSchema {
  const values = query.getAll(WS_SCHEMA_PARAM);
  if (values.length === 0) return { reads: OLDEST_SCHEMA, named: false };
  return { reads: values.reduce((least, value) => Math.min(least, reading(value)), Infinity), named: true };
}

/**
 * Whether a change that this server would know for one could move a project document beyond what
 * a client reading up to `reads` reads. Such a client is handed the document as it stands and
 * nothing that is still waiting to get into it: a change that arrived before the one it builds on
 * may be the very one that moves the document on, and says so only once it is in.
 */
export function canFallBehind(reads: number): boolean {
  return reads < SCHEMA_VERSION;
}

/** Whether a project document says that it is written in a layout beyond the newest this server knows of. */
export function claimsUnknownSchema(doc: Y.Doc): boolean {
  const schema = doc.getMap('meta').get('schema');
  return typeof schema === 'number' && schema > SCHEMA_VERSION;
}

/** What a value of `meta.schema` says, as far as this server knows: the oldest for what is no number above it. */
const saidBy = (schema: unknown): number =>
  typeof schema === 'number' && schema > OLDEST_SCHEMA ? Math.min(schema, SCHEMA_VERSION) : OLDEST_SCHEMA;

/**
 * The layout a project document is written in: `meta.schema` where that is a number above the
 * oldest, and never more than this server knows of. A client that reads everything the server
 * knows is not kept from a document that claims to be newer still: it looks after itself there
 * (the editor opens such a project without writing to it).
 */
export function documentSchema(doc: Y.Doc): number {
  return saidBy(doc.getMap('meta').get('schema'));
}

/**
 * The highest layout that was said in the document and has been lost with the transaction `tr`: by
 * somebody whose number was not known to whoever wrote the one that stands now, or by the last one to
 * say any, when there is none in its place. The oldest when nothing was lost. A lower number that
 * somebody put in the place of one they knew is theirs to say, and loses nothing.
 *
 * To be asked before `tr` is wound up, at `afterTransaction`: a value that was replaced or deleted, or
 * that lost to the one that stands the moment it came in, is gone from the document after that.
 */
export function lostSchema(tr: Y.Transaction): number {
  const meta = tr.doc.getMap('meta');
  const changed: ReadonlyMap<unknown, ReadonlySet<string | null>> = tr.changed;
  if (!changed.get(meta)?.has('schema')) return OLDEST_SCHEMA;
  const last = meta._map.get('schema');
  // Each value builds on the one its writer found. Of what was in the document before `tr`, nothing
  // can build on the value that stood there last, so the way back ends at the first of these.
  const known = new Set<Y.Item>();
  for (let at: Y.Item | Y.GC | undefined = last?.deleted ? undefined : last; at instanceof Y.Item;) {
    known.add(at);
    const isNew: boolean = at.id.clock >= (tr.beforeState.get(at.id.client) ?? 0);
    at = isNew && at.origin ? Y.getItem(tr.doc.store, at.origin) : undefined;
  }
  let highest = OLDEST_SCHEMA;
  for (let at = last; at; at = at.left ?? undefined) {
    if (known.has(at) || !(at.content instanceof Y.ContentAny)) continue;
    for (const schema of at.content.getContent()) highest = Math.max(highest, saidBy(schema));
  }
  return highest;
}
