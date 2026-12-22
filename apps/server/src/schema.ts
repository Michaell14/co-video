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
 * server therefore takes such a number out of what clients send (see `Room.keepSchemaKnown`).
 */
import type * as Y from 'yjs';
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

/**
 * The layout a project document is written in: `meta.schema` where that is a number above the
 * oldest, and never more than this server knows of. A client that reads everything the server
 * knows is not kept from a document that claims to be newer still: it looks after itself there
 * (the editor opens such a project without writing to it).
 */
export function documentSchema(doc: Y.Doc): number {
  const schema = doc.getMap('meta').get('schema');
  if (typeof schema !== 'number' || !(schema > OLDEST_SCHEMA)) return OLDEST_SCHEMA;
  return Math.min(schema, SCHEMA_VERSION);
}
