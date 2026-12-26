/**
 * What can be told from the text of the two scripts behind the one line on the website. This only
 * holds them to the rules that are easily broken by whoever changes them next: share.sh is run in
 * script.test.ts, and share.ps1 on a Windows of the workflow (e2e/hosted/try-share.ts).
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SHARE_END } from '../../build.mjs';

const readScript = (name: string): Promise<string> =>
  readFile(fileURLToPath(new URL(`../../../../scripts/${name}`, import.meta.url)), 'utf8');

describe('the scripts', () => {
  it.each(['share.sh', 'share.ps1'])('%s is made for the build of the site, and plain', async (name) => {
    const text = (await readScript(name)).replaceAll('\r\n', '\n');
    expect(text).toContain('@TANDEM_SITE@');
    // The same words as the build puts at the end of share.mjs.
    expect(text).toContain(`'${SHARE_END}'`);
    // Windows PowerShell guesses the encoding of what it fetches.
    expect(text).toMatch(/^[\n\x20-\x7e]*$/);
  });

  it('share.sh is one block, so that half of it does nothing', async () => {
    const code = (await readScript('share.sh')).replaceAll('\r\n', '\n').replace(/^\s*#.*\n/gm, '');
    expect(code.trim()).toMatch(/^\{\n[^]*\nmain "\$@"\nexit\n\n\}$/);
  });

  it('both get Node.js from nodejs.org by themselves, which no test here may try', async () => {
    expect(await readScript('share.sh')).toContain('from=${TANDEM_NODE_DIST:-https://nodejs.org/dist}');
    expect(await readScript('share.ps1')).toContain("$dist = 'https://nodejs.org/dist'");
  });

  it('share.sh gives up a download that stands still, so that nobody waits for ever', async () => {
    const code = (await readScript('share.sh')).replace(/^\s*#.*\n/gm, '').replace(/\\\r?\n/g, ' ');
    const downloads = code.match(/^\s*(curl|wget) .*$/gm);
    expect(downloads).toHaveLength(2);
    expect(downloads?.[0]).toMatch(/ --speed-limit 1 --speed-time 30 /);
    // One try, where wget by itself has twenty.
    expect(downloads?.[1]).toMatch(/ -t 1 -T 30 /);
  });

  it('both say the same where they stop, or ask', async () => {
    const [sh, ps1] = await Promise.all(
      ['share.sh', 'share.ps1'].map(async (name) =>
        (await readScript(name)).replaceAll('\r\n', '\n').replaceAll('$folder', '$home'),
      ),
    );
    for (const words of [
      'There are other things in $home already,',
      'and Tandem needs a folder of its own.',
      'Set TANDEM_HOME to one that is empty, or that does not exist yet.',
      'Everything goes into $home, your projects as well.',
      'Everything but your projects goes into $home.',
      'Nothing else on your computer changes. To remove it later, delete that folder.',
      'The options you have given go behind that.',
      'The newest Tandem could not be fetched. This starts the one from last time.',
      'Cloudflare, under its terms: https://www.cloudflare.com/website-terms/',
    ]) {
      expect(sh).toContain(words);
      expect(ps1).toContain(words);
    }
  });

  it.each(['share.sh', 'share.ps1'])(
    '%s says nothing that a window of 80 columns would break',
    async (name) => {
      const code = (await readScript(name)).replaceAll('\r\n', '\n').replace(/^\s*#.*\n/gm, '');
      // A folder or an address of the person's own can make a line longer, and is left out here.
      const said = [...code.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map(([, plain, open]) => plain ?? open);
      expect(said.filter((text) => /^[\w ,.:?()-]+ /.test(text) && text.length > 79)).toEqual([]);
    },
  );

  it('share.ps1 has looked whose folder it is before it removes anything', async () => {
    const code = (await readScript('share.ps1')).replace(/^\s*#.*$/gm, '');
    const looks = code.indexOf('if (-not (Test-Ours $folder))');
    expect(looks).toBeGreaterThan(code.indexOf('function Test-Ours'));
    expect(code.search(/Remove-Item|CreateDirectory/)).toBeGreaterThan(looks);
  });

  it('share.ps1 has nothing in it that Windows PowerShell 5.1 or a default Windows refuses', async () => {
    const text = (await readScript('share.ps1')).replaceAll('\r\n', '\n');
    const code = text.replace(/^\s*#.*$/gm, '').replace(/'[^'\n]*'/g, "''");
    // Operators of PowerShell 7.
    expect(code).not.toMatch(/\?\?|&&|\|\||\? .* : /);
    // `exit` would close the person's window.
    expect(code).not.toMatch(/\bexit\b/i);
    // Script files themselves, which a default Windows does not run.
    expect(code).not.toMatch(/Expand-Archive|Get-FileHash/);
    // 5.1 makes errors of its own of what a program writes there.
    expect(code).not.toMatch(/2>|\*>/);
    expect(code.trim()).toMatch(/^& \{\n[^]*\n\} \$args$/);
  });
});
