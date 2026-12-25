#!/usr/bin/env node
/**
 * For the job in .github/workflows/ci.yml that publishes the free site: asks GitHub whether Pages is
 * switched on for this repository and at which address, which is a different one in every fork.
 *
 * Writes `address=…` for the steps after it. Pages that are off are no failure: a fork that nobody
 * wants a site for would never be green. The answer is empty then, and a notice on the run says
 * what to press.
 */
import { appendFileSync } from 'node:fs';

const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY, GITHUB_TOKEN } = process.env;

const SWITCH_ON =
  'The free site was not published, because GitHub Pages is not set up for it. ' +
  'To publish it: open Settings, Pages, and choose "GitHub Actions" as the Source. ' +
  'Then come back to this run and press "Re-run" on the job "Publish the free site" alone.';

const answer = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/pages`, {
  headers: {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    'User-Agent': 'tandem-ci',
  },
});
const body = await answer.json().catch(() => null);

let address = '';
if (answer.ok && typeof body?.html_url === 'string') {
  // A site that is published from a branch takes nothing from a workflow.
  if (body.build_type === 'workflow') address = body.html_url;
} else if (answer.status !== 404) {
  console.error(`GitHub did not say whether Pages is on (${answer.status} ${body?.message ?? ''}).`);
  process.exit(1);
}

appendFileSync(GITHUB_OUTPUT, `address=${address}\n`);
if (address) {
  console.log(`The site is at ${address}`);
} else {
  console.log(`::notice title=The free site is not published yet::${SWITCH_ON}`);
  appendFileSync(GITHUB_STEP_SUMMARY, `### The free site is not published yet\n\n${SWITCH_ON}\n`);
}
