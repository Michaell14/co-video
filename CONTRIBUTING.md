# Contributing to Tandem

Thanks for wanting to help. Tandem is MIT-licensed and built in the open.

## Getting set up

```bash
pnpm install
pnpm dev          # server :8787, editor :5173, website :5174
```

You need Node 20+ and pnpm 10. No GPU is required to run the tests: WebGL falls back to
SwiftShader.

The editor of the free site belongs to no server and works with the computers of the people who
share. It is another build of the same files, and `VITE_SERVER_URL=none` makes the dev server
show that one. To give it a server to share from, start the share command beside it:

```bash
VITE_SERVER_URL=none pnpm dev:editor
pnpm share --editor http://localhost:5173/ --url http://localhost:8787 --no-open
```

The second one prints the link that connects the two, and starts no tunnel. Links to projects
then work in every browser on your computer. `pnpm share` without options is the real thing: it
asks before it downloads anything, and then puts your computer on the internet until you stop
it. [`apps/server/README.md`](apps/server/README.md) has all its options.

## Before you open a pull request

```bash
pnpm format       # Prettier; CI checks it
pnpm typecheck    # every package, and the tests and configuration files with them
pnpm test         # unit tests: model, edit operations, server, editor logic
pnpm test:e2e     # Playwright: real editor + real server + real render engine
pnpm test:smoke   # builds everything, then opens the production build in a browser
pnpm test:hosted  # builds the free site, then opens it the way GitHub Pages serves it
```

Two unit tests hold the engine's sound work to three budgets: stretching a second of stereo and the
first block after a seek (`packages/engine/test/stretch.test.ts`), and the reader of a speed ramp
reading such a second at ten times the speed (`packages/engine/test/retimed.test.ts`). They do not
read the clock, which fails a test on a machine that is busy with something else. The work is run
between runs of a reference filter in the same process, and its cost is what the reference gets
through in the same processor time (`packages/engine/test/cost.ts`). Saving a project is held in the
same way to twice what writing its clips as they are takes, and by a count to one look at each field
of each clip (`packages/core/test/save-cost.test.ts`). Some unit tests still compare the time a
piece of work took with a limit. Most of them allow many times what they measure
(`packages/core/test/query.test.ts`, `packages/core/test/ripple.test.ts`, those of compound clips).
One gives a server four seconds to close, two of which are the server's own grace
(`apps/server/test/server.test.ts`). The browser tests have more guards on wall time, among them
that stretching one voice of a preview costs under 60 ms for a second of sound
(`e2e/engine-ramp.spec.ts`). Such a test can fail on a busy machine; run it again by itself before
looking for a cause in your change.

### The browser tests

End-to-end tests download nothing at run time; fixtures live in `e2e/fixtures`. A few export tests
inspect their output with `ffprobe` and skip themselves when it is not installed, and the tests
that need a shared project skip themselves when there is no collaboration server to make one. On
CI neither excuse holds, so there a run in which any test skipped fails, and lists what skipped
and why.

`pnpm test:e2e` uses the servers it finds on its ports (API on 8797, editor dev server on 5273, and
one of an editor without a server, `VITE_SERVER_URL=none`, 100 above that) and starts them itself
when nothing is listening. To run beside servers you have open, or to test a change to the
server, give the run ports of its own. It then starts the servers from your working tree and stops
them when it is done. `TANDEM_E2E_HOSTED_PORT` moves the third one elsewhere:

```bash
TANDEM_E2E_SERVER_PORT=9697 TANDEM_E2E_EDITOR_PORT=9673 pnpm test:e2e e2e/collab.spec.ts
```

The editor's dev server reloads a page when a source file is saved. A test that is running at that
moment carries on in a page that has forgotten everything it set up, and fails in a way that has
nothing to do with the change. Do not edit while a run is going, or have the test call
`noReloads(page)` from `e2e/helpers.ts` before it opens the page.

Without a GPU the whole page is drawn in software, the live blur behind a dialog included.
Something that keeps moving in a dialog for seconds (a spinner in a button) then leaves the page
busy for many times as long, and the next reload in a test waits for all of it. The kit shows
nothing that turns in a busy button for that reason, and a dialog that has to show progress takes
the flat backdrop (`solid`).

