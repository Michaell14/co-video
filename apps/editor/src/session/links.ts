/**
 * The addresses of the editor's screens, and the links people send each other: reading them,
 * making them, and saying where a pasted one belongs.
 *
 *   #/                                              home
 *   #/p/<id>?t=<token>&s=<origin>&v=<server id>&by=<name>   a project; `s` and `v` name the server
 *                                                   it is on, in links to the hosted editor
 *   #/connect?l=<port>&s=<origin>&k=<key>&v=<server id>     connect this editor to one's own server
 *   #/shared                                        somebody opened the address of a server itself
 *
 * All of it stands behind the `#`, which a browser sends to nobody.
 */
import { isCreateKey, isServerId, serverOrigin } from '@tandem/core';
import { isHosted } from './api';
import { isLocalAddress, isLocalHost, pageIsLocal } from './localNetwork';
import { displayName, UNNAMED } from './presence';

/** A link to a project, or its bare address. Whatever is missing or not written as it should is `null`. */
export interface ProjectLink {
  screen: 'project';
  projectId: string;
  /** The key: what the server knows a link by. */
  token: string | null;
  /** The origin of the server the project is on, and the id that server has for good. */
  server: string | null;
  serverId: string | null;
  /** Who made the link, as they call themselves. A claim, to be shown as text and no more. */
  by: string | null;
}

/** A link that hands an editor the key of somebody's own server: see `session/ownServer.ts`. */
export interface ConnectLink {
  screen: 'connect';
  /** The port the server has on the computer the link was made on. */
  port: number | null;
  /** The address other people reach it at. */
  server: string | null;
  serverId: string | null;
  key: string | null;
}

export type Route = { screen: 'home' } | ProjectLink | ConnectLink | { screen: 'shared' };

const PROJECT = /^#\/p\/([A-Za-z0-9_-]+)(?:\?(.*))?$/;
const CONNECT = /^#\/connect(?:\?(.*))?$/;

/**
 * The server a link names. In a link from somebody else that is never a program on this computer:
 * anybody could make a page knock there. Where the page itself came from this computer it may be,
 * which is how the editor is worked on and tested.
 */
function namedServer(value: string | null): string | null {
  const origin = serverOrigin(value);
  return origin && isLocalAddress(origin) && !pageIsLocal() ? null : origin;
}

function port(value: string | null): number | null {
  const n = /^\d{1,5}$/.test(value ?? '') ? Number(value) : 0;
  return n > 0 && n < 65536 ? n : null;
}

/** What the part of an address behind the `#` asks for. Anything unknown is the home screen. */
export function readRoute(hash: string): Route {
  const project = PROJECT.exec(hash);
  if (project) {
    const params = new URLSearchParams(project[2] ?? '');
    const by = params.get('by') ? displayName(params.get('by')) : UNNAMED;
    const id = params.get('v');
    return {
      screen: 'project',
      projectId: project[1],
      token: params.get('t') || null,
      server: isHosted() ? namedServer(params.get('s')) : null,
      serverId: isHosted() && isServerId(id) ? id : null,
      by: by === UNNAMED ? null : by,
    };
  }
  const connect = CONNECT.exec(hash);
  if (connect) {
    const params = new URLSearchParams(connect[1] ?? '');
    const [key, id] = [params.get('k'), params.get('v')];
    return {
      screen: 'connect',
      port: port(params.get('l')),
      server: serverOrigin(params.get('s')),
      serverId: isServerId(id) ? id : null,
      key: isCreateKey(key) ? key : null,
    };
  }
  return { screen: /^#\/shared\/?$/.test(hash) ? 'shared' : 'home' };
}

/** The hash of a link to a project, for `page`: the editor's address, whatever hash it has. */
export function projectLink(
  page: string,
  projectId: string,
  token: string,
  more: { server?: string; serverId?: string; by?: string | null } = {},
): string {
  const params = [`t=${encodeURIComponent(token)}`];
  if (more.server && more.serverId)
    params.push(`s=${encodeURIComponent(more.server)}`, `v=${encodeURIComponent(more.serverId)}`);
  if (more.by) params.push(`by=${encodeURIComponent(displayName(more.by))}`);
  const url = new URL(page);
  url.hash = `#/p/${projectId}?${params.join('&')}`;
  return url.toString();
}

/**
 * Whether a link works on this computer and nowhere else: the page it opens is on it, or the server
 * it names.
 */
export function onlyOnThisComputer(link: string): boolean {
  const url = readUrl(link);
  if (!url) return false;
  const params = new URLSearchParams(url.hash.split('?')[1] ?? '');
  const server = serverOrigin(params.get('s'));
  return isLocalHost(url.hostname) || (server !== null && isLocalAddress(server));
}

function readUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** Where a pasted link leads: to a screen of this page, or to another page, which is asked about first. */
export type Pasted =
  | { here: string }
  /** `host` is what the person is told, `url` what is opened when they agree. */
  | { elsewhere: { host: string; url: string } };

/**
 * Where a link that somebody pasted belongs, or `null` when it is none. `home` is the public
 * address of this editor's own server, if it told one: whoever runs a server at home pastes the link
 * that goes round among the friends, and is to stay on the page that has the projects.
 *
 * In an editor with a server of its own a link opens here whatever address it has, because a server
 * is reached by several names, and nothing in a link says that two are one. Only one that names
 * its server cannot: that is a link to the hosted editor.
 */
export function readPasted(text: string, home: string | null = null): Pasted | null {
  // A chat or a mail breaks a long link into lines. No link has white space in it. What stands
  // before it, such as who sent it, is not part of it.
  const link = text.replace(/\s+/g, '').replace(/^[^#]*(?=https?:\/\/)/i, '');
  const at = link.indexOf('#/');
  if (at < 0) return null;
  const hash = link.slice(at);
  const route = readRoute(hash);
  if (route.screen !== 'project' && route.screen !== 'connect') return null;
  if (at === 0) return { here: hash };
  const url = readUrl(link) ?? readUrl(`https://${link}`);
  const web = url && /^https?:$/.test(url.protocol) ? url : null;
  const samePage = (a: string): string => a.replace(/(index\.html)?$/, '').replace(/\/$/, '');
  if (
    web &&
    ((web.origin === location.origin && samePage(web.pathname) === samePage(location.pathname)) ||
      (home !== null && web.origin === home))
  )
    return { here: hash };
  if (!isHosted() && route.screen === 'project' && !/[?&]s=/.test(hash)) return { here: hash };
  return web && { elsewhere: { host: web.host, url: web.href } };
}
