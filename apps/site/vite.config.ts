import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { pagePolicy } from '../../packages/core/src/pagePolicy.ts';

/**
 * The address the site is published at, when it goes to a host of its own such as GitHub Pages
 * (scripts/build-hosted.mjs). Without it the site is built for the root of whichever server serves
 * it, which is what the collaboration server does.
 */
const address = process.env.VITE_SHARE_SITE;

/**
 * What the page needs on a host of its own. Whoever shows a preview of a link fetches the picture
 * by itself and does not know which page its address came from, so that has to be a whole one. And
 * the site shares its origin with the editor, whose projects are kept there: it carries the policy
 * the collaboration server would have sent with it, since the host sends no headers for us.
 */
function published(site: string): Plugin {
  return {
    name: 'tandem-published-site',
    apply: 'build',
    transformIndexHtml: {
      // After every other plugin, so that nothing gets in before the policy.
      order: 'post',
      handler: (html) => ({
        // The build has already put the base path in front of the picture's address, or left it
        // alone: which of the two is Vite's affair, so the name at the end decides.
        html: html.replace(
          /(<meta [^>]*\bcontent=")[^"]*\/og\.jpg"/g,
          (_all, before: string) => `${before}${new URL('og.jpg', site).href}"`,
        ),
        tags: [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: pagePolicy().join('; ') },
            injectTo: 'head-prepend',
          },
        ],
      }),
    },
  };
}

// The marketing site lives at `/`; the editor is a separate app next to it, at `app/`.
export default defineConfig({
  base: address ? new URL(address).pathname : '/',
  plugins: [react(), ...(address ? [published(address)] : [])],
  // What a developer has in an .env file here is for the dev server, not for a public site.
  envDir: address ? false : undefined,
  server: {
    port: 5174,
  },
  build: {
    target: 'es2022',
    cssMinify: true,
    // GitHub Pages answers every address the site does not have with its 404.html, so the links
    // on that page start at the base path. The collaboration server has an answer of its own.
    ...(address ? { rolldownOptions: { input: ['index.html', '404.html'] } } : null),
  },
});