A test that stands in for `AudioDecoder` must leave alone the decoders it is not about: an export
sets one up to measure the delay of its own audio encoder (Mediabunny does), and fails outright with
“Export failed. Decoding error.” when that one fails. The stand-ins in `e2e/engine-media.spec.ts`
(`openSoundLab`) and `e2e/panels.spec.ts` (`failingSoundDecoders`) go by codec and sample rate. The
decoder behind `decodeAudioData` is stood in for only for what the engine makes of a file for it, an
ADTS stream or an MP4 file of sound alone, so that a test can still decode the file an export wrote.

A test that fails leaves a folder in `test-results/` with a screenshot, the page's accessibility
tree and a trace of everything the test did: `pnpm exec playwright show-trace` followed by the
path of the `trace.zip` opens it. CI keeps the same folder as an artifact of the failed job.

`pnpm test:smoke` is the one test of what actually ships. The rest of the suite runs on the dev
server, which has no service worker, no Content-Security-Policy, no bundling and no `/app/` path.
The smoke test builds the editor, the website and the server, starts the built server on port 8798
(`TANDEM_SMOKE_PORT` changes it) and goes once through the product: the site, a shared project, a
second person joining by link, an export, a reload with no network. It fails on any console error,
on any request for a file the build does not have, and on anything the pages' security policy
blocks.

`pnpm test:hosted` does the same for the free site: the website, the editor that has no server
behind it, and the scripts people share a project with, as one folder that any plain file host can
serve. `pnpm build:hosted --url https://<name>.github.io/<repository>/` makes that folder
(`dist-hosted`), and the job "Publish the free site" on CI puts it on GitHub Pages. The test builds
it for an address of its own, port 8799 (`TANDEM_PAGES_PORT` changes it), and serves it from
`e2e/hosted/pages.ts`, which does what Pages does: no headers of ours, a path in front, every file
kept by the browser for ten minutes, a page of its own for what is not there.

`e2e/hosted/hosted.spec.ts` shares a project from there as a person would: it starts the real
command (`share.mjs`, without the script that downloads it), opens the page the command opens, and
lets friends in by the link. Nothing of it goes out to the internet. `e2e/hosted/computer.ts` gives
the command a stand-in for cloudflared, and what answers at the tunnel's addresses is on the port
two above that of the site. What the browsers may write to their consoles meanwhile is listed in the
test, with the reason for each. Anything else fails it.

To see the editor as it is without HTTPS, build and start the server (`pnpm build`, then
`pnpm start`) and open it under a name that is not `localhost`: a Chromium started with
`--host-resolver-rules="MAP tandem.test 127.0.0.1"` finds it at `http://tandem.test:8787/app/`. The
editor's dev server will not do for this: it answers a name it was not told about with "Blocked
request". If `HTTPS_PROXY` is set on your machine, start that browser without it: Chromium fetches
the page directly but sends its WebSockets to such a name through the proxy, and the editor then
reports a project as offline that the server is serving perfectly well.

### The share command

The unit tests in `apps/server/test/share` start the built command and open nothing to the
internet: a server on this computer stands in for Cloudflare, for GitHub and for the downloads
(`standin.ts`). The browser tests of projects on other people's servers are
`e2e/servers.spec.ts` and `e2e/servers-unlucky.spec.ts`, and start those servers themselves.

`scripts/share.sh` and `scripts/share.ps1` are what people paste into a terminal, on systems you
may not have. `pnpm try:share` runs the one for your system against a copy of the site on your
computer, once with the Node that is there and once with none in sight, for which it downloads
some 50 MB from nodejs.org. CI does that on Linux, macOS and Windows. Both files have to stay
plain ASCII, which `pnpm build:hosted` checks.

## Where things live

