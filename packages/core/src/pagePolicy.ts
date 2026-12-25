/**
 * The Content-Security-Policy of the pages this project serves, in one place, because it is said in
 * two ways: the collaboration server sends it as a header with its own editor and site, and a build
 * for a host that sends no headers of one's own (GitHub Pages) carries it as a `<meta>` tag.
 *
 * The pages load nothing from other origins, so the policy can say so: even if markup were ever
 * injected, it could not pull in a script or post a form elsewhere.
 */
export interface PolicySources {
  /** Where pictures may come from, besides the page's own origin and what the page made itself. */
  images?: readonly string[];
  /** The same for sound and video. */
  media?: readonly string[];
  /** What the page may ask and talk to, besides its own origin. */
  connect?: readonly string[];
}

/** The part both ways have in common, with the sources one of them needs on top. */
export function pagePolicy(more: PolicySources = {}): string[] {
  const list = (own: string, extra: readonly string[] = []): string => [own, ...extra].join(' ');
  return [
    "default-src 'self'",
    // WebAssembly is allowed for codec fallbacks; inline and remote scripts are not.
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    list("img-src 'self' data: blob:", more.images),
    list("media-src 'self' data: blob:", more.media),
    "font-src 'self' data:",
    list("connect-src 'self' data: blob:", more.connect),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
}

/**
 * What the hosted editor needs on top. It has no server of its own and works with servers that are
 * named in links: any https address, and one on the visitor's own computer. `localhost` is the only
 * name for that computer which works, because a policy cannot name `[::1]`. Pictures and media are
 * in it as well as requests: the source monitor plays a file straight from the server until the
 * copy on the device is there.
 */
export const EXPLICIT_SERVERS: Required<PolicySources> = {
  images: ['https:', 'http://localhost:*'],
  media: ['https:', 'http://localhost:*'],
  connect: ['https:', 'wss:', 'http://localhost:*', 'ws://localhost:*'],
};
