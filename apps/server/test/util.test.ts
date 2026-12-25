/** A file that is made whole or not at all, on file systems with hard links and without. */
import { link, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import type * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWhole } from '../src/util';
import { removeTempDirs, tempDir } from './helpers';

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof fs>();
  return { ...real, link: vi.fn(real.link) };
});
const linking = vi.mocked(link);
beforeEach(() => void linking.mockClear());
afterAll(removeTempDirs);

describe.each([
  ['with hard links', false],
  ['without hard links', true],
])('a file made on a file system %s', (_name, without) => {
  beforeEach(() => {
    if (without) linking.mockRejectedValue(Object.assign(new Error('not here'), { code: 'EPERM' }));
  });

  it('is made by one of many, and never replaced', async () => {
    const dir = await tempDir();
    const path = join(dir, 'key');
    const words = Array.from({ length: 20 }, (_, i) => `the word of number ${i}`);
    const made = await Promise.all(words.map((word) => createWhole(path, word, 0o600)));
    expect(linking).toHaveBeenCalledTimes(20);
    expect(made.filter(Boolean)).toHaveLength(1);
    expect(await readFile(path, 'utf8')).toBe(words[made.indexOf(true)]);
    expect(await createWhole(path, 'late')).toBe(false);
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(['key']);
  });

  it('leaves nothing behind when it cannot be made', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'file'), '');
    await expect(createWhole(join(dir, 'file/key'), 'word')).rejects.toThrow();
    await expect(createWhole(join(dir, 'missing/key'), 'word')).rejects.toThrow('ENOENT');
    expect(await readdir(dir)).toEqual(['file']);
  });
});
