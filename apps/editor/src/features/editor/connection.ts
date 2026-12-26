/**
 * What the top bar says of the connection of a shared project, and what is said of it once when it
 * is lost and once when it is back.
 *
 * A connection that is gone is tried again every few seconds, and for a moment each time it is
 * "connecting" again. A person is told of one gap, not of every attempt: a break of a few seconds is
 * "Reconnecting…", and after that the project is offline until it is connected.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { canComment, canEdit, type Role } from '@tandem/core';
import { useSession, useSessionMeta } from '../../session/hooks';
import { atStart, cannotReach, type ServerName } from '../../session/serverName';
import { isUnkept } from '../../session/session';
import { toast } from '../../ui/core';
import { useLasting } from '../share/useLasting';

/** A break that is over sooner than this is not told of. */
export const GONE_AFTER_MS = 5000;

/** `waiting`: the server answers, and has no place for the project right now. */
export type Line = 'connected' | 'connecting' | 'offline' | 'waiting';

export interface Connection {
  line: Line;
  /** The project has been connected before since it was opened here. */
  been: boolean;
  /** The server has said that it has everything that was sent to it. */
  settled: boolean;
}

/** The role of someone who cannot edit, behind what is said of the connection. */
export const roleBehind = (role: Role): string =>
  canEdit(role) ? '' : ` · ${canComment(role) ? 'comment' : 'view'} only`;

/** What of this person's is kept here until there is a connection again. */
export const kept = (role: Role): string => (canEdit(role) ? 'changes' : 'comments');

/** The words of the top bar for the connection, with the role behind them where it is not to edit. */
export function lineLabel({ line, been, settled }: Connection, role: Role, server: ServerName): string {
  const mine = canComment(role);
  switch (line) {
    case 'connected':
      if (canEdit(role)) return settled ? 'All changes synced' : 'Syncing…';
      if (!mine) return 'View-only access';
      return settled ? 'Comment-only access' : `Syncing…${roleBehind(role)}`;
    case 'connecting':
      return `${been ? 'Reconnecting…' : 'Connecting…'}${roleBehind(role)}`;
    case 'waiting':
      return `Waiting for ${server.short}${mine ? ` — ${kept(role)} will sync` : ''}${roleBehind(role)}`;
    case 'offline':
      return `${mine ? `Offline — ${kept(role)} will sync` : 'Offline, showing the last state'}${roleBehind(role)}`;
  }
}

/** What the words of `lineLabel` leave open, or null where they say it all. */
export function lineTip({ line, settled }: Connection, role: Role, server: ServerName): string | null {
  const mine = canComment(role);
  if (line === 'connected')
    return settled || !mine ? null : `Your ${kept(role)} are on their way to ${server.short}.`;
  const rest = mine
    ? `Your ${kept(role)} are kept on this device and sync as soon as`
    : 'You see the project as it was when you were last connected.';
  if (line === 'waiting')
    return `${atStart(server.full)} is busy: it answers, but has not let this project in yet. ${mine ? `${rest} it does.` : rest}`;
  return mine ? `${rest} you are connected again.` : rest;
}

/** What the top bar says while the computer that a project is on is out of reach. `stopped`: it is this one. */
export const awayLabel = (stopped: boolean, edits: boolean): string =>
  stopped ? 'Not shared right now' : edits ? 'Not connected: changes kept here' : 'Not connected';

/** The same at greater length. `unkept`: the changes of this person are not kept here, as is said elsewhere. */
export const awayTip = (stopped: boolean, edits: boolean, unkept: boolean, { full }: ServerName): string => {
  if (stopped)
    return 'Sharing is not running, and your friends cannot reach this project. Open Share to start it again.';
  const what = `${atStart(full)} is not reachable.`;
  if (!edits) return `${what} You see the project as it was when you were last connected.`;
  return unkept
    ? what
    : `${what} Your changes are kept in this browser and sent when you are connected again.`;
};

/**
 * What a person is told once when the connection has been gone for a while. `unkept`: this device
 * does not take their changes either, which `UnkeptNotice` says for as long as it is so.
 */
export function goneNews(role: Role, server: ServerName, network: boolean, unkept = false): string {
  const what = network ? cannotReach(server) : 'You are offline.';
  if (unkept) return what;
  return `${what} ${
    canComment(role)
      ? `Your ${kept(role)} stay on this device and sync later.`
      : 'You see the project as it was when you were last connected.'
  }`;
}

/** And once when it is back, with everything that was kept here handed over. */
export const backNews = (role: Role): string =>
  canComment(role) ? `Connected again. Your ${kept(role)} are synced.` : 'Connected again.';

/** How the project of this session is connected, as far as a person is to know. */
export function useConnection(): Connection {
  const session = useSession();
  const meta = useSessionMeta();
  const settled = useSyncExternalStore(session.settled.subscribe, session.settled.get);
  const connected = meta.status === 'connected';
  const gone = useLasting(meta.shared && !connected, GONE_AFTER_MS);
  const been = useRef(false);
  if (connected) been.current = true;
  const line = connected ? 'connected' : meta.busy ? 'waiting' : gone ? 'offline' : 'connecting';
  return { line, been: been.current, settled };
}

/**
 * Tells of a connection that stays away, and that it is back. Whoever listens instead of looking
 * hears both, for notices are read out. What happens under the Share dialog (`quiet`) is said
 * there, and `why` is what is known of the reason, where that is more than that nobody answers.
 */
export function useConnectionNews({ line, settled }: Connection, why: string | null, quiet: boolean): void {
  const session = useSession();
  const meta = useSessionMeta();
  const { shared, notSaving, role } = meta;
  const gone = shared && line === 'offline' && notSaving === null;
  const told = useRef(false);
  useEffect(() => {
    if (!gone || told.current) return;
    told.current = true;
    if (!quiet) toast(why ?? goneNews(role, session.serverName, navigator.onLine, isUnkept(meta)));
  }, [gone]); // eslint-disable-line react-hooks/exhaustive-deps
  // Not at once: what was made here meanwhile is on its way for another moment.
  const back = line === 'connected' && settled;
  useEffect(() => {
    if (!told.current) return;
    if (!shared) told.current = false;
    if (!back) return;
    told.current = false;
    if (!quiet) toast(backNews(role), 'success');
  }, [back, shared]); // eslint-disable-line react-hooks/exhaustive-deps
}
