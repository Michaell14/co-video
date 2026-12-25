/**
 * Bundles what runs in Node, each into one file that needs nothing beside it:
 *
 *   dist/server.js   the server, for `pnpm start` and the Docker image
 *   dist/share.js    the share command, for `pnpm share` in a clone
 *
 * The free site offers the share command as well (`share.mjs`, which `share.sh` and `share.ps1`
 * fetch). It is the same program with the address of the hosted editor built in, which is all that
 * makes it work without a clone: `buildShare({ outfile, hostedEditor })`.
 */
import { realpathSync } from 'node:fs';
import { appendFile, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The oldest major version of Node the bundles run on. */
export const MINIMUM_NODE = 20;

/**
 * The last line of the share command. The scripts look for it to tell a file that arrived whole
 * from one whose download was cut off, so it is written the same way in them.
 */
export const SHARE_END = '// tandem-share-end';

/** `ws` is CommonJS and asks for Node's modules with `require`, which a module does not have. */
const REQUIRE = "import{createRequire}from'module';const require=createRequire(import.meta.url);";

/**
 * Stands before everything else in the bundle, because an older Node may already stumble over
 * what comes after it, and would say so in words that help nobody.
 */
const NODE_CHECK =
  `if(+process.versions.node.split('.')[0]<${MINIMUM_NODE}){` +
  `console.error('Tandem needs Node.js ${MINIMUM_NODE} or newer, and this is '+process.versions.node+` +
  `'. Get a newer one from https://nodejs.org');process.exit(1)}`;

function bundle(entry, outfile, options = {}) {
  return build({
    entryPoints: [join(HERE, entry)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: `node${MINIMUM_NODE}`,
    logLevel: 'warning',
    ...options,
  });
}

export async function buildServer(outfile = join(HERE, 'dist/server.js')) {
  await bundle('src/index.ts', outfile, { banner: { js: REQUIRE } });
}

/**
 * `hostedEditor` is the address of a hosted editor, such as `https://someone.github.io/co-video/app/`:
 * the command then uses that one, keeps its data in the home directory and needs no clone. Without
 * it the command serves the editor of the clone it lies in. `notice` is put at the top as a comment.
 */
export async function buildShare({
  outfile = join(HERE, 'dist/share.js'),
  hostedEditor = null,
  notice = '',
} = {}) {
  const comment = notice && `/*!\n${notice.trim().replaceAll('*/', '* /')}\n*/\n`;
  await bundle('src/share/index.ts', outfile, {
    banner: { js: comment + REQUIRE + NODE_CHECK },
    define: { __TANDEM_HOSTED_EDITOR__: JSON.stringify(hostedEditor) },
  });
  // Added here, not as esbuild's footer: whatever esbuild may write last, this comes after it.
  const text = await readFile(outfile, 'utf8');
  await appendFile(outfile, `${text.endsWith('\n') ? '' : '\n'}${SHARE_END}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await Promise.all([buildServer(), buildShare()]);
}
