/**
 * The page of the hosted editor, which GitHub Pages serves with no headers of ours: its policy is a
 * tag in the page, and what a chat shows of a link to it are tags as well. The build itself, in a
 * browser, is in e2e/hosted.
 */
import type { IncomingMessage } from 'node:http';
import type { HtmlTagDescriptor, Plugin } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { documentSecurityHeaders } from '../../server/src/static';
import { hostedPageTags, HOSTED_POLICY } from '../hostedPage';
import config from '../vite.config';

const SITE = 'https://someone.github.io/some-project/';

/** Directive → its sources. */
const directives = (policy: string): Map<string, string[]> =>
  new Map(
    policy.split('; ').map((part) => {
      const [name, ...sources] = part.split(' ');
      return [name!, sources];
    }),
  );

const served = (host: string): string =>
  documentSecurityHeaders({ headers: { host } } as IncomingMessage)['Content-Security-Policy']!;

const property = (name: string, site: string | undefined = SITE): unknown =>
  hostedPageTags(site).find((tag) => tag.attrs?.property === name)?.attrs?.content;

describe('the policy of the hosted editor', () => {
  it('is the one the server sends, but for the servers it may talk to and what a tag cannot say', () => {
    const server = directives(served('tandem.example'));
    const hosted = directives(HOSTED_POLICY);
    expect(server.get('frame-ancestors')).toEqual(["'none'"]);
    expect([...hosted.keys()]).toEqual([...server.keys()].filter((name) => name !== 'frame-ancestors'));

    const own = ['ws://tandem.example', 'wss://tandem.example'];
    const explicit: Record<string, string[]> = {
      'img-src': ['https:', 'http://localhost:*'],
      'media-src': ['https:', 'http://localhost:*'],
      'connect-src': ['https:', 'wss:', 'http://localhost:*', 'ws://localhost:*'],
    };
    for (const [name, sources] of hosted) {
      const common = server.get(name)!.filter((source) => !own.includes(source));
      expect(sources, name).toEqual([...common, ...(explicit[name] ?? [])]);
    }
  });

  it('does not make the server’s own any wider', () => {
    // An editor that a server serves talks to that server and to nobody else.
    expect(served('tandem.example')).toBe(
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; " +
        "connect-src 'self' data: blob: ws://tandem.example wss://tandem.example; worker-src 'self' blob:; " +
        "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
  });

  it('is the first thing in the head, since it holds only for what comes after it', () => {
    const [first, ...rest] = hostedPageTags(SITE);
    expect(first).toMatchObject({
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: HOSTED_POLICY },
      injectTo: 'head-prepend',
    });
    expect(rest.filter((tag) => tag.injectTo === 'head-prepend')).toEqual([]);
  });
});

describe('the page of an editor that belongs to a server', () => {
  afterEach(() => vi.unstubAllEnvs());

  const added = (server: string | undefined): HtmlTagDescriptor[] => {
    vi.stubEnv('VITE_SERVER_URL', server);
    const { plugins } = config({ command: 'build', mode: 'production' });
    const plugin = (plugins!.flat() as Plugin[]).find(({ name }) => name === 'tandem-hosted-page')!;
    return (plugin.transformIndexHtml as unknown as { handler(): HtmlTagDescriptor[] }).handler();
  };

  it('gets none of this: its server sends a stricter policy, and a link to it need not be an invitation', () => {
    expect(added('none').length).toBeGreaterThan(0);
    expect(added(undefined)).toEqual([]);
    expect(added('https://tandem.example')).toEqual([]);
  });
});

describe('the preview of a link to the hosted editor', () => {
  it('speaks to somebody who was invited, with a picture that has a whole address', () => {
    expect(property('og:title')).toBe('Edit a video together in Tandem');
    expect(property('og:description')).toBe(
      'Someone invited you to a video project. Open it on a computer, in Chrome or Edge. Nothing to install, no account.',
    );
    expect(property('og:image')).toBe(`${SITE}og.jpg`);
  });

  it('names no address of the page: one without its last part would lead to no project', () => {
    expect(property('og:url')).toBeUndefined();
  });

  it('goes without a picture where there is no website that has one', () => {
    expect(property('og:title', '')).toBe('Edit a video together in Tandem');
    expect(property('og:image', '')).toBeUndefined();
  });
});
