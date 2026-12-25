/**
 * The share command is handed out as one file with libraries compiled into it, and their licences
 * ask that their notices travel with them. `THIRD_PARTY_NOTICES.txt` is that list: the build puts
 * it at the top of the file (scripts/build-hosted.mjs). It is written by hand, so this compares it
 * with what the bundler really takes in.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

const SERVER = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOTICES = readFileSync(join(SERVER, 'THIRD_PARTY_NOTICES.txt'), 'utf8');

/** Name and licence of every package with a file in the bundle, as the list writes them. */
async function compiledIn(): Promise<string[]> {
  const { metafile } = await build({
    entryPoints: [join(SERVER, 'src/share/index.ts')],
    absWorkingDir: SERVER,
    bundle: true,
    platform: 'node',
    format: 'esm',
    metafile: true,
    write: false,
  });
  const folders = new Set<string>();
  for (const file of Object.keys(metafile.inputs)) {
    const folder = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1];
    if (folder) folders.add(resolve(SERVER, folder));
  }
  return [...folders].map((folder) => {
    const { name, license } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    return `${name} (${license})`;
  });
}

it('names what is compiled into the share command, with its licence, and nothing else', async () => {
  const listed = [...NOTICES.matchAll(/^(\S+ \([A-Za-z0-9.-]+\))$/gm)].map((entry) => entry[1]!);
  const compiled = await compiledIn();
  expect(compiled.length).toBeGreaterThan(0);
  expect(listed.sort(), 'the list in apps/server/THIRD_PARTY_NOTICES.txt').toEqual(compiled.sort());
});

it('carries the text of the one licence they all come under', () => {
  expect(NOTICES).toContain('Permission is hereby granted, free of charge, to any person obtaining a copy');
  expect(NOTICES).toContain('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND');
  expect(new Set([...NOTICES.matchAll(/^\S+ \(([A-Za-z0-9.-]+)\)$/gm)].map((entry) => entry[1]))).toEqual(
    new Set(['MIT']),
  );
  // It stands in a comment at the top of the program, which this would end.
  expect(NOTICES).not.toContain('*/');
});
