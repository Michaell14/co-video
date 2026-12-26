/** How the free site gets onto GitHub Pages: who may publish it, and what is done while Pages is off. */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../..');

describe('the address of the site, asked of GitHub', () => {
  const work = mkdtempSync(join(tmpdir(), 'tandem-pages-'));
  let github: Server;
  let answer: { status: number; body: unknown };
  let asked: string[] = [];

  beforeAll(async () => {
    github = createServer((req, res) => {
      asked.push(`${req.method} ${req.url} ${req.headers.authorization}`);
      res.writeHead(answer.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer.body));
    });
    await new Promise<void>((done) => github.listen(0, '127.0.0.1', done));
  });
  afterAll(async () => {
    await new Promise((done) => github.close(done));
    rmSync(work, { recursive: true, force: true });
  });

  async function ask(status: number, body: unknown) {
    answer = { status, body };
    asked = [];
    const [output, summary] = [join(work, 'output'), join(work, 'summary')];
    for (const file of [output, summary]) writeFileSync(file, '');
    const child = spawn(process.execPath, [join(ROOT, 'scripts/pages-address.mjs')], {
      env: {
        ...process.env,
        GITHUB_API_URL: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
        GITHUB_REPOSITORY: 'someone/some-project',
        GITHUB_TOKEN: 'token-of-the-job',
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
      },
    });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (text) => (said += text));
    const code = await new Promise<number | null>((done) => child.on('close', done));
    return { code, said, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') };
  }

  it('is what the build is made for', async () => {
    const site = 'https://someone.github.io/some-project/';
    const result = await ask(200, { html_url: site, build_type: 'workflow' });
    expect(asked).toEqual(['GET /repos/someone/some-project/pages Bearer token-of-the-job']);
    expect(result).toMatchObject({ code: 0, output: `address=${site}\n`, summary: '' });
    expect(result.said).not.toContain('::notice');
  });

  it.each([
    ['switched off', 404, { message: 'Not Found' }],
    ['publishing a branch', 200, { html_url: 'https://someone.github.io/x/', build_type: 'legacy' }],
  ])('is empty while Pages is %s: no failure, and a notice says what to press', async (_, status, body) => {
    const result = await ask(status, body);
    expect(result).toMatchObject({ code: 0, output: 'address=\n' });
    // One line, or GitHub shows only the first of it.
    const notice = result.said.split('\n').filter((line) => line.startsWith('::notice title='));
    expect(notice).toHaveLength(1);
    for (const said of [notice[0], result.summary]) {
      expect(said).toContain('open Settings, Pages, and choose "GitHub Actions" as the Source');
      expect(said).toContain('press "Re-run" on the job "Build the free site"');
    }
  });

  it.each([
    [403, { message: 'Resource not accessible by integration' }],
    [502, null],
  ])('is a failure when GitHub does not say: %i', async (status, body) => {
    const result = await ask(status, body);
    expect(result).toMatchObject({ code: 1, output: '' });
    expect(result.said).toContain(String(status));
  });
});

/**
 * Whoever publishes the site decides what runs on the computer of everybody who shares a project,
 * so what guards it is held here as well as in the workflow. The file is read as text: nothing in
 * the repository reads YAML.
 */
describe('the jobs that build and publish the site', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const jobOf = (id: string): string =>
    new RegExp(`\\n {2}${id}:\\n([\\s\\S]*?)(?=\\n {2}\\w+:\\n|$)`).exec(workflow)![1]!;
  const stepsOf = (job: string): string[] =>
    job
      .slice(job.indexOf('\n    steps:\n'))
      .split(/\n {6}- /)
      .slice(1);
  const [build, publish] = [jobOf('site'), jobOf('pages')];
  const steps = stepsOf(build);

  it('run for what is on main and has passed the tests, and never for a pull request', () => {
    const condition = / {4}if: >-\n((?: {6}.*\n)+)/.exec(build)![1]!.replace(/\s+/g, ' ').trim();
    expect(condition).toBe(
      "github.ref == 'refs/heads/main' && " +
        "(github.event_name == 'push' || github.event_name == 'workflow_dispatch')",
    );
    expect(build).toContain('\n    needs: [check, e2e, smoke, share]\n');
    // A job whose `if` asks for no more than this is left out when the one it needs was.
    expect(publish).toContain('\n    needs: site\n    if: needs.site.outputs.address\n');
    // Both run with this repository's rights on code that anybody may have sent.
    expect(workflow).not.toMatch(/^\s+(workflow_run|pull_request_target):/m);
  });

  it('are the only ones with rights of their own, and what is installed runs without that to publish', () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect([...workflow.matchAll(/^\s+[\w-]+: write$/gm)].map((m) => m[0].trim())).toEqual([
      'pages: write',
      'id-token: write',
    ]);
    expect([...publish.matchAll(/^\s+[\w-]+: write$/gm)]).toHaveLength(2);
    // Nothing of the repository or of a package runs beside the deployment.
    expect(stepsOf(publish).map((step) => step.split('\n')[0])).toEqual(['uses: actions/deploy-pages@v4']);
  });

  it('run no action but GitHub’s own', () => {
    const used = [...(build + publish).matchAll(/\buses:\s*(\S+)/g)].map((match) => match[1]!);
    expect(used.length).toBeGreaterThan(3);
    // An action of somebody else goes by a tag that they can move to other code at any time.
    for (const action of used) expect(action).toMatch(/^actions\/[\w-]+@v\d+$/);
  });

  it('get pnpm from Corepack, in the version the repository names', () => {
    const { packageManager } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      packageManager: string;
    };
    expect(packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+(\+sha\d+\.\w+)?$/);
    // Node 25 is the first without Corepack.
    const node = Number(/^ {10}node-version: (\d+)$/m.exec(build)?.[1]);
    expect(node).toBeGreaterThanOrEqual(20);
    expect(node).toBeLessThan(25);
    const at = (step: string): number => steps.findIndex((one) => one.startsWith(step));
    const enabled = at('run: corepack enable\n');
    expect(enabled).toBeGreaterThan(at('uses: actions/setup-node@'));
    // Nothing needs pnpm before that, `cache: pnpm` of setup-node included.
    expect(steps.findIndex((one) => /\bpnpm\b/.test(one.replace(/^\s*#.*$/gm, '')))).toBe(enabled + 1);
  });

  it('do nothing after the question for the address while Pages is off, and so are no failure', () => {
    const asks = steps.findIndex((step) => /^ {8}id: site$/m.test(step));
    expect(asks).toBeGreaterThan(-1);
    expect(steps.length - asks).toBeGreaterThan(4);
    for (const step of steps.slice(asks + 1)) {
      expect(step).toMatch(/^ {8}if: steps\.site\.outputs\.address$/m);
    }
    expect(build).toContain('\n      address: ${{ steps.site.outputs.address }}\n');
  });

  it('publish to the place GitHub keeps for it, one at a time', () => {
    expect(publish).toContain('\n      name: github-pages\n');
    expect(publish).toContain('\n    concurrency:\n      group: pages\n      cancel-in-progress: false\n');
    // Both name the same one, also when only the second job is run again.
    const artifact = 'github-pages-${{ github.run_attempt }}';
    expect(build).toContain(`\n          name: ${artifact}\n`);
    expect(build).toContain(`\n      artifact: ${artifact}\n`);
    expect(publish).toContain('\n          artifact_name: ${{ needs.site.outputs.artifact }}\n');
  });

  it('have the names the notice and the guide call them by', () => {
    expect(build).toContain('\n    name: Build the free site\n');
    expect(publish).toContain('\n    name: Publish the free site\n');
  });
});
