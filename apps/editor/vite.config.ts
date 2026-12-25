import { createHash } from 'node:crypto';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { hostedPageTags } from './hostedPage.ts';
import { serviceWorkerFiles, serviceWorkerSource } from './serviceWorker.ts';

const server = process.env.TANDEM_SERVER ?? 'http://localhost:8787';

/** Emits `sw.js` (see `serviceWorker.ts`) for the files of this build. */
function serviceWorker(): Plugin {
  return {
    name: 'tandem-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = serviceWorkerFiles(Object.keys(bundle));
      const names = [...files.precache, ...files.onUse].join('\n');
      const version = createHash('sha256').update(names).digest('hex').slice(0, 12);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: serviceWorkerSource({ version, ...files }) });
    },
  };
}

/**
 * The page of a build without a home server (see `hostedPage.ts`). Only builds get it: the dev
 * server puts an inline script into the page, which the policy is there to refuse.
 */
function hostedPage(): Plugin {
  return {
    name: 'tandem-hosted-page',
    apply: 'build',
    transformIndexHtml: {
      // After every other plugin, so that nothing gets in before the policy.
      order: 'post',
      handler: () =>
        process.env.VITE_SERVER_URL === 'none' ? hostedPageTags(process.env.VITE_SHARE_SITE) : [],
    },
  };
}

export default defineConfig(({ command }) => ({
  // In production the collaboration server hosts the editor under /app/. A build for GitHub Pages
  // has the repository's name in front of that (scripts/build-hosted.mjs).
  base: command === 'build' ? (process.env.TANDEM_BASE ?? '/app/') : '/',
  plugins: [react(), serviceWorker(), hostedPage()],
  // The editor without a server is another build of the same files. Its dev server can run beside
  // the usual one, and the two would keep throwing out each other's bundled packages.
  ...(process.env.VITE_SERVER_URL === 'none' && { cacheDir: 'node_modules/.vite-hosted' }),
  server: {
    port: 5173,
    // The website's dev server links to this port (apps/site/src/lib/links.ts). When it is taken,
    // starting fails and says so: on the next free port the editor would be where no link leads.
    strictPort: true,
    proxy: {
      '/api': { target: server, changeOrigin: true },
      '/ws': { target: server.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
  worker: { format: 'es' },
  // What a developer has in an .env file here is for the dev server, not for a public site.
  envDir: process.env.VITE_SHARE_SITE ? false : undefined,
}));
