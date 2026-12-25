/**
 * What the editor's page carries when it is built for a host that sends no headers of one's own
 * (GitHub Pages) and has no collaboration server behind it (`VITE_SERVER_URL=none`): the policy a
 * server would have sent with it, and what a chat shows of a link somebody pastes there.
 */
import type { HtmlTagDescriptor } from 'vite';
import { EXPLICIT_SERVERS, pagePolicy } from '../../packages/core/src/pagePolicy.ts';

/** The hosted editor's policy. A `<meta>` tag cannot say `frame-ancestors`, so it does not try. */
export const HOSTED_POLICY = pagePolicy(EXPLICIT_SERVERS).join('; ');

/**
 * A link to a project is mostly opened by someone who was sent it, so the preview speaks to that
 * person. There is no `og:url`: a crawler never sees the part after the `#`, and an address without
 * it, which some apps would open instead of the link, leads to no project.
 */
const PREVIEW = {
  'og:type': 'website',
  'og:site_name': 'Tandem',
  'og:title': 'Edit a video together in Tandem',
  'og:description':
    'Someone invited you to a video project. Open it on a computer, in Chrome or Edge. Nothing to install, no account.',
};

/** The tags in the order they stand, at the top of `<head>`. `site` is where the website is, if there is one. */
export function hostedPageTags(site: string | undefined): HtmlTagDescriptor[] {
  const preview: Record<string, string> = { ...PREVIEW };
  // Whoever fetches the picture has only this page's text to go by, so its address is a whole one.
  if (site) {
    preview['og:image'] = new URL('og.jpg', site).href;
    preview['og:image:width'] = '1200';
    preview['og:image:height'] = '630';
    preview['og:image:alt'] = 'The Tandem editor with three collaborators working on one timeline.';
  }
  return [
    // First in the head, because a policy holds only for what comes after it.
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: HOSTED_POLICY },
      injectTo: 'head-prepend',
    },
    ...Object.entries(preview).map(([property, content]): HtmlTagDescriptor => ({
      tag: 'meta',
      attrs: { property, content },
      injectTo: 'head',
    })),
    ...(site
      ? [
          {
            tag: 'meta',
            attrs: { name: 'twitter:card', content: 'summary_large_image' },
            injectTo: 'head' as const,
          },
        ]
      : []),
  ];
}
