/**
 * What is said of a file that something wants to listen to and cannot: the pauses, Clear voice, captions from
 * a text, the beats, lining up. One that is still to come is told from one that will never be heard here.
 */
import { closedOff, type ID, type ProjectStore } from '@tandem/core';
import { decoderGap, type Unheard } from '@tandem/engine';
import { undecodable } from '../features/library/fault';
import type { Arrival } from '../session/arriving';
import type { Editing } from './access';
import { arrivalNotice } from './media';

/** What is needed of the open project to say it. A `Session` is one. */
export interface FileHost {
  store: ProjectStore;
  /** The files that others are sending at this moment. */
  arriving?: { get(): ReadonlyMap<ID, Arrival> };
  media?: { get(id: ID): { local: boolean; unreadable: boolean } };
  getMeta(): Editing;
}

const nameOf = (s: FileHost, id: ID): string => `“${s.store.get().assets[id]?.name ?? 'A file'}”`;

/** Where a file is that is not here, as a sentence. */
function whereIs(s: FileHost, id: ID): string {
  const name = nameOf(s, id);
  const from = s.arriving?.get().get(id);
  if (from) return `${arrivalNotice(from, name)}.`;
  const file = s.store.get().assets[id];
  if (file?.uploaded) return `${name} cannot be reached right now.`;
  const { user } = s.getMeta();
  return file?.createdBy && user && file.createdBy !== user.name
    ? `${name} is still on ${closedOff(file.createdBy)}’s device.`
    : `${name} is not here.`;
}

/**
 * Why nothing is known of what is heard in a file. `lacks` is what is not known for that, as the end of a
 * sentence, and `comes` what happens once the file is here, as one of its own.
 */
export function unheardSaid(
  s: FileHost,
  id: ID,
  why: Unheard,
  { lacks, comes }: { lacks: string; comes: string },
): string {
  if (why === 'undecodable')
    return `${undecodable(`the sound of ${nameOf(s, id)}`, 'audio', decoderGap('audio'))}, so ${lacks}.`;
  // What is on this device and gave nothing is broken, whatever it was met with.
  const here = s.media?.get(id);
  if (why === 'unreadable' || here?.local || here?.unreadable)
    return `${nameOf(s, id)} cannot be read, so ${lacks}.`;
  return `${whereIs(s, id)} ${comes}`;
}