| Path              | What it is                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`   | The project model, the Yjs store, edit operations, frame resolver, colour math, effect and transition definitions. Pure TypeScript, no DOM. |
| `packages/engine` | WebGL2 compositor, decode cursors, audio graph, player, exporter. Browser only.                                                             |
| `packages/design` | Design tokens shared by the editor and the website.                                                                                         |
| `apps/editor`     | The React editor.                                                                                                                           |
| `apps/server`     | Collaboration + media server.                                                                                                               |
| `apps/site`       | Marketing website.                                                                                                                          |
| `scripts`         | The build of the free site, and the two scripts that start sharing with one line.                                                           |
| `e2e`             | Playwright tests and media fixtures.                                                                                                        |

`docs/ARCHITECTURE.md` explains how the pieces fit together and why.

`docs/GUIDE.md` is for the people who use Tandem, many of whom have never opened a command window. It
quotes what the screens and the share command say when something goes wrong, so a message that changes
has to change there too: `scripts/test/docs.test.ts` compares them, and follows the links between the
documents, the editor and the website. The guide's pictures, `docs/images/guide-*.webp`, show the build
of the free site in Chromium at two pixels to one, with the sample project and with made-up
names. Take new ones when those screens change.

## Adding an effect, a transition or a look

Effects and transitions are data. Append an entry to `packages/core/src/effects.ts` (or
`transitions.ts`): a parameter schema and one or more GLSL passes. The engine's generic runner
compiles it, the inspector builds its controls from the schema, the library shows a live thumbnail,
and the end-to-end suite automatically compiles and renders it. See the conventions at the top of
`packages/core/src/glsl.ts` (premultiplied alpha, working encoding, top-left UVs, the `u_px`
reference-pixel scale). Two flags are checked against what is drawn: set `neutral` on an effect that
changes nothing at its defaults, and `clears` on one that can leave parts of a picture clear.

What people look for has other names than ours. Give the new one a line in
`apps/editor/src/features/search/words.ts`: what else it is called, without what its name says
already. `pnpm test` fails until it has one.

A look (`packages/core/src/looks.ts`) is a grade and up to three effects under one name. Add it to
the end of its group in `LOOKS`, with a value for every parameter of its effects. It is never changed
once it has been released, because that would change finished films: add a better one under an id of
its own, and write its values into `packages/core/test/fixtures/looks.json`. It needs a line in
`words.ts` as well.

The website keeps its own copy of the catalogue's names and counts, because it is not built from
the editor's packages. Add an effect's name to `CATALOGUE` in `apps/site/src/sections/Effects.tsx`,
in the place it has in `effects.ts`; for a transition, raise the number in that file's
"transitions" heading. `pnpm test` fails, and says which of the two it wants, until the website
agrees with the catalogue. The feature list in `README.md` gives both counts as well, and that of
the looks, and the same test fails until they are the catalogue's.

For the same reason it has a copy of the line that starts sharing: `apps/site/src/lib/share.ts`
and `apps/editor/src/features/share/command.ts` have to give the same one for each system, and
`pnpm test` fails until they do.

## Adding a dependency

Whatever ends up in the editor, the website or the server is somebody's work under somebody's
licence, and `apps/editor/public/THIRD_PARTY_NOTICES.txt` names all of it: it ships with every
build. Add the package there, with its licence and copyright line, and the licence's text if the
file does not have it yet, and take one out that nothing is built from any more. `pnpm test` fails,
and says what is wrong, until the notices name what the builds are made from.

The website can be hosted without the editor, so it carries a list of its own,
`apps/site/public/THIRD_PARTY_NOTICES.txt`, which its footer links to. It names what the website is
built from and nothing else: a package the website starts to use goes into both files, and one it
stops using comes out of this one. `pnpm test` checks that as well.

The command that shares a project from somebody's own computer is handed out as a single file, so its
list, `apps/server/THIRD_PARTY_NOTICES.txt`, is put at the top of that file. It names what the
bundler takes into it, and `pnpm test` compares the two.

## Ground rules

- **Edits are operations.** Anything that changes a project returns `Edit[]` from
  `packages/core/src/ops.ts` and is committed through `ProjectStore.commit`. That is what gives
  every feature undo, multiplayer sync and drag previews for free. Do not write to the Yjs
  document from UI code.
- **The renderer is deterministic.** Given a project and a frame number it must draw the same
  pixels in preview and in export. Anything time-varying takes its time from the clip, never from
  the wall clock.
- **Collaborators run different hardware.** Never store device-specific values (pixels at a
  particular preview size, local file paths) in the project.
- **Say what you verified.** If something could not be tested on your machine (HEVC encode, an
  HDR display), say so in the pull request.
